import type { BatchChange } from "@shared/batches";
import { describe, expect, it } from "vitest";
import { failed, passed, REPO, setup } from "../../../tests/helpers/batchesHarness";
import type { ForgeCheck, ForgeCheckState } from "../forge";
import { WORKFLOWS_WAIT_MS } from "../forge/awaitedWorkflows";

// Intent: INF-23041, "the project setting needs to handle cases where a user already started
// doing batches under the old naming": an open, held or rebuilding batch keeps its name to its
// end, its checks, comments and leftovers are still read and cleaned up, and the next batch takes
// the new naming; and "a workflow of the last batch that does not start on the first newly named
// batch on GitHub holds that batch".
//
// The project and its host are `batchesHarness.ts`.

const HEADS = [
  "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  "0f9e8d7c6b5a49382716f5e4d3c2b1a009182736",
  "7e6d5c4b3a2918070f6e5d4c3b2a190817263544",
  "3c2b1a0918f7e6d5c4b3a2918070f6e5d4c3b2a1",
];
const TITLES = [
  "fix(parser): read dates with a time zone",
  "feat(export): add a CSV export",
  "fix(chart): keep the legend inside the chart",
  "fix(chart): label the time axis in local time",
  "fix(export): read dates through the parser's new form",
];
const CHANGES = HEADS.map(
  (head, index): BatchChange => ({
    taskId: `t-${index}`,
    branch: `fm/task-${index}`,
    head,
    title: TITLES[index] as string,
    body: "- One thing a person sees.",
    at: 1_000 * (index + 1),
  }),
);
const [FIRST, SECOND, THIRD, FOURTH, NEXT] = CHANGES as [
  BatchChange,
  BatchChange,
  BatchChange,
  BatchChange,
  BatchChange,
];

type Home = ReturnType<typeof setup>;

/** The open batch and the number of its pull request, which these cases follow to its end. */
function requested(home: Home) {
  const open = home.open();
  if (open.number === undefined) throw new Error("The batch has no pull request.");
  return { ...open, number: open.number };
}

const COMMIT = "9d1c7e2a4b6f8091a3c5e7d9f1b3a5c7e9d1f3b5";

/** A person presses the switch, and the app reads the project's files, which use no old name. */
function turn(home: Home, on: boolean): void {
  home.repos.configure(REPO, { neutralNames: on });
  home.repos.recordNamesRead(REPO, { commit: COMMIT, kept: [] });
}

const NAMED = {
  app: /^infinitary-batch\/[0-9a-f]{8}$/,
  neutral: /^merge-batch\/[0-9a-f]{8}$/,
};

/** Everything that may happen to an open batch before it merges. */
const STEPS = {
  switch: async (home: Home) => {
    turn(home, home.repos.get(REPO)?.neutralNames?.on !== true);
    await home.pass();
  },
  /** Its checks fail, it holds, one change is sent back and the rest is combined and pushed again. */
  "send back": async (home: Home) => {
    home.host.report([failed("build")]);
    await home.pass();
    const { head, members, hold } = home.open();
    expect(hold).toBeDefined();
    const taskId = members.at(-1)?.taskId as string;
    const refused = await home.batches.answer(REPO, {
      action: "send-back",
      head,
      changes: [{ taskId, reason: "its date test fails" }],
    });
    expect(refused).toBeUndefined();
    await home.pass();
    expect(home.open().head).not.toBe(head);
  },
  /** Its checks fail and it stays held into the next step. */
  hold: async (home: Home) => {
    home.host.report([failed("build")]);
    await home.pass();
  },
  restart: (home: Home) => home.restart(),
};
type Step = keyof typeof STEPS;

const EVERY_ORDER = (Object.keys(STEPS) as Step[]).flatMap((first, _i, all) =>
  all.flatMap((second) => all.map((third): Step[] => [first, second, third])),
);

