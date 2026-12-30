/**
 * A question about a live check stays the captain's to answer with a click
 * (outside request #3225). A card revised without its unanswered request kept
 * its buttons while the app refused each of them, and the check was then
 * approved from a standing direction about spelling. Each case drives the
 * crewmate's card and report tools and the captain's click.
 */
import type { ValidationScenario } from "@shared/liveValidation";
import { expect, it, vi } from "vitest";
import {
  askedOn,
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

const HEAD = "a".repeat(40);
const CHECK: ValidationScenario = {
  id: "own-account",
  source: "Fix the sign-in check.",
  importance: "required",
  action: "Run the sign-in check against your own GitHub account.",
  expected: "The check signs in and reads the account's name.",
  adverse: "A stand-in account would not show the real sign-in.",
  environment: "The app, signed in with your own GitHub account",
  signal: "The check's transcript names the account.",
  boundary: "Your real GitHub account",
  resources: "Your own GitHub account, signed in through the app",
  cost: "One sign-in check; it changes nothing on the account",
};
/** A second check the same card may list. */
const OTHER: ValidationScenario = {
  ...CHECK,
  id: "own-meter",
  action: "Read your own power meter through the app.",
  resources: "Your own meter account",
  cost: "One read of the meter",
};
const APPROVE = { id: "approve", label: "Approve the check", default: true };
const HOLD = { id: "hold", label: "Not now" };

/** A crewmate's card asking about the check, up and unanswered, and a direction about spelling heard before it. */
async function asked() {
  const crewmate = fakeCrewmate();
  let knowledge: KnowledgeService | undefined;
  const h = setup(crewmate, {
    knowledge: (registry) => {
      knowledge = new KnowledgeService({
        projects: { get: (id) => registry.get(id), list: () => registry.list() },
      });
      return knowledge;
    },
  });
  seedProject(h.db, {
    id: "sign-in",
    name: "sign-in",
    path: scratchDir("infinitary-sign-in-"),
    origin: "https://github.com/octo/sign-in.git",
    delivery: "direct-pr",
  });
  const direct = (id: string, text: string, saidAt?: number) =>
    knowledge?.directions.change(
      {
        op: "add",
        id,
        scope: "everywhere",
        text,
        reason: "The captain asked for it.",
        heard: { from: "turn" },
      },
      saidAt,
    );
  direct("d-spell1", "Write every release note in British spelling.");
  vi.advanceTimersByTime(1_000);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Fix the sign-in check",
    intent: intentOf("fix the sign-in check"),
    repoId: "sign-in",
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
  const spec = h.specs[0];
  if (!spec?.onReport || !spec.onCard) throw new Error("the crewmate's tools are not bound");
  const { onReport, onCard } = spec;
  await onReport("Planned.", undefined, {
    validation: {
      kind: "plan",
      previousRevision: 0,
      reason: "Real account.",
      scenarios: [CHECK, OTHER],
    },
  });
  const request = (id: string, allowance?: string, scenario = CHECK.id) =>
    onReport("The check's approval.", undefined, {
      validation: {
        kind: "request",
        request: {
          kind: "check",
          id,
          head: HEAD,
          scenario,
          ...(allowance ? { allowance } : {}),
        },
      },
    });
  await request("ask-1");
  const show = async (over: Partial<Parameters<typeof onCard>[0]> = {}) =>
    onCard({
      id: "signin-check",
      title: "Approve the sign-in check on your account?",
      body: "<p>The check signs in with your own account and changes nothing on it.</p>",
      actions: [APPROVE, HOLD],
      validationDecision: { request: "ask-1", action: APPROVE.id },
      ...over,
    });
  await show();
  await endTurn(crewmate, taskId, "The check waits on your approval.");
  const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
  if (!card) throw new Error("the check's card did not go up");
  const states = () =>
    h.tasks
      .get(taskId)
      ?.delivery?.liveValidation?.permissions.map(({ request: { id }, state, yes }) => ({
        id,
        state,
        yes,
      }));
  const click = (action = APPROVE.id) => {
    const shown = h.supervisor.cards.shown(card.id);
    h.supervisor.cardActions.act(card.id, action, "chrome", undefined, {
      id: crypto.randomUUID(),
      offerId: shown?.offerId,
      lifecycleId: shown?.lifecycleId,
    });
  };
  const replied = async (words: string) => {
    h.supervisor.cardActions.replyToCard(card.id, words);
    await vi.waitFor(() =>
      expect(crewmate.promptCalls.length + crewmate.steer.mock.calls.length).toBeGreaterThan(1),
    );
    return askedOn(h.supervisor, card.id);
  };
  return { ...h, crewmate, taskId, card, direct, request, show, states, click, replied };
}

it("refuses a revision that drops the unanswered request, and the card still takes the captain's click", async () => {
  const h = await asked();
  const answersMessage = await h.replied("What does the check read?");
  const revised = {
    title: "Approve the sign-in check, which reads only your account name?",
    reply: "It reads only the account name.",
    answersMessage,
  };
  await expect(h.show({ ...revised, validationDecision: undefined })).rejects.toThrow(
    /still asks the captain about check request ask-1, unanswered/,
  );
  expect(h.supervisor.cards.get(h.card.id)?.title).toBe(h.card.title);
  await h.show(revised);
  await endTurn(h.crewmate, h.taskId, "Revised.");
  expect(h.supervisor.cards.shown(h.card.id)?.title).toBe(revised.title);
  h.click();
  expect(h.states()).toEqual([{ id: "ask-1", state: "approved", yes: h.card.id }]);
});

it("lets a revision with no buttons withdraw the question", async () => {
  const h = await asked();
  const answersMessage = await h.replied("Leave the check out.");
  await h.show({
    title: "The check is no longer needed",
    reply: "I left it out.",
    answersMessage,
    actions: [],
    validationDecision: undefined,
  });
  await endTurn(h.crewmate, h.taskId, "Withdrawn.");
  expect(h.supervisor.cards.shown(h.card.id)).toMatchObject({
    title: "The check is no longer needed",
    actions: [],
  });
});

it("approves a waiting check only from a direction heard after its question went up", async () => {
  const h = await asked();
  await expect(h.request("ask-2", "d:d-spell1")).rejects.toThrow(
    `already asked as request ask-1 on card ${h.card.id}, which still waits for the captain's click, and d:d-spell1 rests on words heard before that question went up`,
  );
  expect(h.states()).toEqual([{ id: "ask-1", state: "requested", yes: undefined }]);
  vi.advanceTimersByTime(1_000);
  h.direct("d-checks", "Run live checks on my own GitHub account without asking.");
  vi.advanceTimersByTime(1_000);
  // Asking again on the same card is still the question the captain was first shown.
  await h.show({ title: "Approve the sign-in check, which reads your account name?" });
  await h.request("ask-2", "d:d-checks");
  expect(h.states()).toContainEqual({ id: "ask-2", state: "approved", yes: "d:d-checks" });
});

it("counts a check its card's list no longer names as waiting no more", async () => {
  const h = await asked();
  await h.request("ask-meter", undefined, OTHER.id);
  const answersMessage = await h.replied("Ask about both at once.");
  await h.show({
    reply: "Both are listed now.",
    answersMessage,
    validationDecision: { request: "ask-1", action: APPROVE.id, checks: ["ask-meter"] },
  });
  await endTurn(h.crewmate, h.taskId, "Both checks wait on you.");
  await expect(h.request("early", "d:d-spell1", OTHER.id)).rejects.toThrow(
    /already asked as request ask-meter/,
  );
  await h.show({
    title: "Approve the sign-in check alone?",
    validationDecision: { request: "ask-1", action: APPROVE.id },
  });
  await endTurn(h.crewmate, h.taskId, "The meter check left the list.");
  await h.request("from-direction", "d:d-spell1", OTHER.id);
  expect(h.states()).toContainEqual({
    id: "from-direction",
    state: "approved",
    yes: "d:d-spell1",
  });
});

it("goes by when the captain said a direction, not when it was saved, also behind an override", async () => {
  const saidAt = Date.now();
  const h = await asked();
  vi.advanceTimersByTime(1_000);
  h.direct("d-late1", "Run live checks on my own GitHub account.", saidAt);
  await expect(h.request("ask-2", "d:d-late1")).rejects.toThrow(
    "d:d-late1 rests on words heard before that question went up",
  );
  const cited = h.supervisor.overrides.citedDirection(h.taskId, "d:d-late1");
  if (!cited.ok) throw new Error(cited.text);
  const override = { ...cited, holds: ["proof" as const], until: "task" as const };
  expect(h.supervisor.overrides.declareOverride(h.taskId, override)).toMatchObject({ ok: true });
  await expect(h.request("ask-3", "standing")).rejects.toThrow(
    "standing rests on words heard before that question went up",
  );
});

it("refuses anyone else's revision of a card whose question waits, and the click still answers it", async () => {
  const h = await asked();
  const revised = h.supervisor.contributeAsFirstmate({
    id: h.card.id,
    expectedRevision: h.supervisor.cards.get(h.card.id)?.offerId,
    title: "Approve the sign-in check, in fewer words?",
    body: h.card.body,
    actions: [APPROVE, HOLD],
  });
  expect(revised).toMatchObject({
    effect: "refused",
    refusal: expect.stringContaining("check request ask-1, unanswered"),
  });
  h.click();
  expect(h.states()).toEqual([{ id: "ask-1", state: "approved", yes: h.card.id }]);
});

it("keeps the captain's no over a direction they said before it and that was saved after", async () => {
  const saidAt = Date.now();
  const h = await asked();
  h.click(HOLD.id);
  vi.advanceTimersByTime(1_000);
  h.direct("d-late2", "Run live checks on my own GitHub account.", saidAt);
  await expect(h.request("ask-2", "d:d-late2")).rejects.toThrow(/declined/);
  expect(h.states()).toEqual([{ id: "ask-1", state: "declined", yes: undefined }]);
});
