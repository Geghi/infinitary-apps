import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { claudeProjectResources } from "./claudeProjectResources";

// The brief's two fake accounts: A on Home and B on a Claude Code folder. A
// conversation reads the set of its own account, so a switch from B to A, or a
// change of B's folder, is what the next attach of the conversation reads.
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
let kept: Record<string, string | undefined> = {};

beforeEach(() => {
  kept = {
    NoDefaultCurrentDirectoryInExePath: process.env.NoDefaultCurrentDirectoryInExePath,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
});
afterEach(() => {
  for (const [name, value] of Object.entries(kept)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function attach(home: string, folder: string | undefined) {
  // Home's own settings live in `~/.claude`, which the client library finds by this variable.
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  const staged = scratchDir("infinitary-personal-source-staged-");
  const { project, personalDigests } = await claudeProjectResources(
    {
      cwd: scratchDir("infinitary-personal-source-cwd-"),
      personalResources: true,
      ...(folder !== undefined ? { personalSource: () => folder } : {}),
    },
    home,
    staged,
    () => undefined,
  );
  return { text: project.personalInstructions ?? "", personalDigests };
}

it("serves a conversation the set of its account's source, and a switch back the other set", async () => {
  const home = scratchDir("infinitary-personal-source-home-");
  put(join(home, "AGENTS.md"), "Home agents rules.");
  put(join(home, ".claude", "CLAUDE.md"), "Home claude memory.");
  const folder = join(home, ".claude-work");
  put(join(folder, "CLAUDE.md"), "@~/.claude/CLAUDE.md\nOps rules.");
  put(join(folder, ".credentials.json"), "SECRET-LOGIN-TOKEN");

  const b = await attach(home, folder);
  expect(b.text).toContain("Ops rules.");
  expect(b.text).toContain("Home claude memory.");
  expect(b.text).not.toContain("Home agents rules.");
  expect(b.text).not.toContain("SECRET-LOGIN-TOKEN");

  const a = await attach(home, undefined);
  expect(a.text).toContain("Home agents rules.");
  expect(a.text).not.toContain("Ops rules.");
  expect(a.personalDigests?.instructions).not.toBe(b.personalDigests?.instructions);

  put(join(folder, "CLAUDE.md"), "@~/.claude/CLAUDE.md\nOps rules, changed.");
  const changed = await attach(home, folder);
  expect(changed.personalDigests?.instructions).not.toBe(b.personalDigests?.instructions);
});
