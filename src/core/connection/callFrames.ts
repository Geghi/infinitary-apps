import type { CallLive } from "@shared/liveVoice";
import type { Outcome } from "./heldAnswers";
import type { FrameAbout } from "./outbox";

/** The answers a phone or window waits on to open a call and to know its speech is heard. */
const CALL_ANSWERS: ReadonlySet<string> = new Set([
  "inf:settings:live-voice",
  "inf:call:start",
  "inf:call:audio",
  "inf:call:card",
  "inf:call:moved",
  "inf:call:output",
  "inf:call:end",
]);

/**
 * The short answers a click waits on that may go ahead of pushes still on
 * their way (`answers-between-parts.md`). An answer joins this list only when
 * nothing it says of a card or a task could be contradicted by a push it
 * passes: a choice's answer says whether it was taken, and the two of Secrets
 * say what waits for this device's own yes and what became of it.
 */
const CLICK_ANSWERS: ReadonlySet<string> = new Set([
  "inf:cards:act",
  "inf:secrets:approvals",
  "inf:secrets:decide",
]);

export function answerAbout(channel: string, outcome: Outcome): FrameAbout {
  if (CALL_ANSWERS.has(channel)) return "call";
  return CLICK_ANSWERS.has(channel) && !opensBrowser(outcome) ? "click" : "result";
}

/** A choice that opens a task's browser names a card and a task, as `callLiveAbout`'s `browser` does. */
function opensBrowser(outcome: Outcome): boolean {
  if (!outcome.ok) return false;
  const effect = (outcome.value as { effect?: { target?: unknown } } | undefined)?.effect;
  return effect?.target === "browser";
}

/**
 * A move, a lit button and an opened browser name a card or a task that a
 * push still on its way may be bringing, so they keep their place behind it;
 * everything else a call says stands on its own.
 */
export function callLiveAbout(live: CallLive): FrameAbout {
  return live.kind === "move" || live.kind === "armed" || live.kind === "browser" ? "live" : "call";
}
