import * as m from "@shared/i18n/messages.generated";
import type { ProjectAccountOffer } from "@shared/repos";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Settings -> Projects -> Add project, for a folder inside a project that
 * fixed an account (docs/subscriptions-tab.md, "A project's Account"): the
 * question comes before the save, each folder starts on its own proposal,
 * the keyboard answers it, and Escape closes only the question.
 */

const STUDIO = { key: "acct_b", name: "Claude Studio" };
const WORK = { key: "acct_a", name: "Claude Work" };
const FIRST = "/Users/sam/code/observatory/dome";
const SECOND = "/Users/sam/code/lighthouse/lamp";
const offers: Record<string, ProjectAccountOffer> = {
  [FIRST]: { proposed: { ...STUDIO, serves: true }, accounts: [WORK, STUDIO] },
  [SECOND]: { proposed: { ...WORK, serves: true }, accounts: [WORK, STUDIO] },
};

test("asks before saving, starts each folder on its own proposal, answers from the keyboard and lets Escape close only the question", async () => {
  const bridge = fakeBridge(freshHome());
  const picks = [FIRST, SECOND, SECOND];
  bridge.answer("inf:app:choose-folder", () => picks.shift() ?? null);
  bridge.answer("inf:projects:account-offer", (spec) =>
    spec.kind === "adopt" ? (offers[spec.path] ?? null) : null,
  );
  bridge.answer("inf:repos:setup", () => new Promise(() => {}));
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Projects", exact: true }));

  const add = await shown("[data-add-project]");
  const folder = await shown("[data-add-project-folder]");
  await userEvent.click(folder);

  const question = await shown("[data-add-project-account-ask]");
  const select = question.querySelector("select");
  expect(select?.value).toBe("acct_b");
  expect(document.activeElement).toBe(select);
  // Nothing is saved while the question is open.
  expect(bridge.requests<"inf:repos:setup">("inf:repos:setup")).toEqual([]);

  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[data-add-project-account-ask]")).toBeNull();
  // The window around it stays open, and the keyboard is back on Add folder.
  expect(document.querySelector("[data-add-project]")).toBe(add);
  expect(document.activeElement).toBe(folder);
  expect(bridge.requests<"inf:repos:setup">("inf:repos:setup")).toEqual([]);

  // A second folder, inside another project, starts on that project's account.
  await userEvent.click(folder);
  const next = await shown("[data-add-project-account-ask]");
  expect(next.querySelector("select")?.value).toBe("acct_a");

  // The keyboard picks any account and Add saves with that choice.
  next.querySelector("select")?.focus();
  await userEvent.selectOptions(
    page.getByRole("combobox", { name: m.settingsAddProjectAccount() }),
    m.settingsProjectsAccountAny(),
  );
  await userEvent.click(page.getByRole("button", { name: m.settingsAddProjectAdd(), exact: true }));
  await expect
    .poll(() => bridge.requests<"inf:repos:setup">("inf:repos:setup").map(([spec]) => spec))
    .toEqual([{ kind: "adopt", path: SECOND, projectAccount: null }]);
});
