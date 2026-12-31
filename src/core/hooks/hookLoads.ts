import { isBuiltin } from "node:module";
import { posix } from "node:path";

/**
 * The files a hook's JavaScript loads by a path relative to itself
 * (docs/hooks.md, "Files a script loads"): `require("./x")`, `import` and
 * `export ... from`, each written as plain text, followed from file to
 * file. A path the script works out as it runs is not seen.
 *
 * Paths here take `/` on every system, so the same walk reads a hook's
 * source by its real paths and its kept copies by their places (`at`).
 */

export type ScriptFile = { at: string; data: Buffer; exec: boolean };

/** The most files kept for one hook beyond those its command names. */
export const HOOK_LOADED_MAX = 64;

const CALL = /\b(?:require|import)\s*\(\s*(["'`])([^"'`\n$]+)\1/g;
const STATEMENT = /^[ \t]*(?:import|export)\b(?:[^"'`;=()]*?\bfrom)?[ \t]*(["'])([^"'\n]+)\1/gm;
const COMMENT_LINE = /^[ \t]*(?:\/\/|\*|\/\*).*$/gm;

const isScript = (file: ScriptFile) =>
  /\.[cm]?[jt]s$/.test(file.at) ||
  /^#!.*\b(?:node|bun|deno)\b/.test(file.data.subarray(0, 256).toString("utf8"));

function loads(file: ScriptFile): string[] {
  if (!isScript(file)) return [];
  const text = file.data.toString("utf8").replace(COMMENT_LINE, "");
  return [...text.matchAll(CALL), ...text.matchAll(STATEMENT)].map((match) => match[2] ?? "");
}

/** Where Node looks for a relative path, in its order; the last ones are what only Bun and Deno add. */
const ENDINGS = ["", ".js", ".json", "/index.js", "/index.json", ".ts", "/index.ts"];

/**
 * Every file `named` loads, directly or through another, as `read` answers
 * each path. `missing` holds what they load that has no copy, as the script
 * writes it: a file `read` does not answer, or a package. `read` is asked
 * for a path once, and for none once `HOOK_LOADED_MAX` files are loaded.
 */
export async function loadedFiles(
  named: readonly ScriptFile[],
  read: (at: string) => Promise<ScriptFile | undefined>,
): Promise<{ loaded: ScriptFile[]; missing: string[]; linked: boolean }> {
  const files = new Map(named.map((file) => [file.at, file]));
  const missing = new Set<string>();
  let linked = false;
  // Two of the command's words can name one script, so the files start at the paths, not the words.
  const start = files.size;
  const absent = new Set<string>();
  const find = async (target: string): Promise<ScriptFile | undefined> => {
    for (const at of ENDINGS.map((ending) => target + ending)) {
      const known = files.get(at);
      if (known) return known;
      if (absent.has(at) || files.size >= start + HOOK_LOADED_MAX) continue;
      const found = await read(at);
      if (found) return found;
      absent.add(at);
    }
    return undefined;
  };
  // A Map's walk reaches the entries added while it runs, so this follows each loaded file too.
  for (const file of files.values())
    for (const load of loads(file)) {
      if (!/^\.\.?(?:\/|$)/.test(load)) {
        // A builtin, an absolute path and a `node:` or `npm:` address do not depend on where the copy sits.
        const placeless = isBuiltin(load) || load.startsWith("/") || /^[a-z]+:/i.test(load);
        if (!placeless) missing.add(load);
        continue;
      }
      const found = await find(posix.join(posix.dirname(file.at), load));
      if (!found) {
        missing.add(load);
        continue;
      }
      linked = true;
      files.set(found.at, found);
    }
  return { loaded: [...files.values()].slice(start), missing: [...missing], linked };
}

/** What each of `files` loads by itself, for copies that do not lie where they load each other. */
export async function loadsApart(files: readonly ScriptFile[]): Promise<string[]> {
  const each = await Promise.all(files.map((file) => loadedFiles([file], async () => undefined)));
  return [...new Set(each.flatMap(({ missing }) => missing))];
}

/** Each path below the deepest folder that holds them all. */
export function placesIn(paths: readonly string[]): string[] {
  const split = paths.map((path) => path.split("/"));
  const [first = []] = split;
  let shared = 0;
  while (split.every((parts) => shared < parts.length - 1 && parts[shared] === first[shared]))
    shared += 1;
  // Two Windows drives share no folder, and `C:` cannot name one.
  return split.map((parts) =>
    parts
      .slice(shared)
      .join("/")
      .replace(/^([A-Za-z]):\//, "$1/"),
  );
}
