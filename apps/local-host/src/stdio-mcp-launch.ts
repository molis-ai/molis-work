import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isForbiddenDeclaredEnvKey } from "@molis-ai/molis-work-contracts/platform/local-process";
import type { PluginMcpStdioDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";

/** What a stdio server is started with: the connection's app credentials, the service origin, and a user token when it has one. */
interface LocalMcpLaunchInput { client_id: string; client_secret: string; origin: string; access_token?: string | null }
export interface StdioMcpLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** A fresh, empty directory made for this launch alone. */
  cwd: string;
  /** Removes `cwd`; call it once the child has been closed. Calling it again does nothing. */
  cleanup(): void;
}

/**
 * Network settings that make the child able to reach its service from this machine (a required proxy, a company CA). They are the
 * user's own configuration, passed through unchanged. Everything else in the Host's environment (model keys, `GITHUB_TOKEN`, the
 * encryption key, `NODE_OPTIONS`, ...) stays with the Host.
 */
const NETWORK_VARIABLES = [
  "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
] as const;

/**
 * How a declared local stdio MCP server starts (D3 A): the package the method names, pinned in apps/local-host/package.json and
 * pnpm-lock.yaml (only a package the Host depends on resolves), run by the Host's own Node (no `npx`, so nothing is fetched or
 * updated at run time). The transport adds the MCP SDK's small safe default set (HOME, PATH, USER, ...); this adds the variables the
 * method declares for the connection's credentials and the network settings above, nothing else. A package may load
 * `<working directory>/.env` (the Feishu/Lark one calls `dotenv.config()`), and one that looks the proxy up again for each request
 * would let a `HTTP_PROXY` written there decide where the app secret goes. So the working directory is a new empty directory for each
 * launch (readable and writable by this user only), never one that other programs share such as the temp directory itself
 * (`tests/lark-mcp-launch.test.ts` shows both halves: the package honours a `.env` in its directory, and this one has none).
 */
export function stdioMcpLaunch(declaration: PluginMcpStdioDeclaration, input: LocalMcpLaunchInput): StdioMcpLaunch {
  const entry = createRequire(import.meta.url).resolve(`${declaration.package}/${declaration.entry}`);
  const env: Record<string, string> = {};
  for (const name of NETWORK_VARIABLES) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  for (const [name, template] of Object.entries(declaration.environment)) {
    // C-06 defense-in-depth: never let a declaration override user network/proxy/CA/TLS, startup-injection, SHELL, or MOLIS_WORK_* variables.
    if (isForbiddenDeclaredEnvKey(name) || NETWORK_VARIABLES.some(variable => variable.toUpperCase() === name.toUpperCase())) {
      throw new Error(`Refused forbidden stdio MCP environment variable: ${name}`);
    }
    const value = typeof template === "string" ? template : input.access_token ? template.with_token : template.without_token;
    if (!input.access_token && value.includes("{access_token}")) continue;
    env[name] = value.replace(/\{(\w+)\}/gu, (_, field: keyof LocalMcpLaunchInput) => input[field] ?? "");
  }
  const cwd = mkdtempSync(join(tmpdir(), "molis-stdio-mcp-"));
  return { command: process.execPath, args: [entry, ...declaration.args], env, cwd, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}
