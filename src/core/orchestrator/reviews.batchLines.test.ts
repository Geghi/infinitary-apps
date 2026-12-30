import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { EMPTY_BATCH_RECORD } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reviewTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { CrewMachines } from "../placed/crewMachines";

// This file chains real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// Real git and a crew harness per case, as reviews.covered.test.ts (docs/test-cohorts.md).
vi.setConfig({ testTimeout: 10_000 });

/** A project, a crewmate's open change in it, and its reviewer, over real git. */
async function changeInAProject() {
  const repo = gitRepo();
  const builder = fakeCrewmate();
  const reviewer = fakeCrewmate();
  const harness = setup(builder, { realWorkspace: true, crewmates: [reviewer] });
  const { repo: view } = await harness.repos.setup({
    kind: "adopt",
    path: repo.dir,
    name: repo.name,
  });
  harness.repos.configure(view.id, { delivery: "direct-pr" });
  const { taskId, started } = await harness.supervisor.intake.commission({
    title: "Trim the meter words",
    intent: intentOf("trim the meter words"),
    repoId: view.id,
    shape: { rigor_ask: "reviewed" },
  });
  await started;
  await tick();
  const worktree = harness.tasks.get(taskId)?.worktreeDir;
  if (!worktree) throw new Error(`${taskId} has no working copy yet.`);
  const git = (dir: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
      { encoding: "utf8" },
    ).trim();
  const commit = (dir: string, subject: string, file: string, text: string) => {
    writeFileSync(join(dir, file), text);
    git(dir, "add", file);
    git(dir, "commit", "-q", "-m", subject);
    return git(dir, "rev-parse", "HEAD");
  };
  const review = async () => {
    const opened = await harness.supervisor.intake.commission({
      title: "Review",
      intent: intentOf("trim the meter words"),
      shape: { review_of: taskId },
    });
    await opened.started;
    return opened.taskId;
  };
  /** The open batch's branch moved from `version`, with the readings, to `newer`, with the units too. */
  const recordBatch = (base: string, version: string, newer: string) => {
    const member = (id: string, head: string, title: string) => ({
      taskId: id,
      branch: `inf/${id}`,
      head,
      commit: head,
      title,
      body: `${title}.`,
      at: 1,
    });
    harness.repos.recordBatch(view.id, {
      ...EMPTY_BATCH_RECORD,
      open: {
        branch: "infinitary/batch/one",
        head: newer,
        base,
        since: 1,
        members: [
          member("readings", version, "Add the readings"),
          member("units", newer, "Add the units"),
        ],
        earlier: [{ head: version, members: [{ taskId: "readings", head: version }] }],
      },
    });
  };
  return { repo, harness, reviewer, taskId, worktree, git, commit, review, recordBatch };
}

