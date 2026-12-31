import type { AccountView } from "@shared/accounts";
import * as m from "@shared/i18n/messages.generated";
import {
  type AccountChoice,
  accountChoices,
  offeredForProject,
} from "@shared/projectAccountChoices";
import { catalogEntry } from "@shared/providers";
import type { DeviceSignIns } from "@shared/signIns";

export function namedProjectAccount(account: AccountView, where?: string): string {
  const named = m.settingsProjectsAccountsName({
    provider: catalogEntry(account.providerId)?.name ?? account.providerId,
    account: account.label,
  });
  return where ? m.settingsProjectsAccountsThere({ account: named, where }) : named;
}

const nameOf = ({ account, where }: AccountChoice) => namedProjectAccount(account, where);

/**
 * The accounts a project's work may run on (docs/subscriptions-tab.md, "Use
 * on"), named as its Account row names them: by provider and label, a
 * computer's with where it is, since two providers' accounts often share a
 * label such as Personal. Undefined while no account anywhere is
 * limited, when every account serves every project and the row lists none.
 */
export function projectAccountNames(
  own: readonly AccountView[],
  computers: readonly DeviceSignIns[],
  projectId: string,
): string[] | undefined {
  const every = [...own, ...computers.flatMap((device) => device.signIns?.accounts ?? [])];
  if (!every.some((account) => account.useOn !== undefined)) return undefined;
  return offeredForProject(accountChoices(own, computers), projectId).map(nameOf);
}

/** What the project page's Account row shows for the account a project fixed (`project-account.md`). */
export type ProjectAccountRow = {
  /** The menu's accounts: only those whose Use on includes the project. */
  offered: { key: string; name: string }[];
  /** The fixed account, when the project has one, and why it cannot run work now. */
  fixed?: {
    key: string;
    /** Its name; undefined once it is removed. */
    name: string | undefined;
    state: "ready" | "removed" | "left-out";
  };
};

/**
 * The Account row's menu and the fixed account's standing, read from the
 * same lists the choice is refused against (`accountChoices`). The row
 * shows only with a choice to make or a fixed account to explain.
 */
export function projectAccountRow(
  own: readonly AccountView[],
  computers: readonly DeviceSignIns[],
  projectId: string,
  fixed: string | undefined,
): ProjectAccountRow | undefined {
  const choices = accountChoices(own, computers);
  const offered = offeredForProject(choices, projectId);
  const row: ProjectAccountRow = {
    offered: offered.map((one) => ({ key: one.key, name: nameOf(one) })),
  };
  if (fixed !== undefined) {
    const found = choices.find(({ key }) => key === fixed);
    row.fixed = {
      key: fixed,
      name: found ? nameOf(found) : undefined,
      state: !found ? "removed" : offered.some(({ key }) => key === fixed) ? "ready" : "left-out",
    };
  }
  return fixed !== undefined || choices.length > 1 ? row : undefined;
}

/**
 * The phone's note on a project that fixed an account: the account it uses,
 * or why its work waits. Undefined for a project that fixed none, whose note
 * is the accounts its Use on allows (`projectAccountNames`).
 */
export function projectAccountNote(
  own: readonly AccountView[],
  computers: readonly DeviceSignIns[],
  projectId: string,
  fixed: string | undefined,
): { text: string; warn: boolean } | undefined {
  const standing = projectAccountRow(own, computers, projectId, fixed)?.fixed;
  if (!standing) return undefined;
  if (standing.state === "removed") return { text: m.settingsProjectsAccountGone(), warn: true };
  const account = standing.name ?? standing.key;
  return standing.state === "left-out"
    ? { text: m.settingsProjectsAccountLeftOut({ account }), warn: true }
    : { text: m.settingsProjectsAccountLine({ account }), warn: false };
}
