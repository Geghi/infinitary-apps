import { OPENING_COLORS, tellOpening } from "@shared/browserOpening";
import { currentLanguage } from "@shared/i18n/current";
import { centerView, shownEntry } from "./stack";
import { type ShellState, useShellStore } from "./store";

/**
 * A paired browser's opening screen covers the window until there is
 * something to read (docs/browser-door.md, "The opening screen"): the window
 * tells it when, and how it looks, for the next opening to start the same.
 */

/** A card that never reports its drawing done is shown as it stands after this. */
const DRAWN_WITHIN_MS = 3_000;

/** Whether the first card, or the stage without one, stands drawn. */
export function canBeRead(state: ShellState): boolean {
  // The window says itself why it has no cards.
  if (state.cardsReadFailed) return true;
  if (!state.cardsSnapshotLoaded) return false;
  const entry = shownEntry(state);
  return !entry || centerView(state) !== "stack" || state.readyCardId === entry.id;
}

/** After the browser painted what React drew last. */
const afterPaint = (then: () => void) =>
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(then)));

function keepLook(): void {
  const drawn = getComputedStyle(document.body);
  tellOpening({
    t: "look",
    look: {
      language: currentLanguage(),
      colors: Object.fromEntries(
        OPENING_COLORS.map((name) => [name, drawn.getPropertyValue(name).trim()]),
      ),
    },
  });
}

/** Called once the window has rendered for the first time. */
export function followWebOpening(): void {
  const say = () => afterPaint(() => tellOpening({ t: "readable" }));
  let late: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    const state = useShellStore.getState();
    if (canBeRead(state)) {
      stop();
      clearTimeout(late);
      say();
    } else if (state.cardsSnapshotLoaded)
      late ??= setTimeout(() => {
        stop();
        say();
      }, DRAWN_WITHIN_MS);
  };
  const stop = useShellStore.subscribe(look);
  look();
  afterPaint(keepLook);
  useShellStore.subscribe((state, before) => {
    if (
      state.theme !== before.theme ||
      state.colorTheme !== before.colorTheme ||
      state.ownColorThemes !== before.ownColorThemes ||
      state.language !== before.language
    )
      afterPaint(keepLook);
  });
}
