import { EventEmitter } from "node:events";
import type { AnswerLine, StallLine } from "@core/devices/slowAnswers";
import type { WebContents } from "electron";
import { expect, it } from "vitest";
import { PageWatch } from "./pageWatch";

/**
 * A page that stops answering leaves one line. Intent: INF-23947's approved
 * plan, part window-slow-wait-record ("a page held busy for over 2 seconds
 * leaves one line that says so"). The page here answers when a case says so;
 * what Electron's own page does was proven in the running app.
 */

function watched() {
  let now = 10_000;
  const asked: (() => void)[] = [];
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    mainFrame: {
      executeJavaScript: () => new Promise<void>((resolve) => asked.push(resolve)),
    },
  });
  /** Each wait's lines, in the order written. */
  const waits: (AnswerLine | StallLine)[][] = [];
  const page = new PageWatch(contents as unknown as WebContents, {
    now: () => now,
    beat: () => {},
    watching: () => true,
    open: () => {
      const written: (AnswerLine | StallLine)[] = [];
      waits.push(written);
      return (line) => written.push(line);
    },
  });
  contents.emit("did-finish-load");
  return {
    contents,
    page,
    waits,
    pass: (ms: number) => {
      for (let left = ms; left > 0; left -= 500) {
        now += Math.min(500, left);
        page.tick();
      }
    },
    skip: (ms: number) => {
      now += ms;
    },
    answer: async () => {
      for (const resolve of asked.splice(0)) resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

it("gives a held page one line, there while it is held and ended once it answers", async () => {
  const { page, waits, pass, answer } = watched();
  page.tick();
  await answer();
  pass(3_000);
  expect(waits).toHaveLength(1);
  expect(waits[0]?.at(-1)).toMatchObject({ wait: "page", ms: 2_500 });
  expect(waits[0]?.at(-1)).not.toHaveProperty("ended");
  await answer();
  pass(500);
  await answer();
  expect(waits).toHaveLength(1);
  expect(waits[0]?.at(-1)).toMatchObject({ wait: "page", ms: 3_000, ended: "answered" });
});

it("blames no page for the time the main process itself was held", async () => {
  const { page, waits, skip, answer } = watched();
  page.tick();
  skip(5_000);
  page.mainHeld(5_000);
  await answer();
  page.tick();
  expect(waits).toEqual([]);
});

it("ends a held page's line when the page goes, and drops the answer of the one that went", async () => {
  const { contents, waits, pass, answer } = watched();
  pass(3_000);
  contents.emit("render-process-gone");
  await answer();
  expect(waits.map((written) => written.at(-1))).toEqual([
    expect.objectContaining({ wait: "page", ms: 3_000, ended: "gone" }),
  ]);
  pass(3_000);
  expect(waits).toHaveLength(1);
});
