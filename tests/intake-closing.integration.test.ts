import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { closingRelease } from "../scripts/intake/shadow/closing.mjs";
import { commitsSince } from "../scripts/intake/shadow/closing-facts.mjs";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * What GitHub's look for fixed and repeated issues reads from git (docs/outside-intake.md, "Closed on
 * GitHub"), from the approved plan's closing part (INF-20515, INF-20605): the commits since an issue
 * opened with their files, and the first published release that holds all of a fix, a phone fix only
 * once its store offers it.
 */

const repository = "infinitary-labs/infinitary-apps";
const listed = (tag: string, publishedAt: string) => ({
  tag,
  url: `https://github.com/${repository}/releases/tag/${tag}`,
  prerelease: tag.includes("-"),
  publishedAt,
});

function project() {
  const cwd = scratchDir("intake-closing-git-");
  const git = (args: string[], at = "2026-12-20T10:00:00Z") =>
    execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git(["init", "--quiet", "--initial-branch=main"]);
  const commit = (message: string, paths: string[], at?: string) => {
    for (const path of paths) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), message);
    }
    git(["add", "-A"]);
    git(["commit", "--quiet", "-m", message], at);
    return git(["rev-parse", "HEAD"]);
  };
  commit("chore: start", ["src/start.ts"], "2026-12-01T10:00:00Z");
  return { cwd, git, commit };
}

describe("the commits a closer is given", () => {
  it("are those since the issue's time, newest first, each with every file it changed", () => {
    const { cwd, commit } = project();
    const files = ["docs/a page.md", "src/core/turns.ts"];
    const first = commit("fix: count awake time", files, "2026-12-21T10:00:00Z");
    const second = commit(
      "test: the wait\n\nOutside-issue: #3260",
      ["tests/turns.test.ts"],
      "2026-12-22T10:00:00Z",
    );
    expect(
      commitsSince({ cwd, since: "2026-12-10T00:00:00Z" }).map(({ commit, subject, files }) => ({
        commit,
        subject,
        files,
      })),
    ).toEqual([
      { commit: second, subject: "test: the wait", files: ["tests/turns.test.ts"] },
      { commit: first, subject: "fix: count awake time", files },
    ]);
  });
});

describe("the release that holds a fix", () => {
  it("is the first stable with all of it, an alpha only while no stable has it, and waits for a phone's store", () => {
    const { cwd, git, commit } = project();
    const half = commit("fix: half of it", ["src/core/turns.ts"]);
    git(["tag", "v0.8.22"]);
    const rest = commit("fix: the rest", ["src/core/wait.ts"]);
    git(["tag", "v0.8.23-alpha.1"]);
    const phone = commit("fix: the phone's half", ["ios/App/Turns.swift"]);
    git(["tag", "phone-v0.38.0"]);
    const alphaOnly = [
      listed("v0.8.23-alpha.1", "2026-12-22T10:00:00Z"),
      listed("v0.8.22", "2026-12-21T10:00:00Z"),
    ];
    git(["tag", "v0.8.23"]);
    const withStable = [listed("v0.8.23", "2026-12-27T10:00:00Z"), ...alphaOnly];
    const ask = (commits: string[], releases = withStable, storeVersion = "0.37.0") => {
      const store = { version: storeVersion, releasedAt: "2026-12-26T10:00:00Z" };
      const out = closingRelease({ commits, releases, store, repository, cwd });
      return out.release?.name ?? out.waits;
    };
    git(["tag", "phone-v0.37.0", half]);
    expect(ask([half])).toBe("v0.8.22");
    expect(ask([half, rest])).toBe("v0.8.23");
    expect(ask([half, rest], alphaOnly)).toBe("v0.8.23-alpha.1");
    expect(ask([phone])).toBe("the App Store, which offers 0.37.0");
    expect(ask([phone], withStable, "0.38.0")).toBe("version 0.38.0 for iPhone and iPad");
  });
});
