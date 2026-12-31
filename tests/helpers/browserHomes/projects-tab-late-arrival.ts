import { join } from "node:path";
import { openDatabase } from "../../../src/core/storage/db";
import { seedProject } from "../../../src/core/workspace/seedProject";
import type { HomeRead } from "../browserFreshHome";

/** The window sends no read with arguments for this home. */
export const asked: HomeRead[] = [];

/** One project kept on this computer, started with its task key. */
export default function seed(
  userDataDir: string,
  { project }: { project: { name: string; key: string } },
): void {
  const db = openDatabase(userDataDir);
  try {
    seedProject(db, {
      id: `repo-${project.name}`,
      name: project.name,
      path: join(userDataDir, project.name),
      setupKind: "init",
      runsOn: null,
      addedAt: Date.now(),
      key: project.key,
    });
  } finally {
    db.close();
  }
}
