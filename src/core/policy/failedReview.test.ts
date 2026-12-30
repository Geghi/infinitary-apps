import type { GateRecord, ReviewFailure } from "@shared/actionGate";
import { DEFAULT_DECISIONS } from "@shared/decisions";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AdaptedDecisionModel, DecisionModels } from "../decisions/decisionModel";
import type { TaskRecord } from "../storage/taskRecords";
import { ActionGate } from "./actionGateService";
import { gateAction } from "./actionKinds";
import { actionKey } from "./actionOrder";

/**
 * Issue #1510: a review that ended within seconds told the crewmate "the
 * reviewer gave no answer in time", whatever had gone wrong. Each reviewer
 * below answers through the app's own decision models and the one-question
 * session, so the cause is the one those really give; only the model's
 * session is a stand-in. The expected words are typed here, their one owner.
 */

type Reviewer = { reply: string } | "turn-fails" | "never-starts" | "hangs";

const TASK = { id: "t1", title: "Tidy the release script", goal: "Tidy it" } as TaskRecord;
const LIST = gateAction("claude", "Bash", { command: "ls -la ~/Downloads" }, undefined);
const KEY = actionKey(LIST);

function reviewerSession(reviewer: Exclude<Reviewer, "never-starts">) {
  let tell: (event: unknown) => void = () => {};
  return {
    subscribe: (next: typeof tell) => {
      tell = next;
      return () => {};
    },
    prompt: async () => {
      if (reviewer === "hangs") return new Promise<void>(() => {});
      if (reviewer === "turn-fails") tell({ type: "turn_failed", error: "529 overloaded" });
      else tell({ type: "turn_closed", text: reviewer.reply });
      tell({ type: "turn_end" });
    },
    abort: async () => {},
    dispose: () => {},
  };
}

function home(reviewer: Reviewer, setup: { noModel?: true; off?: true; grant?: string } = {}) {
  const records: { record: GateRecord; text: string }[] = [];
  const adapted = new AdaptedDecisionModel({
    homeDir: "/nowhere",
    availableModels: () =>
      setup.noModel ? [] : [{ provider: "xai", id: "grok-cheap", slot: "low" }],
    quotaModels: () => undefined,
    selectAccount: () => "acct",
    managed: () => true,
    flagshipAccountId: () => null,
    runtimeFor: async () => ({}) as never,
    sessions: {
      pi: {
        open: async () => {
          if (reviewer === "never-starts") throw new Error("the client could not start");
          return reviewerSession(reviewer);
        },
      } as never,
    },
  });
  const models = new DecisionModels({
    settings: {
      getDecisions: () => DEFAULT_DECISIONS,
      setDecisions: () => {},
      getDecisionUses: () => ({ "action-review": { on: !setup.off } }),
      setDecisionUses: () => {},
    },
    adapted,
  });
  const gate = new ActionGate({
    task: () => TASK,
    approval: () => ({ mode: "auto" }),
    grant: () => setup.grant,
    spendGrant: () => true,
    transcript: () => [],
    trusted: async () => [],
    models,
    record: (_task, record, text) => records.push({ record, text }),
  });
  return { gate, records };
}

/** Decide the call with every clock run out, so a hung reviewer reaches its own bound. */
async function decided(gate: ActionGate, signal?: AbortSignal) {
  const verdict = gate.decide(TASK.id, "local", LIST, signal);
  await vi.advanceTimersByTimeAsync(30_000);
  return verdict;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const FAILURES: [
  what: string,
  cause: ReviewFailure,
  why: string,
  reviewer: Reviewer,
  setup?: { noModel?: true; off?: true },
][] = [
  [
    "answers unsure",
    "unsure",
    "the reviewer was unsure whether it is allowed",
    { reply: "unsure" },
  ],
  [
    "names no option",
    "unreadable",
    "the reviewer's answer could not be read",
    { reply: "I can't say from this." },
  ],
  ["says nothing", "unreadable", "the reviewer's answer could not be read", { reply: "" }],
  ["fails its turn", "provider", "the reviewer's model provider failed", "turn-fails"],
  ["cannot start", "error", "the reviewer could not run", "never-starts"],
  [
    "has no model",
    "no-model",
    "no model was available to review it",
    { reply: "allow" },
    { noModel: true },
  ],
  [
    "is switched off",
    "use-off",
    "Review crew actions is switched off, or waits for an approval, in Settings",
    { reply: "allow" },
    { off: true },
  ],
  ["never answers", "timeout", "the reviewer gave no answer in time", "hangs"],
];

for (const [what, cause, why, reviewer, setup] of FAILURES)
  it(`stops a call whose reviewer ${what} and says so to the crewmate, on the timeline and in its record`, async () => {
    const { gate, records } = home(reviewer, setup);
    const verdict = await decided(gate);
    expect(verdict).toMatchObject({ run: false, step: "reviewer", review: "failed" });
    expect(verdict.text).toContain(
      `Crew actions is Automatic review, and ${why}, and a call the reviewer did not allow does not run. `,
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.record).toMatchObject({ run: false, review: "failed", cause });
    expect(records[0]?.text).toBe(`Action gate: Stopped Bash (${KEY}): ${why}.`);
  });

it("names a review the crewmate's own stop ended as called off, never as late", async () => {
  const { gate, records } = home("hangs");
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1_000);
  expect(await decided(gate, stop.signal)).toMatchObject({ run: false, review: "failed" });
  expect(records[0]?.record.cause).toBe("cancelled");
  expect(records[0]?.text).toBe(
    `Action gate: Stopped Bash (${KEY}): the review was called off before it ended.`,
  );
});

it("keeps why the review failed on a call the captain's yes then ran", async () => {
  const { gate, records } = home({ reply: "unsure" }, { grant: "card-list" });
  expect(await decided(gate)).toMatchObject({ run: true, step: "consent" });
  expect(records[0]?.record).toMatchObject({ run: true, review: "failed", cause: "unsure" });
});

it("names the cause on the line for an outside write it reviewed", async () => {
  const { gate, records } = home({ reply: "unsure" });
  const call = { tool: "infinitary-integrations-axi call", input: '{"name":"Linear"}' };
  const verdict = gate.reviewWrite(TASK.id, "local", call);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await verdict).toBe("failed");
  expect(records[0]?.record.cause).toBe("unsure");
  expect(records[0]?.text).toContain(
    ": the reviewer was unsure whether it is allowed; it does not go without a click.",
  );
});
