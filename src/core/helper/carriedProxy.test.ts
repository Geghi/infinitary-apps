import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  CARRIED_PROXY_FILE,
  holdCarriedProxy,
  keepCarriedProxy,
  takeUpCarriedProxy,
} from "./carriedProxy";

/**
 * infinitary-labs/infinitary-apps#2149: a proxy address can hold a password, so the
 * kept file is the owner's alone and no failure says what is in it. What
 * is carried is ./carriedProxy.bounded.test.ts.
 */
describe("the kept proxy's privacy", () => {
  const ADDRESS = "http://dev:s3cret@proxy.example.com:8080";
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.skipIf(process.platform === "win32")("is a file only its owner reads", async () => {
    const dataDir = scratchDir("infinitary-carried-proxy-");
    const file = join(dataDir, CARRIED_PROXY_FILE);
    writeFileSync(file, "{}", { mode: 0o644 });
    await keepCarriedProxy(dataDir, { HTTPS_PROXY: ADDRESS });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("is never quoted when its file cannot be read", async () => {
    const dataDir = scratchDir("infinitary-carried-proxy-");
    // An address written in by hand, whose start the JSON parser's own words would quote.
    writeFileSync(join(dataDir, CARRIED_PROXY_FILE), ADDRESS);
    const said = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = { PATH: "/usr/bin" };
    await takeUpCarriedProxy(dataDir, env);
    await holdCarriedProxy(dataDir);
    expect(said).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(said.mock.calls)).not.toContain("dev");
    expect(env).toEqual({ PATH: "/usr/bin" });
  });
});
