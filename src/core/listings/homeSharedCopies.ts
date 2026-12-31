import type { GithubGatewayService } from "../orchestrator/githubGateway";
import type { Ticker } from "../orchestrator/ticker";
import type { AppPaths } from "../paths";
import type { TaskService } from "../tasks/taskService";
import { NewVersionOffers } from "./newVersionOffers";
import type { ShareHost } from "./shareCommand";
import { SharedCopies, type SharedCopiesParts } from "./sharedCopies";
import { SharedCopyStore } from "./sharedCopyStore";

/** The public list as the plugins hold it: as last read, or asked for again. */
type Listed = Pick<SharedCopiesParts, "held" | "facts"> & {
  view: (fresh: boolean) => Promise<unknown>;
};

const READ_EVERY_MS = 60 * 60 * 1000;

/**
 * Which listing each of the captain's items is linked to, and which copy is
 * ahead (docs/listing-share.md, "Linked copies"), told of each share sent and
 * known to each share drafted. The public list is held by the plugins, which
 * start later, so a read before `start` has none yet.
 */
export function homeSharedCopies({
  db,
  paths,
  shareHost,
  githubGateway,
  tasks,
  ticker,
  redrawCards,
}: {
  db: ConstructorParameters<typeof SharedCopyStore>[0];
  paths: Pick<AppPaths, "personalWorkspaceDir" | "personalCacheDir">;
  shareHost: ShareHost;
  githubGateway: Pick<GithubGatewayService, "shareSent">;
  tasks: SharedCopiesParts["tasks"] & Pick<TaskService, "onChange" | "eventsOfKinds">;
  ticker: Pick<Ticker, "now" | "register">;
  /** Draws the open cards again; the stack is built after this. */
  redrawCards: () => void;
}): {
  sharedCopies: SharedCopies;
  newVersions: NewVersionOffers;
  start: (listings: Listed) => void;
} {
  let listed: Listed = {
    held: async () => null,
    facts: async () => ({ adds: null, of: () => ({}) }),
    view: async () => undefined,
  };
  const sharedCopies = new SharedCopies({
    store: new SharedCopyStore(db, () => void newVersions.refresh()),
    workspaceDir: paths.personalWorkspaceDir,
    scratchDir: paths.personalCacheDir,
    items: shareHost.items,
    login: shareHost.login,
    github: shareHost.github,
    held: () => listed.held(),
    facts: () => listed.facts(),
    tasks,
    now: ticker.now,
  });
  const newVersions = new NewVersionOffers({
    ahead: () => sharedCopies.ahead(),
    tasks,
    relist: () => listed.view(true),
    redraw: redrawCards,
  });
  tasks.onChange((change) => newVersions.heard(change));
  githubGateway.shareSent = (share, at) => sharedCopies.sent(share, at);
  shareHost.copies = sharedCopies;
  shareHost.listed = () => listed.held();
  const read = () =>
    sharedCopies
      .refreshDaily()
      .catch((error: unknown) => console.warn("[infinitary] shared copies were not read:", error))
      .then(() => newVersions.refresh());
  return {
    sharedCopies,
    newVersions,
    start: (listings) => {
      listed = listings;
      void sharedCopies
        .fill()
        .catch((error: unknown) =>
          console.warn("[infinitary] shared copies were not linked:", error),
        )
        .then(read);
      // Hourly, so a computer that slept reads within the hour; each shared copy is asked about once a day.
      ticker.register("shared-copies", READ_EVERY_MS, read);
    },
  };
}
