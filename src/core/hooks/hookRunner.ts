import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { HookRun } from "@shared/hooks";
import { hostEnv, withTaskGitKey } from "../hostEnv";
import { processRoots } from "../placed/processRoots";
import { hostPlatform } from "../platform";
import { asTaskProgram } from "../taskPrograms";
import { endWindowsTree } from "../tasks/windowsTree";
import { keptCopyPath, runLine } from "./hookCommand";
import type { HookEnd } from "./hookWire";
import { missingWindowsProgram, searchPathOnly } from "./windowsProgram";

/**
 * Runs one approved hook (docs/hooks.md, "Where it runs"): its kept
 * copies' command line through the system shell, in the crewmate's working
 * copy, with Claude Code's input on standard input and
 * `CLAUDE_PROJECT_DIR` naming the working copy. It runs under its task's
 * process root, so stopping the task ends it, and past its time limit it is
 * killed and counts as not finished. On Windows a line whose program
 * cmd.exe would not find counts as not started without running
 * (`missingWindowsProgram`).
 */

/** The most a hook may print that is read, per stream. */
const OUTPUT_MAX = 64 * 1024;

export type HookRunContext = {
  /** The folder of kept copies on this computer, or undefined when none is kept here. */
  copies: string | undefined;
  cwd: string;
  /** The task the crewmate works on, which owns the hook's process. */
  owner: string;
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
};

export async function runHook(
  hook: HookRun,
  input: Record<string, unknown>,
  context: HookRunContext,
): Promise<HookEnd> {
  if (hook.refuse !== undefined) return { ran: false, why: "start", detail: hook.refuse };
  const root = context.copies;
  const copies = hook.files.map((file) => (root ? keptCopyPath(root, file) : undefined));
  const missing = hook.files.filter((_, index) => {
    const path = copies[index];
    return path === undefined || !existsSync(path);
  });
  if (missing.length > 0)
    return { ran: false, why: "copy", detail: missing.map((file) => file.name).join(", ") };
  if (hook.files.every((file) => file.at === undefined))
    return runCopies(hook, copies, input, context);
  // Copies are kept by fingerprint, so scripts that load each other by a
  // relative path run from a folder that holds them where their source does.
  let folder: string | undefined;
  try {
    folder = await mkdtemp(join(resolve(tmpdir()), "infinitary-hook-"));
    const placed: (string | undefined)[] = [];
    for (const [index, file] of hook.files.entries()) {
      const copy = copies[index];
      if (file.at === undefined || copy === undefined) {
        placed.push(copy);
        continue;
      }
      const path = resolve(folder, file.at);
      if (!path.startsWith(`${folder}${sep}`))
        throw new Error(`${file.name} has a place outside the hook's folder`);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await copyFile(copy, path);
      await chmod(path, file.exec ? 0o700 : 0o600);
      placed.push(path);
    }
    return await runCopies(hook, placed, input, context);
  } catch (caught) {
    return {
      ran: false,
      why: "start",
      detail: caught instanceof Error ? caught.message : String(caught),
    };
  } finally {
    // A folder Windows still holds is left to the system's own clean-up: the hook's answer stands.
    if (folder !== undefined)
      await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** Runs the hook's line with `copies` in place of its files. */
async function runCopies(
  hook: HookRun,
  copies: readonly (string | undefined)[],
  input: Record<string, unknown>,
  context: HookRunContext,
): Promise<HookEnd> {
  const line = runLine(hook.parts, (index) => copies[index], context.platform);
  if (line === undefined) return { ran: false, why: "copy", detail: hook.name };
  const platform = context.platform ?? hostPlatform();
  const windows = platform === "win32";
  // A hook runs for its task, so its git pushes as the task's shell would.
  const env = hostEnv({
    CLAUDE_PROJECT_DIR: context.cwd,
    ...withTaskGitKey(undefined, context.owner)?.env,
  });
  const absent = windows ? await missingWindowsProgram(line, { cwd: context.cwd, env }) : undefined;
  // i18n-exempt: served to the crewmate model as why its call stopped.
  if (absent !== undefined) return { ran: false, why: "start", detail: `${absent} was not found` };
  if (context.signal?.aborted)
    // i18n-exempt: served to the crewmate model as why its call stopped.
    return { ran: false, why: "start", detail: "the call was cancelled" };
  return new Promise<HookEnd>((done) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (end: HookEnd) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      context.signal?.removeEventListener("abort", onAbort);
      done(end);
    };
    let child: ReturnType<typeof spawn>;
    try {
      const options = {
        cwd: context.cwd,
        env: windows ? searchPathOnly(env) : env,
        stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
        // Its own process group, so a hook ended early ends with every program it started.
        detached: !windows,
        windowsHide: true,
      };
      // Elsewhere the system shell is `/bin/sh -c`, as Node's `shell: true`
      // runs it, started first for Linux's out-of-memory killer (../taskPrograms.ts).
      const command = windows
        ? undefined
        : asTaskProgram("/bin/sh", ["-c", line], platform, { owner: context.owner, label: line });
      child = command
        ? spawn(command.file, command.args, options)
        : spawn(line, { ...options, shell: true });
    } catch (caught) {
      finish({
        ran: false,
        why: "start",
        detail: caught instanceof Error ? caught.message : String(caught),
      });
      return;
    }
    const release = child.pid !== undefined ? processRoots.add(child.pid, context.owner) : () => {};
    const end = () => {
      try {
        if (child.pid !== undefined && !windows) process.kill(-child.pid, "SIGKILL");
        else if (child.pid !== undefined) endWindowsTree(child.pid, () => child.kill("SIGKILL"));
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      end();
      // i18n-exempt: served to the crewmate model as why its call stopped.
      finish({ ran: false, why: "timeout", detail: `${hook.timeout} seconds` });
    }, hook.timeout * 1000);
    const onAbort = () => {
      end();
      // i18n-exempt: served to the crewmate model as why its call stopped.
      finish({ ran: false, why: "start", detail: "the call was cancelled" });
    };
    context.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < OUTPUT_MAX)
        stdout += chunk.toString("utf8").slice(0, OUTPUT_MAX - stdout.length);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < OUTPUT_MAX)
        stderr += chunk.toString("utf8").slice(0, OUTPUT_MAX - stderr.length);
    });
    child.on("error", (error) => {
      release();
      finish({ ran: false, why: "start", detail: error.message });
    });
    child.on("close", (code, signal) => {
      release();
      if (code === null)
        // i18n-exempt: served to the crewmate model as why its call stopped.
        finish({ ran: false, why: "start", detail: `it ended on ${signal ?? "a signal"}` });
      // sh answers 126 or 127 when the program cannot start or is not found, as
      // Git Bash does on Windows; cmd.exe answers 1, so its program was looked up first.
      else if (code === 126 || code === 127)
        // i18n-exempt: served to the crewmate model as why its call stopped.
        finish({ ran: false, why: "start", detail: stderr.trim() || `exit ${code}` });
      else finish({ ran: true, code, stdout, stderr });
    });
    // A hook that never reads its input closes the pipe early; that is no failure of the hook.
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(input));
  });
}
