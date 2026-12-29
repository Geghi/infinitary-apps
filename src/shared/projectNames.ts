import { z } from "zod";
import type { RepoView } from "./repos";

/**
 * The names the app writes where a project lives (docs/forge.md, "Infinitary's name in a
 * project"): each has the form every version wrote before the project setting, `app`, and one
 * that says nothing of Infinitary, `neutral`. This table alone holds both, so whatever writes a
 * name takes it from here and whatever reads one recognizes either.
 */
export type NameForm = "app" | "neutral";

/** Each name on its own: a project's files may use one of them and not the others. */
export const NAME_PLACES = ["batchBranch", "refs", "outsideLine", "marks"] as const;
export type NamePlace = (typeof NAME_PLACES)[number];

/**
 * A project's Keep Infinitary's name out (docs/forge.md, "Infinitary's name in a project").
 * `read` is what its own files last showed: the commit they were read at, and each name they use
 * in the app's form, which stays. Kept while the setting is off, and absent until the first read.
 */
export const neutralNamesSchema = z.object({
  on: z.boolean(),
  read: z.object({ commit: z.string(), kept: z.array(z.enum(NAME_PLACES)) }).optional(),
});
export type NeutralNames = z.infer<typeof neutralNamesSchema>;

/** The form each name of a project takes. */
export type ProjectNames = Readonly<Record<NamePlace, NameForm>>;

const all = (form: NameForm): ProjectNames => ({
  batchBranch: form,
  refs: form,
  outsideLine: form,
  marks: form,
});
export const APP_NAMES: ProjectNames = all("app");

const BATCH_BRANCH: Record<NameForm, string> = {
  app: "infinitary-batch/",
  neutral: "merge-batch/",
};
const REFS: Record<NameForm, string> = {
  app: "refs/infinitary/",
  neutral: "refs/merge-batch/",
};
const OUTSIDE_LINE: Record<NameForm, string> = {
  app: "Infinitary-Outside-Pull-Request",
  neutral: "Outside-Pull-Request",
};
const BATCH_STORIES: Record<NameForm, string> = {
  app: "<!-- infinitary-batch-stories -->",
  neutral: "<!-- batch-stories -->",
};
const STORY: Record<NameForm, string> = {
  app: "<!-- infinitary-story:",
  neutral: "<!-- change-story:",
};

/**
 * What, in a project's own files, shows each name's `app` form is in use there, as extended
 * regular expressions. A rule may write a name as a pattern without its slash, or look for a mark's
 * words without the comment around them.
 */
export const NAMES_IN_FILES: Readonly<Record<NamePlace, string>> = {
  batchBranch: "infinitary-batch([^[:alnum:]-]|$)",
  refs: "refs/infinitary([^[:alnum:]-]|$)",
  outsideLine: OUTSIDE_LINE.app,
  marks: "infinitary-(batch-stories|story)",
};

/**
 * The names a project's next batch, ref, merge line and comment take. With the setting on, each
 * is neutral but those its own files were last read using; until its files were read once, all
 * keep the app's form, since a check that starts on one would stop without a word.
 */
export function namesOf(repo: Pick<RepoView, "neutralNames"> | null | undefined): ProjectNames {
  const setting = repo?.neutralNames;
  if (!setting?.on || !setting.read) return APP_NAMES;
  const names: Record<NamePlace, NameForm> = { ...all("neutral") };
  for (const place of setting.read.kept) names[place] = "app";
  return names;
}

/** The app's own name in one place, as a person finds it in their project's files. */
export function appNameIn(place: NamePlace): string {
  const names: Record<NamePlace, string> = {
    batchBranch: BATCH_BRANCH.app,
    refs: REFS.app,
    outsideLine: OUTSIDE_LINE.app,
    marks: "infinitary-story",
  };
  return names[place];
}

/** Whether a project keeps Infinitary's name out of what the app writes where it lives. */
export function neutralNamesOn(repo: Pick<RepoView, "neutralNames"> | null | undefined): boolean {
  return repo?.neutralNames?.on === true;
}

