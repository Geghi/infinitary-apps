/**
 * What a task is told of the earlier one it replaces, starts again or names as
 * its basis. Intent: the report that a fresh replacement built on rejected work
 * and read its card's untouched defaults as the captain's submitted answers.
 */
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CardAction, CardAnswer } from "@shared/cards";
import { expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
fakeCrewTimersEachTest();

vi.setConfig({ testTimeout: 15_000 });

const REJECT =
  "No, this is not what I asked for. Throw this away and start a fresh task: a plain table, no tiles.";
const SUBMITTED = "latest submitted settings/answers";
const CONTEXT = "context, not permission; questions they left alone are not listed";
const BUILD_ON = "Build on it rather than re-deriving it";
const REPORT = "The readings page is drawn as twelve tiles.";

const radio = (name: string, value: string, label: string, more = "") =>
  `<input type="radio" name="${name}" id="${name}-${value}" value="${value}"${more}><label for="${name}-${value}">${label}</label>`;
const BODY = `<p>The readings page is drawn as tiles. Choose how it goes on.</p>
<fieldset data-inf-options-only><legend>How big the tiles are</legend>
${radio("tile-size", "large", "Large", " required data-inf-recommended")}${radio("tile-size", "small", "Small", " required")}</fieldset>
<fieldset data-inf-options-only><legend>Which colors</legend>
${radio("palette", "warm", "Warm", " data-inf-recommended")}${radio("palette", "cool", "Cool")}</fieldset>
<fieldset data-inf-options-only><legend>Tell the meter company</legend>
${radio("tell-company", "send", "Send them the readings when it is done", " data-inf-recommended")}${radio("tell-company", "no", "Tell nobody")}</fieldset>`;

const skipped = (name: string, value: string, label: string): CardAnswer => ({
  name,
  values: [value],
  labels: [label],
  changed: false,
  skipped: true,
});
const picked = (name: string, value: string, label: string): CardAnswer => ({
  name,
  values: [value],
  labels: [label],
  changed: true,
});
const DEFAULTS = [
  skipped("palette", "warm", "Warm"),
  skipped("tell-company", "send", "Send them the readings when it is done"),
];
const UNTOUCHED: CardAnswer[] = [{ name: "tile-size", values: [], changed: false }, ...DEFAULTS];
const ONE_CHANGED = [picked("tile-size", "small", "Small"), ...DEFAULTS];
const APPROVED = [
  picked("tile-size", "large", "Large"),
  picked("palette", "cool", "Cool"),
  skipped("tell-company", "send", "Send them the readings when it is done"),
];

const ACTIONS: CardAction[] = [
  { id: "build", label: "Go on with this", default: true },
  { id: "not-now", label: "Not now", declines: true },
];

/** A finished change with a committed page, whose crewmate's card waits on the captain. */
async function shownWork() {
  const crewmate = fakeCrewmate();
  const next = fakeCrewmate();
  const h = setup(crewmate, { realWorkspace: true, crewmates: [next] });
  const { dir } = gitRepo();
  const { repo } = await h.repos.setup({ kind: "adopt", path: dir, name: "meterlab" });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Show the readings page",
    intent: intentOf("show me the readings on one page"),
    repoId: repo.id,
  });
  const old = await vi.waitFor(() => {
    const now = h.tasks.get(taskId);
    if (!now?.worktreeDir || !existsSync(now.worktreeDir)) throw new Error("no working copy yet");
    return now;
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  writeFileSync(join(old.worktreeDir, "tiles.ts"), "export const tiles = 12;\n");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", old.worktreeDir, "-c", "user.name=T", "-c", "user.email=t@localhost", ...args],
      { stdio: "ignore" },
    );
  git("add", ".");
  git("commit", "-m", "feat: draw the readings as tiles");
  await h.specs[0]?.onCard?.({
    id: "readings-page",
    title: "The readings page is ready to look at",
    body: BODY,
    actions: ACTIONS,
  });
  await endTurn(crewmate, taskId, REPORT);
  const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
  if (!card) throw new Error("the crewmate's card is not up");
  /** The crewmate's turn on what the captain sent, so its task can close. */
  const answered = async () => {
    await vi.waitFor(() => expect(crewmate.promptCalls.length).toBeGreaterThan(1));
    await endTurn(crewmate, taskId, "I hand this to the first mate.");
  };
  const reply = async (answers: CardAnswer[]) => {
    h.supervisor.cardActions.replyToCard(card.id, REJECT, undefined, undefined, answers);
    await answered();
  };
  const press = async (action: string, answers: CardAnswer[]) => {
    h.supervisor.cardActions.act(card.id, action, "chrome", { answers });
    await answered();
  };
  const discard = () => h.supervisor.settling.settle.settleTask(taskId, "discard", true);
  const brief = () =>
    vi.waitFor(() => {
      const served = next.promptCalls[0];
      if (!served) throw new Error("no brief yet");
      return served;
    });
  const fresh = () =>
    h.supervisor.intake.plan({
      title: "Show the readings as a plain table",
      intent: intentOf("Throw this away and start a fresh task: a plain table, no tiles."),
      repoId: repo.id,
    });
  /** The brief of a fresh task that replaces the old one, discarded first. */
  const replaced = async () => {
    const task = fresh();
    await discard();
    h.supervisor.intake.linkTasks(taskId, task.id, "replaced-by");
    await h.supervisor.starts.startQueuedNow(task.key);
    return brief();
  };
  return { ...h, taskId, key: old.key, repo, reply, press, discard, brief, fresh, replaced };
}

