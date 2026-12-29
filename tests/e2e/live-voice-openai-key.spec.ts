import { expect, type Locator, test } from "@playwright/test";
import { VoiceStandIn } from "../../src/core/call/voiceStandIn";
import * as m from "../../src/shared/i18n/messages.generated";
import { customApiForm } from "./customApi";
import type { LaunchedApp } from "./launch";
import { resizeWindow } from "./layout";
import { heroShot, regionShot, themed } from "./pictures";
import { launchSecrets } from "./secretsHarness";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

/**
 * From the ask to "start the key-only setup": a person could not set up
 * GPT-Live, whose step opened a form asking for a chat model. In Settings, by
 * keyboard alone, Add an OpenAI key asks for the key and nothing else, says
 * so when OpenAI refuses it, and with a good one lists both of OpenAI's
 * voices, whose pick passes its approval and test call on that key.
 *
 * OpenAI is a stand-in at a local address that takes one made-up key
 * (docs/live-voice.md, "Stand-ins"), so this never shows what a real voice
 * says; Secrets keeps the key under disposable custody.
 */

const KEY = "sk-made-up-voice-key";

let launched: LaunchedApp | undefined;
let openAi: VoiceStandIn | undefined;
test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await openAi?.stop();
  openAi = undefined;
});

async function press(control: Locator): Promise<void> {
  await focusOn(control);
  await pressKey(control, "Enter");
}

test("an OpenAI key alone sets up GPT-Live, picked through its approval and test call", async () => {
  test.setTimeout(180_000);
  openAi = new VoiceStandIn();
  openAi.takesKey = KEY;
  await openAi.start();
  launched = await launchSecrets({ env: { INFINITARY_LIVE_VOICE_OPENAI_URL: openAi.openAi } });
  const { app, page } = launched;
  await resizeWindow(app, page, { width: 1280, height: 1000 });
  /** Pictures for the change's review, both themes, which CI keeps with the run. */
  const shots = async (name: string, region: Locator) => {
    for (const theme of ["light", "dark"] as const) {
      await themed(app, page, theme);
      await regionShot(region, test.info().outputPath(`evidence/${name}-${theme}.png`));
    }
    await themed(app, page);
  };

  await pressWindowKey(app, ",", ["meta"]);
  const tab = page.locator('[role="tab"][id$="-tab-subscriptions"]');
  await press(tab);
  const group = page.locator('[data-slot-group="live-voice"]');
  const row = group.locator('[data-live-voice-source="openai"]');
  const step = row.locator('[data-live-voice-unlock="openai"]');
  const dialog = page.getByRole("dialog", {
    name: m.settingsLiveVoiceOpenaiKeyTitle(),
    exact: true,
  });
  const keep = async (key: string) => {
    await press(step);
    const field = dialog.getByLabel(m.settingsLiveVoiceOpenaiKeyLabel(), { exact: true });
    await expect(field).toBeFocused();
    await field.fill(key);
    await press(dialog.getByRole("button", { name: m.settingsLiveVoiceKeySave(), exact: true }));
    await expect(dialog).toBeHidden();
  };

  await test.step("the step asks for the key alone", async () => {
    await expect(step).toHaveText(m.settingsLiveVoiceUnlockOpenai());
    await shots("group-locked-after", group);
    await shots("row-after", row);
    await press(step);
    await expect(dialog.locator("input, select, textarea")).toHaveCount(1);
    await shots("dialog-after", dialog);
    await pressKey(dialog.locator("input"), "Escape");
    await expect(dialog).toBeHidden();
  });

  await test.step("a key OpenAI refuses says so and can be replaced", async () => {
    await keep("sk-made-up-wrong-key");
    await expect(row).toContainText(m.settingsLiveVoiceOpenaiKeyRejected());
    await expect(step).toHaveText(m.settingsLiveVoiceReplaceOpenaiKey());
    await expect(row.getByRole("radio")).toHaveCount(0);
    await shots("row-refused-after", row);
  });

  const choice = (model: string) =>
    row.getByRole("radio", {
      name: m.settingsLiveVoiceLine({ model, provider: "OpenAI" }),
      exact: true,
    });
  await test.step("a good key offers both voices with no chat model added", async () => {
    await keep(KEY);
    await expect(choice("GPT-Live 1.2")).toBeVisible();
    await expect(choice("GPT-Realtime-2.1")).toBeVisible();
    await shots("group-after", group);
  });

  await test.step("a pick goes through its approval and one test call on that key", async () => {
    await press(choice("GPT-Live 1.2"));
    const approval = page.getByRole("dialog", {
      name: m.settingsLiveVoiceTurnOnTitle({ model: "GPT-Live 1.2" }),
    });
    await press(approval.getByRole("button", { name: m.settingsLiveVoiceTurnOn(), exact: true }));
    await expect(choice("GPT-Live 1.2")).toHaveAttribute("aria-checked", "true");
    expect(openAi?.urls).toEqual(["/v1/live/sessions"]);
    expect(openAi?.headers.map((headers) => headers.authorization)).toEqual([`Bearer ${KEY}`]);
    await shots("row-picked-after", row);
    await heroShot(app, page, {
      region: row,
      anchors: [group.getByText(m.settingsLiveVoiceHeading(), { exact: true })],
      name: "openai-key-for-live-voice",
      dir: test.info().outputPath("evidence"),
    });
  });

  await test.step("the custom API form says where a live voice typed as a model belongs", async () => {
    await press(page.locator('[data-connect-chips="foot"] [data-connect-custom-api]'));
    const { form, row: modelRow } = customApiForm(page);
    await press(form.getByRole("button", { name: m.accountsCustomApiAddByHand(), exact: true }));
    await form.getByLabel(m.accountsCustomApiModelId(), { exact: true }).fill("gpt-live-1.2");
    await expect(modelRow("gpt-live-1.2")).toContainText(
      m.accountsCustomApiLiveVoice({ model: "gpt-live-1.2" }),
    );
    await shots("form-model-after", modelRow("gpt-live-1.2"));
  });
});