/** The batch branch start `name` takes, in either form, which no task's branch may. */
export function batchBranchStart(name: string): string | undefined {
  return Object.values(BATCH_BRANCH).find((start) => `${name}/`.startsWith(start));
}

const BATCH_ID = /^[0-9a-f]{8}$/;

export function batchBranchName(form: NameForm, id: string): string {
  return `${BATCH_BRANCH[form]}${id}`;
}

/**
 * The form of a batch branch's name, or undefined for any other branch. A neutral start is a
 * plain word a teammate may use, so only the exact shape the app writes is read as a batch.
 */
export function batchBranchForm(branch: string): NameForm | undefined {
  if (branch.startsWith(BATCH_BRANCH.app)) return "app";
  return branch.startsWith(BATCH_BRANCH.neutral) &&
    BATCH_ID.test(branch.slice(BATCH_BRANCH.neutral.length))
    ? "neutral"
    : undefined;
}

export function isBatchBranch(branch: string | null | undefined): boolean {
  return Boolean(branch) && batchBranchForm(branch as string) !== undefined;
}

/** The start of the batch branches the app may find by their pattern alone: only it writes them. */
export const OWN_BATCH_BRANCH_PATTERN = `${BATCH_BRANCH.app}*`;

/** The ref a practice version of the next batch is published under, where the project lives. */
export function practiceRef(form: NameForm, id: string): string {
  return `${REFS[form]}practice/${id}`;
}

/** The start of the ref the waiting batch's commits are sent to ahead of its start. */
export function waitingRefStart(form: NameForm): string {
  return `${REFS[form]}waiting/`;
}

export function isWaitingRef(ref: string): boolean {
  return ref.startsWith(waitingRefStart("app")) || ref.startsWith(waitingRefStart("neutral"));
}

/** The line that names the outside pull request a merge commit carries. */
export function outsideLine(form: NameForm, project: string, number: number | undefined): string {
  return `${OUTSIDE_LINE[form]}: ${project}#${number}`;
}

const OUTSIDE = new RegExp(
  `^(?:(${OUTSIDE_LINE.app})|${OUTSIDE_LINE.neutral}): [^\\s/]+/[^\\s#]+#[1-9][0-9]*$`,
);

/** The form of the last line of a merge commit's words that names an outside pull request, if any. */
export function outsideLineForm(message: string): NameForm | undefined {
  for (const line of message.split("\n").reverse()) {
    const found = OUTSIDE.exec(line.trimEnd());
    if (found) return found[1] ? "app" : "neutral";
  }
  return undefined;
}

/**
 * The first line of each of the app's own comments on a batch's pull request that carry the
 * stories its description cannot hold (docs/forge.md, "Batches of your own"): how the app finds
 * them again to rewrite or delete them as the batch changes.
 */
export function batchStoriesMark(form: NameForm): string {
  return BATCH_STORIES[form];
}
export const BATCH_STORIES_MARKS: readonly string[] = [BATCH_STORIES.app, BATCH_STORIES.neutral];

/**
 * The hidden lines around a story in a fork review's story comment, and in a description an
 * older version of the app wrote; a new description carries none (docs/forge.md, the saved-story
 * publisher).
 */
export function storyMarks(form: NameForm, taskId: string): { start: string; end: string } {
  if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error("Invalid story task identity.");
  return { start: `${STORY[form]}${taskId}:start -->`, end: `${STORY[form]}${taskId}:end -->` };
}

/** Both forms of one task's story marks, the app's first. */
export function bothStoryMarks(taskId: string): { start: string; end: string }[] {
  return [storyMarks("app", taskId), storyMarks("neutral", taskId)];
}

/** Whether a comment's words hold a story the app wrote, under either form. */
export function holdsStory(words: string | null | undefined): boolean {
  return Boolean(words?.includes(STORY.app) || words?.includes(STORY.neutral));
}

/** Whether a comment opens with one of these marks. */
export function opensWithMark(body: string | null | undefined, marks: readonly string[]): boolean {
  return typeof body === "string" && marks.some((mark) => body.startsWith(mark));
}
