import { chmodSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BatchChange } from "@shared/batches";
import type { NamePlace } from "@shared/projectNames";
import { describe, expect, it, vi } from "vitest";
import { GitBatchHost } from "../../../tests/helpers/batchHost";
import {
  AT,
  change,
  type Host,
  host,
  outsidePull,
  PARSER,
  run,
  write,
} from "../../../tests/helpers/combineHost";
import { freshDatabase } from "../../../tests/helpers/database";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { Batches } from "./batches";
import { LEFTOVER_BRANCH_AGE_MS } from "./leftovers";
import { NAMES_READ_MS, namesInFiles, ProjectNaming } from "./projectNaming";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/neutral-names.md): real git against a bare host.
vi.setConfig({ testTimeout: 20_000 });

// Intent: INF-23041, "with it on, in a project whose files hold no old name, a batch with extra
// comments, an outside pull request, a rebuild … leave no "infinitary" in any branch, ref, commit,
// author or comment", and "there, an old name stays only where the project's own files on its main
// branch use it". Its comments are neutralNames.test.ts, whose host keeps them.

const REPO = "repo-meter";
/** Where the project says it lives, since only a known host takes batches; git reaches `Host.bare`. */
const ORIGIN = "https://github.com/mae/meter.git";
const MAINTAINER = { name: "Mae Maintainer", email: "mae@example.com" };

/** Have the host write down each ref a push moves, so one deleted since is still known. */
function keepsWatch(at: Host): void {
  write(at.bare, "hooks/post-receive", "#!/bin/sh\ncut -d' ' -f3 >> moved\n");
  chmodSync(join(at.bare, "hooks", "post-receive"), 0o755);
}

function moved(at: Host): string[] {
  const log = join(at.bare, "moved");
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
}

/** Every commit the host holds, reachable or not, as `git cat-file` prints it. */
function commits(at: Host): string[] {
  return run(at.bare, "cat-file", "--batch-all-objects", "--batch-check")
    .split("\n")
    .filter((row) => row.includes(" commit "))
    .map((row) => run(at.bare, "cat-file", "-p", row.split(" ")[0] as string));
}

/** The project's main branch gets `files`. */
function lands(at: Host, files: Record<string, string>): void {
  run(at.work, "fetch", "--quiet", "origin");
  run(at.work, "checkout", "--quiet", "-B", "newer", "origin/main");
  for (const [path, text] of Object.entries(files)) write(at.work, path, text);
  run(at.work, "add", "-A");
  run(at.work, "commit", "--quiet", "-m", "ci: run the meter's checks");
  run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
}

/** One paused project with the setting on, its batches and names read with real git. */
async function home(at: Host, clock = { now: AT }) {
  keepsWatch(at);
  run(at.home, "config", `url.${dirname(at.bare)}/.insteadOf`, `${dirname(ORIGIN)}/`);
  const db = freshDatabase();
  const repos = new RepoRegistry(db, at.home);
  seedProject(db, {
    id: REPO,
    name: "meter",
    path: at.home,
    origin: ORIGIN,
    delivery: "queue-pr",
  });
  repos.configure(REPO, { neutralNames: true });
  const forge = new GitBatchHost(at);
  const approved = new Set<string>();
  const closed = new Set<string>();
  const naming = new ProjectNaming({ repos, branch: async () => "main", now: () => clock.now });
  const batches = new Batches({
    repos,
    forgeFor: () => forge,
    now: () => clock.now,
    approved: (taskId, head) => approved.has(`${taskId} ${head}`),
    live: (taskId) => !closed.has(taskId),
    story: async ({ taskId }) => ({ region: `The story of ${taskId}.`, projectText: "" }),
    settle: () => {},
    sentBack: () => {},
    addressMoved: () => {},
    held: () => {},
    note: () => {},
    taskNote: () => {},
    rebuild: () => {},
    practice: true,
    naming: (repo, fresh) => naming.names(repo, fresh),
    commitName: async () => MAINTAINER,
  });
  await batches.control(REPO, { control: "pause" });
  const settled = async () => {
    await batches.pass(REPO);
    await batches.fitted(REPO);
  };
  return {
    repos,
    forge,
    naming,
    record: () => batches.record(REPO),
    pass: settled,
    approve: async (...changes: BatchChange[]) => {
      for (const one of changes) {
        approved.add(`${one.taskId} ${one.head}`);
        await batches.enqueue(REPO, one);
      }
      await settled();
    },
    withdraw: async (taskId: string) => {
      await batches.withdraw(REPO, taskId);
      await settled();
    },
    close: async (taskId: string) => {
      closed.add(taskId);
      await settled();
    },
    start: async () => {
      expect(await batches.control(REPO, { control: "start-now" })).toBeUndefined();
      await settled();
    },
  };
}

const rows = (at: Host, taskId: string, columns: string, approvedAt: number) =>
  change(at, {
    taskId,
    title: `feat(parser): ${taskId}`,
    files: { "src/parser.ts": `export const parse = [${columns}];\n` },
    approvedAt,
  });

