import { hostOfSignInKey, signInServingProject } from "@shared/forgeAccounts";
import {
  type FirstCommitProject,
  type HostCommitNames,
  NO_HOST_NAMES,
} from "../workspace/commitName";
import type { ForgeSignInStore, ForgeSignIns } from "./signIns";

/** The names a commit on one host can carry, from that host's account for the task. */
export type CommitNamesOn = (host: string) => HostCommitNames;

/**
 * "Commits as" and the private commit address are each account's own
 * (docs/forge.md, "Several accounts on one host"): on the project's host,
 * the account serving the project names its commits; on any other host,
 * that host's first account does.
 */
export function projectCommitNames(
  signIns: Pick<ForgeSignIns, "keyServing" | "keyOn" | "commitNames">,
  project: { host?: { name: string | null } | null; forgeAccount?: string | null } | undefined,
): CommitNamesOn {
  return (host) => {
    const key =
      project?.host?.name === host
        ? signIns.keyServing({ host, account: project.forgeAccount })
        : signIns.keyOn(host);
    return key ? signIns.commitNames(key) : NO_HOST_NAMES;
  };
}

/**
 * The same names on a computer that runs work, from its own sign-ins and
 * the account its task's working copy was made for. Unlike the home's, it
 * looks for that account on every host, not only the project's.
 */
export function accountCommitNames(
  store: Pick<ForgeSignInStore, "accounts" | "commitNames">,
  account: string | undefined,
): CommitNamesOn {
  return (host) => {
    const key = signInServingProject({ host, account }, store.accounts(host));
    return key ? store.commitNames(key) : NO_HOST_NAMES;
  };
}

/**
 * The names a new project's first commit can carry (docs/fleet.md, "A new project's first
 * commit"): those of the account serving it on its host, else the first name any account signed
 * in here has. That one stands behind Git's saved name even where it is a Commits as, since the
 * person set it for another host.
 */
export function firstCommitNames(
  store: Pick<ForgeSignInStore, "keys" | "accounts" | "commitNames">,
  { host, account }: FirstCommitProject,
): HostCommitNames {
  const namesOf = (key: string) => {
    try {
      return store.commitNames(key);
    } catch {
      // An unreadable Commits as stops a crewmate's session; it never stops a project being added.
      return NO_HOST_NAMES;
    }
  };
  const serving = host && signInServingProject({ host, account }, store.accounts(host));
  const own = serving ? namesOf(serving) : NO_HOST_NAMES;
  if (own.commitsAs || own.account) return own;
  for (const key of store.keys()) {
    if (hostOfSignInKey(key) === host) continue;
    const { commitsAs, account: address } = namesOf(key);
    if (commitsAs || address) return { commitsAs: null, account: commitsAs ?? address };
  }
  return NO_HOST_NAMES;
}
