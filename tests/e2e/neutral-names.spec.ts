import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { PROJECT_POLICY_WORDS } from "../../src/renderer/src/settings/projectsWords";
import { batchBranchName, batchStoriesMark } from "../../src/shared/projectNames";
import { scratchDir } from "../helpers/scratchDirs";
import { hostRepo, seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { heroShot } from "./pictures";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { projectLine, projectSettings } from "./projects";
import { promptInput } from "./prompt";
import {
  ownBatch,
  ownBatchChanged,
  ownBatchFitted,
  ownBatchPrompt,
  ownBatchTitle,
} from "./scenarios/ownBatch";
import { completionAction, showCard } from "./stack";
import { pressKey } from "./windowKeys";

const PASSED = [{ name: "unit-tests", status: "completed", conclusion: "success" }];
const RUNNING = [{ name: "unit-tests", status: "in_progress", conclusion: null }];
const ORIGIN = "https://github.com/o/meterlab.git";
const ID = "repo-meterlab";

/**
 * INF-23041, the captain's approved plan for a project setting that keeps Infinitary's name out of
 * what the app writes where a project lives, "off until a person turns it on", and their words
 * "the project setting needs to handle cases where a user already started doing batches under the
 * old naming". The promised result: a batch already open keeps its branch to its end across the
 * switch and a restart, the next one and everything the app writes for it hold no "infinitary",
 * and turned off again the one after takes the app's own names.
 *
 * Crewmates' moves are scripted (`scenarios/ownBatch.ts`); real git supplies their commits and the
 * app's own combine and push, and a disposable GitHub serves the project and records what the app
 * asks of it. The completion signals are that host's own records: its pull requests, comments,
 * branches and commits. Requires desktop Electron and local git, and shares nothing with another
 * test.
 */
test("a project keeps Infinitary's name out from its next batch on, and a batch already open keeps its own (INF-23041)", async () => {
  test.setTimeout(5 * 60_000);
  const userDataDir = scratchDir("infinitary-neutral-names-");
  const { repoDir } = seedRepo(userDataDir);
  const github = await startGitHubStub();
  const hosted = hostRepo(github, repoDir, ORIGIN);
  github.setChecks(PASSED);
  github.setOpenedChecks(RUNNING);
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: ID,
    path: repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: ORIGIN,
    runsOn: null,
    delivery: "queue-pr",
    rigor: "quick",
  });
  seedHostedOrigins(db, userDataDir);
  db.close();

  const launch = () =>
    launchApp({
      withMockProvider: true,
      scenarios: [ownBatch],
      userDataDir,
      env: { ...github.env, ...SHORT_TICK },
    });
  let launched: LaunchedApp | undefined = await launch();
  const page = () => {
    if (!launched) throw new Error("The app is open");
    return launched.page;
  };
  const batch = async () =>
    (await page().evaluate(() => window.infinitary.repos.list())).find((repo) => repo.id === ID)
      ?.batch;
  const cardTitles = async () =>
    (await page().evaluate(() => window.infinitary.cards.list())).map((card) => card.title);
  const approve = async (change: string) => {
    const title = ownBatchTitle(change);
    await showCard(page(), title);
    await pressKey(await completionAction(page(), title), "Enter");
    await expect.poll(cardTitles, { timeout: 20_000 }).not.toContain(title);
  };
  /** Settings → Projects → the project, opened and closed again by keys around `act`. */
  const inSettings = async (act: () => Promise<void>) => {
    await pressKey(page().getByRole("button", { name: "Settings" }), "Enter");
    await pressKey(page().getByRole("tab", { name: "Projects" }), "Enter");
    await pressKey(projectLine(page(), ID).getByRole("button"), "Enter");
    await act();
    await page().keyboard.press("Escape");
    await expect(projectSettings(page(), ID)).toBeHidden();
  };
  const setting = () =>
    projectSettings(page(), ID).getByRole("switch", {
      name: PROJECT_POLICY_WORDS.neutralNamesTitle,
    });
  const merged = async (number: number) => {
    github.setPullChecks(number, PASSED);
    await expect
      .poll(() => github.merges().map((merge) => merge.number), { timeout: 30_000 })
      .toContain(number);
  };

  try {
    const changes = ["legend", "axis", "grid", "dates"];
    const input = promptInput(page());
    await input.fill(ownBatchPrompt("meterlab", changes));
    await input.press("Enter");
    await expect
      .poll(async () => (await cardTitles()).sort(), { timeout: 120_000 })
      .toEqual(changes.map(ownBatchTitle).sort());

    // Off, as every project starts: the first batch opens on the app's own name.
    await approve("legend");
    await expect.poll(() => github.pulls().length, { timeout: 30_000 }).toBe(1);
    const first = github.pulls()[0]?.branch ?? "";
    expect(first.startsWith(batchBranchName("app", ""))).toBe(true);

    // Turned on by keys while that batch is open.
    await inSettings(async () => {
      await expect(setting()).not.toBeChecked();
      await pressKey(setting(), "Space");
      await expect(setting()).toBeChecked();
      const shown = setting();
      const inView = () => shown.evaluate((node) => node.scrollIntoView({ block: "center" }));
      await inView();
      if (launched)
        await heroShot(launched.app, page(), {
          region: shown,
          anchors: [
            projectSettings(page(), ID).getByText(PROJECT_POLICY_WORDS.neutralNamesTitle, {
              exact: true,
            }),
          ],
          name: "project-neutral-names",
          ready: inView,
        });
    });
    await approve("axis");
    await approve("grid");
    await expect
      .poll(async () => ownBatchFitted(await batch()), { timeout: 30_000 })
      .toEqual([ownBatchTitle("axis"), ownBatchTitle("grid")]);

    // A restart keeps the setting, and the open batch its branch, to its merge.
    await launched.close();
    launched = undefined;
    launched = await launch();
    await inSettings(async () => {
      await expect(setting()).toBeChecked();
    });
    await merged(100);
    expect(github.pulls()[0]?.branch).toBe(first);

    // The next batch: its two stories pass one description, so the app writes a comment too.
    await expect.poll(() => github.pulls().length, { timeout: 30_000 }).toBe(2);
    const second = github.pulls()[1];
    const branch = second?.branch ?? "";
    expect(branch.startsWith(batchBranchName("neutral", ""))).toBe(true);
    await expect.poll(() => github.comments(101).length, { timeout: 30_000 }).toBe(1);
    const comment = github.comments(101)[0]?.body ?? "";
    expect(comment.startsWith(batchStoriesMark("neutral"))).toBe(true);
    expect(comment).toContain(ownBatchChanged("grid"));
    const commits = hosted("log", "--format=raw", branch);
    expect(commits).toContain(ownBatchTitle("grid"));
    const written = { second, comment, commits, refs: hosted("for-each-ref") };
    expect(JSON.stringify(written)).not.toMatch(/infinitary/i);
    expect(github.deletedBranches()).toEqual([first]);

    // Turned off with that batch open: it keeps its branch, and the one after is as before.
    await inSettings(async () => {
      await pressKey(setting(), "Space");
      await expect(setting()).not.toBeChecked();
    });
    await approve("dates");
    await expect
      .poll(async () => ownBatchFitted(await batch()), { timeout: 30_000 })
      .toEqual([ownBatchTitle("dates")]);
    await merged(101);
    await expect.poll(() => github.pulls().length, { timeout: 30_000 }).toBe(3);
    expect(github.pulls()[1]?.branch).toBe(branch);
    expect(github.pulls()[2]?.branch.startsWith(batchBranchName("app", ""))).toBe(true);
    expect(github.deletedBranches()).toEqual([first, branch]);
  } finally {
    await launched?.close();
    await github.close();
  }
});
