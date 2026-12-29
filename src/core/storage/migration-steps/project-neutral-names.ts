import { addColumn } from "../addColumn";
import type { Migration } from "../migration";

/**
 * Whether the app keeps Infinitary's name out of what it writes where a project lives, and which
 * of its names the project's own files were read using (docs/saved-data/project-neutral-names.md):
 * null on every existing row, which reads as off. `RepoRegistry` is the only writer. Dropping the
 * column reverses it.
 */
export const migration: Migration = (db) => addColumn(db, "repos", "neutral_names_json", "TEXT");
