import { FIRSTMATE_SESSION_ID } from "@shared/firstmateSession";
import { said, saidLine } from "@shared/i18n/said";
import type { MemoryStopped } from "@shared/memoryStopped";
import type { TypedWake } from "../orchestrator/wakes";

export type MemoryStopFacts = {
  kind: "memory-stopped";
  /** The Mac whose guard stopped it, as the captain names it. */
  label: string;
  stop: Omit<MemoryStopped, "id" | "owner">;
  /** Whether that Mac's System resource scheduler is on, so a line exists to go through. */
  line: boolean;
  /** It was the first mate's own command. */
  firstmate?: true;
};

type Line = ReturnType<typeof saidLine>;

/**
 * Tells whoever ran a program that the hard memory limit stopped it
 * (docs/run.md, "The hard memory limit"): one wake to its crewmate, or to the
 * first mate for its own command, and one Activity line; a program no open
 * task owns gets the line alone. The computer that stopped it says so until
 * this answers true, so a name on the task's lane keeps it to once.
 */
export class MemoryStopNotices {
  constructor(
    private readonly options: {
      /** Whether the task is open or active, so a crewmate can hear it. */
      open: (taskId: string) => boolean;
      woken: (taskId: string, once: string) => boolean;
      /** Records the once-name on no task's lane; false when it was already there. */
      recordOnce: (once: string) => boolean;
      activity: (taskId: string, line: Line) => void;
      general: (line: Line) => void;
      steer: (taskId: string, wake: TypedWake) => unknown;
      /** Queues a first mate wake; answers null when its once-name was spent. */
      notify: (wake: TypedWake) => unknown;
      /** The computer's name; null is the first mate's own. */
      labelOf: (computerId: string | null) => string | undefined;
      schedulerOn: (computerId: string | null) => boolean;
    },
  ) {}

  /** True once it is kept for good, and never told again. */
  heard(computerId: string | null, { id, owner, ...stop }: MemoryStopped): boolean {
    const { open, woken, recordOnce, activity, general, steer, notify } = this.options;
    const label = this.options.labelOf(computerId);
    if (label === undefined) return false;
    const once = `memory-stopped:${id}`;
    const line = saidLine(
      said("feedMemoryLimitStopped", { program: stop.most.name || "?", computer: label }),
    );
    const facts: MemoryStopFacts = {
      kind: "memory-stopped",
      label,
      stop,
      line: this.options.schedulerOn(computerId),
    };
    if (owner === FIRSTMATE_SESSION_ID) {
      if (notify({ facts: { ...facts, firstmate: true }, once }) !== null) general(line);
      return true;
    }
    if (woken(owner, once)) return true;
    if (!open(owner)) {
      if (recordOnce(once)) general(line);
      return true;
    }
    steer(owner, { facts, once });
    if (!woken(owner, once)) return false;
    activity(owner, line);
    return true;
  }
}
