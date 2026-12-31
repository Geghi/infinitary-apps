import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A person's Claude Code user hooks, as they keep them: a script under
 * `~/.claude/hooks` and the `hooks` key of `~/.claude/settings.json`, which
 * the Hooks row reads through the client library's settings reader
 * (docs/hooks.md, "Where hooks come from").
 * @journey-area src/core/hooks/
 */

/** Where the guard script lives under `home`. */
export function userHookScript(home: string): string {
  return join(home, ".claude", "hooks", "guard.sh");
}

/** Writes the guard script with `body`, executable as a person's hook is, and answers its path. */
export function writeUserHookScript(home: string, body: string): string {
  const script = userHookScript(home);
  mkdirSync(join(home, ".claude", "hooks"), { recursive: true });
  writeFileSync(script, `#!/bin/sh\n${body}\n`);
  chmodSync(script, 0o755);
  return script;
}

/** A home whose user settings hold `hooks` around a guard script running `body`, by default letting every call through. */
export function userHooksHome(
  hooks: (script: string) => unknown,
  body = "cat >/dev/null; exit 0",
): (home: string) => void {
  return (home) => {
    const script = writeUserHookScript(home, body);
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ hooks: hooks(script) }));
  };
}

/** What `unkeptLoadHome`'s script loads, a file that is not there. */
export const UNKEPT_LOAD = "../../.codex/hooks/protect-env.cjs";

/** A home whose one hook runs a script that loads `UNKEPT_LOAD`. */
export function unkeptLoadHome(home: string): void {
  const script = join(home, ".claude", "hooks", "block-env-read.js");
  userHooksHome(() => ({
    PreToolUse: [{ matcher: "Bash|Read", hooks: [{ type: "command", command: `node ${script}` }] }],
  }))(home);
  writeFileSync(script, `require('${UNKEPT_LOAD}');\n`);
}
