import {
  type LiveVoiceCatalog,
  type LiveVoiceLock,
  type LiveVoiceView,
  liveVoiceViewSchema,
} from "@shared/liveVoice";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// The OpenAI key kept for Live voice (`live-voice-openai-key.md`): a view from
// before the change reads the Live voice list strictly, so it gets OpenAI's row
// as it knew it, with no key named, while a current view gets the whole answer.

const NAMES = [
  { model: "gpt-live-1.2", name: "GPT-Live 1.2", moves: "talks" },
  { model: "gpt-realtime-2.1", name: "GPT-Realtime-2.1", moves: "full" },
] as const;
const openAi = (
  now: { state: "ready" } | { state: "locked"; reason: LiveVoiceLock },
): LiveVoiceCatalog => ({
  source: "openai",
  voices: [...NAMES],
  ...now,
});
/** Google's own refused key, which an older view does read. */
const GEMINI: LiveVoiceCatalog = {
  source: "gemini",
  state: "locked",
  reason: "key-rejected",
  voices: [],
};
const view = (row: LiveVoiceCatalog): LiveVoiceView => ({
  pick: null,
  state: "none",
  models: [],
  geminiKey: "rejected",
  approvals: {},
  approvalVersion: 1,
  sources: [GEMINI, row],
});

it.each<[string, LiveVoiceView, LiveVoiceView]>([
  [
    "a kept key",
    { ...view(openAi({ state: "ready" })), openAiKey: "kept" },
    view(openAi({ state: "ready" })),
  ],
  [
    "a refused key",
    { ...view(openAi({ state: "locked", reason: "key-rejected" })), openAiKey: "rejected" },
    view(openAi({ state: "locked", reason: "no-account" })),
  ],
])(
  "gives an older view the row it knows for %s, and a current view the whole answer",
  async (_case, answer, known) => {
    const at = await home({ dispatch: (async () => answer) as CoreDispatch });
    const grant = await at.join();
    const before = ["live-voice-sources", "live-voice-catalog", "live-voice-gemini-list"];
    const older = await connectClient(grant, { changes: before });
    const current = await connectClient(grant, { changes: [...before, "live-voice-openai-key"] });
    try {
      const asks = [
        ["inf:settings:live-voice", []],
        ["inf:settings:live-voice:set", [{ pick: null }]],
        ["inf:live-voice:key:set", ["made-up-key"]],
        ["inf:live-voice:key:remove", []],
      ] as const;
      for (const [channel, args] of asks) {
        expect(await older.invoke(channel, [...args] as never)).toEqual(known);
        expect(
          liveVoiceViewSchema.parse(await current.invoke(channel, [...args] as never)),
        ).toEqual(answer);
      }
      for (const [channel, args] of [
        ["inf:live-voice:openai-key:set", ["made-up-key"]],
        ["inf:live-voice:openai-key:remove", []],
      ] as const)
        expect(await current.invoke(channel, [...args] as never)).toEqual(answer);
    } finally {
      await older.close();
      await current.close();
    }
  },
);
