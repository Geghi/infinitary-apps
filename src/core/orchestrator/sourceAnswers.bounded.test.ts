/**
 * Formal verification, bounded check. Intent: an earlier card's answers reach
 * the next task as submitted only when the captain pressed a choice that goes
 * on with the work, or the app took one for them; after anything else, only
 * what the captain changed or wrote is listed.
 */
import type { Card, CardAnswer } from "@shared/cards";
import { expect, it } from "vitest";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { seedTask } from "../tasks/seedTask";
import { renderAnswerBasisSection, renderBasisSection } from "./intentBrief";
import { sourceFacts } from "./workShape";

/** A question's state as the card form sends it, and whether the captain made it theirs. */
const STATES = [
  { answer: { values: ["d"], labels: ["Default"], changed: false, skipped: true }, own: false },
  { answer: { values: ["d"], labels: ["Default"], changed: false }, own: false },
  { answer: { values: [], changed: false }, own: false },
  { answer: { values: ["p"], labels: ["Picked"], changed: true }, own: true },
  { answer: { values: [], written: "my own words", changed: true }, own: true },
] satisfies { answer: Omit<CardAnswer, "name">; own: boolean }[];

const GO_ON = { id: "go", label: "Go on", default: true };
const OTHER_WAY = { id: "other", label: "Another way" };
const ACTIONS: Card["actions"] = [
  GO_ON,
  { id: "no", label: "Not now", declines: true },
  { id: "drop", label: "Drop it", effect: { kind: "settle", mode: "discard" } },
];

/** What happened on the card, in order, and which of its forms counts as submitted. */
const ENDINGS: {
  name: string;
  steps: ("reply" | "go" | "no" | "drop" | "app-decline" | "withdrawn" | "host")[];
  submits: boolean;
}[] = [
  { name: "a reply", steps: ["reply"], submits: false },
  { name: "go on", steps: ["go"], submits: true },
  { name: "decline", steps: ["no"], submits: false },
  { name: "the app's own Decline", steps: ["app-decline"], submits: false },
  { name: "discard", steps: ["drop"], submits: false },
  { name: "a reply, then go on", steps: ["reply", "go"], submits: true },
  { name: "a reply, then decline", steps: ["reply", "no"], submits: false },
  { name: "a reply, then its author's close", steps: ["reply", "withdrawn"], submits: false },
  { name: "the app's choice", steps: ["host"], submits: true },
];

it("submits a form only by a choice that goes on, in every ending and answer state", () => {
  const h = setup(fakeCrewmate());
  const options = { tasks: h.tasks, cardStore: h.cardStore, paths: h.paths };
  let cases = 0;
  for (const [e, ending] of ENDINGS.entries())
    for (const [a, first] of STATES.entries())
      for (const [b, second] of STATES.entries()) {
        const where = `${ending.name}, answers ${a} and ${b}`;
        const id = `t${e}${a}${b}`;
        const task = seedTask(h.tasks, { id, title: "Draw the page", status: "idle" });
        const card = h.supervisor.cards.emitCrewmateCard(
          id,
          {
            title: "Go on?",
            body: "<p>Two questions.</p>",
            // The app adds its Decline only to a card with no way out of its own.
            actions: ending.steps.includes("app-decline") ? [GO_ON, OTHER_WAY] : ACTIONS,
          },
          "Claude",
        );
        const answers: CardAnswer[] = [
          { name: "one", ...first.answer },
          { name: "two", ...second.answer },
        ];
        for (const step of ending.steps) {
          const cards = h.supervisor.cards;
          const shown = cards.get(card) as Card;
          if (step === "reply") {
            cards.addMessage(card, "captain", "Not like this.", undefined, answers);
          } else if (step === "withdrawn") {
            h.cardStore.resolve(card, "done here", undefined, {
              how: "author-withdrawal",
              by: "crewmate",
            });
          } else if (step === "host") {
            cards.resolve(shown, "go", "go", answers, "host");
          } else if (step === "app-decline") {
            h.supervisor.cardActions.act(card, "app-decline", "chrome", { answers });
          } else cards.resolve(shown, step, step, answers);
        }
        const facts = sourceFacts(options, h.supervisor.cards, h.tasks.get(id) ?? task);
        const names = (lines: string[] | undefined) =>
          (lines ?? []).map((line) => /^- (\w+):/.exec(line)?.[1]);
        const own = [first.own && "one", second.own && "two"].filter(Boolean);
        expect(names(facts.answers), where).toEqual(ending.submits ? ["one", "two"] : []);
        expect(names(facts.settings), where).toEqual(ending.submits ? [] : own);
        // No reading of the source shows a default outside a submitted form.
        for (const brief of [
          renderBasisSection(facts),
          renderBasisSection(facts, "replacement"),
          renderAnswerBasisSection(facts),
        ]) {
          const heads = /submitted settings\/answers|answers the app took/.test(brief);
          expect(heads, where).toBe(ending.submits);
          if (!ending.submits) expect(brief, where).not.toMatch(/as proposed/);
        }
        cases++;
      }
  expect(cases).toBe(ENDINGS.length * STATES.length ** 2);
});
