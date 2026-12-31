import type { AccountView } from "@shared/accounts";
import * as m from "@shared/i18n/messages.generated";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PersonalSourceRows } from "./PersonalSourceRows";

const account = (over: Partial<AccountView>): AccountView =>
  ({
    id: "acct_1",
    providerId: "anthropic-claude",
    label: "Work",
    enabled: true,
    connected: true,
    ...over,
  }) as AccountView;

const render = (accounts: AccountView[]) =>
  renderToStaticMarkup(<PersonalSourceRows accounts={accounts} onSaved={() => {}} />);

/**
 * The choice under Global instructions and skills (docs/personal-resources.md,
 * "A folder for an account"): one row for each Claude account, each saying where
 * it reads from and offering the way back to Home only once a folder is chosen.
 */
describe("the personal source rows", () => {
  it("offers a row for each Claude account and none for another provider", () => {
    const markup = render([
      account({ id: "a", label: "Work" }),
      account({ id: "b", label: "Ops" }),
      account({ id: "c", label: "Codex plan", providerId: "openai-codex" }),
    ]);
    expect(markup).toContain(m.settingsSubscriptionsPersonalSourceTitle({ account: "Work" }));
    expect(markup).toContain(m.settingsSubscriptionsPersonalSourceTitle({ account: "Ops" }));
    expect(markup).not.toContain(
      m.settingsSubscriptionsPersonalSourceTitle({ account: "Codex plan" }),
    );
  });

  it("says an account reads from Home until it has a folder, and then from the folder", () => {
    expect(render([account({})])).toContain(
      m.settingsSubscriptionsPersonalSourceReading({
        source: m.settingsSubscriptionsPersonalSourceHome(),
      }),
    );
    const markup = render([account({ personalSource: "/srv/claude-ops" })]);
    expect(markup).toContain(
      m.settingsSubscriptionsPersonalSourceReading({ source: "/srv/claude-ops" }),
    );
    expect(markup).toContain('value="/srv/claude-ops"');
  });

  it("shows the way back to Home only for an account with a folder, and names the field", () => {
    const home = render([account({})]);
    expect(home).not.toContain(m.settingsSubscriptionsPersonalSourceUseHome());
    expect(home).toContain(
      `aria-label="${m.settingsSubscriptionsPersonalSourceFolderLabel({ account: "Work" })}"`,
    );
    expect(render([account({ personalSource: "/srv/claude-ops" })])).toContain(
      m.settingsSubscriptionsPersonalSourceUseHome(),
    );
  });
});