/** Every line of the brief that answers one of the card's questions. */
const answerLines = (brief: string) =>
  brief.split("\n").filter((line) => /^- (tile-size|palette|tell-company): /.test(line));

it("gives a replacement of rejected work its ending, and no default nobody picked", async () => {
  const w = await shownWork();
  await w.reply(UNTOUCHED);
  const brief = await w.replaced();
  expect(brief).toContain(`This task replaces ${w.key} "Show the readings page"`);
  expect(brief).toContain("It ended discarded.");
  expect(brief).not.toContain(BUILD_ON);
  expect(brief).not.toContain("Recover its saved work yourself");
  expect(answerLines(brief)).toEqual([]);
  expect(brief).not.toContain(SUBMITTED);
  // The rejection, the report and the saved commit still reach it.
  expect(brief).toContain(`captain: ${REJECT}`);
  expect(brief).toContain(REPORT);
  expect(brief).toMatch(/its work is saved in the repository at refs\/infinitary\/kept\//);
});

it("lists only the option a rejecting reply changed, as context", async () => {
  const w = await shownWork();
  await w.reply(ONE_CHANGED);
  const brief = await w.replaced();
  // Once with the reply it came on, once as the card's newest settings.
  const changed = '- tile-size: "Small" (small), changed';
  expect(answerLines(brief)).toEqual([changed, changed]);
  expect(brief).toContain(CONTEXT);
  expect(brief).not.toContain(SUBMITTED);
});

it("reads a declining choice as turning the work down, never as submitting its form", async () => {
  const w = await shownWork();
  await w.press("not-now", ONE_CHANGED);
  const brief = await w.replaced();
  expect(brief).toContain('The captain closed it by choosing "Not now".');
  expect(brief).toContain("The captain's choice on its card turned it down.");
  expect(answerLines(brief)).toEqual(['- tile-size: "Small" (small), changed']);
  expect(brief).toContain(CONTEXT);
  expect(brief).not.toContain(SUBMITTED);
  expect(brief).not.toContain(BUILD_ON);
});

it("hands an approved card's answers over whole, even once its work was discarded", async () => {
  const w = await shownWork();
  await w.press("build", APPROVED);
  const brief = await w.replaced();
  expect(brief).toContain(SUBMITTED);
  expect(answerLines(brief)).toEqual([
    '- tile-size: "Large" (large), changed',
    '- palette: "Cool" (cool), changed',
    '- tell-company: skipped, default "Send them the readings when it is done" (send), as proposed',
  ]);
  expect(brief).toContain("It ended discarded.");
  expect(brief).not.toContain(BUILD_ON);
});

it("continues the saved work on Start again, without the untouched defaults", async () => {
  const w = await shownWork();
  await w.reply(UNTOUCHED);
  await w.discard();
  await vi.waitFor(() => expect(w.tasks.get(w.taskId)?.workspaceState).not.toBe("present"));
  const again = w.supervisor.starts.startAgain(w.key, "captain");
  if (!again.ok) throw new Error(again.text);
  const brief = await w.brief();
  expect(brief).toContain(`This task starts dropped work ${w.key}`);
  expect(brief).toContain("It ended discarded.");
  expect(brief).toContain("its commits are already on your branch");
  expect(brief).toContain("Starting it again continues that work");
  expect(brief).toContain("change what the captain's words above turned down");
  expect(answerLines(brief)).toEqual([]);
  expect(brief).not.toContain(SUBMITTED);
});

it.each([
  { how: "answered in words while still open", discarded: false },
  { how: "discarded", discarded: true },
])("holds the same rule for a basis $how", async ({ discarded }) => {
  const w = await shownWork();
  await w.reply(UNTOUCHED);
  if (discarded) await w.discard();
  await w.supervisor.intake.commission({
    title: "Show the readings as a plain table",
    intent: intentOf("Throw this away and start a fresh task: a plain table, no tiles."),
    repoId: w.repo.id,
    shape: { basis: w.key },
  });
  const brief = await w.brief();
  expect(answerLines(brief)).toEqual([]);
  expect(brief).not.toContain(SUBMITTED);
  expect(brief).not.toContain(BUILD_ON);
  expect(brief).toContain(`captain: ${REJECT}`);
  if (discarded) {
    expect(brief).toContain(
      `names ${w.key} "Show the readings page" as its basis. It ended discarded.`,
    );
    expect(brief).not.toContain("whose answer is the spec for it");
    expect(brief).not.toContain("Building on an answer:");
  } else {
    // Whether words accept or reject is the reader's to judge, so the brief sends it to them.
    expect(brief).toContain("leave what they turn down");
  }
});
