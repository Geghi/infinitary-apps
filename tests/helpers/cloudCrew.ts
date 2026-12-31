import type { Card } from "@shared/cards";
import { CLOUD } from "@shared/runsIn";
import {
  type CloudSandboxes,
  cloudSandboxes,
  cloudTask,
} from "../../src/core/environments/cloudSandboxes";
import { cloudAskCardId } from "../../src/core/orchestrator/cloudHold";
import { CloudConnectionStore } from "../../src/core/storage/cloudConnectionStore";
import { seedTask } from "../../src/core/tasks/seedTask";
import { seedProject } from "../../src/core/workspace/seedProject";
import { fakeCrewmate, type SetupExtras, setup } from "./crewHarness";
import { scratchDir } from "./scratchDirs";

export const CODEX = { provider: "openai-codex", id: "gpt-6.1-sol" };

/**
 * A crew with one account at a cloud sandbox provider and a project whose
 * code may not go there yet: the real choice of account, its real tables and
 * the real supervisor. The provider is never reached, so `opened` names each
 * task whose sandbox a start asked for, and nothing runs in one.
 */
export function cloudCrew(extras: SetupExtras = {}) {
  /** What the integrations' own settings say. */
  const account = { paused: false };
  const opened: string[] = [];
  const dataDir = scratchDir("cloud-crew-");
  let cloud: CloudSandboxes | undefined;
  const accounts = () => {
    if (!cloud) throw new Error("The harness opened no account.");
    return cloud;
  };
  const h = setup(fakeCrewmate({ model: CODEX }), {
    routedModel: CODEX,
    taskCommands: {
      grant: () => ({ env: {}, path: ["/app/axi-bin"] }),
      grantAppTools: () => ({ env: {}, path: ["/app/axi-bin"] }),
    },
    ...extras,
    cloud: (db) => {
      new CloudConnectionStore(db, () => Date.now()).add({
        id: "boat",
        provider: "boat",
        ref: "k",
      });
      cloud = cloudSandboxes({
        db,
        dataDir,
        resourcesDir: ".",
        secrets: { shown: () => true, registerBroker: () => {} } as never,
        taskOf: (id) => cloudTask(h.tasks.get(id)),
        standing: () => ({ name: "boat.dev", paused: account.paused, served: true }),
        environments: () => ({}) as never,
        changed: () => h.supervisor.starts.cloud.recheck(),
        now: () => Date.now(),
        log: () => {},
      });
      return cloud;
    },
    environments: {
      refusal: async (_runtime, taskId) => accounts().clouds.refusal(taskId),
      open: async ({ taskId, runtime }) => {
        if (runtime !== CLOUD) throw new Error(`A ${runtime} was opened.`);
        opened.push(taskId);
        return { name: "boat.dev", enter: "/enter", size: { cpus: 2, memoryMiB: 4096 } };
      },
    },
  });
  seedProject(h.db, {
    id: "tides",
    name: "Tides",
    path: scratchDir("cloud-crew-project-"),
    delivery: "local-only",
  });
  return {
    ...h,
    account,
    accounts,
    opened,
    queue: (id: string, title: string, runsOn?: string) =>
      seedTask(h.tasks, {
        id,
        title,
        repoId: "tides",
        prompt: title,
        status: "queued",
        startPolicy: "when-ready",
        shape: { kind: "fix", ...(runsOn ? { runs_on_ask: runsOn } : {}) },
      }),
    /** The person's words on one task, as update_task writes them; false where the app refuses them. */
    name: (id: string, ask: string | null): boolean => {
      const { placement } = h.supervisor;
      if (placement.runsOnRefusal(id, ask)) return false;
      const words = placement.runsOnWords(id, ask);
      const said = placement.runsOnChangeSaid(id, ask);
      h.tasks.updateFields(id, { runsOn: { ask, words, said } }, "captain");
      placement.runsOnChanged(id);
      return true;
    },
    ask: (): Card | undefined => h.cards().find(({ id }) => id === cloudAskCardId("tides")),
    waits: (id: string) => h.tasks.get(id)?.shape?.placement_wait?.words,
  };
}
