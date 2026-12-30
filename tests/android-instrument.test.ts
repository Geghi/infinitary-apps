import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEVICE_RUN,
  deviceScript,
  instrumentPassed,
  instrumentReport,
  readInstrumentOutput,
} from "../scripts/android-instrument.ts";
import { failureLines, runUnfinished } from "../scripts/android-journeys.ts";
import { scratchDir } from "./helpers/scratchDirs";

// The ask (INF-16480's answer, "let journeys run through a drop"): each class runs on the emulator detached from the adb
// link, and the runner reads its result from `am instrument -r`'s raw output once the run is done. The capture is that
// output from a hosted runner (tests/fixtures/android-journeys/README.md).
const sceneTier = "com.getinfinitary.app.journeys.SceneTierJourney";
const capture = readFileSync(
  new URL("./fixtures/android-journeys/scene-tier-instrument.txt", import.meta.url),
  "utf8",
);

const quitLog = fileURLToPath(
  new URL("./fixtures/android-journeys/bridge-port-taken.log", import.meta.url),
);

describe("a class's raw instrumentation output", () => {
  it("reads each test's outcome and its stack whole", () => {
    const run = readInstrumentOutput(capture);
    expect(run.runFailure).toBeUndefined();
    expect(run.tests.map(({ className, name, code }) => ({ className, name, code }))).toEqual([
      { className: sceneTier, name: "theSceneHoldsItsTierLevelOnTheEmulatorShape", code: -2 },
    ]);
    expect(run.tests[0]!.stack?.split("\n")).toEqual([
      "java.lang.AssertionError: Home never showed after joining",
      "\tat org.junit.Assert.fail(Assert.java:89)",
      "\tat org.junit.Assert.assertTrue(Assert.java:42)",
      "\tat org.junit.Assert.assertNotNull(Assert.java:713)",
      "\tat com.getinfinitary.app.journeys.Journey.reach(Journey.kt:286)",
      "\tat com.getinfinitary.app.journeys.Journey.reach$default(Journey.kt:285)",
      "\tat com.getinfinitary.app.journeys.Journey.join(Journey.kt:185)",
      "\tat com.getinfinitary.app.journeys.Journey.join$default(Journey.kt:183)",
      "\tat com.getinfinitary.app.journeys.SceneTierJourney.theSceneHoldsItsTierLevelOnTheEmulatorShape(SceneTierJourney.kt:52)",
      "",
    ]);
    expect(instrumentPassed(run)).toBe(false);
  });

  it("writes a report whose failure lines name the failed test and the journey's line", () => {
    const report = instrumentReport(sceneTier, readInstrumentOutput(capture));
    const lines = failureLines(sceneTier, [report]);
    expect(lines[0]).toBe(`${sceneTier}.theSceneHoldsItsTierLevelOnTheEmulatorShape failed:`);
    expect(lines).toContain("  java.lang.AssertionError: Home never showed after joining");
    expect(lines).toContain(
      "  \tat com.getinfinitary.app.journeys.SceneTierJourney.theSceneHoldsItsTierLevelOnTheEmulatorShape(SceneTierJourney.kt:52)",
    );
    expect(runUnfinished(sceneTier, [report])).toBe(false);
  });

  it("reads the same run passing once its test reported 0", () => {
    const passing = capture.replace(
      "INSTRUMENTATION_STATUS_CODE: -2",
      "INSTRUMENTATION_STATUS_CODE: 0",
    );
    expect(instrumentPassed(readInstrumentOutput(passing))).toBe(true);
  });

  it("calls a run cut before its result unfinished, and its report holds the plugin's testRunFailed", () => {
    const cut = capture.slice(0, capture.indexOf("INSTRUMENTATION_STATUS: stack="));
    const run = readInstrumentOutput(cut);
    expect(run.runFailure).toBe("The instrumentation's output ended before its result");
    expect(run.tests.map(({ name, code }) => ({ name, code }))).toEqual([
      { name: "theSceneHoldsItsTierLevelOnTheEmulatorShape", code: undefined },
    ]);
    expect(instrumentPassed(run)).toBe(false);
    const report = instrumentReport(sceneTier, run);
    expect(runUnfinished(sceneTier, [report])).toBe(true);
    expect(failureLines(sceneTier, [report])).toEqual([
      `${sceneTier}.theSceneHoldsItsTierLevelOnTheEmulatorShape failed:`,
      "  The test never finished: The instrumentation's output ended before its result",
    ]);
  });

  it("calls a run that crashed unfinished", () => {
    const crashed = capture.replace(
      "INSTRUMENTATION_CODE: -1",
      "INSTRUMENTATION_RESULT: shortMsg=Process crashed.\nINSTRUMENTATION_CODE: 0",
    );
    expect(readInstrumentOutput(crashed).runFailure).toBe(
      "Instrumentation run failed due to 'Process crashed.'",
    );
  });
});

