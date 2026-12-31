import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apartExec } from "../../../tests/helpers/apartExec";
import { freePort, gitRouteHere } from "../../../tests/helpers/containersHere";
import { type GitHttpHost, startGitHttpHost } from "../../../tests/helpers/gitHttpHost";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CloudStandIn, KEY } from "../../../tests/worker-environments/cloudStandIn";
import { configureGitRoute } from "../hostEnv";
import { CloudConnectionStore } from "../storage/cloudConnectionStore";
import { CloudSpendingStore } from "../storage/cloudSpendingStore";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import { git } from "../workspace/git";
import { configureInsideCopies } from "../workspace/insideCopy";
import { makeTaskClone, syncTaskClone } from "../workspace/taskClone";
import { cloudHosts } from "./cloudDriver";
import type { MachineHooks } from "./cloudMachines";
import { TaskEnvironments, TasksStay } from "./taskEnvironments";

/**
 * A task at a cloud provider from open to close (INF-18980's goal: "Destroy
 * and lease expiry are proven, so nothing keeps billing after a task closes",
 * and INF-18770's approved plan: the copy "lives inside the environment and
 * returns as a git commit"). The driver, the gate, the spending store and the
 * streams are the real ones, over E2B's published requests answered here
 * (`cloudStandIn.ts`), whose machine is a folder of its own on this computer.
 */

