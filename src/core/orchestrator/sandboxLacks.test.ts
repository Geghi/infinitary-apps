import { HERE } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";
import { placementSnapshotSchema } from "@shared/placement";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { describe, expect, it, vi } from "vitest";
import { BOAT, CODEX, cloudCrew } from "../../../tests/helpers/cloudCrew";
import { endTurn, fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { sandboxCardId } from "./sandboxLacks";

/**
 * A started task leaves its cloud sandbox, from its goal: "Move to a computer,
 * and move_task on the captain's words, take a started task out of a cloud
 * sandbox"; "If Automatic picked the sandbox, the task then moves by itself at
 * its next safe pause and says so"; "If the captain, its parent or its project
 * named the sandbox, a card asks first"; "If the work cannot come back, the
 * sandbox stays and the task says so. Key and branch stay, and the record says
 * that it moved, from where and why."
 */

fakeCrewTimersEachTest();

const TASK = "panel";
const MISSING = "macOS with Xcode";
type Crew = ReturnType<typeof cloudCrew>;

async function inSandbox(picked: "named" | "automatic", h: Crew = cloudCrew()): Promise<Crew> {
  h.accounts().allow([BOAT.id], ["tides"]);
  h.queue(TASK, "Build the tide panel", picked === "named" ? CLOUD : undefined);
  if (picked === "automatic")
    h.tasks.placement.commitPlacement(TASK, () =>
      placementSnapshotSchema.parse({
        version: 1,
        at: Date.now(),
        computerId: CLOUD,
        computerName: "boat.dev",
        physicalComputerId: "b".repeat(64),
        orderId: "order-panel",
        demand: { cpu: 0.5, memoryBytes: 2 * 1024 ** 3 },
        model: CODEX,
        acceptedFallback: false,
        requirements: { tools: [] },
        candidateCount: 1,
        candidates: [],
      }),
    );
  await h.supervisor.starts.dispatchQueuedTask(TASK);
  await vi.waitFor(() => expect(h.opened).toEqual([TASK]));
  await tick();
  return h;
}

const says = (h: Crew, missing = MISSING) => {
  const report = h.specs.at(-1)?.onReport;
  if (!report) throw new Error("the crewmate's tools are not bound");
  return report("The panel is drawn; its build needs Xcode.", undefined, {
    sandboxLacks: missing,
  });
};
const card = (h: Crew) => h.cards().find(({ id }) => id === sandboxCardId(TASK));
const lines = (h: Crew) => h.tasks.timeline(TASK).map(({ text }) => text);
const moved = (h: Crew) =>
  vi.waitFor(() => expect(h.left).toEqual([`${TASK} brought`, `${TASK} left`, `${TASK} deleted`]));
const told = (h: Crew) => h.crewmate.promptCalls.join("\n");

describe("a started task in a cloud sandbox", () => {
  it("leaves it on the first mate's move_task, with its key, branch, folder and conversation", async () => {
    const h = await inSandbox("named");
    await endTurn(h.crewmate, TASK);
    const before = h.tasks.get(TASK);
    const { ok, text } = await h.supervisor.moves.requestComputerMove(
      TASK,
      RUNS_ON_THIS_MAC,
      "firstmate",
    );
    expect(text).toContain("its sandbox is deleted once they arrived");
    expect(ok).toBe(true);
    await moved(h);
    const after = h.tasks.get(TASK);
    expect(after).toMatchObject({ runsIn: null, deviceId: null });
    for (const field of ["key", "branch", "worktreeDir", "sessionFile"] as const)
      expect(after?.[field]).toBe(before?.[field]);
    expect(lines(h)).toContain(
      `the first mate moved it from its cloud sandbox to ${HERE.this}; it keeps its key, branch, working copy, files and conversation`,
    );
    expect(h.sessionSpecs.at(-1)?.runsIn ?? null).toBeNull();
  });

  it("moves by itself once its crewmate says what the sandbox Automatic picked is missing", async () => {
    const h = await inSandbox("automatic");
    expect(await says(h)).toContain("your task moves to the first mate's computer by itself");
    expect(card(h)).toBeUndefined();
    expect(h.left).toEqual([]);
    await endTurn(h.crewmate, TASK);
    await moved(h);
    expect(h.tasks.get(TASK)?.runsIn).toBeNull();
    expect(lines(h).filter((line) => line.includes(MISSING))).toHaveLength(2);
    await vi.waitFor(() => expect(told(h)).toContain("Your task left its cloud sandbox"));
  });

  it("asks on one card when the sandbox was named, and moves only on its yes", async () => {
    const h = await inSandbox("named");
    expect(await says(h)).toContain("the app asked the captain on a card");
    await endTurn(h.crewmate, TASK);
    await tick();
    expect(card(h)).toMatchObject({
      body: expect.stringContaining(MISSING),
      actions: [{ label: m.recordMoveOpen() }, { label: m.cardSandboxLacksKeep() }],
    });
    expect(h.left).toEqual([]);
    expect(h.tasks.get(TASK)?.shape?.computer_move).toBeUndefined();
    h.supervisor.cardActions.act(sandboxCardId(TASK), "move");
    await moved(h);
    expect(h.tasks.get(TASK)?.runsIn).toBeNull();
    expect(card(h)).toBeUndefined();
  });

  it("stays there on the card's other choice, which its crewmate hears", async () => {
    const h = await inSandbox("named");
    await says(h);
    await endTurn(h.crewmate, TASK);
    h.supervisor.cardActions.act(sandboxCardId(TASK), "stay");
    await vi.waitFor(() => expect(told(h)).toContain("kept your task in its cloud sandbox"));
    expect(h.left).toEqual([]);
    expect(h.tasks.get(TASK)?.runsIn).toBe(CLOUD);
  });

  it.each(["its turn ends", "the card shows"])(
    "asks nothing on the card once the move is asked elsewhere, before %s",
    async (before) => {
      const h = await inSandbox("named");
      await says(h);
      if (before === "the card shows") {
        await endTurn(h.crewmate, TASK);
        expect(card(h)).toBeDefined();
      }
      await h.supervisor.moves.requestComputerMove(TASK, RUNS_ON_THIS_MAC, "captain");
      if (before === "its turn ends") await endTurn(h.crewmate, TASK);
      await moved(h);
      expect(card(h)).toBeUndefined();
    },
  );

  it("asks on the card at its crewmate's next word once a move the app asked was cancelled", async () => {
    const h = await inSandbox("automatic");
    await says(h);
    await h.supervisor.moves.cancelComputerMove(TASK, "captain");
    expect(h.tasks.get(TASK)?.shape?.computer_move).toBeUndefined();
    expect(await says(h)).toContain("the app asked the captain on a card");
    await endTurn(h.crewmate, TASK);
    expect(card(h)).toBeDefined();
    expect(h.left).toEqual([]);
  });

  it.each(["named", "automatic"] as const)(
    "stays in a %s sandbox, which is kept, when its work cannot come home, and says why",
    async (picked) => {
      const h = await inSandbox(picked);
      h.stuck.why = "boat.dev did not answer";
      if (picked === "automatic") await says(h);
      else await h.supervisor.moves.requestComputerMove(TASK, RUNS_ON_THIS_MAC, "captain");
      await endTurn(h.crewmate, TASK);
      await vi.waitFor(() => expect(h.tasks.get(TASK)?.shape?.computer_move).toBeUndefined());
      expect(h.left).toEqual([]);
      expect(h.tasks.get(TASK)?.runsIn).toBe(CLOUD);
      expect(lines(h).at(-1)).toContain("boat.dev did not answer");
      const [wake] = h.opWakes.filter(({ wake }) => wake.facts.kind === "computer-move-unfinished");
      expect(wake?.line).toContain("It stays in its cloud sandbox");
      await vi.waitFor(() => expect(told(h)).toContain("boat.dev did not answer"));
    },
  );
});

describe("a crewmate's word on its sandbox", () => {
  it.each([
    ["empty", " ", {}],
    ["over 300 characters", "x".repeat(301), {}],
    ["finished", MISSING, { finished: true }],
    ["waiting", MISSING, { wait: { reason: "The captain picks a color." } }],
    ["checking back", MISSING, { checkBack: { minutes: 20, waitingFor: "the build" } }],
    [
      "stopping",
      MISSING,
      { stop: { why: "The rules say to ask.", until: "The captain's start." } },
    ],
  ])("is refused when it is %s", async (_name, sandboxLacks, beside) => {
    const h = await inSandbox("named");
    await expect(
      (async () =>
        h.specs.at(-1)?.onReport?.("The panel is drawn; its build needs Xcode.", undefined, {
          ...beside,
          sandboxLacks,
        }))(),
    ).rejects.toThrow("Report refused: sandbox_lacks");
    await endTurn(h.crewmate, TASK);
    expect(card(h)).toBeUndefined();
  });

  it("is refused for a task that runs in none", async () => {
    const h = cloudCrew();
    h.queue(TASK, "Build the tide panel", RUNS_ON_THIS_MAC);
    await h.supervisor.starts.dispatchQueuedTask(TASK);
    await vi.waitFor(() => expect(h.specs.at(-1)?.onReport).toBeDefined());
    await expect((async () => says(h))()).rejects.toThrow("only for a task whose shell runs in");
  });
});
