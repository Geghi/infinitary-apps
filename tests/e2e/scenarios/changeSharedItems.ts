import { readFileSync } from "node:fs";
import { completionCardBody } from "../../helpers/completionCard";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { calledTool } from "../providerRequest";

/**
 * One crewmate that changes several of the captain's own items in their
 * workspace, and shows one note of it (docs/listing-share.md, "Offered when a
 * change is finished"). A replay of the host's part: the same tools a panel
 * build calls, from its edits to its saved report.
 */
export const CHANGE_ASKED = "show seconds on my clocks and in my reading desk";
export const CHANGE_REPORT = "The clocks and the reading desk show seconds.";
export const CHANGE_NOTE = "Your clocks and reading desk show seconds";
/** The closing line the first mate settles the task with, which the app adds to the note. */
export const CHANGE_SETTLED = "Seconds show on both now.";
/** Each file it adds a line to, and that line. */
export const CHANGED_FILES = {
  "tokyo-clock/panel.tsx": "tests/fixtures/personal-skills/tokyo-clock/panel.tsx",
  "osaka-clock/panel.tsx": "tests/fixtures/personal-skills/tokyo-clock/panel.tsx",
  "runbooks/reading-desk/reading/panel.tsx": "tests/fixtures/panel-cards/reading-list/panel.tsx",
} as const;
const ADDED = "\n// Seconds beside the minutes.\n";
/** What the second share says while its crewmate works on; the first runs the Share runbook's own replay. */
const RUNBOOK_SHARE = `Share the captain's runbook`;

const calls = (...scripted: ScriptedCall[]) => ({ calls: scripted });

export const changeSharedItems: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!wantsStream) return undefined;
    if (isFirstmate) {
      if (hasToolResults) return undefined;
      const reported = /reported on task ([\w-]+)/.exec(latestUserTail)?.[1];
      if (reported && latestUserTail.includes(CHANGE_REPORT))
        return calls({
          name: "settle_task",
          args: {
            task_id: reported,
            mode: "done",
            why: "finished",
            evidence: "its report saved the changed files",
            closing_sentence: CHANGE_SETTLED,
          },
        });
      if (!latestUserTail.includes(CHANGE_ASKED)) return undefined;
      return calls({
        name: "spawn_crewmate",
        args: {
          title: "Show seconds",
          goal: `Do what was asked: ${CHANGE_ASKED}`,
          user_words: CHANGE_ASKED,
          personal_ui: true,
        },
      });
    }
    if (body.includes(RUNBOOK_SHARE)) {
      if (calledTool(body, "report")) return { text: "The files are being read." };
      return calls({
        name: "report",
        args: {
          text: "Reading the runbook's files.",
          summary: "Reading the runbook's files.",
          check_back: { minutes: 60, waiting_for: "the files to be read" },
        },
      });
    }
    if (!body.includes(CHANGE_ASKED)) return undefined;
    if (!calledTool(body, "write"))
      return calls(
        ...Object.entries(CHANGED_FILES).map(([path, from]) => ({
          name: "write" as const,
          args: { path, content: `${readFileSync(from, "utf8")}${ADDED}` },
        })),
      );
    if (!calledTool(body, "lint_panel")) return calls({ name: "lint_panel", args: {} });
    if (!calledTool(body, "emit_card"))
      return calls({
        name: "emit_card",
        args: {
          title: CHANGE_NOTE,
          answering: true,
          body: completionCardBody(
            "<p>You asked for seconds on your clocks and in your reading desk.</p>",
            `<p>${CHANGE_REPORT}</p>`,
            "<p>They stopped at the minute.</p>",
            "<p>They show seconds now.</p>",
          ),
        },
      });
    if (!calledTool(body, "report"))
      return calls({ name: "report", args: { text: CHANGE_REPORT } });
    return { text: "done" };
  };
