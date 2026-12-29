import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { APP_GIT_EMAIL, APP_GIT_NAME, git } from "./git";
import { RepoRegistry } from "./repoRegistry";

/**
 * The rule (INF-19650's reading of the code, settled in INF-21776): when the
 * person's git signs commits and has a name and email, the first commit the
 * app writes in an empty project is theirs and signed; when signing fails or
 * gets no answer in time, the project is still added, its first commit
 * unsigned, and the answer says why. Signed or not, the commit is under the
 * person's own name wherever one is known, the first of Commits as, Git's
 * saved name and the account's private address, and under the app's only
 * where none is (the captain's choice on INF-22268).
 *
 * Outside issue #3318 names every first commit a project gets: a new project,
 * an empty repository cloned, and a folder added with no git history.
 *
 * A bounded check: every signing setting, with and without a name and an
 * email, by every way below for a signer to answer; and every set of known
 * names, signing and not. Real git signs with an
 * SSH key made for the case, and git's own `verify-commit` reads it.
 */

// Integration budget (docs/test-cohorts.md): real git on every case.
vi.setConfig({ testTimeout: 10_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** The limit for the signer that never answers alone; a signer that answers gets the wait people get. */
const UNANSWERED_WAIT_MS = 1_500;

const PERSON = { name: "Ada Lovelace", email: "ada@example.com" };

beforeEach(() => {
  // The run holds signing off over every setting (tests/helpers/runnerGitSettings.ts).
  for (const name of Object.keys(process.env))
    if (/^GIT_CONFIG_(COUNT|KEY_|VALUE_)|^GIT_(AUTHOR|COMMITTER)_/.test(name))
      vi.stubEnv(name, undefined);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  // No key of the person's own is offered or asked for.
  vi.stubEnv("SSH_AUTH_SOCK", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const SETTINGS = ["true", "false", "unset"] as const;
/** "ends git" kills the git that asked it, as Windows ends git at the time limit, leaving git's locks behind. */
const SIGNERS = ["signs", "has no key", "never answers", "ends git"] as const;
type Setting = (typeof SETTINGS)[number];
type Signer = (typeof SIGNERS)[number];

/** The person's own git settings, in a global file of the case's own, signing with `ssh-keygen`. */
function personsGit(options: {
  setting: Setting;
  named: boolean;
  addressed: boolean;
  signer: Signer;
  /** Run while the signer is asked, before it answers. */
  whileSigning?: string;
}) {
  const keys = scratchDir("infinitary-first-commit-key-");
  const key = join(keys, "id");
  const asked = join(keys, "asked");
  const program = join(keys, "signer");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", key]);
  writeFileSync(join(keys, "allowed"), `${PERSON.email} ${readFileSync(`${key}.pub`, "utf8")}`);
  writeFileSync(
    program,
    `#!/bin/sh
case "$*" in *"-Y sign"*)
  echo asked >> '${asked}'
  ${options.whileSigning ?? ""}
  ${
    options.signer === "never answers"
      ? "exec sleep 600"
      : options.signer === "ends git"
        ? "kill -9 $PPID; exit 1"
        : ""
  }
esac
exec ssh-keygen "$@"
`,
  );
  chmodSync(program, 0o755);
  const lines = [
    "[user]",
    ...(options.named ? [`\tname = ${PERSON.name}`] : []),
    ...(options.addressed ? [`\temail = ${PERSON.email}`] : []),
    `\tsigningkey = ${options.signer === "has no key" ? join(keys, "gone") : key}`,
    "[gpg]",
    "\tformat = ssh",
    '[gpg "ssh"]',
    `\tprogram = ${program}`,
    `\tallowedSignersFile = ${join(keys, "allowed")}`,
    "[maintenance]",
    "\tauto = false",
    ...(options.setting === "unset" ? [] : ["[commit]", `\tgpgsign = ${options.setting}`]),
  ];
  const config = join(keys, "gitconfig");
  writeFileSync(config, `${lines.join("\n")}\n`);
  vi.stubEnv("GIT_CONFIG_GLOBAL", config);
  vi.stubEnv("HOME", keys);
  // git writes what it asks to be signed under TMPDIR, and a git ended mid-signature leaves it there.
  vi.stubEnv("TMPDIR", keys);
  return { askedSigner: () => existsSync(asked) };
}

const cases = SETTINGS.flatMap((setting) =>
  [true, false].flatMap((named) =>
    [true, false].flatMap((addressed) =>
      SIGNERS.map((signer) => ({ setting, named, addressed, signer })),
    ),
  ),
);

describe("a new project's first commit, when the person's git signs", () => {
  it.each(cases)(
    "commit.gpgsign $setting, name $named, email $addressed, signer $signer",
    async (one) => {
      const { askedSigner } = personsGit(one);
      const registry = new RepoRegistry(
        freshDatabase(),
        scratchDir("infinitary-fleet-"),
        one.signer === "never answers" ? { signingWaitMs: UNANSWERED_WAIT_MS } : {},
      );

      const result = await registry.setup({ kind: "init", name: "observatory" });

      const dir = result.repo.path;
      expect(result.created).toBe(true);
      expect(result.createdInitialCommit).toBe(true);
      expect(await git(dir, ["rev-list", "--count", "HEAD"])).toBe("1");
      const author = await git(dir, ["log", "-1", "--format=%an <%ae>|%cn <%ce>"]);
      const signed = await git(dir, ["verify-commit", "HEAD"]).then(
        () => true,
        () => false,
      );
      const asks = one.setting === "true" && one.named && one.addressed;
      expect(askedSigner()).toBe(asks);
      if (asks && one.signer === "signs") {
        const person = `${PERSON.name} <${PERSON.email}>`;
        expect(author).toBe(`${person}|${person}`);
        expect(signed).toBe(true);
        expect(result.firstCommitNotSigned).toBeUndefined();
        return;
      }
      const expected =
        one.named && one.addressed
          ? `${PERSON.name} <${PERSON.email}>`
          : `${APP_GIT_NAME} <${APP_GIT_EMAIL}>`;
      expect(author).toBe(`${expected}|${expected}`);
      expect(await git(dir, ["cat-file", "commit", "HEAD"])).not.toContain("gpgsig");
      expect(result.firstCommitNotSigned).toEqual(
        asks ? { unanswered: one.signer === "never answers" } : undefined,
      );
    },
  );
});

const COMMITS_AS = { name: "Countess Lovelace", email: "countess@example.org" };
const ACCOUNT = { name: "ada", email: "1815+ada@users.noreply.github.com" };

const nameCases = [true, false].flatMap((commitsAs) =>
  [true, false].flatMap((saved) =>
    [true, false].flatMap((account) =>
      (["true", "false"] as const).map((setting) => ({ commitsAs, saved, account, setting })),
    ),
  ),
);

describe("whose name a new project's first commit carries", () => {
  it.each(nameCases)(
    "Commits as $commitsAs, Git's saved name $saved, an account's address $account, signing $setting",
    async ({ commitsAs, saved, account, setting }) => {
      personsGit({ setting, named: saved, addressed: saved, signer: "signs" });
      const registry = new RepoRegistry(freshDatabase(), scratchDir("infinitary-fleet-"));
      registry.bindAccountNames(() => ({
        commitsAs: commitsAs ? COMMITS_AS : null,
        account: account ? ACCOUNT : null,
      }));

      const { repo } = await registry.setup({ kind: "init", name: "observatory" });

      const known = [
        ...(commitsAs ? [COMMITS_AS] : []),
        ...(saved ? [PERSON] : []),
        ...(account ? [ACCOUNT] : []),
      ];
      const first = known[0] ?? { name: APP_GIT_NAME, email: APP_GIT_EMAIL };
      const whose = `${first.name} <${first.email}>`;
      expect(await git(repo.path, ["log", "-1", "--format=%an <%ae>|%cn <%ce>"])).toBe(
        `${whose}|${whose}`,
      );
      const signed = (await git(repo.path, ["cat-file", "commit", "HEAD"])).includes("gpgsig");
      expect(signed).toBe(setting === "true" && known.length > 0);
    },
  );
});

/** Every setup that writes a project's first commit (#3318), each a project of its own. */
const SETUPS = {
  "a new project": async (registry: RepoRegistry) =>
    registry.setup({ kind: "init", name: "observatory" }),
  "an empty repository cloned": async (registry: RepoRegistry) => {
    const empty = join(scratchDir("infinitary-empty-origin-"), "empty.git");
    await git(dirname(empty), ["init", "--quiet", "--bare", "empty.git"]);
    return registry.setup({ kind: "clone", origin: empty });
  },
  "a folder added with no git history": async (registry: RepoRegistry) => {
    const folder = scratchDir("infinitary-plain-folder-");
    mkdirSync(join(folder, "notes"));
    writeFileSync(join(folder, "notes", "plan.md"), "# Plan\n");
    return registry.setup({ kind: "adopt", path: folder });
  },
} as const;

describe("every first commit a setup writes", () => {
  it.each(Object.keys(SETUPS) as (keyof typeof SETUPS)[])(
    "%s is the person's and signed when their git signs",
    async (setup) => {
      personsGit({ setting: "true", named: true, addressed: true, signer: "signs" });
      const registry = new RepoRegistry(freshDatabase(), scratchDir("infinitary-fleet-"));

      const result = await SETUPS[setup](registry);

      expect(result.createdInitialCommit).toBe(true);
      const dir = result.repo.path;
      const person = `${PERSON.name} <${PERSON.email}>`;
      expect(await git(dir, ["log", "-1", "--format=%an <%ae>|%cn <%ce>|%s"])).toBe(
        `${person}|${person}|initialize project`,
      );
      await expect(git(dir, ["verify-commit", "HEAD"])).resolves.toBeDefined();
    },
  );
});

describe("a first commit the person makes while the signer is asked", () => {
  it.each(["signs", "has no key"] as const)(
    "stays the only commit when the signer %s",
    async (signer) => {
      const fleet = scratchDir("infinitary-fleet-");
      const dir = join(fleet, "observatory");
      personsGit({
        setting: "true",
        named: true,
        addressed: true,
        signer,
        // The app's own git settings stay out of the person's commit.
        whileSigning: `env -u GIT_CONFIG_PARAMETERS -u GIT_DIR -u GIT_INDEX_FILE git -C '${dir}' commit --quiet --allow-empty --no-gpg-sign -m "the person's own"`,
      });
      const registry = new RepoRegistry(freshDatabase(), fleet);

      const result = await registry.setup({ kind: "init", name: "observatory" });

      expect(result.repo.path).toBe(dir);
      expect(result.createdInitialCommit).toBeUndefined();
      expect(result.firstCommitNotSigned).toBeUndefined();
      expect(await git(dir, ["log", "--format=%s"])).toBe("the person's own");
    },
  );
});
