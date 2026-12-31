import { rmSync } from "node:fs";
import { join } from "node:path";
import { setCurrentLanguage } from "@shared/i18n/current";
import * as m from "@shared/i18n/messages.generated";
import { wordSaid } from "@shared/i18n/said";
import { afterEach, describe, expect, it } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedTask } from "../tasks/seedTask";
import { savedSaid } from "../tasks/taskFeed";

/**
 * Intent: #2613. After a takeover that could not bring a started task's
 * folder back, a message or Start on it was taken, failed out of sight and
 * tried again every few minutes; the person is told at once instead, and
 * nothing is retried.
 */
fakeCrewTimersEachTest();
afterEach(() => setCurrentLanguage("en"));

type Harness = ReturnType<typeof setup>;

/** A task whose crewmate ended its turn, then lost its conversation and its folder, as a takeover leaves one. */
async function withoutItsFolder() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Count presses",
    intent: intentOf("make the meter count every press"),
  });
  await tick();
  await endTurn(crewmate, taskId, "The meter counts every press.");
  const loseFolder = async () => {
    expect(await h.supervisor.sessions.releaseConversation(taskId)).toBe(true);
    rmSync(h.tasks.get(taskId)?.worktreeDir as string, { recursive: true });
  };
  const said = () =>
    m.taskFolderGone({ task: `${h.tasks.get(taskId)?.key || taskId} "Count presses"` });
  return { h, crewmate, taskId, loseFolder, said };
}

const feed = (h: Harness, taskId: string) =>
  h.events.flatMap((event) =>
    event.type === "firstmate_note" && event.taskId === taskId ? [event.text] : [],
  );

describe("a started task whose folder is gone from the first mate's computer", () => {
  it("answers a message at once, keeps none of it for later and opens nothing", async () => {
    const { h, taskId, loseFolder, said } = await withoutItsFolder();
    await loseFolder();
    const opened = h.sessions.open.mock.calls.length;

    await expect(
      h.supervisor.steer.steerCrewmate(taskId, "Count long presses too"),
    ).rejects.toThrow(said());

    expect(h.inbox.allFor(taskId).filter((row) => row.text?.includes("long presses"))).toEqual([]);
    expect(h.sessions.open.mock.calls).toHaveLength(opened);
  });

  it("refuses the captain's Start from the backlog in words, and leaves the task there", async () => {
    const { h, taskId, loseFolder, said } = await withoutItsFolder();
    h.supervisor.hostOps.moveToBacklog(taskId, {
      actor: "captain",
      via: "task-card",
      decision: null,
    });
    await tick();
    await loseFolder();
    const opened = h.sessions.open.mock.calls.length;
    const since = h.tasks.get(taskId)?.backlogSince;

    h.supervisor.hostOps.runTaskOp(taskId, "start-task");
    await tick();

    expect(feed(h, taskId)).toContain(said());
    expect(h.sessions.open.mock.calls).toHaveLength(opened);
    expect(h.tasks.get(taskId)?.backlogSince).toBe(since);
  });

  it("refuses the first mate's Start of a task with no conversation in English, whatever the captain's language", async () => {
    const h = setup(fakeCrewmate());
    const root = scratchDir("infinitary-missing-folder-");
    seedTask(h.tasks, {
      id: "unsaved",
      title: "Count presses",
      status: "idle",
      sessionFile: null,
      repoDir: root,
      worktreeDir: join(root, "gone"),
      branch: "inf/count-presses",
    });
    setCurrentLanguage("de");

    const answered = await h.supervisor.starts.startQueuedNow("unsaved", { audience: "tool" });

    expect(answered).toContain('"Count presses" cannot go on: its folder is missing');
    expect(h.sessions.open).not.toHaveBeenCalled();
  });

  // Both notes on a new conversation that could not open put the refusal there in English.
  it("says why a new conversation could not open in the person's language, and tells the first mate in English", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Count presses",
      intent: intentOf("make the meter count every press"),
    });
    await tick();
    rmSync(h.tasks.get(taskId)?.worktreeDir as string, { recursive: true });
    setCurrentLanguage("de");

    // Its turn meets the model's context limit.
    const error = "This request exceeds the context window.";
    crewmate.emit({ type: "turn_failed", taskId, error, contextOverflow: true });
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    // Its conversation is full, so the first mate restarts it.
    const full = h.tasks.get(taskId)?.sessionFile as string;
    h.tasks.turns.recordTurnFailure(taskId, error, undefined, undefined, undefined, full);
    const answer = await h.supervisor.turns.unstick(taskId, "restart");

    expect(answer.text).toContain("cannot go on: its folder is missing");
    const notes = h.tasks.timeline(taskId).flatMap((event) => {
      const fact = savedSaid(event.data?.said);
      return fact?.m === "recordNoteCrewNewConversationFailed" ? [wordSaid(fact)] : [];
    });
    expect(notes).toEqual([
      expect.stringContaining("kann nicht weitergehen: Der Ordner fehlt"),
      expect.stringContaining("kann nicht weitergehen: Der Ordner fehlt"),
    ]);
  });

  it("puts guidance already on its lane on its timeline, and no later look tries it again", async () => {
    const { h, taskId, loseFolder } = await withoutItsFolder();
    await loseFolder();
    const opened = h.sessions.open.mock.calls.length;
    h.inbox.enqueue(taskId, "Count long presses too");

    await h.supervisor.watch.sweepTaskLane(taskId, Date.now());

    expect(h.inbox.allFor(taskId)).toEqual([]);
    expect(
      h.tasks.timeline(taskId).some((event) => event.text?.includes(m.restartWhyFolderGone())),
    ).toBe(true);
    await h.supervisor.watch.sweepInbox(Date.now() + 10 * 60_000);
    expect(h.sessions.open.mock.calls).toHaveLength(opened);
  });
});
