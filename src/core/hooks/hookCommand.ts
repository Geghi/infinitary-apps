import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, open, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, posix, resolve, sep, win32 } from "node:path";
import { HOOK_FILE_MAX_BYTES, HOOK_PLACE, type HookFile, type HookPart } from "@shared/hooks";
import { hostPlatform } from "../platform";
import { loadedFiles, loadsApart, placesIn } from "./hookLoads";

/**
 * The files a hook's command line names, and the line with each replaced by
 * a placeholder for its kept copy (docs/hooks.md, "Kept copies"): only a
 * copy of what the person approved runs, never the file as it is later.
 *
 * A file counts when a word of the line, quotes taken off, resolves to a
 * regular file under the home folder or the project's folder: an absolute
 * path, one under `~`, `$HOME` or `$CLAUDE_PROJECT_DIR` (in Claude Code's
 * documented form `"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh` too), or a
 * relative path, which Claude Code runs from the project's folder. A word
 * that names a file from the project's folder and is not kept so marks the
 * hook `unkept`, since it would run what the crewmate's working copy holds:
 * one under `$CLAUDE_PROJECT_DIR`, `./` or `../` anywhere in the line, or a
 * relative path where the line names a program to run or the script a shell
 * or interpreter runs (`.claude/hooks/guard.sh`, `bash scripts/check.sh`),
 * in a user hook or missing from the project's folder. Other relative
 * arguments, such as `eslint src/`, are what a program reads, which is not
 * pinned.
 */

export type HookPlaces = {
  home: string;
  /** The project's own folder, for a project's hook; never a task's working copy. */
  project?: string;
};

