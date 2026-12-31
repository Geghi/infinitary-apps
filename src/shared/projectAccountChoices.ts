import { accountKeyOn } from "./accountKeys";
import type { AccountView } from "./accounts";
import { servesProjectWork } from "./accountUseOn";
import { type DeviceSignIns, signInPlace, wordedPlace } from "./signIns";

/** An enabled account a project could fix, with the key its work is routed by. */
export type AccountChoice = {
  /** The key Use on and routing name it by (`accountKeyOn`): its id here, `id@computer` on a computer. */
  key: string;
  account: AccountView;
  /** Where a computer's account lives, in words; none for this Mac's own. */
  where?: string | undefined;
};

/**
 * Every enabled account, this Mac's own then each computer's as it last said
 * them: the one list the project page's menu, its words and the refusal of a
 * choice all read.
 */
export function accountChoices(
  own: readonly AccountView[],
  computers: readonly DeviceSignIns[],
): AccountChoice[] {
  return [
    ...own.map((account) => ({ key: accountKeyOn(null, account.id), account })),
    ...computers.flatMap((device) =>
      (device.signIns?.accounts ?? []).map((account) => ({
        key: accountKeyOn(device.deviceId, account.id),
        account,
        where: wordedPlace(signInPlace(device)).where,
      })),
    ),
  ].filter(({ account }) => account.enabled);
}

/** The accounts whose Use on includes the project: the only ones its menu offers (`servesProjectWork`). */
export function offeredForProject(
  choices: readonly AccountChoice[],
  projectId: string,
): AccountChoice[] {
  return choices.filter(({ key, account }) =>
    servesProjectWork({ key, useOn: account.useOn }, { id: projectId }),
  );
}
