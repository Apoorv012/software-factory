import { describe, expect, it } from "vitest";
import { parseArgs, USAGE } from "../src/args.ts";
import {
  COMMON_FLAGS,
  COMPLETION_COMMANDS,
  type CompletionCommand,
  SHELLS,
  TOP_LEVEL_FLAGS,
} from "../src/completion.ts";
import { run } from "../src/main.ts";

const complete = (...args: string[]) => run(["completion", ...args], { cwd: "." });

const ALL_ENTRIES: readonly CompletionCommand[] = [
  ...COMPLETION_COMMANDS,
  ...TOP_LEVEL_FLAGS,
  ...COMMON_FLAGS,
];

/** The line in each script that registers the completion for `factory`. */
const REGISTRATION = {
  bash: "complete -F _factory factory",
  zsh: "compdef _factory factory",
  fish: "complete -c factory",
} as const;

/** The first word of every `factory <command>` line in the help text. */
function commandsInUsage(): Set<string> {
  return new Set(
    [...USAGE.matchAll(/^\s+factory ([a-z][a-z-]*)/gm)].map((match) => match[1] as string),
  );
}

describe("factory completion <shell>", () => {
  for (const shell of SHELLS) {
    it(`prints a ${shell} script with every command and flag`, () => {
      const outcome = complete(shell);
      expect(outcome.code).toBe(0);
      expect(outcome.stderr).toBe("");
      expect(outcome.stdout).toContain(REGISTRATION[shell]);
      expect(outcome.stdout.endsWith("\n")).toBe(true);
      for (const entry of COMPLETION_COMMANDS) expect(outcome.stdout).toContain(entry.name);
      // fish writes a long flag without its dashes (`-l json`), the other shells as `--json`.
      for (const flag of [...TOP_LEVEL_FLAGS, ...COMMON_FLAGS]) {
        expect(outcome.stdout).toContain(shell === "fish" ? `-l ${flag.name.slice(2)}` : flag.name);
      }
    });
  }

  it("prints descriptions in the zsh and fish scripts, which show them", () => {
    for (const shell of ["zsh", "fish"] as const) {
      const { stdout } = complete(shell);
      for (const entry of COMPLETION_COMMANDS) expect(stdout).toContain(entry.description);
    }
  });

  it("offers the commands and --version only as the first word, and --json only after it", () => {
    const bash = complete("bash").stdout;
    const [firstWord, afterCommand] = [...bash.matchAll(/compgen -W "([^"]*)"/g)].map((match) =>
      (match[1] as string).split(" "),
    );
    expect(firstWord).toEqual([...COMPLETION_COMMANDS, ...TOP_LEVEL_FLAGS].map((c) => c.name));
    expect(afterCommand).toEqual(COMMON_FLAGS.map((f) => f.name));
  });
});

describe("factory completion: wrong arguments", () => {
  const cases = [
    { args: [], message: "completion needs a shell, expected one of: bash, zsh, fish" },
    {
      args: ["powershell"],
      message: "unsupported shell: powershell, expected one of: bash, zsh, fish",
    },
    { args: ["Bash"], message: "unsupported shell: Bash" },
    { args: ["bash", "zsh"], message: "unexpected argument: zsh" },
    { args: ["--json"], message: "unknown option: --json" },
  ];
  for (const { args, message } of cases) {
    it(`exits 2 for \`factory completion ${args.join(" ")}\``, () => {
      const outcome = complete(...args);
      expect(outcome.code).toBe(2);
      expect(outcome.stdout).toBe("");
      expect(outcome.stderr).toContain(`factory: ${message}`);
    });
  }

  it("prints the help for --help and -h", () => {
    for (const flag of ["--help", "-h"]) {
      const outcome = complete(flag);
      expect(outcome.code).toBe(0);
      expect(outcome.stdout).toBe(USAGE);
    }
  });
});

describe("completion metadata stays in step with the CLI", () => {
  it("lists exactly the commands in the help text", () => {
    const listed = COMPLETION_COMMANDS.map((c) => c.name).sort();
    expect(listed).toEqual([...commandsInUsage()].sort());
  });

  it("lists only commands that parseArgs accepts", () => {
    for (const { name } of COMPLETION_COMMANDS) {
      const parsed = parseArgs([name, "--help"]);
      expect(parsed.command, name).not.toBe("error");
    }
  });

  it("documents the completion command in the help text", () => {
    expect(USAGE).toContain(`factory completion <${SHELLS.join("|")}>`);
  });

  it("has no duplicate names in a list", () => {
    for (const list of [COMPLETION_COMMANDS, TOP_LEVEL_FLAGS, COMMON_FLAGS]) {
      const names = list.map((entry) => entry.name);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("keeps descriptions short and safe to quote in every shell", () => {
    for (const entry of ALL_ENTRIES) {
      // zsh splits name and description on `:`; the scripts quote descriptions with `'`.
      expect(entry.description, entry.name).not.toMatch(/[:'"`$\\[\]]/);
      expect(entry.description.length, entry.name).toBeLessThanOrEqual(50);
      expect(entry.description.length, entry.name).toBeGreaterThan(0);
    }
  });
});