// The ask (INF-23552): the bridge writes why it quit into bridge.log, since release run 52729544681 stopped on a bridge
// that left an empty one. The script runs here under this computer's `sh`, with the emulator's own commands stood in for
// by programs that write down what they were given.
describe("the class's script on the emulator", () => {
  const run = {
    testClass: sceneTier,
    arguments: { joinLink: "infinitary://join?at=127.0.0.1:23582&key=a'b", shape: "phone-mid" },
    ports: [23582, 21103],
    follow: [{ control: "http://127.0.0.1:21103/token", path: "standby-state" }],
  };
  /** Runs the script with `bridge` as the body of its `app_process` and answers what the run left in its folder. */
  const onEmulator = (bridge: string, starts = 1) => {
    const folder = scratchDir("android-device-run-");
    const program = (name: string, body: string) =>
      writeFileSync(join(folder, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const record = (name: string) => `for word in "$@"; do echo "$word"; done >> "$RUN/${name}"`;
    program("app_process", `${record("bridge-args")}\n${bridge}`);
    program("am", `echo "ready: $(ls "$RUN" | grep -c bridge.ready)"\n${record("am-args")}`);
    writeFileSync(join(folder, "run.sh"), deviceScript(run).replaceAll(DEVICE_RUN, folder));
    const env = { ...process.env, RUN: folder, PATH: `${folder}:${process.env.PATH}` };
    for (let start = 0; start < starts; start++) spawnSync("sh", [join(folder, "run.sh")], { env, timeout: 20_000 });
    const kept = (name: string) =>
      existsSync(join(folder, name)) ? readFileSync(join(folder, name), "utf8") : undefined;
    return { kept, lines: (name: string) => kept(name)?.trimEnd().split("\n") };
  };
  // Its arguments: the folder app_process takes, the class, the computer, the ready file, then the ports.
  const listens = 'sleep 0.3; touch "$4"; exec sleep 20';

  // INF-23552: on Android 14 YouTube held 41557 on the emulator's 127.0.0.1 from its boot on (run 52731478608).
  it("is refused for a port the emulator can give an app of its own", () => {
    expect(() => deviceScript({ ...run, ports: [23582, 41557] })).toThrow("port 41557 before the bridge");
  });

  it("starts the class once, only after the bridge listens, however often the runner sends the start", () => {
    const { kept, lines } = onEmulator(listens, 2);
    expect(kept("instrument.txt")).toBe("ready: 1\n");
    expect(lines("am-args")!.filter((word) => word === "instrument")).toHaveLength(1);
    expect(kept("done")).toBe("");
  });

  it("hands the bridge the home's ports and the class each argument whole", () => {
    const { lines } = onEmulator(listens);
    const [, bridge, computer, ready, ...home] = lines("bridge-args")!;
    expect(bridge).toBe("com.getinfinitary.kit.EmulatorLoopbackBridge");
    expect(computer).toBe("10.0.2.2");
    expect(ready).toMatch(/\/bridge\.ready$/);
    expect(home).toEqual([
      "23582,21103",
      "http://127.0.0.1:21103/token",
      "standby-state",
    ]);
    const given = lines("am-args")!;
    expect(given).toContain("infinitary://join?at=127.0.0.1:23582&key=a'b");
    expect(given[given.indexOf("class") + 1]).toBe(sceneTier);
    expect(given[given.indexOf("shape") + 1]).toBe("phone-mid");
  });

  it("ends without the class when the bridge quits, and the run's failure is the bridge's own words", () => {
    const { kept } = onEmulator(`cat "${quitLog}"; exit 1`);
    expect(kept("am-args")).toBeUndefined();
    expect(kept("done")).toBe("");
    const read = readInstrumentOutput(kept("instrument.txt")!);
    expect(read.neverStarted).toBe(true);
    expect(read.runFailure).toContain("Could not listen at 127.0.0.1:41999");
    expect(instrumentPassed(read)).toBe(false);
  });
});