describe("an open batch across switches of Keep Infinitary's name out", () => {
  // Bounded check: both namings a batch may open under, and every order of three of the four
  // steps above, on the real Batches over its stand-in host.
  for (const opened of ["app", "neutral"] as const)
    it(`keeps the name it opened under, ${opened}, to its end in every order of three steps, and the next batch takes the present one`, async () => {
      for (const steps of EVERY_ORDER) {
        const order = steps.join(", ");
        const home = setup();
        turn(home, opened === "neutral");
        for (const change of [FIRST, SECOND, THIRD, FOURTH]) home.approve(change);
        await home.pass();
        const { branch, number } = requested(home);
        expect(branch, order).toMatch(NAMED[opened]);

        for (const step of steps) {
          await STEPS[step](home);
          expect(home.open(), order).toMatchObject({ branch, number });
        }

        home.host.report([passed("build")]);
        home.host.ready("clean");
        await home.pass();
        await home.pass();
        expect(home.host.pulls.get(number)?.merged, order).toBe(true);
        expect(new Set(home.heard.pushes.map((push) => push.branch)), order).toEqual(
          new Set([branch]),
        );
        // Each version combined again names its outside pull requests as the first one did.
        expect(new Set(home.heard.combinedLines), order).toEqual(
          new Set([opened === "neutral" ? "neutral" : undefined]),
        );
        // Its branch is cleaned up under the name it had.
        expect(home.host.branches.has(branch), order).toBe(false);

        const switched = steps.filter((step) => step === "switch").length % 2 === 1;
        home.approve(NEXT);
        await home.pass();
        expect(home.open().branch, order).toMatch(
          NAMED[switched === (opened === "app") ? "neutral" : "app"],
        );
      }
    }, 60_000);

  it("keeps the line its outside pull requests are merged under, and the next batch takes the other", async () => {
    const home = setup();
    home.approve(FIRST);
    await home.pass();
    expect(home.open().outsideLine).toBeUndefined();
    turn(home, true);
    home.host.report([passed("build")]);
    home.host.ready("clean");
    await home.pass();
    home.approve(SECOND);
    await home.pass();
    expect(home.open().outsideLine).toBe("neutral");
    turn(home, false);
    await home.pass();
    expect(home.open().outsideLine).toBe("neutral");
  });

  it("rewrites the comments an open batch posted under the old mark, and leaves none behind", async () => {
    const home = setup();
    for (const change of [FIRST, SECOND, THIRD, FOURTH]) {
      home.storyLengths.set(change.taskId, 40_000);
      home.approve(change);
    }
    await home.pass();
    const { number } = requested(home);
    const posted = home.host.comments.get(number) ?? [];
    expect(posted.length).toBeGreaterThan(1);
    for (const comment of posted)
      expect(comment.body).toMatch(/^<!-- infinitary-batch-stories -->/);

    turn(home, true);
    await home.batches.withdraw(REPO, FIRST.taskId);
    await home.pass();
    const kept = home.host.comments.get(number) ?? [];
    expect(kept.length).toBeGreaterThan(0);
    // The host's own ids: the comments are the same ones, rewritten in place.
    expect(posted.map(({ id }) => id)).toEqual(expect.arrayContaining(kept.map(({ id }) => id)));
    for (const comment of kept) {
      expect(comment.body).toMatch(/^<!-- batch-stories -->/);
      expect(comment.body).not.toMatch(/infinitary/i);
    }

    await home.batches.withdraw(REPO, SECOND.taskId);
    await home.batches.withdraw(REPO, THIRD.taskId);
    await home.pass();
    expect(home.host.comments.get(number) ?? []).toEqual([]);
  });
});

describe("the names a new batch takes", () => {
  it("keeps the app's own batch name where the project's files use it", async () => {
    const home = setup();
    home.repos.configure(REPO, { neutralNames: true });
    home.repos.recordNamesRead(REPO, { commit: COMMIT, kept: ["batchBranch"] });
    home.approve(FIRST);
    await home.pass();
    expect(home.open().branch).toMatch(NAMED.app);
    // Each name on its own: the files use no other.
    expect(home.open().outsideLine).toBe("neutral");
  });

  it("saves a neutral name before its push, so a push that never came back can be cleaned up", async () => {
    const home = setup();
    turn(home, true);
    home.stopPushes(true);
    home.approve(FIRST);
    await home.pass().catch(() => {});
    const [push] = home.heard.pushTries;
    expect(push?.branch).toMatch(NAMED.neutral);
    expect(home.record().ownBranches).toEqual([expect.objectContaining({ branch: push?.branch })]);
  });
});

