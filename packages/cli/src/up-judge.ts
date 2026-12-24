/**
 * The judge `factory up --agents` runs through its own model proxy when no `FACTORY_JUDGE_*`
 * settings name another one.
 *
 * - The models it may use come from the run's pinned workflow, the providers the proxy has keys
 *   for and the price table (`embeddedJudgeCatalog`).
 * - Each judgement calls the proxy with a token of its run (`ModelProxy.withJudgeToken`), so the
 *   run's model grant applies to it and its spend counts toward the run's budget.
 */
import { defaultHarnessModel } from "@agentrail/agent-stage";
import type { GateEvaluator } from "@agentrail/gates";
import { type CatalogEntry, createProxyJudgeModel, selectModel } from "@agentrail/judge";
import type { PriceTable } from "@agentrail/model-proxy";
import { judgeEvaluator } from "@agentrail/verify";
import { type CompiledWorkflow, modelRefusal } from "@agentrail/workflow";
import { type LeaseTokenSource, type ModelProxy, workflowModels } from "./up-model-proxy.ts";

/** The vendors `createProxyJudgeModel` can call, each with the harness whose default model it uses. */
const JUDGE_VENDORS = { anthropic: "claude-code", openai: "codex" } as const;

function entryOf(id: string, prices: PriceTable): CatalogEntry {
  const slash = id.indexOf("/");
  const price = prices[id];
  return {
    vendor: id.slice(0, slash),
    model: id.slice(slash + 1),
    ...(price
      ? { price: { inputUsdPerMTok: price.inputPerMTok, outputUsdPerMTok: price.outputPerMTok } }
      : {}),
  };
}

/**
 * The judge models of a workflow, best first: the price table's exact models, then each vendor's
 * built-in default, then the models its judge gates name exactly. The named ones come last so
 * that a gate with a wildcard never picks up another gate's model; a gate that names one matches
 * nothing else. Vendors the workflow's agents don't use come first, for a gate that names no
 * model: the judge should be another vendor's.
 */
export function embeddedJudgeCatalog(
  proxy: Pick<ModelProxy, "providers" | "prices">,
): (workflow: CompiledWorkflow) => readonly CatalogEntry[] {
  const vendors = (["anthropic", "openai"] as const).filter((v) => proxy.providers.includes(v));
  const served = (id: string) => vendors.some((v) => id.startsWith(`${v}/`));
  return (workflow) => {
    const agents = workflowModels(workflow, []);
    const usedByAgents = (id: string) =>
      agents.some((a) => a.split("/")[0] === id.split("/")[0]) ? 1 : 0;
    const chosen = [
      ...Object.keys(proxy.prices),
      ...vendors.flatMap((v) => defaultHarnessModel(JUDGE_VENDORS[v]) ?? []),
    ]
      // One the team policy doesn't allow is passed over; one a gate names is refused aloud, by
      // the run's model grant.
      .filter((id) => modelRefusal(workflow.policy?.allow, id, "") === undefined)
      .sort((a, b) => usedByAgents(a) - usedByAgents(b));
    const named = Object.values(workflow.gates).flatMap((g) =>
      g.kind === "llm_judge" && g.model ? [g.model] : [],
    );
    const ids = [...chosen, ...named].filter((id) => served(id) && !id.includes("*"));
    return [...new Set(ids)].map((id) => entryOf(id, proxy.prices));
  };
}

/** One run's `llm_judge` evaluator over the coordinator's own proxy. */
export function embeddedJudge(
  proxy: Pick<ModelProxy, "url" | "providers" | "withJudgeToken">,
  source: LeaseTokenSource & {
    judgeCatalog: (workflow: CompiledWorkflow) => readonly CatalogEntry[];
  },
  runId: string,
): GateEvaluator {
  return {
    kinds: ["llm_judge"],
    tier: "judge",
    async evaluate(ctx) {
      const { workflow } = await source.runConfig(runId);
      const catalog = source.judgeCatalog(workflow);
      const selection = selectModel(catalog, (ctx.gate.spec as { model?: string }).model, {});
      if (!selection.ok)
        return {
          result: selection.result,
          summary: `${selection.summary}; the model proxy has keys for: ${proxy.providers.join(", ")}`,
        };
      try {
        return await proxy.withJudgeToken(source, runId, (token) =>
          judgeEvaluator({
            model: createProxyJudgeModel({ proxyUrl: proxy.url, token }),
            catalog,
          }).evaluate(ctx),
        );
      } catch (error) {
        return {
          result: "error",
          summary: "The judge couldn't use the model proxy",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}
