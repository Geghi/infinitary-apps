import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { BrowserContext } from "@playwright/test";
import type { BrowserCommandContext } from "vitest/node";
import { commandChromiumOptions } from "./browserChromiumTemp";
import type { GuardLeaveCase, GuardLeaveReading, GuardLeaveWay } from "./browserProvided";

/**
 * The task browser's page guard (`pickerGuard`, src/main/host/pageGuard.ts)
 * in a real Chromium page that asks before it is left, beside the same page
 * with no guard, which shows what Chromium does by itself. Each case is a
 * page that asks in the case's ways, in that order, and is left for the next
 * case's page. A reading says which of the page's own handlers ran, whether
 * Chromium raised its leave question, whether the guard told the host, and
 * how many listeners for leaving the page's window held.
 */
export async function pageGuardLeaves(
  context: BrowserCommandContext,
  cases: GuardLeaveCase[],
): Promise<GuardLeaveReading[]> {
  const { pickerGuard } = await context.project.import<
    typeof import("../../src/main/host/pageGuard")
  >(join(context.project.config.root, "src/main/host/pageGuard.ts"));
  const kind = context.page.context().browser()?.browserType();
  if (!kind) throw new Error("The test's page has no browser to launch another of its kind from");
  const browser = await kind.launch(commandChromiumOptions({ headless: true }));
  try {
    const share = Math.ceil(cases.length / PAGES);
    const shares = Array.from({ length: PAGES }, (_, at) =>
      cases.slice(at * share, (at + 1) * share),
    );
    const readings = await Promise.all(
      shares.map(async (some) => leaveEach(await browser.newContext(), pickerGuard, some)),
    );
    return readings.flat();
  } finally {
    await browser.close();
  }
}

/** Pages leaving at once: each is its own renderer, and a page alone takes about 25 ms a case. */
const PAGES = 4;

async function leaveEach(
  own: BrowserContext,
  pickerGuard: (binding: string, answer: string, key: string) => string,
  cases: GuardLeaveCase[],
): Promise<GuardLeaveReading[]> {
  const readings = cases.map(
    (each): GuardLeaveReading => ({
      case: each,
      ran: [],
      drawn: false,
      told: false,
      listeners: 0,
    }),
  );
  await own.route(`${SITE_ORIGIN}/**`, (route) => {
    const each = cases[Number(new URL(route.request().url()).pathname.slice(1))];
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: each ? leavingPage(each) : "<!doctype html><title>Left</title>",
    });
  });
  const page = await own.newPage();
  const session = await own.newCDPSession(page);
  const binding = `b${randomUUID().replaceAll("-", "")}`;
  let reading: GuardLeaveReading | undefined;
  let frameLoaded = (): void => undefined;
  session.on("Runtime.bindingCalled", ({ payload }) => {
    if (reading && payload === "leaving") reading.told = true;
  });
  session.on("Runtime.consoleAPICalled", ({ args }) => {
    if (args[0]?.value === "ran") reading?.ran.push(String(args[1]?.value));
    if (args[0]?.value === "frame loaded") frameLoaded();
  });
  page.on("dialog", (dialog) => {
    if (reading && dialog.type() === "beforeunload") reading.drawn = true;
    void dialog.accept();
  });
  await session.send("Page.enable");
  await session.send("Runtime.enable");
  let guard: string | undefined;
  for (const [at, each] of cases.entries()) {
    // The page left here is the last case's, so its guard is the last case's too.
    if (each.guarded && !guard) {
      await session.send("Runtime.addBinding", { name: binding });
      const source = pickerGuard(binding, `a${randomUUID().replaceAll("-", "")}`, randomUUID());
      const params = { source, runImmediately: true };
      guard = (await session.send("Page.addScriptToEvaluateOnNewDocument", params)).identifier;
    } else if (!each.guarded && guard) {
      await session.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: guard });
      guard = undefined;
    }
    // A page opened again is loaded before the frame it then adds.
    const loaded = each.ways.includes("frame")
      ? new Promise<void>((resolve) => {
          frameLoaded = resolve;
        })
      : undefined;
    await page.goto(`${SITE_ORIGIN}/${at}`);
    await loaded;
    reading = readings[at];
    if (each.touched) await page.mouse.click(5, 5);
    // Read with the protocol: Playwright's own evaluate counts as the person's press.
    const { result } = await session.send("Runtime.evaluate", { expression: "window" });
    const { listeners } = await session.send("DOMDebugger.getEventListeners", {
      objectId: result.objectId ?? "",
    });
    if (reading) reading.listeners = listeners.filter(({ type }) => type === "beforeunload").length;
  }
  await page.goto(`${SITE_ORIGIN}/left`);
  return readings;
}