// A change its crewmate built on a waiting batch's version, without being
// told to rebuild there, counted that version's other changes as its own on
// the review round once the batch moved on to a newer version: +61,580 -9,440 for a 9-file, +96 -11 change. The round
// counts from the versions the merge card counts from (`changeCountFrom`).
describe("a review round on a change built on a waiting batch version", () => {
  it("counts only the change's own lines", async () => {
    const at = await changeInAProject();
    const { repo, git, commit, worktree } = at;
    try {
      const main = git(repo.dir, "rev-parse", "main");
      git(repo.dir, "checkout", "-q", "-b", "infinitary/batch/one", "main");
      const others = Array.from({ length: 40 }, (_, n) => `export const reading${n} = ${n};`);
      const version = commit(
        repo.dir,
        "feat: add the readings",
        "readings.ts",
        `${others.join("\n")}\n`,
      );
      // The batch then moves on to a newer version that the change does not hold.
      const newer = commit(
        repo.dir,
        "feat: add the units",
        "units.ts",
        "export const unit = 'kWh';\n",
      );
      git(repo.dir, "checkout", "-q", "main");
      git(worktree, "reset", "-q", "--hard", version);
      const head = commit(
        worktree,
        "fix: trim the meter words",
        "meter.ts",
        "export const meter = 'short';\n",
      );
      at.recordBatch(main, version, newer);

      const reviewId = await at.review();

      const delivery = at.harness.tasks.get(reviewId)?.delivery;
      expect(delivery?.headSha).toBe(head);
      expect(delivery?.reviewLines).toEqual({ added: 1, deleted: 0 });
    } finally {
      repo.dispose();
    }
  });

  // INF-12199: a rebuild moved the change from one batch version to a newer one after its review
  // passed, and the reviewer was told to line both versions up from the default branch.
  it("lines a passed version up with the rebuilt one from the version each was built on, in its first round and the next", async () => {
    const at = await changeInAProject();
    const { repo, git, commit, worktree, harness, reviewer } = at;
    const own = (text: string) => commit(worktree, "fix: trim the meter words", "meter.ts", text);
    try {
      const main = git(repo.dir, "rev-parse", "main");
      git(repo.dir, "checkout", "-q", "-b", "infinitary/batch/one", "main");
      const version = commit(repo.dir, "feat: add the readings", "readings.ts", "// readings\n");
      const newer = commit(repo.dir, "feat: add the units", "units.ts", "// units\n");
      git(repo.dir, "checkout", "-q", "main");
      git(worktree, "reset", "-q", "--hard", version);
      const passed = own("export const meter = 'short';\n");
      seedDelivery(harness.tasks, at.taskId, { reviewVerdict: "pass", reviewSha: passed });
      git(worktree, "reset", "-q", "--hard", newer);
      const rebuilt = own("export const meter = 'shorter';\n");
      at.recordBatch(main, version, newer);

      const reviewId = await at.review();
      await vi.waitFor(() =>
        expect(reviewer.promptCalls.at(-1)).toContain(
          `git range-diff ${version}..${passed} ${newer}..${rebuilt} lines the two versions up`,
        ),
      );

      await reviewTurn(harness, reviewer, 1, reviewId, "The meter word is still long.", {
        code: "findings",
        findings: [
          {
            id: "F1",
            severity: "error",
            file: "meter.ts",
            line: 1,
            text: "the meter word is still long",
            action: "auto-fix",
          },
        ],
        risk: { level: "low", why: "one word moves." },
      });
      const fixed = own("export const meter = 'm';\n");
      await harness.supervisor.steer.steerCrewmate(reviewId, `re-review at head ${fixed}`);
      await vi.waitFor(() =>
        expect(reviewer.promptCalls.at(-1)).toContain(
          `git range-diff ${version}..${passed} ${newer}..${fixed} lines the two versions up`,
        ),
      );
    } finally {
      repo.dispose();
    }
  });

  // INF-12199, for a change that runs on another computer: that computer reads it, and an answer
  // from one that names no batch version is `reviews.test.ts`'s placed case.
  it("gives the reviewer the paths and the commit another computer read the change from", async () => {
    const HEAD = "0123456789abcdef0123456789abcdef01234567";
    const VERSION = "fedcba9876543210fedcba9876543210fedcba98";
    const repo = gitRepo();
    try {
      const machines = {
        computers: () => [],
        ready: () => true,
        folders: (device: string, id: string) => ({
          work: `/${device}/${id}/work`,
          sessions: `/${device}/${id}/sessions`,
          evidence: `/${device}/${id}/evidence`,
        }),
        checkedOut: async () => null,
        revision: async () => ({
          headSha: HEAD,
          changedFiles: ["src/meter.ts", "src/readings.ts"],
          onBatch: { from: VERSION, changedFiles: ["src/meter.ts"] },
          changeLines: { base: VERSION, added: 1, deleted: 0 },
        }),
      } as unknown as CrewMachines;
      const builder = fakeCrewmate();
      const { supervisor, tasks, repos } = setup(builder, { machines });
      const { repo: view } = await repos.setup({ kind: "adopt", path: repo.dir, name: repo.name });
      repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId } = await supervisor.intake.commission({
        title: "Trim the meter words",
        intent: intentOf("trim the meter words"),
        repoId: view.id,
      });
      await tick();
      tasks.placement.setDevice(taskId, "mini");
      // Whether the reviewer then starts on that computer is the placement tests' to pin.
      await supervisor.intake
        .commission({
          title: "Review",
          intent: intentOf("trim the meter words"),
          shape: { review_of: taskId },
        })
        .catch(() => {});
      const [opened] = tasks.graph
        .children(taskId)
        .filter((child) => child.shape?.kind === "review");
      expect(opened?.prompt).toContain(`(git diff ${VERSION} ${HEAD})`);
      expect(opened?.prompt).toContain('- "src/meter.ts"');
      expect(opened?.prompt).not.toContain("src/readings.ts");
    } finally {
      repo.dispose();
    }
  });
});
