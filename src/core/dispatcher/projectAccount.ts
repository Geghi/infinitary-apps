import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { accountChoices, offeredForProject } from "@shared/projectAccountChoices";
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
    const offered = offeredForProject(
      accountChoices(await services.vault.views(), await services.deviceSignIns.read()),
      projectId,
    );
    if (!offered.some(({ key }) => key === account)) {
      const names = offered.map(({ account: each }) =>
        m.settingsProjectsAccountsName({
          provider: catalogEntry(each.providerId)?.name ?? each.providerId,
          account: each.label,
        }),
      );
      throw new Error(
        names.length > 0
          ? m.settingsProjectsAccountRefused({ account, choices: formatList(names) })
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
 * that account, which the person can change. An account whose Use on leaves
 * the new project out is not taken (`setProjectAccount`), and that is no
 * failure of the project's creation.
 */
export async function proposeProjectAccount(
  services: Parameters<typeof setProjectAccount>[0],
  projectId: string,
  path: string,
): Promise<void> {
  const proposed = services.repos.proposedAccountFor(path);
  if (proposed) await setProjectAccount(services, projectId, proposed).catch(() => undefined);
}