const SITE_ORIGIN = "https://leave.example";

/** A frame the page adds, takes a function from and removes, as a script does that wants the browser's own. */
const FROM_FRAME = `const frame = document.body.appendChild(document.createElement("iframe"));
  const theirs = frame.contentWindow;`;

/** The page's script for each way to ask; `ran(way)` marks its handler. The tag is in the page's markup. */
const ASKS: Record<Exclude<GuardLeaveWay, "tag">, string> = {
  listener: `addEventListener("beforeunload", (event) => { ran("listener"); event.preventDefault(); });`,
  "return value": `window.addEventListener("beforeunload", (event) => { ran("return value"); event.returnValue = "Stay"; }, { capture: true });`,
  "browser's own call": `addEventListener("beforeunload", { handleEvent(event) {
    ran("browser's own call");
    Event.prototype.preventDefault.call(event);
  } });`,
  "name as an object": `addEventListener({ toString: () => "beforeunload" }, (event) => { ran("name as an object"); event.preventDefault(); });`,
  property: `window.onbeforeunload = () => { ran("property"); return "Stay"; };`,
  "body property": `document.body.onbeforeunload = () => { ran("body property"); return ""; };`,
  "tag set later": `document.body.setAttribute("onbeforeunload", "ran('tag set later'); return 1");`,
  "body not in the page": `document.createElement("body").onbeforeunload = () => { ran("body not in the page"); return "Stay"; };`,
  frameset: `document.createElement("frameset").onbeforeunload = () => { ran("frameset"); return "Stay"; };`,
  "listener from a removed frame": `{
    ${FROM_FRAME}
    const add = theirs.EventTarget.prototype.addEventListener;
    frame.remove();
    add.call(window, "beforeunload", (event) => { ran("listener from a removed frame"); event.preventDefault(); });
  }`,
  "property from a removed frame": `{
    ${FROM_FRAME}
    const { set } = Object.getOwnPropertyDescriptor(theirs, "onbeforeunload");
    frame.remove();
    set.call(window, () => { ran("property from a removed frame"); return "Stay"; });
  }`,
  frame: `{
    const frame = document.createElement("iframe");
    frame.srcdoc = "<body onbeforeunload=\\"parent.ran('frame'); return 1\\">";
    frame.onload = () => console.log("frame loaded");
    document.body.append(frame);
  }`,
};

function leavingPage({ ways, written }: GuardLeaveCase): string {
  const tag = ways.includes("tag") ? ` onbeforeunload="ran('tag'); return 'Stay'"` : "";
  const script = ways.map((way) => (way === "tag" ? "" : ASKS[way])).join("\n");
  const body = `<!doctype html><body${tag}><script>${script}</script>`;
  const page = `<!doctype html><script>function ran(way) { console.log("ran", way); }</script>`;
  if (written === "once") return page + body;
  // Text in a script may not hold a closing script tag.
  const again = JSON.stringify(body).replaceAll("</", "<\\/");
  return `${page}<body onbeforeunload="ran('the page before'); return 1"><script>
    addEventListener("load", () => {
      ${written === "opened again" ? "document.open();" : ""}
      document.write(${again});
      document.close();
    }, { once: true });
  </script>`;
}
