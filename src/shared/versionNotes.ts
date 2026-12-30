import { cutText } from "./textCut";

/**
 * The note a shared item's version carries for people (docs/listing-share.md,
 * "A new version"): one paragraph under its version's own heading in CHANGES.md,
 * beside the item's files, so it travels with them and any author can write one.
 */

export const CHANGES_FILE = "CHANGES.md";

/** One or two sentences: a row shows a note whole. */
export const VERSION_NOTE_MAX = 300;

const VERSION_HEADING = /^##[ \t]+\[?v?(\d[0-9A-Za-z.-]*)\]?(?=[\s:(]|$)/;
const HEADING = /^#{1,2}[ \t]/;

/** One version's lines, without its heading, or undefined where the file has no such heading. */
function sectionOf(lines: readonly string[], version: string) {
  const at = lines.findIndex((line) => VERSION_HEADING.exec(line)?.[1] === version);
  if (at === -1) return undefined;
  const next = lines.findIndex((line, i) => i > at && HEADING.test(line));
  return { at, end: next === -1 ? lines.length : next };
}

/** What CHANGES.md says of one version, on one line, or undefined when it says nothing. */
export function versionNote(text: string, version: string): string | undefined {
  const lines = text.split(/\r?\n/);
  const section = sectionOf(lines, version);
  if (!section) return undefined;
  const paragraph: string[] = [];
  for (const line of lines.slice(section.at + 1, section.end)) {
    if (line.trim()) paragraph.push(line.trim().replace(/^[-*][ \t]+/, ""));
    else if (paragraph.length > 0) break;
  }
  return cutText(paragraph.join(" ").replace(/\s+/g, " "), VERSION_NOTE_MAX) || undefined;
}

/** CHANGES.md with `note` first under `version`, the newest version on top, and every line it had. */
export function withVersionNote(text: string | undefined, version: string, note: string): string {
  // i18n-exempt: a public file's own heading, in English as the registry's other files are
  if (!text?.trim()) return `# Changes\n\n## ${version}\n\n${note}\n`;
  if (versionNote(text, version) === note) return text;
  const end = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const section = sectionOf(lines, version);
  if (section) lines.splice(section.at + 1, 0, "", note);
  else {
    const first = lines.findIndex((line) => VERSION_HEADING.test(line));
    const added = [`## ${version}`, "", note, ""];
    if (first !== -1) lines.splice(first, 0, ...added);
    else {
      while (lines.at(-1) === "") lines.pop();
      lines.push("", ...added);
    }
  }
  return lines.join(end);
}

/** The numbers a next version may take: a fix, something new, or one that reads more or drops something. */
export function nextVersions(version: string): { fix: string; adds: string; breaks: string } {
  const [major = 0, minor = 0, patch = 0] = numbersOf(version);
  return {
    fix: `${major}.${minor}.${patch + 1}`,
    adds: `${major}.${minor + 1}.0`,
    breaks: `${major + 1}.0.0`,
  };
}

const numbersOf = (version: string) => (version.split("-")[0] ?? "").split(".").map(Number);

/** Whether `version` comes after `was`; a preview of a number comes before that number. */
export function isNewer(version: string, was: string): boolean {
  const [a, b] = [numbersOf(version), numbersOf(was)];
  for (const at of [0, 1, 2]) {
    const apart = (a[at] ?? 0) - (b[at] ?? 0);
    if (apart !== 0) return apart > 0;
  }
  return was.includes("-") && (!version.includes("-") || version > was);
}
