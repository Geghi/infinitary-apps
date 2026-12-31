import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.mock("../workspace/gitProcess", async (importOriginal) =>
  (await import("../../../tests/helpers/trackedGit")).trackedGitProcess(importOriginal),
);
vi.setConfig({ testTimeout: 15_000 });
fakeCrewTimersEachTest();

/**
 * Intent: #2613, a takeover names each task whose commits did not arrive.
 * It reads them from the record, which counted only commits past a pull
 * request's version, so a pushed branch with no pull request had none.
 */
describe("the unpushed commits of a pushed branch with no pull request", () => {
  it("are on the record once the turn that made them ends, and leave it once pushed", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate, { realWorkspace: true });
    const project = gitRepo("meter");
    const bare = scratchDir("infinitary-origin-");
    execFileSync("git", ["init", "--bare", "--quiet", bare]);
    execFileSync("git", ["-C", project.dir, "remote", "add", "origin", bare]);
    execFileSync("git", ["-C", project.dir, "push", "--quiet", "origin", "main"]);
    const { repo } = await h.repos.setup({ kind: "adopt", path: project.dir, name: "meter" });
    const { taskId, started } = await h.supervisor.intake.commission({
      title: "Ship the meter",
      intent: intentOf("Ship the meter fix"),
      repoId: repo.id,
    });
    await started;
    await tick();
    const { worktreeDir, branch } = h.tasks.get(taskId) ?? {};
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-C", worktreeDir as string, "-c", "user.name=T", "-c", "user.email=t@localhost", ...args],
        { encoding: "utf8" },
      ).trim();
    const commit = (message: string) => {
      git("commit", "--quiet", "--allow-empty", "-m", message);
      return git("rev-parse", "HEAD");
    };
    const pushed = commit("fix: read the meter");
    git("push", "--quiet", "origin", branch as string);
    const later = [commit("fix: the night reading"), commit("fix: the day reading")];
    const unpushed = () => h.tasks.get(taskId)?.delivery?.unpushed;

    await endTurn(crewmate, taskId, "Two more commits to push.");
    await vi.waitFor(() =>
      expect(unpushed()).toEqual({ pushed, head: later[1], commits: [later[1], later[0]] }),
    );

    git("push", "--quiet", "origin", branch as string);
    await h.supervisor.steer.steerCrewmate(taskId, "Go on.");
    await tick();
    await endTurn(crewmate, taskId, "Pushed.");
    await vi.waitFor(() => expect(unpushed()).toBeUndefined());
  });
});
