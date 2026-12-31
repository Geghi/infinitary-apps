import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  type AccountChoice,
  accountChoices,
  offeredForProject,
} from "@shared/projectAccountChoices";
import { catalogEntry } from "@shared/providers";
import type { CoreServices } from "../coreServices";

/**
 * `inf:projects:account`: fix the one account a project's work runs on, or
 * clear it with null (`project-account.md`), and have the board read its
 * projects again. Only an account whose Use on includes the project is
 * taken; a refusal names what passes, and nothing is written. The project
 * page's Account row and the first mate's `project-account` line share it.
 */
export async function setProjectAccount(
  services: Pick<CoreServices, "repos" | "tasks" | "vault" | "deviceSignIns">,
  projectId: string,
  account: string | null,
): Promise<{ id: string; account: string | null; was: string | null }> {
  if (account !== null) {
    const choices = await choicesOf(services);
    const offered = offeredForProject(choices, projectId);
    if (!offered.some(({ key }) => key === account)) {
      const names = offered.map(namedAccount);
      throw new Error(
        names.length > 0
          ? m.settingsProjectsAccountRefused({
              account: nameOfKey(choices, account),
              choices: formatList(names),
            })
          : m.settingsProjectsAccountRefusedNone(),
      );
    }
  }
  const changed = services.repos.setProjectAccount(projectId, account);
  services.tasks.invalidatePresentation("projects");
  return changed;
}

/**
 * A new project in a subfolder of a project that fixed an account is given
 * that account, which the person can change on its page. An account whose Use
 * on leaves the new project out is not taken (`setProjectAccount`), and that
 * is no failure of the project's creation. The line returned says which
 * happened, for the window that added it to show.
 */
export async function proposeProjectAccount(
  services: Parameters<typeof setProjectAccount>[0],
  projectId: string | undefined,
  path: string,
): Promise<string | undefined> {
  const proposed = projectId ? services.repos.proposedAccountFor(path) : undefined;
  if (!projectId || !proposed) return undefined;
  try {
    await setProjectAccount(services, projectId, proposed);
  } catch (caught) {
    return m.settingsAddProjectAccountNotTaken({
      reason: caught instanceof Error ? caught.message : String(caught),
    });
  }
  return m.settingsAddProjectAccountTaken({
    account: nameOfKey(await choicesOf(services), proposed),
  });
}

/** Every account this Mac and each computer holds, paused ones too (`accountChoices`). */
async function choicesOf(
  services: Pick<CoreServices, "vault" | "deviceSignIns">,
): Promise<AccountChoice[]> {
  return accountChoices(await services.vault.views(), await services.deviceSignIns.read());
}

/** An account's words as the project's Account row names it, or its key where no list holds it. */
function nameOfKey(choices: readonly AccountChoice[], key: string): string {
  const choice = choices.find((one) => one.key === key);
  return choice ? namedAccount(choice) : key;
}

function namedAccount({ account, where }: AccountChoice): string {
  const named = m.settingsProjectsAccountsName({
    provider: catalogEntry(account.providerId)?.name ?? account.providerId,
    account: account.label,
  });
  return where ? m.settingsProjectsAccountsThere({ account: named, where }) : named;
}
