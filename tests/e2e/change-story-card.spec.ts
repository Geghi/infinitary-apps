import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { scratchDir } from "../helpers/scratchDirs";
import { baseEnv } from "../helpers/standInGh";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import { reportLine } from "./rails";
import {
  CAREFUL_MARKER,
  CAREFUL_TITLE,
  changeStoryCard,
  NO_RULE_REASON,
  OLD_WORDS_MARKER,
  OLD_WORDS_TITLE,
  SECTION_MARKER,
  SECTION_TITLE,
  SLIP_MARKER,
  SLIP_TITLE,
  STORY,
  STORY_MARKER,
  STORY_OPEN,
  STORY_TITLE,
} from "./scenarios/changeStoryCard";
import { mergeShellTurn } from "./scenarios/mergeShell";
import { showCard, shownCard, stageAtRest } from "./stack";

/**
 * INF-21966's approved plan: every change, Careful included, ends with one change story in one
 * form, sent with the one command the crewmate's instructions write out. The first call shows the
 * merge card with every part a card shows, and the story is the one report, whose open list the
 * first mate files. A command in the retired words still ends its change (docs/forge.md, "The
 * change story").
 *
 * Its data is a disposable local project and the scripted crewmate in scenarios/changeStoryCard.ts.
 */

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

async function start(runbooks: Record<string, boolean> = {}): Promise<LaunchedApp> {
  const userDataDir = scratchDir("infinitary-change-story-");
  const dir = join(userDataDir, "meterlab");
  const git = (...args: string[]) =>
    execFileSync("git", args, { env: baseEnv(userDataDir), stdio: "pipe" });
  git("init", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  git("-C", dir, "commit", "--allow-empty", "-m", "chore: seed the meter");
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: dir,
    name: "meterlab",
    setupKind: "init",
    origin: null,
    runsOn: null,
    delivery: "local-only",
    autonomy: false,
    rigor: "quick",
    addedAt: 1,
  });
  new SettingsStore(db).setRunbookStates(runbooks);
  db.close();
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [changeStoryCard],
    userDataDir,
  });
  await resizeWindow(launched.app, launched.page, { width: 1280, height: 1400 });
  return launched;
}

async function commission(page: Page, marker: string): Promise<void> {
  const input = promptInput(page);
  await input.fill(`${SPAWN_PROMPT_MARKER} meterlab ${marker}`);
  await input.press("Enter");
}

/** What each shell command of the crewmate answered, in the order it ran them. */
function answers(app: LaunchedApp, marker: string): string[] {
  const bodies = app.mockProvider?.requestBodies() ?? [];
  const last = bodies.filter((b) => b.includes(marker) && !b.includes(FIRSTMATE_PERSONA)).at(-1);
  if (!last) return [];
  const { results, pending } = mergeShellTurn(last, marker);
  return pending ? [] : results;
}

const taskKey = (page: Page, marker: string) =>
  page.evaluate(
    async (words) =>
      (await window.infinitary.tasks.board()).tasks.find((task) => task.title.includes(words))
        ?.key ?? null,
    marker,
  );

/** What a person decides on: the headings, the risk chart and the choices under the card. */
async function decidedOn(page: Page, title: string) {
  await showCard(page, title);
  await stageAtRest(page);
  const card = shownCard(page, title);
  return {
    headings: await cardBody(page, title).locator("h3").allTextContents(),
    risks: await card
      .locator("[data-risk-dot]")
      .evaluateAll((dots) => dots.map((dot) => dot.getAttribute("data-risk-level"))),
    choices: await card.locator("[data-card-actions] button").allTextContents(),
  };
}

/** Resolves once the crewmate's `call`th shell command after its commit has answered. */
async function answered(app: LaunchedApp, marker: string, call: number): Promise<string> {
  await expect.poll(() => answers(app, marker).length, { timeout: 90_000 }).toBeGreaterThan(call);
  return answers(app, marker)[call] ?? "";
}

/** The card's picture for the task's evidence, once. */
async function keepPicture(page: Page, title: string, name: string): Promise<void> {
  const dir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  if (dir && test.info().repeatEachIndex === 0)
    await regionShot(shownCard(page, title), join(dir, name));
}

