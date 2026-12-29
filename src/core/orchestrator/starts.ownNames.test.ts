import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { Runbooks } from "../runbooks/runbooks";
import { seedTask } from "../tasks/seedTask";
import { nameTaskBranch } from "../workspace/taskBranches";

// The starts chain real git and are not about the utility-QoS clamp, so what the product spawns
// runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// Intent: INF-23041, "the fixed name of a task nobody named also follows a person's own naming
// words, which it ignores today". The model that reads those words is a stand-in, so this holds
// what the app does with an answer, never how well a model reads a team's rules.

const RULES =
  "Name a branch feature/ plus the task's key and a few words, such as feature/MET-12-dates.";

/** The bundled runbooks with one of the person's own, on, that replaces the naming one. */
function ownNamingBooks(): Runbooks {
  const dir = join(scratchDir("infinitary-own-naming-"), "team-names");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "guide.md"), `# Team names\n\n${RULES}\n`);
  writeFileSync(
    join(dir, "runbook.json"),
    JSON.stringify({
      id: "team-names",
      name: "Team names",
      description: "How this team names its branches.",
      author: "Team",
      version: "1.0.0",
      replaces: "naming",
      firstmate: "guide.md",
    }),
  );
  const states: Record<string, boolean> = {};
  const books = new Runbooks(
    join(__dirname, "../../../resources/runbooks"),
    {
      getRunbookStates: () => states,
      setRunbookStates: (next: Record<string, boolean>) => {
        Object.assign(states, next);
      },
    },
    () => [dir],
  );
  books.set("team-names", true);
  return books;
}

type Answer = { text: string } | { failed: string };

/** A new task in a project, started with these runbooks and this model answer. */
async function started(
  options: { own?: boolean; answer?: Answer; branch?: string; taken?: readonly string[] } = {},
) {
  const answerJson = vi.fn(
    async (_caller: unknown, _instruction: string, _text: string): Promise<Answer> =>
      options.answer ?? { failed: "no model" },
  );
  const { supervisor, repos, tasks, workspace } = setup(fakeCrewmate(), {
    answerJson,
    ...(options.own === false ? {} : { runbooks: ownNamingBooks() }),
  });
  vi.mocked(workspace.taskBranchName).mockImplementation(async (taskId, _repoDir, stem) =>
    nameTaskBranch({
      taskId,
      repoDir: undefined,
      ...stem,
      savedByAnother: (name) => options.taken?.includes(name) ?? false,
    }),
  );
  const dir = scratchDir("infinitary-own-naming-project-");
  execFileSync("git", ["-C", dir, "init", "--initial-branch=main"]);
  const { repo } = await repos.setup({ kind: "adopt", path: dir, name: "dates" });
  const taskId = "read-dates";
  seedTask(tasks, {
    id: taskId,
    title: "Read dates with a time zone",
    repoId: repo.id,
    status: "queued",
    startPolicy: "on-request",
    ...(options.branch ? { shape: { kind: "fix", branch: options.branch } } : {}),
  });
  expect(await supervisor.starts.startQueuedNow(taskId)).toContain("is starting.");
  await tick();
  return { answerJson, taskId, saved: () => tasks.get(taskId)?.shape?.branch, workspace };
}

const named = (branch: string): Answer => ({ text: JSON.stringify({ branch }) });

describe("the branch of a task nobody named", () => {
  it("follows the person's own naming words, and keeps that name on the record", async () => {
    const at = await started({ answer: named("feature/MET-12-dates") });
    expect(at.answerJson).toHaveBeenCalledTimes(1);
    expect(at.answerJson.mock.calls[0]?.[2]).toContain(RULES);
    expect(at.saved()).toBe("feature/MET-12-dates");
    expect(vi.mocked(at.workspace.createTaskWorktree).mock.calls[0]?.[4]).toMatchObject({
      name: "feature/MET-12-dates",
    });
  });

  it.each([
    ["no model answers", { failed: "no model" }],
    ["the rules name no branch", named("")],
    ["git takes no such name", named("feature/two words")],
    ["the name is a batch's", named("merge-batch/dates")],
    ["the answer is not JSON", { text: "feature/MET-12-dates" }],
  ] satisfies [string, Answer][])("keeps the built-in name where %s", async (_when, answer) => {
    const at = await started({ answer });
    expect(at.saved()).toBe(`inf/read-dates-with-a-time-zone-${at.taskId.slice(0, 4)}`);
  });

  it("keeps the built-in name where another task has the one the words give", async () => {
    const at = await started({
      answer: named("feature/MET-12-dates"),
      taken: ["feature/MET-12-dates"],
    });
    expect(at.saved()).toBe(`inf/read-dates-with-a-time-zone-${at.taskId.slice(0, 4)}`);
  });

  it("asks no model where the built-in naming stands, or where the task was given a name", async () => {
    const builtIn = await started({ own: false, answer: named("feature/other") });
    expect(builtIn.answerJson).not.toHaveBeenCalled();
    const given = await started({ branch: "fix/dates", answer: named("feature/other") });
    expect(given.answerJson).not.toHaveBeenCalled();
    expect(given.saved()).toBe("fix/dates");
  });
});
