import {
  APP_NAMES,
  NAME_PLACES,
  NAMES_IN_FILES,
  type NamePlace,
  namesOf,
  neutralNamesOn,
  type ProjectNames,
} from "@shared/projectNames";
import type { RepoView } from "@shared/repos";
import { git, gitFailure } from "../workspace/git";
import type { RepoRegistry } from "../workspace/repoRegistry";
import { fetchDefault } from "./combine";

/**
 * Which of the app's own names a project's files use (docs/forge.md, "Infinitary's name in a
 * project"): its checks and rules may start on one of them, so with Keep Infinitary's name out
 * on, that one name stays while the others change.
 */

/** Its own ref in the project's clone, so a read never moves one a combine beside it reads. */
const NAMES_REF = "refs/infinitary/names/base";

/** How long a reading serves passes that name nothing yet; a batch about to form reads again. */
export const NAMES_READ_MS = 5 * 60_000;

/** The names whose app form the files of `commit` hold. */
export async function namesInFiles(repoDir: string, commit: string): Promise<NamePlace[]> {
  const holds = (...patterns: string[]) =>
    git(repoDir, ["grep", "-qIE", ...patterns.flatMap((one) => ["-e", one]), commit]).then(
      () => true,
      (caught: unknown) => {
        // git ends with 1 where it read every file and found none; anything else is no answer.
        if ((caught as { code?: unknown }).code === 1) return false;
        throw caught;
      },
    );
  if (!(await holds(...Object.values(NAMES_IN_FILES)))) return [];
  const kept: NamePlace[] = [];
  for (const place of NAME_PLACES) if (await holds(NAMES_IN_FILES[place])) kept.push(place);
  return kept;
}

export class ProjectNaming {
  private readonly readAt = new Map<string, { origin: string; at: number }>();

  constructor(
    private readonly options: {
      repos: Pick<RepoRegistry, "get" | "recordNamesRead" | "onNeutralNames">;
      /** The branch batches go into, whose files are read. */
      branch: (repo: RepoView) => Promise<string>;
      now: () => number;
    },
  ) {}

  /**
   * Read a project's files as its setting is turned on, since one with no batch yet has no pass to
   * read them, and tell `changed` of each switch and reading so Settings shows what stays.
   */
  follow(changed: (repo: RepoView) => void): () => void {
    return this.options.repos.onNeutralNames((repo, by) => {
      changed(repo);
      if (by === "switch") void this.names(repo);
    });
  }

  /**
   * The project's names now, its files read first. A read that fails keeps the names last read,
   * and before any read the app's own, so a check is never left waiting for a name nobody sends.
   */
  async names(repo: RepoView, fresh = false): Promise<ProjectNames> {
    const current = this.options.repos.get(repo.id);
    if (!current || !neutralNamesOn(current)) return APP_NAMES;
    const { origin } = current;
    const last = this.readAt.get(repo.id);
    const recent =
      current.neutralNames?.read !== undefined &&
      last?.origin === origin &&
      this.options.now() - last.at < NAMES_READ_MS;
    if (!origin || (recent && !fresh)) return namesOf(current);
    try {
      const commit = await fetchDefault({
        repoDir: current.path,
        defaultBranch: await this.options.branch(current),
        ref: NAMES_REF,
        remote: origin,
      });
      if (current.neutralNames?.read?.commit !== commit)
        this.options.repos.recordNamesRead(repo.id, {
          commit,
          kept: await namesInFiles(current.path, commit),
        });
      this.readAt.set(repo.id, { origin, at: this.options.now() });
    } catch (caught) {
      console.warn("[batches] reading the names a project's files use:", gitFailure(caught));
    }
    return namesOf(this.options.repos.get(repo.id) ?? current);
  }
}