test("one call of the served command shows every part of the card and is the one report", async () => {
  test.setTimeout(3 * 60_000);
  const app = await start();
  const { page } = app;
  await commission(page, STORY_MARKER);
  const first = await answered(app, STORY_MARKER, 1);
  expect(first).toContain("Showed the merge card from story revision 1");
  expect(first).toContain("Story revision 1 is your report");
  await expect(shownCard(page, STORY_TITLE)).toBeVisible({ timeout: 30_000 });

  const key = (await taskKey(page, STORY_MARKER)) as string;
  await expect(reportLine(page, key)).toHaveCount(1);
  const wakes = () =>
    (app.mockProvider?.requestBodies() ?? []).filter(
      (body) =>
        body.includes(FIRSTMATE_PERSONA) &&
        providerMessages(body).at(-1)?.text.includes(STORY_OPEN),
    );
  await expect.poll(() => wakes().length, { timeout: 60_000 }).toBeGreaterThan(0);

  const shown = await decidedOn(page, STORY_TITLE);
  await keepPicture(page, STORY_TITLE, "change-story-card.png");
  expect(shown.headings).toEqual(["Why", "What changed", "Before and after", "Checked"]);
  expect(shown.risks).toEqual(["low", "medium", "low", "low", "low", "low", "low"]);
  expect(shown.choices.length).toBeGreaterThan(0);
  const body = cardBody(page, STORY_TITLE).locator("body");
  for (const words of [
    ...STORY.why,
    ...STORY.whatChanged,
    ...STORY.before,
    ...STORY.after,
    STORY.noPicture,
    ...STORY.checked.flatMap(({ check, result }) => [check, result]),
    ...STORY.verification,
    STORY_OPEN,
  ])
    await expect(body).toContainText(words);
});

test("a story missing a risk's reason or naming a field nothing reads is refused by name", async () => {
  test.setTimeout(3 * 60_000);
  const app = await start();
  await commission(app.page, SLIP_MARKER);
  const shown = await answered(app, SLIP_MARKER, 3);
  const [, unreasoned, unread] = answers(app, SLIP_MARKER);
  expect(unreasoned).toContain("risk.deps.why");
  expect(unread).toContain("outcome");
  for (const refusal of [unreasoned, unread]) expect(refusal).not.toContain("story revision");
  // Neither refusal saved anything.
  expect(shown).toContain("Showed the merge card from story revision 1");
  await expect(shownCard(app.page, SLIP_TITLE)).toBeVisible({ timeout: 30_000 });
});

test("the served command carries the section the task needs", async () => {
  test.setTimeout(3 * 60_000);
  const app = await start({ "formal-verification": true });
  await commission(app.page, SECTION_MARKER);
  const shown = await answered(app, SECTION_MARKER, 2);
  expect(answers(app, SECTION_MARKER)[1]).toContain("formal-verification-none");
  expect(answers(app, SECTION_MARKER)[1]).not.toContain("Showed the merge card");
  expect(shown).toContain("Showed the merge card");
  await decidedOn(app.page, SECTION_TITLE);
  await expect(cardBody(app.page, SECTION_TITLE).locator("body")).toContainText(NO_RULE_REASON);
});

test("a Careful change's served command is taken as it is written", async () => {
  test.setTimeout(3 * 60_000);
  const app = await start();
  await commission(app.page, CAREFUL_MARKER);
  const shown = await answered(app, CAREFUL_MARKER, 1);
  expect(shown).toContain("Showed the merge card from story revision 1");
  await expect(shownCard(app.page, CAREFUL_TITLE)).toBeVisible({ timeout: 30_000 });
});

test("a command in the retired words still ends its change", async () => {
  test.setTimeout(3 * 60_000);
  const app = await start();
  await commission(app.page, OLD_WORDS_MARKER);
  const shown = await answered(app, OLD_WORDS_MARKER, 1);
  expect(shown).toContain("Showed the merge card from story revision 1");
  expect(shown).toContain("Story revision 1 is your report");
  await decidedOn(app.page, OLD_WORDS_TITLE);
  await keepPicture(app.page, OLD_WORDS_TITLE, "old-words-card.png");
  await expect(cardBody(app.page, OLD_WORDS_TITLE).locator("body")).toContainText(STORY_OPEN);
});
