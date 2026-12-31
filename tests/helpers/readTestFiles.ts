import { unitFiles } from "../../scripts/unit-files.ts";
import { directUnitReach } from "../../scripts/unit-reach.ts";
import { freeSpentMemory } from "./spentMemory";

/** A file no module imports, so the chooser reads the test files it is given and looks no further. */
const UNIMPORTED = "LICENSE";
const FILES_A_STEP = 200;

/**
 * Has the test chooser read every test file of `root` a few at a time, so a selection made afterwards parses none. The
 * chooser keeps only facts, but one selection parses every file in one step, where V8 alone decides when the syntax
 * trees go: on a busy machine they passed the memory one test file may hold (docs/test-cohorts/file-memory-share.md).
 */
export async function readTestFiles(root: string): Promise<void> {
  const files = unitFiles(root);
  for (let from = 0; from < files.length; from += FILES_A_STEP) {
    directUnitReach([UNIMPORTED], files.slice(from, from + FILES_A_STEP), root);
    await freeSpentMemory();
  }
}
