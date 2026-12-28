/**
 * What the closers read of each issue, written with no model (docs/outside-intake.md, "Closed on
 * GitHub"): its digest, the commits on main since the version it reports with the files each
 * changed, and the digests of every open issue. Nothing here holds an issue's own words. The files
 * are lines a search answers whole, since Claude Code's search leaves a longer one out.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { INPUT_DIR } from "./agent.mjs";
import { newestDigests, readDigestFiles, readOpenIssues } from "./digest-store.mjs";
import { gitHubReader } from "./github.mjs";

/** Issues one closer reads at once, each with a search of its own through the code. */
export const ISSUES_PER_CLOSER = 4;
/** Letters of a commit id the closers copy; main holds a few thousand commits, so none is ambiguous. */
const COMMIT = 12;
/** Under the 500 characters above which Claude Code's search leaves a line out. */
const LINE = 400;

const VERSION = /\b(\d+\.\d+\.\d+(?:-alpha\.\d+)?)\b/;
/** The desktop release tag a digest's version names, or null. A phone app has versions of its own. */
export const reportedTag = ({ platform, version }) => {
  const found = platform === "phone" ? null : VERSION.exec(version ?? "")?.[1];
  return found ? `v${found}` : null;
};

/**
 * From when a commit can have fixed an issue: the release it reports, published before it was opened,
 * so a report from an old version finds the fix that shipped since; else when it was opened.
 */
export function sinceOf({ digest, openedAt, releases }) {
  const released = releases.find((release) => release.tag === reportedTag(digest))?.publishedAt;
  return released && Date.parse(released) < Date.parse(openedAt) ? released : openedAt;
}

/** The commits reachable from `ref` since `since`, newest first: `{commit, at, subject, files}`. */
export function commitsSince({ cwd, since, ref = "HEAD" }) {
  const log = execFileSync("git", ["log", `--since=${since}`, "--no-renames", "--name-only", "-z", "--format=%x1e%H%x1f%cI%x1f%s%x1f", ref, "--"], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  return log
    .split("\x1e")
    .slice(1)
    .map((entry) => {
      const [commit, at, subject, names] = entry.split("\x1f");
      return { commit, at, subject, files: names.split("\0").map((name) => name.trim()).filter(Boolean) };
    });
}

const oneLine = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const wrap = (value) => oneLine(value).match(new RegExp(`.{1,${LINE}}(?: |$)|\\S{${LINE}}`, "g"))?.map((line) => line.trim()) ?? [];

/** A digest as lines: what it says of the issue, never who wrote it. */
export function digestLines(digest) {
  const lines = [`#${digest.number} (${digest.reading})`];
  const say = (name, value) => {
    const [first, ...rest] = wrap(value);
    if (first) lines.push(`${name}: ${first}`, ...rest);
  };
  say("Problem", digest.problem);
  say("Version", [digest.version, digest.platform].filter(Boolean).join(", "));
  for (const step of digest.steps ?? []) say("Step", step);
  say("Seen", digest.seen);
  say("Expected", digest.expected);
  for (const error of digest.errors ?? []) say("Error", error);
  for (const measured of digest.measurements ?? []) say("Measured", measured.what);
  return lines;
}

/** The digest fields a closer judges by; an author, a time or GitHub's labels say nothing of the code. */
const judged = ({ number, reading, problem, version, platform, steps, seen, expected, errors, measurements }, since) => ({ number, since: since.slice(0, 10), reading, problem, version, platform, steps, seen, expected, errors, measurements });

/**
 * Writes the closers' files into `dir` and returns what the decision needs of the same facts, which
 * no closer sees: each issue's `since` and the commits and older issues it was offered.
 * `issues` are `{digest, openedAt}` and `open` the open issues with a digest, `{digest, labels}`.
 */
export function writeFacts({ dir, issues, open, releases, commits }) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "older"), { recursive: true });
  const write = (name, lines) => writeFileSync(join(dir, name), lines.map((line) => `${line}\n`).join(""));
  write("commits.tsv", commits.map(({ commit, at, subject }) => `${commit.slice(0, COMMIT)}\t${at.slice(0, 10)}\t${oneLine(subject).slice(0, LINE)}`));
  write("files.tsv", commits.flatMap(({ commit, files }) => files.map((file) => `${file}\t${commit.slice(0, COMMIT)}`)));
  write("older.tsv", open.map(({ digest, labels }) => `#${digest.number}\t${labels.join(",")}\t${oneLine(digest.problem)}`.slice(0, LINE)));
  for (const { digest } of open) write(join("older", `${digest.number}.md`), digestLines(digest));
  return {
    commits: commits.map(({ commit, at }) => ({ commit, at })),
    open: open.map(({ digest }) => digest.number),
    issues: issues.map(({ digest, openedAt }) => ({ number: digest.number, since: sinceOf({ digest, openedAt, releases }), digest })),
  };
}

/** What a closer's own digests file holds for one group, from the facts `writeFacts` returned. */
export const groupDigests = (facts, numbers) => ({ issues: facts.issues.filter((issue) => numbers.includes(issue.number)).map(({ digest, since }) => judged(digest, since)) });

async function main() {
  const { values } = parseArgs({ options: { issues: { type: "string" }, picked: { type: "string" }, digests: { type: "string", multiple: true, default: [] }, releases: { type: "string" }, cwd: { type: "string" }, out: { type: "string" } } });
  if (Boolean(values.issues) === Boolean(values.picked) || !values.releases || !values.cwd || !values.out) {
    console.error("Usage: closing-facts.mjs (--issues 12,34 | --picked FILE) --digests FILE [--digests FILE ...] --releases FILE --cwd CHECKOUT --out FILE");
    process.exit(2);
  }
  const listed = await readOpenIssues(gitHubReader({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN }));
  const picked = values.picked ? readDigestFiles([values.picked]) : [];
  const digests = newestDigests([...readDigestFiles(values.digests), ...picked]);
  const releases = JSON.parse(readFileSync(values.releases, "utf8"));
  const wanted = new Set(values.picked ? picked.flatMap(({ items }) => items.map((item) => item.number)) : values.issues.split(",").filter(Boolean).map(Number));
  const known = listed.filter((issue) => digests.has(issue.number)).map((issue) => ({ ...issue, digest: digests.get(issue.number) }));
  const issues = known.filter((issue) => wanted.has(issue.number)).map(({ digest, createdAt }) => ({ digest, openedAt: createdAt }));
  const since = issues.map((issue) => sinceOf({ ...issue, releases })).reduce((min, each) => (Date.parse(each) < Date.parse(min) ? each : min), new Date().toISOString());
  const facts = writeFacts({ dir: join(values.cwd, INPUT_DIR), issues, open: known, releases, commits: issues.length ? commitsSince({ cwd: values.cwd, since }) : [] });
  writeFileSync(values.out, `${JSON.stringify(facts)}\n`);
  console.log(`Facts for ${issues.length} of ${wanted.size} issues: ${facts.commits.length} commits since ${since.slice(0, 10)}, ${facts.open.length} of ${listed.length} open issues with a digest.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
