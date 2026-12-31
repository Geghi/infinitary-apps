import type { AccountView } from "@shared/accounts";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreServices } from "../coreServices";
import { RepoRegistry } from "../workspace/repoRegistry";
import { proposeProjectAccount, setProjectAccount } from "./projectAccount";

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

  it("refuses a paused account, which no work could run on, naming the one that passes", async () => {
    const { services, repos, projectId } = await world([
      account("acct_a", "Work", { enabled: false }),
      account("acct_b", "Studio"),
    ]);
    await expect(setProjectAccount(services, projectId, "acct_a")).rejects.toThrow(
      "Claude Work may not run this project's work. Choose one of: Claude Studio.",
    );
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

describe("proposing a new project the account of the project holding its folder", () => {
  async function child(accounts: AccountView[], parentFixed: string | undefined) {
    const parent = await world(accounts);
    if (parentFixed) parent.repos.setProjectAccount(parent.projectId, parentFixed);
    const { repo } = await parent.repos.setup({ kind: "init", name: "dome" });
    const childId = parent.repos.projectOf(repo.id)?.id ?? "";
    const inside = parent.repos.get(parent.repos.list()[0]?.id ?? "")?.path ?? "";
    return { ...parent, childId, inside: `${inside}/dome` };
  }

  it("gives the child the account and says so", async () => {
    const world = await child([account("acct_b", "Studio")], "acct_b");
    await expect(proposeProjectAccount(world.services, world.childId, world.inside)).resolves.toBe(
      "This project uses only Claude Studio, like the project that holds its folder. Change it under Account on its page.",
    );
    expect(world.repos.projectAccount(world.childId)).toBe("acct_b");
  });

  it("leaves the child on any account and says why when its Use on leaves the child out", async () => {
    const world = await child(
      [account("acct_a", "Work", { useOn: ["proj-other"] }), account("acct_b", "Studio")],
      "acct_a",
    );
    await expect(proposeProjectAccount(world.services, world.childId, world.inside)).resolves.toBe(
      "The project that holds this folder fixed an account, but this project did not take it. Claude Work may not run this project's work. Choose one of: Claude Studio.",
    );
    expect(world.repos.projectAccount(world.childId)).toBeUndefined();
  });

  it("reads the accounts once, so a read that fails afterwards cannot turn a created project into a failed setup", async () => {
    const world = await child([account("acct_b", "Studio")], "acct_b");
    const read = vi.spyOn(world.services.vault, "views");
    await proposeProjectAccount(world.services, world.childId, world.inside);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRejectedValue(new Error("the accounts could not be read"));
    await expect(
      proposeProjectAccount(world.services, world.childId, world.inside),
    ).resolves.toContain("the accounts could not be read");
  });

  it("names an account no list holds by the placeholder, never its key", async () => {
    const world = await child([account("acct_b", "Studio")], "acct_gone@mini");
    const note = await proposeProjectAccount(world.services, world.childId, world.inside);
    expect(note).toContain("the account chosen for this project may not run");
    expect(note).not.toContain("acct_gone");
  });

  it("says nothing when the project holding the folder fixed none", async () => {
    const world = await child([account("acct_b", "Studio")], undefined);
    await expect(
      proposeProjectAccount(world.services, world.childId, world.inside),
    ).resolves.toBeUndefined();
  });
});