// Integration budget (docs/test-cohorts.md): real git over a real stream, some hundred processes a test.
vi.setConfig({ testTimeout: 60_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const TASK = "t1";
/** Two accounts at E2B, whose machines the stand-in keeps together. */
const ACCOUNTS = ["e2b", "e2b-2"];
const ME = ["-c", "user.name=Crew", "-c", "user.email=crew@example.test"];

let root: string;
let standIn: CloudStandIn;
let address: string;
let db: AppDatabase;
let spending: CloudSpendingStore;
let opened: TaskEnvironments[];
let hooks: MachineHooks;
/** The key the app holds. */
let key: string;
/** How often the provider has answered the driver. */
let answers: number;
/** Why the task may start nowhere now, as the account's own rules say. */
let barred: string | undefined;
/** The account a new task starts in. */
let first: string;
/** The one a new task starts in from the moment any account is asked. */
let next: string | undefined;
/** The accounts whose key was used, in turn. */
let asked: string[];
/** Holds how often the provider and its machines can still be reached, while a test counts that. */
let reach: string;
/** The app's git endpoint, for a task's key alone. */
let endpoint: GitHttpHost;

beforeEach(async () => {
  const scratch = realpathSync(scratchDir("cloud-task-"));
  root = join(scratch, "a folder");
  reach = join(root, "reach");
  // What a command still ending leaves goes with the test's own folder.
  vi.stubEnv("TMPDIR", scratch);
  opened = [];
  key = KEY;
  answers = 0;
  barred = undefined;
  first = "e2b";
  next = undefined;
  asked = [];
  mkdirSync(join(root, "scripts/drivers"), { recursive: true });
  symlinkSync(resolve("worker-environments/helpers"), join(root, "scripts/helpers"));
  endpoint = await startGitHttpHost((sent) => sent === `Basic ${btoa("infinitary:the-tasks-key")}`);
  endpoint.setRoot(join(root, "hosted"));
  const { port } = new URL(endpoint.origin);
  standIn = new CloudStandIn(machinesHere(port, String(await freePort())));
  address = await standIn.open(join(root, "ssh"));
  db = openInMemoryDatabase();
  spending = new CloudSpendingStore(db);
  const accounts = new CloudConnectionStore(db);
  for (const id of ACCOUNTS) accounts.add({ id, provider: "e2b", ref: id });
  writeFileSync(join(root, "key"), "the-tasks-key\n");
  gitRouteHere(Number(port), join(root, "key"));
});

afterEach(async () => {
  for (const one of opened) one.dispose();
  configureInsideCopies(undefined);
  configureGitRoute(undefined);
  await standIn.close();
  await endpoint.close();
  db.close();
  vi.unstubAllEnvs();
});

/**
 * The stand-in's container runtime, whose machines are folders here
 * (`apartExec`). The driver's words come through the stream and not on the
 * command line, so they are turned as they are read. A machine has a loopback
 * of its own, so the app's `port` is `inside` there.
 */
function machinesHere(port: string, inside: string): string {
  const outside = join(root, "tasks");
  const exec = join(root, "machine.sh");
  apartExec(exec, outside);
  const runtime = join(root, "runtime");
  // The bracket keeps apartExec from turning this name too.
  const read = `base64 -d | sed 's#${outside.slice(0, -1)}[s]#${outside}#g; s#:${port}/#:${inside}/#g; s#'${port}'#'${inside}'#g')`;
  const lines = [
    "#!/bin/sh",
    '[ "$1" = exec ] || exit 0',
    `if [ -f ${quoted(reach)} ]; then left=$(cat ${quoted(reach)}); [ "$left" -gt 0 ] || exit 255; echo $((left - 1)) >${quoted(reach)}; fi`,
    "shift",
    '[ "$1" != -i ] || shift',
    "name=$1; shift; count=$#",
    "for word do",
    `  case $word in *'base64 -d)'*) word="\${word%%base64 -d)*}"${quoted(read)}"\${word#*base64 -d)}" ;; esac`,
    '  set -- "$@" "$word"',
    "done",
    'shift "$count"',
    `exec /bin/sh ${quoted(exec)} "$name" -- "$@"`,
    "",
  ];
  writeFileSync(runtime, lines.join("\n"), { mode: 0o755 });
  return runtime;
}
const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

/** The app's side, as it is after a start: what the last one knew of a machine it asks the provider for. */
function environments(): TaskEnvironments {
  for (const one of opened) one.dispose();
  const stateDir = join(root, "state");
  const made = new TaskEnvironments({
    stateDir,
    scriptsDir: join(root, "scripts"),
    owner: "this-app",
    folderOf: (taskId) => join(root, "tasks", taskId),
    runsInside: () => true,
    cloud: {
      connections: () => ACCOUNTS,
      name: () => "E2B",
      refusal: () => undefined,
      choose: () => {
        if (barred) throw new Error(barred);
        return first;
      },
      hosts: (connection, given) => {
        hooks = given;
        return cloudHosts({
          provider: "e2b",
          connection,
          stateDir,
          execScript: resolve("worker-environments/drivers/cloud/exec.sh"),
          owner: "this-app",
          withKey: async (call) => {
            asked.push(connection);
            if (existsSync(reach)) {
              const left = Number(readFileSync(reach, "utf8"));
              if (left <= 0) throw new Error("the provider cannot be reached");
              writeFileSync(reach, `${left - 1}\n`);
            }
            first = next ?? first;
            const answer = await call(key);
            answers++;
            return answer;
          },
          spending,
          refusal: () => barred,
          leaseMinutes: () => 15,
          hooks: given,
          address,
        });
      },
    },
  });
  opened.push(made);
  configureInsideCopies((taskId) => made.copyInside(taskId));
  return made;
}

async function project() {
  const repo = join(root, "website");
  mkdirSync(repo);
  await git(repo, ["init", "--quiet", "-b", "main"]);
  writeFileSync(join(repo, "page.html"), "<p>Before</p>\n");
  await git(repo, ["add", "-A"]);
  await git(repo, [...ME, "commit", "--quiet", "-m", "base"]);
  await git(repo, ["branch", "inf/task"]);
  const folder = join(root, "tasks", TASK);
  const cwd = join(folder, "copy");
  const evidence = join(folder, "evidence");
  mkdirSync(evidence, { recursive: true });
  await makeTaskClone({ cwd, repoDir: repo, branch: "inf/task", taskId: TASK });
  const task = { taskId: TASK, runtime: "cloud" as const, cwd, folders: [evidence] };
  const commits = () => git(repo, ["log", "--format=%s", "main..inf/task"]);
  return { task, cwd, evidence, commits };
}

/** The app's own record of the task's machine and of the account it is in. */
const record = () =>
  JSON.parse(readFileSync(join(root, "tasks", TASK, "environment.json"), "utf8")) as {
    id: string;
    connection: string;
  };

async function run(enter: string, command: string, cwd: string): Promise<string> {
  const child = spawn(enter, ["-c", `{ ${command}\n} 2>&1`], {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: "Crew",
      GIT_AUTHOR_EMAIL: "crew@example.test",
      GIT_COMMITTER_NAME: "Crew",
      GIT_COMMITTER_EMAIL: "crew@example.test",
    },
  });
  const ended = new Promise((done) => child.once("close", done));
  const out = await text(child.stdout);
  expect(await ended, out).toBe(0);
  return out;
}

/** What git inside gets from a code host, by the app's own route. */
async function fetched(enter: string, cwd: string): Promise<string> {
  const hosted = join(root, "hosted/forge/github.com/someone");
  if (!existsSync(hosted)) {
    mkdirSync(hosted, { recursive: true });
    await git(hosted, ["clone", "--quiet", "--bare", join(root, "website"), "website.git"]);
  }
  const from = "https://github.com/someone/website.git";
  return run(enter, `git fetch -q ${from} main && git log -1 --format=%s FETCH_HEAD`, cwd);
}

/** Its lease ends: the work comes home, and then the provider stops it. */
async function leaseEnds(): Promise<void> {
  await hooks.rest(record().id, () => true);
  const [machine] = standIn.machines.values();
  if (machine) {
    await standIn.stop(machine);
    machine.endsAt = Date.now();
  }
  standIn.calls.length = 0;
}
const machineStarts = () => standIn.calls.filter((call) => call.endsWith("/connect"));

describe.skipIf(process.platform === "win32")("a task at a cloud provider", () => {
  it("has its work home before its machine stops, and is read and closed then without starting it", async () => {
    const { task, cwd, evidence, commits } = await project();
    const { enter } = await environments().open(task);
    await run(
      enter,
      `echo '<p>After</p>' >page.html; git commit -qam inside; echo shot >'${evidence}/shot.png'`,
      cwd,
    );
    expect(readFileSync(join(cwd, "page.html"), "utf8")).toBe("<p>Before</p>\n");
    await leaseEnds();

    const next = environments();
    await next.open(task);
    await syncTaskClone(cwd);
    expect(await commits()).toBe("inside");
    expect(readFileSync(join(evidence, "shot.png"), "utf8")).toBe("shot\n");
    expect(machineStarts()).toEqual([]);

    await next.close(TASK);
    expect(machineStarts()).toEqual([]);
    expect(standIn.machines.size).toBe(0);
  });

  // INF-23026's approved design: "A project's code goes only to a connected provider that is not
  // paused and serves it by Use on. A yes the captain clicked must also name that provider."
  it("asks the provider for nothing while no account may take the task", async () => {
    const { task } = await project();
    barred = "not yet";
    await expect(environments().open(task)).rejects.toThrow("not yet");
    expect(standIn.calls).toEqual([]);
    barred = undefined;
    await environments().open(task);
    expect(standIn.machines.size).toBe(1);
  });

  // INF-23026's approved design: "A started task keeps its provider."
  it("stays in its account though another comes first since", async () => {
    const { task, cwd } = await project();
    const { enter } = await environments().open(task);
    await run(enter, "echo here >note.txt", cwd);
    const machines = [...standIn.machines.keys()];
    first = "e2b-2";
    const again = await environments().open(task);
    expect(await run(again.enter, "cat note.txt", cwd)).toBe("here\n");
    expect(record().connection).toBe("e2b");
    expect([...standIn.machines.keys()]).toEqual(machines);
  });

  // INF-23026's approved design: "If a provider fails while starting, never move to the next."
  it("does not start in the next account when the first one's provider fails", async () => {
    const { task } = await project();
    key = "a key the provider refuses";
    next = "e2b-2";
    await expect(environments().open(task)).rejects.toThrow();
    expect(new Set(asked)).toEqual(new Set(["e2b"]));
    expect(standIn.machines.size).toBe(0);
  });

  // INF-23026's approved design, Remove: "brings their work home, deletes the sandboxes, then forgets
  // the key"; its tasks go on in the next account.
  it("has its work home when the person removes its account, and goes on in another", async () => {
    const { task, cwd, commits } = await project();
    const app = environments();
    const { enter, inside } = await app.open(task);
    await run(enter, "git commit -q --allow-empty -m first", cwd);
    const [before] = standIn.machines.keys();
    first = "e2b-2";
    await app.leave("e2b", [TASK], false);
    expect(await commits()).toBe("first");
    expect(standIn.machines.size).toBe(0);

    const log = await inside?.start(["git", "-C", cwd, "log", "-1", "--format=%s"]);
    expect(log && (await text(log.child.stdout as Readable))).toBe("first\n");
    expect([...standIn.machines.keys()]).not.toContain(before);
    expect(standIn.machines.size).toBe(1);
    expect(record().connection).toBe("e2b-2");
  });

  it("keeps the machine and its record when its work could not come home as the account was removed", async () => {
    const { task, cwd, commits } = await project();
    const app = environments();
    const { enter } = await app.open(task);
    await run(enter, "git commit -q --allow-empty -m first", cwd);
    key = "a key the provider refuses";
    await expect(app.leave("e2b", [TASK], true)).rejects.toThrow(TasksStay);
    expect(standIn.machines.size).toBe(1);
    key = KEY;
    await app.close(TASK);
    expect(await commits()).toBe("first");
  });

  it("starts again with the crewmate's next command, whose work is brought home before the close destroys it", async () => {
    const { task, cwd, commits } = await project();
    const { enter } = await environments().open(task);
    await run(enter, "git commit -q --allow-empty -m first", cwd);
    await leaseEnds();

    const next = environments();
    const again = await next.open(task);
    await run(again.enter, "git commit -q --allow-empty -m second", cwd);
    expect(machineStarts()).toHaveLength(1);
    await next.close(TASK);
    expect(await commits()).toBe("second\nfirst");
    expect(standIn.machines.size).toBe(0);
  });

  // Found in review: E2B freezes a machine with its programs, so git's relay from before still held its port.
  it("fetches with git after its machine woke with the old relay still running", async () => {
    const { task, cwd } = await project();
    const first = await environments().open(task);
    expect(await fetched(first.enter, cwd)).toBe("base\n");
    await leaseEnds();
    const { enter } = await environments().open(task);
    expect(await fetched(enter, cwd)).toBe("base\n");
    expect(machineStarts()).toHaveLength(1);
  });

  it("fetches with git again after its stream was cut with the old relay still running", async () => {
    const { task, cwd } = await project();
    const { enter } = await environments().open(task);
    const [machine] = standIn.machines.values();
    if (machine) standIn.cutStreams(machine);
    // The app starts the relay again after a moment, and until then a fetch fails.
    await expect
      .poll(() => fetched(enter, cwd).catch(() => "not yet"), { timeout: 20_000, interval: 500 })
      .toBe("base\n");
  });

  // Found in the app's trial at boat.dev, where a fetch sent just after a stop at the provider never ended.
  it("starts a machine its provider stopped early with the crewmate's next command, git's route with it", async () => {
    const { task, cwd } = await project();
    const { enter } = await environments().open(task);
    expect(await fetched(enter, cwd)).toBe("base\n");
    const [machine] = standIn.machines.values();
    // Asked about it any sooner, the app would find it running and renew its lease in time.
    if (machine) await standIn.stop(machine);
    answers = 0;
    // The relay's stream ends with the machine, and the app asks the provider why.
    await expect.poll(() => answers, { timeout: 5_000 }).toBeGreaterThan(0);
    expect(await fetched(enter, cwd)).toBe("base\n");
    expect(machineStarts()).toHaveLength(1);
  });

  // Found in the app's trial at E2B: the way in named a socket that ended with the app that wrote it.
  it("runs a task's stop inside for a close after the app started again, and keeps what it wrote", async () => {
    const { task, cwd, evidence } = await project();
    await environments().open(task);
    const closing = await environments().closing(TASK);
    await run(closing?.enter as string, `echo stopped >'${evidence}/stop.txt'`, cwd);
    await closing?.close();
    expect(readFileSync(join(evidence, "stop.txt"), "utf8")).toBe("stopped\n");
    expect(standIn.machines.size).toBe(0);
  });

  it("is destroyed at the next start of the app, its work home first, when its close could not reach the provider", async () => {
    const { task, cwd, commits } = await project();
    const first = environments();
    const { enter } = await first.open(task);
    await run(enter, "git commit -q --allow-empty -m inside", cwd);
    key = "a key the provider refuses";
    await expect(first.close(TASK)).rejects.toThrow();
    expect(await environments().sweep(() => false)).toEqual(["cloud"]);
    expect(standIn.machines.size).toBe(1);
    key = KEY;
    expect(await environments().sweep(() => false)).toEqual([]);
    expect(await commits()).toBe("inside");
    expect(standIn.machines.size).toBe(0);
  });
});

/**
 * A task that leaves its sandbox for the first mate's computer. The goal's
 * checks "by machine across cases": "the commits and files after the move are
 * the ones the sandbox held; the sandbox is deleted only after they arrived."
 */
describe.skipIf(process.platform === "win32")("a task that leaves its cloud sandbox", () => {
  /** Work a crewmate may leave behind at a pause, each a command that makes it. */
  const KINDS: Record<string, (evidence: string) => string> = {
    commit: () => "echo '<p>Committed</p>' >about.html; git add about.html; git commit -qm about",
    edit: () => "echo '<p>Edited</p>' >page.html",
    staged: () => "echo '<p>Staged</p>' >staged.html; git add staged.html",
    new: () =>
      "mkdir -p 'new folder'; printf 'a\\000b' >'new folder/a b.bin'; chmod +x 'new folder/a b.bin'; ln -s 'a b.bin' 'new folder/link'",
    deleted: () => "git rm -q --cached old.html; rm old.html",
    evidence: (evidence) => `echo shot >'${evidence}/shot.png'`,
  };
  /** Every file git does not ignore, whole, with the commit, the index and the task's evidence. */
  const held = (evidence: string) =>
    [
      "git log --format='%H %s'",
      "git status --porcelain=v1 -uall",
      "git ls-files -s",
      `for path in $(git ls-files -co --exclude-standard | tr ' ' '?') '${evidence}'/*; do`,
      '  [ -e "$path" ] || continue',
      '  if [ -L "$path" ]; then echo "link $path $(readlink "$path")"',
      '  else [ -x "$path" ] && printf "runs "; echo "$path $(git hash-object --no-filters "$path")"; fi',
      "done",
    ].join("\n");
  const here = (cwd: string, evidence: string) => run("/bin/sh", held(evidence), cwd);

  async function sandbox() {
    const made = await project();
    const app = environments();
    const { enter } = await app.open(made.task);
    await run(enter, "echo old >old.html; git add old.html; git commit -qm old", made.cwd);
    return { ...made, app, enter };
  }

  it("brings home exactly what the sandbox holds, for every combination of the work it can hold", async () => {
    const { cwd, evidence, app, enter } = await sandbox();
    const base = (await run(enter, "git rev-parse HEAD", cwd)).trim();
    const kinds = Object.entries(KINDS);
    for (let set = 0; set < 2 ** kinds.length; set++) {
      const chosen = kinds.filter((_, at) => set & (1 << at));
      const make = chosen.map(([, command]) => `${command(evidence)}\n`).join("");
      // From nothing each time, so what an earlier combination brought here must go again.
      const inside = await run(
        enter,
        `git reset -q --hard ${base}; git clean -qfd; rm -f '${evidence}'/*\n${make}${held(evidence)}`,
        cwd,
      );
      await app.bringHome(TASK);
      const name = chosen.map(([kind]) => kind).join(" and ") || "nothing";
      expect(await here(cwd, evidence), name).toBe(inside);
    }
  }, 240_000);

  it("has the work here or in the sandbox wherever the move is cut off, and ends with it here", async () => {
    const { task, cwd, evidence, app: first } = await sandbox();
    let app = first;
    let cut = true;
    let at = 0;
    for (; cut; at++) {
      const { enter } = await app.open(task);
      const work = `echo ${at} >page.html; echo ${at} >staged.html; git add staged.html; echo ${at} >'${evidence}/shot.png'`;
      const make = `${work}; git commit -q --allow-empty -m 'step ${at}'\necho after >>page.html`;
      const inside = await run(enter, `${make}\n${held(evidence)}`, cwd);
      /** What was here each time the app took the work to be home, just before the sandbox was left. */
      const home: string[] = [];
      const move = async () => {
        if (existsSync(join(root, "tasks", TASK, "environment.json"))) {
          await app.bringHome(TASK);
          home.push(await here(cwd, evidence));
          await app.leaveCloud(TASK);
        }
        await app.deleteLeft(TASK);
      };
      writeFileSync(reach, `${at}\n`);
      cut = await move().then(
        () => false,
        () => true,
      );
      // Whatever was cut off, one of the two sides has all of it.
      if (standIn.machines.size === 0)
        expect(await here(cwd, evidence), `deleted after ${at}`).toBe(inside);
      rmSync(reach);
      if (at % 2) app = environments();
      await move();
      expect(new Set(home), `home after ${at}`).toEqual(new Set([inside]));
      expect(standIn.machines.size, `machines after ${at}`).toBe(0);
      expect(await here(cwd, evidence), `ended after ${at}`).toBe(inside);
    }
    expect(at).toBeGreaterThan(4);
  }, 240_000);

  it("stays in the sandbox while a merge or a rebase is under way there", async () => {
    const { cwd, evidence, app, enter } = await sandbox();
    await run(
      enter,
      "git checkout -qb side; echo side >page.html; git commit -qam side; git checkout -q -; echo ours >page.html; git commit -qam ours",
      cwd,
    );
    for (const [start, stop] of [
      ["git merge -q side", "git merge --abort"],
      ["git merge -q -s ours --no-commit side", "git merge --abort"],
      ["git rebase -q side", "git rebase --abort"],
      ["git cherry-pick side", "git cherry-pick --abort"],
    ] as const) {
      await run(enter, `${start} || true`, cwd);
      await expect(app.bringHome(TASK), start).rejects.toThrow(
        "its working copy is in the middle of a merge, rebase or similar",
      );
      const inside = await run(enter, `${stop}\n${held(evidence)}`, cwd);
      await app.bringHome(TASK);
      expect(await here(cwd, evidence), stop).toBe(inside);
    }
  });

  it("says so when the sandbox is gone with work in it", async () => {
    const { task, cwd, app, enter } = await sandbox();
    await run(enter, "echo lost >page.html", cwd);
    standIn.machines.clear();
    await expect(app.bringHome(TASK)).rejects.toThrow("its cloud sandbox is gone");
    // Its next turn works from what is here, and that one can leave.
    await app.open(task);
    await app.bringHome(TASK);
    await app.leaveCloud(TASK);
    await app.deleteLeft(TASK);
    expect(standIn.machines.size).toBe(0);
  });
});
