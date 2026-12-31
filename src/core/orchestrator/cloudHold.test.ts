import { AUTOMATIC_COMPUTER } from "@shared/placement";
import { CLOUD } from "@shared/runsIn";
import { describe, expect, it, vi } from "vitest";
import { cloudCrew } from "../../../tests/helpers/cloudCrew";
import { fakeCrewTimersEachTest, tick, workComputer } from "../../../tests/helpers/crewHarness";

/**
 * A task whose Runs on names a cloud sandbox, from the approved plan that made
 * it one more place there: "Before a project's code first goes to a provider
 * account, a card with a host-held Allow asks, saying that it covers the
 * project's later tasks, the monthly limit and about how many tasks that is;
 * its other choice runs the task on a computer. A named sandbox that cannot
 * take the task waits and says why, never run elsewhere."
 */

fakeCrewTimersEachTest();

const start = async (h: ReturnType<typeof cloudCrew>, ...ids: string[]) => {
  for (const id of ids) await h.supervisor.starts.dispatchQueuedTask(id);
  await tick();
};

describe("a project's first task named for a cloud sandbox", () => {
  it("waits while one card asks, and Allow starts it there and every later one with no card", async () => {
    const h = cloudCrew();
    h.queue("links", "Repair links in the docs", CLOUD);
    await start(h, "links");
    expect(h.sessionSpecs).toEqual([]);
    expect(h.ask()).toMatchObject({
      title: "May Tides’s code go to boat.dev?",
      body:
        "<p>“Repair links in the docs” would run there.</p>" +
        "<p>A yes also covers this project’s later tasks.</p>" +
        "<p>All projects together stop at $10 a month there, which is about 200 tasks.</p>",
      actions: [{ label: "Allow" }, { label: "Run on a computer" }],
    });
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "allow");
    await vi.waitFor(() => expect(h.opened).toEqual(["links"]));
    expect(h.ask()).toBeUndefined();
    expect(h.waits("links")).toBeUndefined();

    h.queue("typos", "Fix typos", CLOUD);
    await start(h, "typos");
    await vi.waitFor(() => expect(h.opened).toEqual(["links", "typos"]));
    expect(h.ask()).toBeUndefined();
  });

  it("starts on a computer by the card's other choice, and the project's next one asks again", async () => {
    const h = cloudCrew();
    h.repos.setRunsOn("tides", CLOUD);
    h.queue("links", "Repair links in the docs");
    h.queue("typos", "Fix typos", CLOUD);
    await start(h, "links", "typos");
    expect(h.ask()?.body).toContain("Repair links in the docs");
    expect(h.ask()?.body).toContain("Fix typos");
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "computer");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(2));
    expect(h.opened).toEqual([]);
    expect(h.accounts().view("boat")?.allowed).toEqual([]);

    h.queue("title", "Shorten the title");
    await start(h, "title");
    expect(h.sessionSpecs).toHaveLength(2);
    expect(h.ask()?.body).toContain("Shorten the title");
  });

  // The plan: "That task starts as if the cloud were not on the list."
  it("goes to Automatic by that choice where another computer runs work", async () => {
    const h = cloudCrew({
      machines: workComputer("mini", "Mac mini"),
      automatic: { choose: async () => undefined },
    });
    h.repos.setRunsOn("tides", CLOUD);
    h.queue("links", "Repair links in the docs");
    await start(h, "links");
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "computer");
    await tick();
    expect(h.tasks.get("links")?.shape?.runs_on_ask).toBe(AUTOMATIC_COMPUTER);
    expect(h.opened).toEqual([]);
  });
});

describe("a task named for a cloud sandbox that cannot take it", () => {
  it.each<[string, (h: ReturnType<typeof cloudCrew>) => void, string]>([
    [
      "the provider is paused",
      (h) => {
        h.account.paused = true;
      },
      "boat.dev, which is paused",
    ],
    [
      "its monthly limit has no room",
      (h) => h.accounts().setLimits("boat", { limitUsd: 0.001 }),
      "monthly limit",
    ],
  ])(
    "waits and says why while %s, asks nothing, and starts there once that ends",
    async (_, stop, words) => {
      const h = cloudCrew();
      h.accounts().allow(["boat"], ["tides"]);
      stop(h);
      h.queue("links", "Repair links in the docs", CLOUD);
      await start(h, "links");
      expect(h.waits("links")).toContain(words);
      expect(h.sessionSpecs).toEqual([]);
      expect(h.ask()).toBeUndefined();
      h.account.paused = false;
      h.accounts().setLimits("boat", { limitUsd: 10 });
      await vi.waitFor(() => expect(h.opened).toEqual(["links"]));
    },
  );

  // The plan: "which models may enter" a cloud sandbox stays as it is.
  it("waits for a model that works there, and never runs the named one on a computer", async () => {
    const antigravity = { provider: "google-antigravity", id: "gemini-3.1-pro" };
    const h = cloudCrew({ routedModel: antigravity });
    h.accounts().allow(["boat"], ["tides"]);
    h.queue("links", "Repair links in the docs", CLOUD);
    h.tasks.updateFields(
      "links",
      { model: `${antigravity.provider}/${antigravity.id}` },
      "captain",
    );
    await start(h, "links");
    expect(h.waits("links")).toContain("cloud sandbox");
    expect(h.sessionSpecs).toEqual([]);
  });
});

describe("Details' Runs on row", () => {
  it("names the cloud sandbox with one computer on the list, and what it waits for", async () => {
    const h = cloudCrew();
    const row = (id: string) => {
      const task = h.tasks.get(id);
      return task && h.supervisor.placement.runsOnFact(task);
    };
    const links = h.queue("links", "Repair links in the docs", CLOUD);
    const plain = h.queue("typos", "Fix typos");
    expect(row(links.id)).toMatchObject({ label: "Cloud sandbox", source: "task" });
    expect(row(plain.id)).toBeUndefined();
    await start(h, "links");
    expect(row(links.id)?.reason).toBe(h.waits("links"));
    h.repos.setRunsOn("tides", CLOUD);
    expect(row(plain.id)).toMatchObject({ label: "Cloud sandbox", source: "project" });
  });
});
