# Long tests let their memory go as they run

The app compiles a statement each time it runs one.
SQLite holds a statement's memory outside the JavaScript heap, where V8 does not count it, so little prompts V8 to collect it.
better-sqlite3 frees what V8 has collected only on a later turn of the event loop, and awaiting a promise never reaches one.
A test file that checks thousands of cases therefore kept most of what they compiled, 2 to 7 GB in the longest files.

`freeSpentMemory` (`tests/helpers/spentMemory.ts`) collects and takes that turn once the file has grown its worker by 512 MiB, then after each 64 MiB more.
Until then it costs a memory reading.
Linux keeps what a collection frees with the process, where the next cases use it again, so the step has to be small: each one adds to the peak.
A setup file calls it after every test, so a file of many tests needs nothing of its own.
A test that checks thousands of cases calls it after each case, as `src/core/tasks/stepWaits.test.ts` does.

- Cases that can share a database a few hundred at a time close it and open a fresh one, as `src/core/tasks/stayHolder.bounded.test.ts` does, since rows still in use are never let go.
- Closing a database is not enough alone: better-sqlite3 keeps its own part of each statement until that later turn.
- A case that spies on what it built restores its spies before the call, as `src/core/orchestrator/readyGo.bounded.test.ts` does, since a spy keeps the object it is set on.
- A test that takes no turn is never stopped by its time limit, so one that starts to take them needs a limit that fits its work on the hosted runner.
- A file whose tests build strings of many megabytes calls `collectBigStringsSooner` once, as `src/core/orchestrator/crewSteer.frameRefusal.test.ts` does: one step there left 2 GB of dead strings, which no call between steps can reach.

A file that still holds more than its share fails by name on Linux (`docs/test-cohorts/file-memory-share.md`).