/** A run of characters a shell reads as one word's text, quotes and expansions of the two folders included. */
const WORD = /(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|<>()`'"])+/g;

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** A word's text with its quotes taken off. */
function unquoted(word: string): string {
  let text = "";
  for (const piece of word.match(/"[^"]*"|'[^']*'|[^'"]+/g) ?? []) {
    if (piece.startsWith("'")) text += piece.slice(1, -1);
    else text += piece.startsWith('"') ? piece.slice(1, -1) : piece;
  }
  return text;
}

/**
 * A word that names a file from the project's folder, which a crewmate's
 * hook would read from its working copy, where the crewmate writes, unless
 * a kept copy runs in its place.
 */
function fromProject(word: string, runs: boolean, platform = hostPlatform()): boolean {
  if (platform === "win32") return fromProjectOnWindows(inShWords(unquoted(word), platform), runs);
  const text = unquoted(word);
  if (/^(?:\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b|\.\.?\/)/.test(text)) return true;
  return runs && text.includes("/") && !isAbsolute(text) && !/^(?:~|\$)/.test(text);
}

/**
 * `fromProject` for a line cmd.exe runs, whose paths take either slash and
 * may start at a drive's own folder (`C:guard.cmd`). cmd.exe expands
 * neither `~` nor `$NAME`, and leaves `%NAME%` as it is while this computer
 * has no such variable, so a path under one of those that has no kept copy
 * is read from the working copy, as any other relative path is. A path under
 * a variable it has, such as `%USERPROFILE%\guard.cmd`, leads where that
 * variable says.
 */
function fromProjectOnWindows(text: string, runs: boolean): boolean {
  if (/^(?:\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b|\.\.?[\\/])/.test(text)) return true;
  if (!runs || win32.isAbsolute(text)) return false;
  const variable = /^%([^%:]+)(?::[^%]*)?%/.exec(text)?.[1];
  const known = variable !== undefined && process.env[variable] !== undefined;
  return text.includes("/") || (!known && /\\|^[A-Za-z]:/.test(text));
}

/** A word's text with the home and project folders named as sh names them, where cmd.exe has names of its own. */
function inShWords(text: string, platform = hostPlatform()): string {
  if (platform !== "win32") return text;
  return text
    .replace(/^~\\/, "~/")
    .replace(/%(?:CLAUDE_PROJECT_DIR|CD)%(?=[\\/])/gi, () => "$CLAUDE_PROJECT_DIR");
}

/**
 * Programs whose first argument that is not an option is the script they
 * run, each with its options after which it runs code given inline or a
 * module instead.
 */
const RUNS_SCRIPT = new Map<string, readonly string[]>([
  ...["sh", "bash", "zsh", "dash"].map((shell): [string, string[]] => [shell, ["-c"]]),
  ["node", ["-e", "-p", "--eval", "--print"]],
  ["bun", ["-e", "-p", "--eval", "--print"]],
  ["python", ["-c", "-m"]],
  ["python3", ["-c", "-m"]],
  ["ruby", ["-e"]],
  ["perl", ["-e", "-E"]],
]);

/**
 * Whether `option` is one of `options`, alone or within a cluster of short
 * options such as `-lc` or `-ne`, where the code still follows.
 */
function inlineCode(option: string, options: readonly string[]): boolean {
  if (options.includes(option)) return true;
  if (!/^-[A-Za-z]{2,}$/.test(option)) return false;
  return options.some((one) => /^-[A-Za-z]$/.test(one) && option.includes(one[1] ?? ""));
}

/**
 * Each word of a command line with whether the line runs it: a program, at
 * the line's start and after each `;`, `&`, `|`, `(` or line break, never
 * after a redirection such as `&>` or `2>&1`, or the script a shell or
 * interpreter it names runs. Code given inline, as `bash -c` or `node -e`
 * takes it, is the command's own text, kept whole. A program is looked up
 * by its file name, a Windows path's and `.exe` included.
 */
function* lineWords(command: string): Generator<{ word: string; index: number; runs: boolean }> {
  let end = 0;
  let script: readonly string[] | undefined;
  for (const match of command.matchAll(WORD)) {
    const word = match[0];
    const index = match.index ?? 0;
    const gap = command.slice(end, index).replace(/&>>?|>>?&|<&/g, "");
    const program = end === 0 ? /^\s*$/.test(gap) : /[;&|(\n]/.test(gap);
    const runs = program || (script !== undefined && !word.startsWith("-"));
    if (program) script = RUNS_SCRIPT.get(win32.basename(unquoted(word)).replace(/\.exe$/i, ""));
    else if (runs || (script && inlineCode(unquoted(word), script))) script = undefined;
    end = index + word.length;
    yield { word, index, runs };
  }
}

/** A word's text with its quotes taken off and the two folders' names expanded; undefined when it expands anything else. */
function wordPath(word: string, places: HookPlaces): string | undefined {
  const text = unquoted(word);
  const project = places.project;
  const expanded = inShWords(text)
    .replace(/^~(?=\/|$)/, places.home)
    .replace(/\$\{HOME\}|\$HOME\b/g, places.home)
    .replace(/\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b/g, project ?? "\u0000");
  if (expanded.includes("\u0000") || expanded.includes("$")) return undefined;
  if (!expanded.includes("/") && !expanded.includes(sep)) return undefined;
  if (expanded.startsWith("-")) return undefined;
  return isAbsolute(expanded)
    ? resolve(expanded)
    : project
      ? resolve(project, expanded)
      : undefined;
}

const under = (path: string, folder: string) =>
  path === folder || path.startsWith(`${folder}${sep}`);

const slashed = (path: string) => (sep === "\\" ? path.replaceAll("\\", "/") : path);

/** The home and the project's folder, each where its links lead; one that cannot be resolved holds nothing. */
async function rootsOf(places: HookPlaces): Promise<string[]> {
  const roots: string[] = [];
  for (const folder of [places.home, places.project])
    if (folder !== undefined)
      try {
        roots.push(await realpath(folder));
      } catch {}
  return roots;
}

type ReadFile = { data: Buffer; exec: boolean; target: string };

/**
 * A file's bytes and `target`, where its links lead; one that leads outside
 * `roots`, when given, is not read. A link can change between the check and
 * the read, so the bytes come from the opened file, and only while the
 * checked target still names that file.
 */
async function readFile(
  path: string,
  roots?: readonly string[],
): Promise<ReadFile | "large" | "outside" | undefined> {
  let file: FileHandle | undefined;
  try {
    const target = await realpath(path);
    if (roots && !roots.some((root) => under(target, root)))
      return (await stat(target)).isFile() ? "outside" : undefined;
    // Without waiting, or opening a named pipe would last until something writes to it.
    file = await open(target, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile()) return undefined;
    const named = await stat(target, { bigint: true });
    const same = named.ino === opened.ino && named.dev === opened.dev;
    if (!same || (await realpath(target)) !== target) return "outside";
    if (opened.size > HOOK_FILE_MAX_BYTES) return "large";
    return { data: await file.readFile(), exec: (opened.mode & 0o111n) !== 0n, target };
  } catch {
    return undefined;
  } finally {
    await file?.close();
  }
}

type KeptFile = HookFile & { data: Buffer };

/**
 * `named`, whose links lead to `targets`, with each file they load by a
 * relative path under the home or the project's folder, each at its place
 * among them, and what they load that no copy is kept of. Node reads a
 * script's relative paths from where its links lead, so places come from
 * real paths. A loaded path whose links lead outside those folders gets no
 * copy, as one written outside them.
 */
async function withLoaded(
  named: readonly KeptFile[],
  targets: readonly string[],
  roots: readonly string[],
): Promise<{ files: KeptFile[]; missing: string[] }> {
  const scripts = named.map((file, index) => ({
    ...file,
    at: slashed(targets[index] ?? file.path),
  }));
  const { loaded, missing, linked } = await loadedFiles(scripts, async (at) => {
    const read = await readFile(resolve(at), roots);
    return typeof read === "object" ? { at, data: read.data, exec: read.exec } : undefined;
  });
  if (!linked) return { files: [...named], missing };
  const at = placesIn([...scripts, ...loaded].map((file) => file.at));
  // A name another system reads as a path of its own has no place a copy can take.
  if (!at.every((place) => HOOK_PLACE.test(place)))
    return { files: [...named], missing: await loadsApart(scripts) };
  const files = [
    ...named,
    ...loaded.map((file) => ({
      path: resolve(file.at),
      sha256: sha256(file.data),
      size: file.data.length,
      exec: file.exec,
      data: file.data,
    })),
  ];
  return { files: files.map((file, index) => ({ ...file, at: at[index] })), missing };
}

/** The files a command names and those they load, and its parts, each file read now. */
export async function hookCommandFiles(
  command: string,
  places: HookPlaces,
): Promise<{
  files: KeptFile[];
  parts: HookPart[];
  large: boolean;
  /** What the files load that has no kept copy, as they write it. */
  missing: string[];
  /** A word names a file from the project's folder that has no kept copy, so it would run from the working copy. */
  unkept: boolean;
}> {
  const files: KeptFile[] = [];
  const targets: string[] = [];
  const roots = await rootsOf(places);
  const parts: HookPart[] = [];
  let large = false;
  let unkept = false;
  let at = 0;
  for (const { word, index: start, runs } of lineWords(command)) {
    const path = wordPath(word, places);
    const inProject =
      path !== undefined && places.project !== undefined && under(path, places.project);
    // A link under the home is the person's own; one in a project can come from anyone who writes there.
    const read =
      path !== undefined && (inProject || under(path, places.home))
        ? await readFile(path, inProject ? roots : undefined)
        : undefined;
    if (read === "large") large = true;
    if (!path || typeof read !== "object") {
      if (read === "outside" || fromProject(word, runs)) unkept = true;
      continue;
    }
    if (start > at) parts.push(command.slice(at, start));
    let index = files.findIndex((file) => file.path === path);
    if (index < 0) {
      files.push({
        path,
        sha256: sha256(read.data),
        size: read.data.length,
        exec: read.exec,
        data: read.data,
      });
      targets.push(read.target);
      index = files.length - 1;
    }
    parts.push({ file: index });
    at = start + word.length;
  }
  if (at < command.length) parts.push(command.slice(at));
  return { ...(await withLoaded(files, targets, roots)), parts, large, unkept };
}

/**
 * Why an organization's hook command cannot run as written, or undefined
 * when it can (docs/hooks.md, "An organization's hooks"): each program the
 * line runs, and each script a shell or interpreter it names runs, must be
 * an absolute path the administrator installed, and no word may name a
 * file from the project's folder, since the crewmate's working copy would
 * decide what runs.
 */
export function organizationCommandProblem(
  command: string,
): "not-absolute" | "working-copy" | undefined {
  const absolute = (word: string) => {
    const text = unquoted(word);
    return posix.isAbsolute(text) || /^(?:[A-Za-z]:[\\/]|\\\\)/.test(text);
  };
  let any = false;
  for (const { word, runs } of lineWords(command)) {
    any = true;
    if (fromProject(word, runs)) return "working-copy";
    if (runs && !absolute(word)) return "not-absolute";
  }
  return any ? undefined : "not-absolute";
}

/**
 * The first word of a hook's line that cmd.exe would read from the
 * crewmate's working copy, its kept copies set aside. A line has one when it
 * was kept on a Mac or Linux computer, where `\` parts no folders, or by a
 * version that did not read the word as a path.
 */
export function windowsWorkingCopyWord(hook: {
  parts: readonly HookPart[];
  files: readonly { name: string }[];
}): string | undefined {
  const copy = (index: number) => win32.join("C:\\", hook.files[index]?.name ?? "");
  for (const { word, runs } of lineWords(runLine(hook.parts, copy, "win32") ?? ""))
    if (fromProject(word, runs, "win32")) return unquoted(word);
  return undefined;
}

/** A path as one shell word, in single quotes. */
export function shellWord(path: string, platform: NodeJS.Platform = hostPlatform()): string {
  if (platform === "win32") return `"${path.replace(/"/g, '""')}"`;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command line that runs, each file part naming its kept copy (`copy`
 * gives a file index's path), or undefined when a copy is missing.
 */
export function runLine(
  parts: readonly HookPart[],
  copy: (index: number) => string | undefined,
  platform: NodeJS.Platform = hostPlatform(),
): string | undefined {
  let line = "";
  for (const part of parts) {
    if (typeof part === "string") {
      line += part;
      continue;
    }
    const path = copy(part.file);
    if (!path) return undefined;
    line += shellWord(path, platform);
  }
  return line;
}

/** Where a kept copy sits under a folder of copies: its fingerprint, then its own name. */
export function keptCopyPath(root: string, file: { sha256: string; name: string }): string {
  return join(root, file.sha256, file.name);
}
