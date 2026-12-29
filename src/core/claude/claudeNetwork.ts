import { NO_PROXY_KEYS, setVariable, withLoopbackDirect } from "../loopbackDirect";
import { hostPlatform } from "../platform";
import {
  accessFlagSettings,
  type ResolveClaudeSettings,
  readClaudeAccess,
  resolveSettings,
} from "./claudeAccess";
import type { ClaudeSessionDeps } from "./claudeQueryCore";

/**
 * The proxy and certificate authority a person set in the `env` of their own
 * Claude Code settings (docs/claude-client.md, "A proxy and certificate
 * authority"). Without them a client the app starts would go straight to the
 * provider on a network whose traffic the person sends through a proxy.
 *
 * They reach a client as its environment. An organization's managed settings
 * still win, since the client lays them over its environment.
 */

const PROXY_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] as const;
const NETWORK_KEYS: ReadonlySet<string> = new Set([
  ...PROXY_KEYS,
  ...NO_PROXY_KEYS,
  "NODE_EXTRA_CA_CERTS",
]);

/** The network keys the person's settings hold, in the file's order, values as written. */
export type ClaudeNetwork = Readonly<Record<string, string>>;

/** A settings file that cannot be read sets nothing, as in Claude Code. */
export async function readClaudeNetwork(
  resolve: ResolveClaudeSettings = resolveSettings,
): Promise<ClaudeNetwork> {
  const network: Record<string, string> = {};
  const resolved = await resolve({ settingSources: ["user"] }).catch(() => undefined);
  for (const tier of resolved?.sources ?? []) {
    if (tier.source !== "user") continue;
    for (const [key, value] of Object.entries(tier.settings?.env ?? {}))
      if (NETWORK_KEYS.has(key) && typeof value === "string") network[key] = value;
  }
  return network;
}

/**
 * The environment with the person's network keys over it, as Claude Code lays
 * its settings file over the environment it started in: an empty value there
 * turns one off. With any proxy key among them, loopback stays direct.
 */
export function withClaudeNetwork(
  env: NodeJS.ProcessEnv,
  network: ClaudeNetwork,
  platform: NodeJS.Platform = hostPlatform(),
): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const [key, value] of Object.entries(network)) setVariable(out, key, value, platform);
  if (![...PROXY_KEYS, ...NO_PROXY_KEYS].some((key) => network[key] !== undefined)) return out;
  return withLoopbackDirect(out, platform);
}

/**
 * What a client wrote, without the proxy addresses it was started with: one
 * the client cannot parse is quoted whole on its error stream, and that
 * stream reaches logs and a failed sign-in's words.
 */
export function withoutProxyAddresses(env: NodeJS.ProcessEnv): (text: string) => string {
  const written = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    const address = value?.trim();
    if (!address || !/^(?:https?|all)_proxy$/i.test(name)) continue;
    // The client drops control characters before it quotes an address.
    for (const form of [address, address.replace(/\p{Cc}/gu, "").trim()]) {
      if (!form) continue;
      written.add(form);
      written.add(JSON.stringify(form).slice(1, -1));
    }
  }
  // The longest first: an address can begin with another.
  const longestFirst = [...written].sort((a, b) => b.length - a.length);
  // i18n-exempt: it stands inside the client's own English words.
  const placeholder = "[proxy address]";
  return (text) =>
    longestFirst.reduce((said, address) => said.replaceAll(address, placeholder), text);
}

/** What each Claude session reads of the person's own setup as its client starts, here and on a computer that runs work. */
export function claudePersonSetupDeps(): Required<
  Pick<ClaudeSessionDeps, "accessSettings" | "network">
> {
  return {
    accessSettings: async () => accessFlagSettings(await readClaudeAccess()),
    network: () => readClaudeNetwork(),
  };
}
