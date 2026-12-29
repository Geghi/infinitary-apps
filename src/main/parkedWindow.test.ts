import type { ParkedWindow } from "@shared/channels/shell";
import type { Rectangle } from "electron";
import { describe, expect, it } from "vitest";
import { followParkedWindow, parkedWindow } from "./parkedWindow";

// INF-21934's approved plan, the captain's "Yes, stop at once when parked":
// the figures stop while no display shows more of the window than a thin
// strip, and keep moving in a window dragged mostly off an edge while a
// person can see the crew (docs/renderer.md, "When the figures can be seen").

/** A 14-inch MacBook Pro's built-in display, its work area below the menu bar. */
const BUILT_IN = { x: 0, y: 33, width: 1512, height: 949 };
/** A 27-inch display to its right, standing 300 points higher. */
const RIGHT = { x: 1512, y: -267, width: 2560, height: 1407 };
const SIZE = { width: 1492, height: 922 };
/** Where AeroSpace left the captain's window: 1 point wide and 32 tall on the built-in display. */
const AEROSPACE = { x: 1511, y: 950, ...SIZE };
const SHOWN = { x: 10, y: 43, ...SIZE };

const readAt = (bounds: Rectangle, areas: Rectangle[], chromiumPlatform = "") =>
  parkedWindow(
    { isDestroyed: () => false, getBounds: () => bounds },
    { getAllDisplays: () => areas.map((workArea) => ({ workArea })) },
    chromiumPlatform,
  ).parked;

describe("whether the window is parked", () => {
  it("is parked at the corner where AeroSpace leaves it", () => {
    expect(readAt(AEROSPACE, [BUILT_IN])).toBe(true);
    expect(readAt(SHOWN, [BUILT_IN])).toBe(false);
  });

  it("is parked when all but a point of the strip stands behind a Dock on the right", () => {
    const besideDock = { ...BUILT_IN, width: 1512 - 64 };
    expect(readAt({ x: 1447, y: 950, ...SIZE }, [besideDock])).toBe(true);
  });

  it("stands on a display from 8 points of it on, past each edge a drag can take it", () => {
    const right = (left: number) => ({ x: 1512 - left, y: 43, ...SIZE });
    const left = (left: number) => ({ x: left - SIZE.width, y: 43, ...SIZE });
    const bottom = (left: number) => ({ x: 10, y: 982 - left, ...SIZE });
    for (const past of [right, left, bottom]) {
      expect(readAt(past(7), [BUILT_IN])).toBe(true);
      expect(readAt(past(8), [BUILT_IN])).toBe(false);
    }
  });

  it("stands on a display while any one of several shows it", () => {
    // Parked at the built-in display's corner, the window lies across the display beside it.
    expect(readAt(AEROSPACE, [BUILT_IN, RIGHT])).toBe(false);
    expect(readAt({ x: 4071, y: 1108, ...SIZE }, [BUILT_IN, RIGHT])).toBe(true);
  });

  it("is never parked where the computer cannot tell: a Wayland desktop, or no display listed", () => {
    expect(readAt(AEROSPACE, [BUILT_IN], "wayland")).toBe(false);
    expect(readAt(SHOWN, [])).toBe(false);
  });

  // Checked at every place: the window is parked exactly while no 8 by 8
  // point square of it lies on one display.
  it("is parked exactly while no 8 by 8 square of it lies on one display, at every place around one and two displays", () => {
    const window = { width: 20, height: 14 };
    const first = { x: 0, y: 0, width: 30, height: 20 };
    const arrangements: Record<string, Rectangle[]> = {
      alone: [first],
      right: [first, { x: 30, y: -6, width: 24, height: 18 }],
      left: [first, { x: -24, y: 5, width: 24, height: 18 }],
      above: [first, { x: 9, y: -18, width: 24, height: 18 }],
      below: [first, { x: -7, y: 20, width: 24, height: 18 }],
      corner: [first, { x: 30, y: 20, width: 24, height: 18 }],
    };
    const inside = (x: number, y: number, area: Rectangle) =>
      x >= area.x && y >= area.y && x < area.x + area.width && y < area.y + area.height;
    let places = 0;
    for (const [name, areas] of Object.entries(arrangements)) {
      for (let x = -46; x <= 56; x += 1) {
        for (let y = -34; y <= 40; y += 1) {
          let shows = false;
          for (let dx = 0; dx <= window.width - 8 && !shows; dx += 1)
            for (let dy = 0; dy <= window.height - 8 && !shows; dy += 1)
              shows = areas.some(
                (area) => inside(x + dx, y + dy, area) && inside(x + dx + 7, y + dy + 7, area),
              );
          places += 1;
          if (readAt({ x, y, ...window }, areas) === shows)
            expect.fail(`${name}, window at ${x}, ${y}: a square shows: ${shows}, yet read alike`);
        }
      }
    }
    expect(places).toBe(6 * 103 * 75);
  });
});

describe("telling the page", () => {
  function followed(chromiumPlatform = "") {
    let bounds: Rectangle = SHOWN;
    let areas = [BUILT_IN];
    const heard = new Map<string, () => void>();
    const told: ParkedWindow[] = [];
    const displays = {
      getAllDisplays: () => areas.map((workArea) => ({ workArea })),
      on: (event: string, listener: () => void) => heard.set(event, listener),
      off: (event: string) => heard.delete(event),
    };
    const win = {
      isDestroyed: () => false,
      getBounds: () => bounds,
      on: (event: string, listener: () => void) => heard.set(event, listener),
      once: (event: string, listener: () => void) => heard.set(event, listener),
    };
    followParkedWindow(win, displays, chromiumPlatform, (parked) => told.push(parked));
    return {
      told,
      heard,
      move: (to: Rectangle) => {
        bounds = to;
        heard.get("move")?.();
      },
      arrange: (event: string, to: Rectangle[]) => {
        areas = to;
        heard.get(event)?.();
      },
    };
  }

  it("tells the park and the return once each, on the move itself", () => {
    const window = followed();
    window.move({ ...SHOWN, x: 400 });
    expect(window.told).toEqual([]);
    window.move(AEROSPACE);
    expect(window.told).toEqual([{ parked: true }]);
    window.move({ ...AEROSPACE, y: 951 });
    expect(window.told).toEqual([{ parked: true }]);
    window.move(SHOWN);
    expect(window.told).toEqual([{ parked: true }, { parked: false }]);
  });

  it("follows a display that comes, goes or changes under a window that stays put", () => {
    const window = followed();
    window.move(AEROSPACE);
    window.arrange("display-added", [BUILT_IN, RIGHT]);
    expect(window.told.at(-1)).toEqual({ parked: false });
    window.arrange("display-removed", [BUILT_IN]);
    expect(window.told.at(-1)).toEqual({ parked: true });
    window.arrange("display-metrics-changed", [{ x: 0, y: 25, width: 1800, height: 1144 }]);
    expect(window.told.at(-1)).toEqual({ parked: false });
  });

  it("stops hearing the displays once the window closed", () => {
    const window = followed();
    window.heard.get("closed")?.();
    for (const event of ["display-added", "display-removed", "display-metrics-changed"])
      expect(window.heard.has(event)).toBe(false);
  });
});
