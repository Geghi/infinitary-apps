import type { TaskRecord } from "../storage/taskRecords";
import type { OutsideReads } from "./outsideReads";
import type { OutsideDue, PlacedOutsideVisit } from "./savedOutsideData";

/** One closed task's entry in a computer's Kept working files list; a task may have several there. */
type KeptEntryThere = { readonly task: string; readonly key: string };

export type KeptOutsideThereOptions = {
  reads: OutsideReads;
  task: (taskId: string) => Pick<TaskRecord, "deviceId"> | undefined;
  /** What each computer that runs work keeps, by device id, as its last answer listed it. */
  listed: () => Readonly<Record<string, readonly KeptEntryThere[]>>;
  /** Has that computer replace what is due in a task's kept files there (`PlacedSessions.deleteOutsideKept`). */
  clean: (deviceId: string, taskId: string, due: OutsideDue) => Promise<PlacedOutsideVisit>;
  log: (line: string) => void;
};

/**
 * Words from outside in the working files a computer that runs work keeps
 * for a task whose record names another computer, or none: those of a first
 * mate that left it, which its work brought into its own list
 * (docs/task-retention.md, "Kept files on a computer a first mate leaves").
 * A task's own visit asks only the computer its record names.
 *
 * The ledger keeps which listed entries hold nothing due (`keptRead`), never
 * which ones do, so an entry listed late, after its task was settled, is
 * owed a read by itself, and so is every one after an update.
 */
export class KeptOutsideThere {
  constructor(private readonly options: KeptOutsideThereOptions) {}

  /**
   * Before a pass reads the ledger: forgets what is no longer listed, and
   * leaves an entry new on the computer its task's record names to that
   * task's own visit, which lets its conversation go and opens it again.
   */
  settleList(): void {
    const { reads, task } = this.options;
    const listed = this.options.listed();
    const read: Record<string, string[]> = {};
    for (const [deviceId, entries] of Object.entries(listed)) {
      const known = new Set(reads.keptRead(deviceId));
      const keys = entries.filter((entry) => {
        if (known.has(entry.key)) return true;
        if (task(entry.task)?.deviceId !== deviceId) return false;
        reads.retry(entry.task);
        return true;
      });
      if (keys.length > 0) read[deviceId] = keys.map(({ key }) => key);
    }
    reads.keepKeptRead(read);
  }

  /**
   * These tasks' words are due, or every task's: their entries are owed a
   * read again. Said before a task is settled, so a quit between the two
   * forgets none.
   */
  owe(taskIds?: ReadonlySet<string>): void {
    const { reads, task } = this.options;
    const read: Record<string, string[]> = {};
    for (const [deviceId, entries] of Object.entries(this.options.listed())) {
      const known = new Set(reads.keptRead(deviceId));
      const keys = entries.filter(
        (entry) =>
          known.has(entry.key) &&
          (task(entry.task)?.deviceId === deviceId || (taskIds && !taskIds.has(entry.task))),
      );
      if (keys.length > 0) read[deviceId] = keys.map(({ key }) => key);
    }
    reads.keepKeptRead(read);
  }

  /** Asks for each entry owed a read, once a task on each computer, and answers what each came to. */
  async visit(due: OutsideDue): Promise<{ reader: string; visit: PlacedOutsideVisit }[]> {
    const { reads, task, clean, log } = this.options;
    const visits: { reader: string; visit: PlacedOutsideVisit }[] = [];
    for (const [deviceId, entries] of Object.entries(this.options.listed())) {
      const known = new Set(reads.keptRead(deviceId));
      const owed = new Map<string, string[]>();
      for (const { task: id, key } of entries)
        if (!known.has(key)) owed.set(id, [...(owed.get(id) ?? []), key]);
      for (const [reader, keys] of owed) {
        // It moved there since: its own visit asks for these from the next pass on.
        if (task(reader)?.deviceId === deviceId) continue;
        const visit = await clean(deviceId, reader, due).catch((error: unknown) => {
          log(
            `[outside-data] ${reader}'s kept files elsewhere: ${error instanceof Error ? error.message : String(error)}`,
          );
          return "waiting" as const;
        });
        if (visit === "changed" || visit === "unchanged" || visit === "gone")
          reads.keepKeptRead({
            ...reads.allKeptRead(),
            [deviceId]: [...reads.keptRead(deviceId), ...keys],
          });
        visits.push({ reader, visit });
      }
    }
    return visits;
  }
}
