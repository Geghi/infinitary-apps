import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GOOGLE_DATA_KEPT, NOTICE_ACCEPTED } from "@shared/integrations";
import { GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { outsideDataDeletedNote } from "@shared/savedOutsideData";
import { expect, it, vi } from "vitest";
import { startGoogleStandIn } from "../../../tests/helpers/googleStandIn";
import { allowIntegrationReads } from "../../../tests/helpers/integrationApprovals";
import { placedWorldHooks, stops, world } from "../../../tests/helpers/placedWorld";
import { placeOfHit, scanFor } from "../../../tests/helpers/plantedWords";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { READ_HOUR_MS } from "../integrations";
import { SettingsStore } from "../storage/settingsStore";
import { KeptFilesElsewhere } from "../tasks/keptFilesElsewhere";
import { KeptFilesStore } from "../tasks/keptFilesStore";
import { seedTask } from "../tasks/seedTask";

// INF-22990: content in kept working files a left first mate's computer brought into its
// own list "is removed when its 30 days end, and by Delete Google content". The task ran while
// that computer was the home, so its record names none.
const WORD = "zqbrought";
const DAY = 24 * 60 * 60 * 1000;
const NOTE = outsideDataDeletedNote(GOOGLE_DATA_KEPT.what);

// Integration budget (docs/test-cohorts/kept-files-outside-words.md): real git and loopback transport.
vi.setConfig({ testTimeout: 10_000 });
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** The home's one clock: the wall clock, moved on past Google's days. */
let ahead = 0;
const now = () => Date.now() + ahead;
placedWorldHooks({
  now,
  reset: () => {
    ahead = 0;
  },
});

/** What the first mate's own crewmate read, in the kept files that computer now lists. */
async function keptThere(lists = true) {
  const google = await startGoogleStandIn();
  stops.push(() => google.close());
  const at = await world(undefined, { google: { base: google.base } });
  const home = at.home();
  const { integrations, outsideData } = home;
  if (!integrations || !outsideData) throw new Error("The home composes Google here.");
  await integrations.signIn("google", NOTICE_ACCEPTED);
  allowIntegrationReads(integrations);
  const task = seedTask(home.tasks, {
    id: "t-ran-here",
    title: "Answer Lena",
    status: "cancelled",
  });
  const id = google.deliver({
    from: "Lena Ortiz <lena@ortiz-studio.com>",
    subject: "Invoice 2214 for the October shoot",
    text: `Hi Ada, ${WORD} is due by Nov 4.`,
  });
  const read = await integrations
    .forTask(task.id)
    .call(
      "Google",
      "read_message",
      { id },
      undefined,
      "Lena asked for an answer about her invoice.",
    );
  const temp = join(scratchDir("infinitary-kept-there-"), "temp");
  const output = join(temp, "claude-501", "-work", "b0cd136b", "tasks", "b1.output");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `Building the invoices.\n${read.text}\n42 invoices built.\n`);
  const closedAt = now();
  const kept = join(at.dataDir, "kept-files");
  const settings = new SettingsStore(home.db);
  const list = () =>
    new KeptFilesElsewhere({
      work: home.devices,
      computers: () => [at.deviceId],
      length: () => "forever",
      removals: { last: () => undefined },
      saved: {
        read: () => settings.getKeptFilesThere(),
        write: (held) => settings.setKeptFilesThere(held),
      },
      tasks: home.tasks,
      now,
    }).sweep();
  await new KeptFilesStore(kept, join(at.dataDir, "trash"), async () => []).keepTemp(
    task.id,
    temp,
    { key: task.key, title: task.title, closedAt, at: closedAt, until: null },
  );
  if (lists) await list();
  const places = () =>
    scanFor([at.dataDir], [WORD]).map((hit) =>
      placeOfHit(hit, {
        tasks: join(at.dataDir, "tasks"),
        kept,
        claude: [],
        data: at.dataDir,
      }),
    );
  expect(places()).toEqual(["kept-client-output"]);
  return { outsideData, kept, list, places };
}

it("removes the content from kept files of a task whose record names no computer on its own 30 days, with the rest of the file kept", async () => {
  const { outsideData, kept, places } = await keptThere();
  ahead = GOOGLE_DATA_KEPT.days * DAY - DAY;
  await outsideData.sweep();
  expect(places()).toEqual(["kept-client-output"]);
  ahead = GOOGLE_DATA_KEPT.days * DAY + READ_HOUR_MS;
  await outsideData.sweep();
  expect(places()).toEqual([]);
  const [cleaned] = scanFor([kept], [NOTE]);
  expect(cleaned && readFileSync(cleaned.path, "utf8")).toBe(
    `Building the invoices.\n${NOTE}\n42 invoices built.\n`,
  );
});

it("removes it on the captain's delete, which counts it", async () => {
  const { outsideData, places } = await keptThere();
  expect(await outsideData.deleteNow(GOOGLE_DATA_FENCE)).toEqual({
    conversations: 1,
    waiting: 0,
  });
  expect(places()).toEqual([]);
});

it("removes it once that computer lists it, though the task was cleaned before", async () => {
  const { outsideData, list, places } = await keptThere(false);
  ahead = GOOGLE_DATA_KEPT.days * DAY + READ_HOUR_MS;
  await outsideData.sweep();
  expect(places()).toEqual(["kept-client-output"]);
  await list();
  await outsideData.sweep();
  expect(places()).toEqual([]);
});
