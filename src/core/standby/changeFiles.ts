import { randomUUID } from "node:crypto";
import { existsSync, opendirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { removeTreeSync } from "../removeWhole";
import { removeFiles, removeTree } from "./removeTree";

/** Begins the name of a folder on its way out: whatever a stop leaves of one, the next start removes. */
const GOING = "going-";

/** The folder of kept changes. */
const LOG = "log";

/** Reads the first entry alone: a long queue's folder is slow to list. */
function holdsAny(dir: string): boolean {
  const folder = opendirSync(dir);
  try {
    return folder.readSync() !== null;
  } finally {
    folder.closeSync();
  }
}

/**
 * The home's folder for what a standby stream keeps on disk. The changes let
 * go are removed one file after another off the main thread: a long queue's
 * files take seconds to remove.
 */
export class ChangeFiles {
  private going: Promise<void> = Promise.resolve();

  constructor(
    private readonly dir: string,
    private readonly log: (line: string) => void,
  ) {}

  /**
   * Where a change's pages are kept. The stream is part of the name: numbers
   * start over with each stream, while files of the one before may still be
   * on their way out.
   */
  change(stream: string, seq: number): string {
    return join(this.dir, LOG, `${stream}-${seq}`);
  }

  remove(files: readonly string[]): void {
    if (files.length) this.later(() => removeFiles(files));
  }

  /**
   * Empties the folder without holding the home up or throwing. Kept changes,
   * which can be many, leave under another name and are removed while the home
   * goes on. The copies staged beside them are few and go at once: on Windows
   * one may be read-only, which only `removeTreeSync` removes.
   */
  clear(): void {
    this.attempt(() => {
      const names = existsSync(this.dir) ? readdirSync(this.dir) : [];
      const going = names.filter((name) => name.startsWith(GOING));
      const kept = names.includes(LOG) && holdsAny(join(this.dir, LOG));
      if (!kept && going.length === 0) {
        removeTreeSync(this.dir);
        return;
      }
      for (const name of names)
        if (!name.startsWith(GOING) && !(kept && name === LOG))
          this.attempt(() => removeTreeSync(join(this.dir, name)));
      for (const name of going) this.later(() => removeTree(join(this.dir, name)));
      if (kept) {
        const aside = join(this.dir, `${GOING}${randomUUID()}`);
        renameSync(join(this.dir, LOG), aside);
        this.later(() => removeTree(aside));
      }
    });
  }

  private attempt(remove: () => void): void {
    try {
      remove();
    } catch (error) {
      this.failed(error);
    }
  }

  private later(remove: () => Promise<void>): void {
    this.going = this.going.then(remove).catch((error: unknown) => this.failed(error));
  }

  private failed(error: unknown): void {
    // i18n-exempt: a developer log line.
    this.log(
      `could not clear the staged copies and kept changes, tried again at the next start: ${String(error)}`,
    );
  }
}