const BATCH = { id: 101, name: "CI", event: "pull_request" };
const REVIEW = { id: 202, name: "Careful review", event: "pull_request_target" };
const job = (state: ForgeCheckState, workflow: typeof BATCH): ForgeCheck => ({
  name: `${workflow.name} passed`,
  state,
  run: workflow.id * 1000,
  workflow: workflow.id,
  workflowName: workflow.name,
  event: workflow.event,
});
const REVIEW_ONLY = [job("success", REVIEW)];
const BOTH = [job("success", BATCH), ...REVIEW_ONLY];

/** The first batch merged with both workflows run, the setting then at `on`, and the second open. */
async function secondBatch(on: boolean, changes: readonly BatchChange[] = [SECOND]): Promise<Home> {
  const home = setup();
  home.approve(FIRST);
  await home.pass();
  home.host.report(BOTH);
  home.host.ready("clean");
  await home.pass();
  expect(home.host.merges).toHaveLength(1);
  turn(home, on);
  for (const change of changes) home.approve(change);
  await home.pass();
  home.host.ready("clean");
  return home;
}

describe("a workflow that does not start on the first batch named the other way", () => {
  it("holds that batch after the wait, naming the workflow and both branch names", async () => {
    const home = await secondBatch(true);
    home.host.report(REVIEW_ONLY);
    await home.pass();
    expect(home.open().hold).toBeUndefined();
    expect(home.host.merges).toHaveLength(1);

    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    const { hold, branch } = home.open();
    expect(home.host.merges).toHaveLength(1);
    expect(hold).toMatchObject({
      reason: "checks",
      checks: ["CI (not started)"],
      notStarted: { workflows: ["CI"], branch, before: "infinitary-batch/" },
    });
    // The merged first settled its own; the held second's crewmate reads the cause with the failure.
    expect(home.heard.settled).toEqual([[FIRST.taskId], [SECOND.taskId]]);
    expect(home.place(SECOND)).toMatchObject({
      state: "failed",
      notStarted: { workflows: ["CI"], branch, before: "infinitary-batch/" },
    });
  });

  it("wakes the first mate with the same cause when the batch carries several changes", async () => {
    const home = await secondBatch(true, [SECOND, THIRD]);
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(home.heard.held).toHaveLength(1);
    expect(home.heard.held[0]?.batch.hold?.notStarted).toMatchObject({
      workflows: ["CI"],
      before: "infinitary-batch/",
    });
  });

  it("ends the hold once the workflow runs and passes, and the batch merges", async () => {
    const home = await secondBatch(true);
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(home.open().hold).toBeDefined();
    home.host.report(BOTH);
    await home.pass();
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
  });

  it("merges once the hold is answered as passed, and the next batch no longer waits for it", async () => {
    const home = await secondBatch(true);
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(await home.batches.declarePassed(REPO, home.open().head)).toBeUndefined();
    await home.pass();
    await home.pass();
    expect(home.host.merges).toHaveLength(2);

    home.approve(THIRD);
    await home.pass();
    home.host.ready("clean");
    home.host.report(REVIEW_ONLY);
    await home.pass();
    expect(home.host.merges).toHaveLength(3);
  });

  it("merges without it where the naming did not change, as before", async () => {
    const home = await secondBatch(false);
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
  });

  it("holds the same way when the setting is turned off again", async () => {
    const home = await secondBatch(true);
    home.host.report(BOTH);
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
    turn(home, false);
    home.approve(THIRD);
    await home.pass();
    home.host.ready("clean");
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    const { hold, branch } = home.open();
    expect(branch).toMatch(NAMED.app);
    expect(hold?.notStarted).toEqual({ workflows: ["CI"], branch, before: "merge-batch/" });
  });
});
