import type { RepoView } from "@shared/repos";
import type { ProjectView } from "@shared/tasks";
import { expect, test } from "vitest";
import { fakeBridge } from "./bridge";
import { afterNextFrame, held, shown } from "./devicesTab";
import { seededHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * A link into Settings names a project before the lists it is found in are
 * read, as from a card pressed in a window just opened. INF-24080: following
 * the link opens that project once its data arrives, with the keyboard on the
 * page's Back, however late the lists answer.
 */

const PROJECT = { name: "wallet", key: "WAL" } as const;

test("a link to a project opens its page once the lists answer, with focus on Back", async () => {
  const home = await seededHome({ project: PROJECT });
  const repos = held<RepoView[]>();
  const bridge = fakeBridge(home);
  await openSize();
  await openWindow(bridge);
  bridge.answer("inf:repos:list", () => repos.promise);

  const project = (home["inf:projects:list"] as ProjectView[]).find(
    (each) => each.key === PROJECT.key,
  );
  if (!project) throw new Error(`The seeded home lists no ${PROJECT.key}`);
  const read = bridge.requests("inf:repos:list").length;
  bridge.push("inf:event", { type: "settings_shown", section: "projects", item: project.id });
  await expect.poll(() => bridge.requests("inf:repos:list").length).toBeGreaterThan(read);
  await afterNextFrame();
  expect(document.querySelector("[data-project-page]")).toBeNull();

  repos.resolve(home["inf:repos:list"] as RepoView[]);
  const opened = await shown(`[data-project-page="${PROJECT.key}"]`);
  await expect
    .poll(() => document.activeElement)
    .toBe(opened.querySelector("[data-project-back]") ?? "no Back on the page");
});
