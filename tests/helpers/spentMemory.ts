import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll } from "vitest";

/** How far a file may grow its worker before what its tests let go of is first collected. */
const FIRST_GROWTH_BYTES = 512 * 1024 ** 2;

/**
 * How far each collection lets the worker grow before the next. What one frees is used again but
 * stays with the process on Linux, so with 512 MiB more each time the long files passed 2 GB.
 */
const NEXT_GROWTH_BYTES = 64 * 1024 ** 2;

// Only a context made while the flag is on holds `gc`.
setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;
setFlagsFromString("--no-expose-gc");

// Read as the module loads, before a test can fake either.
const nextTurn = setImmediate;
const { rss } = process.memoryUsage;

let limit = rss() + FIRST_GROWTH_BYTES;

/**
 * Once the worker has grown to its limit, collects what its tests let go of and takes the turn of the
 * event loop on which better-sqlite3 frees it. V8 does not count what SQLite holds, so left
 * alone it collects late; and a test that awaits only promises never takes that turn. A setup file
 * calls this after every test, and a long test between its cases
 * (docs/test-cohorts/long-tests-close-databases.md).
 */
export async function freeSpentMemory(): Promise<void> {
  if (rss() < limit) return;
  collect();
  await new Promise<void>((resolve) => nextTurn(() => resolve()));
  limit = Math.max(limit, rss() + NEXT_GROWTH_BYTES);
}

/**
 * For a file whose tests build strings of many megabytes: V8 collects each time the heap grows by a
 * fifth. Left to itself it lets the heap more than double, so one step of such a test, which no call
 * between steps can reach, left 2 GB of dead strings.
 */
export function collectBigStringsSooner(): void {
  beforeAll(() => setFlagsFromString("--heap-growing-percent=20"));
  // 0 is V8's own growth, for the files the worker runs next.
  afterAll(() => setFlagsFromString("--heap-growing-percent=0"));
}
