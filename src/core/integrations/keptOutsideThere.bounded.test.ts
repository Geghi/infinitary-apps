import { join } from "node:path";
import { GOOGLE_DATA_KEPT } from "@shared/integrations";
import { GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { expect, it } from "vitest";
import { outsidePlaces } from "../../../tests/helpers/outsidePlaces";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { type OutsideDue, OutsideReads, type PlacedOutsideVisit, SavedOutsideData } from ".";

/**
 * INF-22990: Google and X content in kept working files a
 * computer lists goes when its 30 days end and by the captain's delete,
 * whichever computer the task's record names. So over every order of the
 * steps below, once that computer can answer and lists the files, one more
 * pass leaves exactly the words not due, and no step takes one before.
 */

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 8, 20, 16, 5);
/** When each passage in the kept file was read: the second comes due after the first was cleaned. */
const READ = [START, START + 20 * DAY];
const LEFT = "mac-mini";
/** Which computer the task's record names, and how many steps are tried: a first mate's own task named none. */
const RECORDS: [names: string, deviceId: string | undefined, length: number, orders: number][] = [
  ["no computer", undefined, 4, 1296],
  ["another computer", "mac-studio", 3, 216],
  ["that computer", LEFT, 3, 216],
];
const STEPS = ["list", "month", "delete", "sweep", "reach", "restart"] as const;
type Step = (typeof STEPS)[number];

const orders = (length: number): Step[][] =>
  length === 0
    ? [[]]
    : orders(length - 1).flatMap((order) => STEPS.map((step) => [...order, step]));

async function wrongIn(tasks: TaskService, taskId: string, root: string, steps: readonly Step[]) {
  const paths = appPathsFor(root);
  let now = START;
  let deleted = Number.NEGATIVE_INFINITY;
  let inReach = true;
  let listed = false;
  let words = READ;
  // That computer, as `SessionHostOutside` answers for a task's kept files there.
  const clean = async (due: OutsideDue): Promise<PlacedOutsideVisit> => {
    if (!inReach) return { computer: "Mac mini", until: "reach" };
    // The files come there and into its list together, so an order before that finds none.
    if (!listed) return "unchanged";
    const left = words.filter((at) => due.kinds.every(({ until }) => at > until));
    const changed = left.length < words.length;
    words = left;
    return changed ? "changed" : "unchanged";
  };
  const start = () => {
    const reads = new OutsideReads(paths.integrationsDir);
    return {
      reads,
      saved: new SavedOutsideData({
        paths,
        reads,
        task: (id) => tasks.get(id),
        tasks: () => tasks.list(),
        openTasks: () => [],
        kept: () => [{ label: GOOGLE_DATA_FENCE, ...GOOGLE_DATA_KEPT }],
        legacy: () => [],
        claudeConfigDirs: () => [],
        firstmateClaudeSessions: () => [],
        conversations: { busy: () => false, release: async () => true, held: () => false },
        placed: async (record, due) => (record.deviceId === LEFT ? clean(due) : "unchanged"),
        keptThere: {
          listed: () => ({ [LEFT]: listed ? [{ task: taskId, key: "INV-2" }] : [] }),
          clean: (_deviceId, _taskId, due) => clean(due),
        },
        places: outsidePlaces(),
        now: () => now,
        log: () => {},
      }),
    };
  };
  let app = start();
  for (const at of READ) app.reads.note(taskId, at, GOOGLE_DATA_FENCE);
  const notDue = () => READ.filter((at) => at > Math.max(deleted, now - 30 * DAY));
  const take: Record<Step, () => unknown> = {
    list: () => (listed = true),
    month: () => (now += 31 * DAY),
    delete: () => {
      deleted = now;
      return app.saved.deleteNow();
    },
    sweep: () => app.saved.sweep(),
    reach: () => (inReach = !inReach),
    restart: () => (app = start()),
  };
  for (const step of steps) {
    await take[step]();
    if (notDue().some((at) => !words.includes(at))) return { steps, took: step };
  }
  [inReach, listed] = [true, true];
  await app.saved.sweep();
  return words.join() === notDue().join() ? undefined : { steps, words, notDue: notDue() };
}

it.each(RECORDS)(
  "leaves no due word in files a computer lists when the task's record names %s, over every order of steps",
  async (_names, deviceId, length, count) => {
    const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true });
    const taskId = `task-${deviceId ?? "none"}`;
    seedTask(tasks, {
      id: taskId,
      title: "File the invoice",
      status: "cancelled",
      ...(deviceId ? { deviceId } : {}),
    });
    const root = scratchDir("infinitary-kept-there-");
    const cases = orders(length);
    const wrong: unknown[] = [];
    for (const [n, steps] of cases.entries()) {
      const found = await wrongIn(tasks, taskId, join(root, String(n)), steps);
      if (found) wrong.push(found);
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(cases).toHaveLength(count);
  },
  30_000,
);
