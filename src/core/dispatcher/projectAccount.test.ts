import type { AccountView } from "@shared/accounts";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreServices } from "../coreServices";
import { RepoRegistry } from "../workspace/repoRegistry";
import { setProjectAccount } from "./projectAccount";

/**
 * Choosing a project's Account (docs/subscriptions-tab.md, "A project's
 * Account"): only an account whose Use on includes the project is taken, a
 * refusal names what passes, and nothing is written when it refuses.
 */
const account = (id: string, label: string, extra: Partial<AccountView> = {}): AccountView => ({
  id,
  providerId: "anthropic-claude",
  kind: "subscription_oauth",
  label,
  enabled: true,
  connected: true,
  pinned: false,
  createdAt: 1,
  ...extra,
});

async function world(accounts: AccountView[]) {
  const repos = new RepoRegistry(freshDatabase(), scratchDir("infinitary-fleet-"));
  const { repo } = await repos.setup({ kind: "init", name: "observatory" });
  const projectId = repos.projectOf(repo.id)?.id ?? "";
  const invalidated: string[] = [];
  const services = {
    repos,
    vault: { views: async () => accounts },
    deviceSignIns: { read: async () => [] },
    tasks: { invalidatePresentation: (what: string) => void invalidated.push(what) },
  } as unknown as Pick<CoreServices, "repos" | "tasks" | "vault" | "deviceSignIns">;
  return { services, repos, projectId, invalidated };
}

describe("choosing a project's account", () => {
  it("fixes an account the project's Use on allows and has the board read its projects again", async () => {
    const { services, repos, projectId, invalidated } = await world([account("acct_b", "Studio")]);
    await expect(setProjectAccount(services, projectId, "acct_b")).resolves.toEqual({
      id: projectId,
      account: "acct_b",
      was: null,
    });
    expect(repos.projectAccount(projectId)).toBe("acct_b");
    expect(invalidated).toEqual(["projects"]);
  });

  it("refuses an account whose Use on leaves the project out, naming the one that passes, and writes nothing", async () => {
    const { services, repos, projectId } = await world([
      account("acct_a", "Work", { useOn: ["proj-other"] }),
      account("acct_b", "Studio"),
    ]);
    await expect(setProjectAccount(services, projectId, "acct_a")).rejects.toThrow(/Studio/);
    expect(repos.projectAccount(projectId)).toBeUndefined();
  });

  it("refuses an account nothing holds when none passes", async () => {
    const { services, projectId } = await world([]);
    await expect(setProjectAccount(services, projectId, "acct_gone")).rejects.toThrow();
  });

  it("takes the account back with null, even one removed since", async () => {
    const { services, repos, projectId } = await world([account("acct_b", "Studio")]);
    await setProjectAccount(services, projectId, "acct_b");
    vi.spyOn(services.vault, "views").mockResolvedValue([]);
    await expect(setProjectAccount(services, projectId, null)).resolves.toMatchObject({
      account: null,
      was: "acct_b",
    });
    expect(repos.projectAccount(projectId)).toBeUndefined();
  });
});
