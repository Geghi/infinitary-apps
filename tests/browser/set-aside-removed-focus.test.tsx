import * as m from "@shared/i18n/messages.generated";
import type { SetAsideView } from "@shared/setAside";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The last old copy removed from the keyboard (docs/devices.md, "What a move
 * set aside") goes at the press, as the captain's ask "almost every action i
 * take has a delay" wants, with focus on the words that took its place. One
 * that is not removed comes back with why, and focus is on its Remove again.
 */

const COPY: SetAsideView[number] = {
  move: "joined-1797280290473",
  at: 1_797_280_290_473,
  bytes: 5_242_880,
  record: false,
  needed: false,
  deviceId: "studio",
  computer: "Studio Mac",
};

test("the last copy leaves at the press with focus on what is said, and a refused one takes focus back", async () => {
  let answer: (refused: string | null) => void = () => {};
  const bridge = fakeBridge(freshHome());
  let copies: SetAsideView = [COPY];
  bridge.answer("inf:retention:set-aside:get", () => copies);
  bridge.answer("inf:retention:set-aside:remove", async () => {
    const refused = await new Promise<string | null>((resolve) => {
      answer = resolve;
    });
    if (refused !== null) throw new Error(refused);
    copies = [];
    return copies;
  });
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  const remove = () => document.querySelector<HTMLElement>("[data-set-aside-remove]");
  const row = () => document.querySelector<HTMLElement>('[data-setting="set-aside"]');
  const said = () => row()?.querySelector<HTMLElement>('[role="status"]') ?? null;
  const removeByKeys = async (times: number) => {
    remove()?.focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => document.activeElement?.textContent)
      .toBe(m.settingsGeneralSetAsideKeep());
    await userEvent.keyboard("{Tab}{Enter}");
    await expect.poll(() => bridge.requests("inf:retention:set-aside:remove").length).toBe(times);
    // The answer is still held.
    await expect.poll(() => remove()).toBeNull();
    expect(said()?.textContent).toBe(m.settingsGeneralSetAsideRemoved());
    expect(document.activeElement).toBe(said());
  };
  await expect.poll(remove).not.toBeNull();

  await removeByKeys(1);
  answer("Studio Mac did not answer.");
  await expect.poll(() => row()?.textContent).toContain("Studio Mac did not answer.");
  await expect.poll(() => document.activeElement === remove()).toBe(true);
  expect(said()).toBeNull();

  await removeByKeys(2);
  answer(null);
  await expect.poll(() => row()?.textContent).not.toContain("Studio Mac did not answer.");
  expect(document.activeElement).toBe(said());
});
