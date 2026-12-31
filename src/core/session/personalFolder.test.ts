import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { installClaudePlugin, pluginSettings } from "../../../tests/helpers/claudePluginHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ResolveClaudeSettings } from "../claude/claudeAccess";
import { readEnabledClaudePlugins } from "../claude/claudePlugins";
import { checkPersonalSource, FOLDER_FILE_BYTES, importsOf, sourceKey } from "./personalFolder";
import {
  type PersonalResources,
  personalResources,
  personalResourcesChanged,
} from "./personalResources";
import { personalSetFiles, personalSetVersion } from "./personalSet";

const SECRET = "SECRET-LOGIN-TOKEN";

function put(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const instructionsOf = (folder: string, home: string) =>
  personalResources(home, new Set(), { enabled: undefined }, folder).instructions?.content;

const skill = (name: string) =>
  `---\nname: ${name}\ndescription: ${name} skill.\n---\nDo ${name}.\n`;

/**
 * The person's home and an account's folder as the account's choice sees them
 * (the brief's fake homes): a home with AGENTS.md, a `~/.claude` with its own
 * memory, two skills and a turned-on plugin, a `.agents` skill; and a Claude
 * Code folder beside it that imports the home's memory, keeps one skill, a
 * plugin turned on only there, and a login that is never read.
 */
function fakeHomes() {
  const home = scratchDir("infinitary-personal-folder-");
  put(join(home, "AGENTS.md"), "Home agents rules.");
  put(join(home, ".claude", "CLAUDE.md"), "Home claude memory.");
  put(join(home, ".claude", "skills", "alpha", "SKILL.md"), skill("alpha"));
  put(join(home, ".claude", "skills", "beta", "SKILL.md"), skill("beta"));
  put(join(home, ".agents", "skills", "gamma", "SKILL.md"), skill("gamma"));
  const homePlugin = installClaudePlugin(home, { name: "home-plugin" });
  const folder = join(home, ".claude-work");
  put(join(folder, "CLAUDE.md"), "@~/.claude/CLAUDE.md\n\nOps rules.\n");
  put(join(folder, "skills", "task-check", "SKILL.md"), skill("task-check"));
  put(join(folder, ".credentials.json"), JSON.stringify({ token: SECRET }));
  put(join(folder, ".claude.json"), JSON.stringify({ token: SECRET }));
  put(join(folder, "history.jsonl"), SECRET);
  put(join(folder, "projects", "p", "chat.jsonl"), SECRET);
  put(join(folder, "sessions", "s.json"), SECRET);
  const opsPlugin = installClaudePlugin(home, { name: "ops-plugin", folder });
  return { home, folder, homePlugin, opsPlugin };
}

/** The client's settings reader as the SDK has it: each folder's own `enabledPlugins`. */
function settingsOf(byFolder: Record<string, Record<string, unknown>>): ResolveClaudeSettings {
  return (options) => pluginSettings(byFolder[options?.configDir ?? "home"] ?? {})(options);
}

async function read(
  world: ReturnType<typeof fakeHomes>,
  folder?: string,
): Promise<PersonalResources> {
  const resolve = settingsOf({
    home: { [world.homePlugin.id]: true },
    [world.folder]: { [world.opsPlugin.id]: true },
  });
  return personalResources(
    world.home,
    new Set(),
    { enabled: await readEnabledClaudePlugins(resolve, folder) },
    folder,
  );
}

describe("an account that chooses a Claude Code folder for its personal files", () => {
  it("leaves an account on Home reading the home's files, with the digest they make", async () => {
    const world = fakeHomes();
    const home = await read(world);
    expect(home.instructions).toEqual({
      path: join(world.home, "AGENTS.md"),
      content: "Home agents rules.",
    });
    expect(home.skills.map((s) => s.name)).toEqual(["gamma", "alpha", "beta"]);
    expect(home.plugins.map((p) => p.id)).toEqual([world.homePlugin.id]);
    expect((await read(world)).digests).toEqual(home.digests);
  });

  it("reads only the folder's CLAUDE.md with its imports, its skills and its plugins", async () => {
    const world = fakeHomes();
    const own = await read(world, world.folder);
    expect(own.instructions?.path).toBe(join(world.folder, "CLAUDE.md"));
    expect(own.instructions?.content).toContain("Ops rules.");
    expect(own.instructions?.content).toContain("Home claude memory.");
    expect(own.instructions?.content).not.toContain("Home agents rules.");
    expect(own.skills.map((s) => s.name)).toEqual(["task-check"]);
    expect(own.plugins.map((p) => p.id)).toEqual([world.opsPlugin.id]);
  });

  it("never reads a login, a history or a conversation of the folder, readable or not", async () => {
    const world = fakeHomes();
    const files = (folder: string) =>
      personalSetFiles(world.home, { plugins: {}, skillsDir: true }, [], folder).files.map(
        (file) => file.path,
      );
    const before = files(world.folder);
    const digest = (await read(world, world.folder)).digests;
    expect(before).toEqual(
      expect.arrayContaining([".claude/CLAUDE.md", ".claude/skills/task-check/SKILL.md"]),
    );
    for (const name of [
      ".credentials.json",
      ".claude.json",
      "history.jsonl",
      "projects",
      "sessions",
    ])
      expect(before.some((path) => path.includes(name))).toBe(false);
    chmodSync(join(world.folder, ".credentials.json"), 0o000);
    expect(files(world.folder)).toEqual(before);
    expect((await read(world, world.folder)).digests).toEqual(digest);
    chmodSync(join(world.folder, ".credentials.json"), 0o600);
  });

  it("refuses an import, a link or a skill that leads to the login or a conversation", async () => {
    const world = fakeHomes();
    symlinkSync(join(world.folder, ".credentials.json"), join(world.home, "login-link.md"));
    put(
      join(world.folder, "CLAUDE.md"),
      [
        "Ops rules.",
        "@.credentials.json",
        "@./.claude.json",
        "@history.jsonl",
        "@projects/p/chat.jsonl",
        "@sessions/s.json",
        "@../login-link.md",
        `@${join(world.folder, ".credentials.json")}`,
      ].join("\n"),
    );
    symlinkSync(world.folder, join(world.folder, "skills", "whole-folder"));
    const own = await read(world, world.folder);
    expect(own.instructions?.content).not.toContain(SECRET);
    expect(own.skills.map((s) => s.name)).toEqual(["task-check"]);
    const set = personalSetFiles(world.home, { plugins: {}, skillsDir: true }, [], world.folder);
    expect(set.files.some((file) => file.data.includes(SECRET))).toBe(false);
  });

  it("follows imports five levels deep, a file once, and stops at the size limit", () => {
    const folder = scratchDir("infinitary-personal-imports-");
    for (let level = 0; level <= 7; level += 1)
      put(
        join(folder, level === 0 ? "CLAUDE.md" : `level-${level}.md`),
        `level ${level}\n@level-${level + 1}.md\n@CLAUDE.md\n`,
      );
    const text = instructionsOf(folder, scratchDir("infinitary-personal-imports-home-"));
    for (const level of [0, 1, 2, 3, 4, 5]) expect(text).toContain(`level ${level}\n`);
    for (const level of [6, 7]) expect(text).not.toContain(`level ${level}\n`);
    expect(text?.match(/level 0\n/g)).toHaveLength(1);

    const big = scratchDir("infinitary-personal-big-");
    put(join(big, "CLAUDE.md"), "head\n@first.md\n@second.md\n");
    put(join(big, "first.md"), `FIRST${"x".repeat(FOLDER_FILE_BYTES - 6000)}`);
    put(join(big, "second.md"), `SECOND${"y".repeat(FOLDER_FILE_BYTES - 6000)}`);
    const capped = instructionsOf(big, big) ?? "";
    expect(capped).toContain("FIRST");
    expect(capped).not.toContain("SECOND");
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(FOLDER_FILE_BYTES);
  });

  it("finds an import after a space or a line start, never in code", () => {
    expect(
      importsOf(
        [
          "See @docs/a.md and @~/b.md.",
          "mail me@example.com",
          "`@span.md`",
          "```",
          "@fenced.md",
          "```",
        ].join("\n"),
      ),
    ).toEqual(["docs/a.md", "~/b.md"]);
  });

  it("changes the digest and the version with the source, and a switch back reads the other set", async () => {
    const world = fakeHomes();
    const sets = (folder?: string) =>
      personalSetVersion(world.home, new Map(), { plugins: {}, skillsDir: true }, [], folder)
        .version;
    const fromHome = await read(world);
    const fromFolder = await read(world, world.folder);
    expect(personalResourcesChanged(fromHome.digests, fromFolder.digests)).toBe(true);
    expect(sets(world.folder)).not.toBe(sets());
    const first = sets(world.folder);
    put(join(world.folder, "CLAUDE.md"), "@~/.claude/CLAUDE.md\n\nOps rules, edited.\n");
    expect(sets(world.folder)).not.toBe(first);
    const edited = await read(world, world.folder);
    expect(personalResourcesChanged(fromFolder.digests, edited.digests)).toBe(true);
    // B back to A: the account's own set again, with nothing of the folder in it.
    const back = await read(world);
    expect(back.digests).toEqual(fromHome.digests);
    expect(back.instructions?.content).toBe("Home agents rules.");
  });

  it("keys a source by its folder", () => {
    expect(sourceKey("/srv/one")).not.toBe(sourceKey("/srv/two"));
    expect(sourceKey("/srv/one")).toBe(sourceKey("/srv/one"));
  });
});

describe("the checks when a folder is chosen", () => {
  it("accepts a readable folder with CLAUDE.md, skills or plugins, and answers its real path", async () => {
    const world = fakeHomes();
    expect(await checkPersonalSource(world.folder)).toEqual({ ok: true, folder: world.folder });
    const only = scratchDir("infinitary-personal-only-skills-");
    mkdirSync(join(only, "plugins"));
    expect(await checkPersonalSource(only)).toMatchObject({ ok: true });
    const linked = join(scratchDir("infinitary-personal-link-"), "ops");
    symlinkSync(world.folder, linked);
    expect(await checkPersonalSource(linked)).toEqual({ ok: true, folder: world.folder });
  });

  it.each([
    ["not-absolute", (): string => "relative/folder"],
    ["missing", (): string => join(scratchDir("infinitary-personal-gone-"), "nope")],
    [
      "not-a-folder",
      (): string => {
        const file = join(scratchDir("infinitary-personal-file-"), "file");
        put(file, "x");
        return file;
      },
    ],
    ["nothing-to-read", (): string => scratchDir("infinitary-personal-empty-")],
    [
      "login-folder",
      (): string => {
        const login = join(scratchDir("infinitary-personal-login-"), ".claude-infinitary-1a2b3c4d");
        put(join(login, "CLAUDE.md"), "x");
        return login;
      },
    ],
  ] as const)("refuses %s", async (why, make) => {
    expect(await checkPersonalSource(make())).toEqual({ ok: false, why });
  });

  it("refuses a folder that cannot be listed", async () => {
    const folder = scratchDir("infinitary-personal-locked-");
    put(join(folder, "CLAUDE.md"), "x");
    chmodSync(folder, 0o000);
    try {
      const answer = await checkPersonalSource(folder);
      // A user that may read anything (a root test runner) reads it; nobody else does.
      if (process.getuid?.() !== 0) expect(answer).toEqual({ ok: false, why: "unreadable" });
    } finally {
      chmodSync(folder, 0o700);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