describe("a batch with Keep Infinitary's name out on", () => {
  it("leaves no word of Infinitary in any branch, ref or commit, an outside pull request and a rebuild included", async () => {
    const at = host();
    const app = await home(at);
    const outside = outsidePull(at);
    const parser = change(at, PARSER);
    // It clashes with the parser's change, so its rebuild starts from a published practice version.
    const clashing = rows(at, "task-columns", "'date'", 5_000);
    const legend = change(at, {
      taskId: "task-legend",
      title: "feat(chart): draw a legend",
      files: { "src/legend.ts": "export const legend = true;\n" },
      approvedAt: 4_000,
    });
    await app.approve(parser, outside.change, legend, clashing);
    await app.start();
    const { branch, head } = app.record().open ?? {};
    // A change that leaves has the open batch combined and pushed again.
    await app.withdraw("task-legend");
    expect(app.record().open?.head).not.toBe(head);
    expect(app.record().open?.branch).toBe(branch);

    const refs = moved(at);
    const starts = ["refs/heads/", "refs/", "refs/"].map(
      (start, index) => `${start}merge-batch/${["", "practice/", "waiting/"][index]}`,
    );
    // The search below means nothing unless each kind of name was written.
    for (const start of starts)
      expect(refs, start).toContainEqual(expect.stringMatching(new RegExp(`^${start}`)));
    const words = commits(at);
    expect(words.join("\n")).toContain("\nOutside-Pull-Request: lin/meter#7");
    expect(words.join("\n")).toContain(`committer ${MAINTAINER.name} <${MAINTAINER.email}>`);
    expect(refs.filter((ref) => /infinitary/i.test(ref))).toEqual([]);
    expect(words.filter((text) => /infinitary/i.test(text))).toEqual([]);
    expect(`${app.forge.batch?.title}\n${app.forge.batch?.body}`).not.toMatch(/infinitary/i);
  });

  // "an open, held or rebuilding batch keeps its name to its end, its checks, comments and
  // leftovers are still read and cleaned up": what a rebuild was told to start from stays where it
  // was told until the rebuild ends.
  it("deletes what it published under the old names once the setting is on and their use ends", async () => {
    const at = host();
    const app = await home(at);
    app.repos.configure(REPO, { neutralNames: false });
    const published = () =>
      run(at.bare, "for-each-ref", "--format=%(refname)")
        .split("\n")
        .filter((ref) => !/^refs\/(heads|tags)\//.test(ref));
    const legend = change(at, {
      taskId: "task-legend",
      title: "feat(chart): draw a legend",
      files: { "src/legend.ts": "export const legend = true;\n" },
      approvedAt: 4_000,
    });
    await app.approve(change(at, PARSER), legend, rows(at, "task-columns", "'date'", 5_000));
    const told = published().filter((ref) => ref.startsWith("refs/infinitary/practice/"));
    expect(told).toHaveLength(1);
    expect(published()).toContainEqual(expect.stringMatching(/^refs\/infinitary\/waiting\//));

    app.repos.configure(REPO, { neutralNames: true });
    await app.withdraw("task-legend");
    expect(published()).toEqual(expect.arrayContaining(told));

    await app.start();
    await app.close("task-columns");
    expect(app.record().open?.branch).toMatch(/^merge-batch\/[0-9a-f]{8}$/);
    expect(published().filter((ref) => /infinitary/.test(ref))).toEqual([]);
  });

  // "under the new name the leftover sweep removes only branches this home saved before pushing".
  it("keeps its branch's name past a refused deletion, until the look a day later removes the branch", async () => {
    const at = host();
    const clock = { now: AT };
    const app = await home(at, clock);
    app.forge.deleteBranch = async () => {
      throw new Error("GitHub answered 502");
    };
    // A teammate's own branch, in the same plain words and as old.
    run(at.bare, "branch", "merge-batch/0badcafe", "main");
    const branches = () =>
      run(at.bare, "for-each-ref", "--format=%(refname:short)", "refs/heads/merge-batch/")
        .split("\n")
        .filter(Boolean);
    await app.approve(change(at, PARSER));
    await app.start();
    const branch = app.record().open?.branch as string;
    const saved = () => app.record().ownBranches?.map((own) => own.branch);
    expect(saved()).toEqual([branch]);

    await app.withdraw(PARSER.taskId);
    expect(app.record().open).toBeUndefined();
    expect(branches()).toContain(branch);
    expect(saved()).toEqual([branch]);

    clock.now += LEFTOVER_BRANCH_AGE_MS + 60_000;
    await app.pass();
    expect(branches()).toEqual(["merge-batch/0badcafe"]);
    expect(saved()).toBeUndefined();
  });

  it("keeps the old batch name where a check file on the main branch starts on it, and only that name", async () => {
    const at = host();
    lands(at, {
      ".github/workflows/ci.yml": "on:\n  push:\n    branches: ['infinitary-batch/**']\n",
    });
    const app = await home(at);
    await app.approve(change(at, PARSER), outsidePull(at).change);
    await app.start();
    expect(app.record().open?.branch).toMatch(/^infinitary-batch\/[0-9a-f]{8}$/);
    expect(moved(at)).toContainEqual(expect.stringMatching(/^refs\/merge-batch\/waiting\//));
    expect(run(at.bare, "log", "-1", "--format=%B", `refs/heads/${app.record().open?.branch}`))
      // The outside pull request was approved last, so its merge commit is the batch's newest.
      .toMatch(/\nOutside-Pull-Request: lin\/meter#7$/);
  });
});

describe("a new batch's names", () => {
  // "an old name stays only where the project's own files on its main branch use it", and the
  // files' last reading may be minutes old when a person asks for a batch.
  it("follow a check file changed on the main branch just before Start now", async () => {
    const at = host();
    const branches = (start: string) => ({
      ".github/workflows/ci.yml": `on:\n  push:\n    branches: ['${start}/**']\n`,
    });
    lands(at, branches("infinitary-batch"));
    const clock = { now: AT };
    const app = await home(at, clock);
    await app.approve(change(at, PARSER));
    expect(app.repos.get(REPO)?.neutralNames?.read?.kept).toEqual(["batchBranch"]);

    lands(at, branches("merge-batch"));
    clock.now += NAMES_READ_MS / 2;
    await app.start();
    expect(app.record().open?.branch).toMatch(/^merge-batch\/[0-9a-f]{8}$/);
  });

  // The same, for the changes of a batch closed to replace a merge the host waits on, which the
  // record marks to go up again (batches.goesUp.test.ts owns that mark).
  it("follow it as a closed batch's changes go up again", async () => {
    const at = host();
    const clock = { now: AT };
    const app = await home(at, clock);
    await app.approve(change(at, PARSER));
    expect(app.repos.get(REPO)?.neutralNames?.read?.kept).toEqual([]);

    lands(at, { "ci/checks.txt": "branches: ['infinitary-batch/**']\n" });
    clock.now += NAMES_READ_MS / 2;
    app.repos.recordBatch(REPO, {
      ...app.record(),
      goesUp: { join: "line", branch: "merge-batch/3fa9c1d2", members: [PARSER.taskId] },
    });
    await app.pass();
    expect(app.record().open?.branch).toMatch(/^infinitary-batch\/[0-9a-f]{8}$/);
  });
});

describe("the names a project's own files use", () => {
  const FILES: Record<NamePlace, string> = {
    batchBranch: "branches: ['infinitary-batch/**']\n",
    refs: "git fetch origin '+refs/infinitary/practice/*:refs/practice/*'\n",
    outsideLine: "git log --grep '^Infinitary-Outside-Pull-Request:'\n",
    marks: "if (body.includes('<!-- infinitary-story:')) skip();\n",
  };

  it("are read each on its own at the main branch, and none in files that hold none", async () => {
    const at = host();
    const main = () => {
      run(at.home, "fetch", "--quiet", "origin");
      return run(at.home, "rev-parse", "origin/main");
    };
    expect(await namesInFiles(at.home, main())).toEqual([]);
    for (const [place, text] of Object.entries(FILES)) {
      lands(at, { "ci/checks.txt": text });
      expect(await namesInFiles(at.home, main())).toEqual([place]);
    }
  });

  // Settings names what a project's files keep, before its first batch too.
  it("are read as the setting is turned on, and whoever shows them is told", async () => {
    const at = host();
    lands(at, { "ci/checks.txt": FILES.batchBranch });
    const { repos, naming } = await home(at);
    repos.configure(REPO, { neutralNames: false });
    const kept: (NamePlace[] | undefined)[] = [];
    naming.follow((repo) => kept.push(repo.neutralNames?.read?.kept));
    repos.configure(REPO, { neutralNames: true });
    await vi.waitFor(() => expect(kept).toEqual([undefined, ["batchBranch"]]), { timeout: 10_000 });
  });

  it("are read again as the main branch moves, and stand as last read when it cannot be", async () => {
    const at = host();
    const clock = { now: AT };
    const { repos, naming } = await home(at, clock);
    const repo = () => {
      const found = repos.get(REPO);
      if (!found) throw new Error("the project is gone");
      return found;
    };
    // Nothing is neutral before the first read, whatever keeps it from working.
    repos.configure(REPO, { origin: `${dirname(ORIGIN)}/away.git` });
    expect((await naming.names(repo())).batchBranch).toBe("app");
    repos.configure(REPO, { origin: ORIGIN });
    expect((await naming.names(repo())).batchBranch).toBe("neutral");

    lands(at, { "ci/checks.txt": FILES.batchBranch });
    // A reading serves for a while, but a batch about to form reads again.
    expect((await naming.names(repo())).batchBranch).toBe("neutral");
    expect((await naming.names(repo(), true)).batchBranch).toBe("app");

    lands(at, { "ci/checks.txt": "nothing here\n" });
    clock.now += NAMES_READ_MS;
    run(at.home, "config", "url./nowhere/.insteadOf", ORIGIN);
    expect((await naming.names(repo(), true)).batchBranch).toBe("app");
    run(at.home, "config", "--unset", "url./nowhere/.insteadOf");
    expect((await naming.names(repo())).batchBranch).toBe("neutral");
  });
});
