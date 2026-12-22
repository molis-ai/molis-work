import { randomBytes, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { validateMolisWorkMcpLauncher } from "@molis-ai/molis-work-app-mcp";
import { DEFAULT_HOST_PORT, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { createInstaller, type Installer, type RunningHost } from "@molis-ai/molis-work-service-installer";
import { actionGatewayHomeId } from "./action-call-log.js";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { cliText } from "./cli-protocol.js";
import { HOST_PORT_SPAN, readHostEndpoint, selectAvailableHostPort } from "./host-endpoint.js";
import { acquireHomeOwner, ensureHomeStorageOwner, retainHomeStorageResources } from "./home-storage-lifetime.js";
import { homeStores } from "./home-stores.js";
import { changeMcpClientCredential, hasMcpClientCredential, mcpClientCredentialStorePath } from "./mcp-client-credentials.js";
import { prepareMemoryForInstall } from "./memory/memory-plugin-scene.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { HostProjects } from "./project-host-ports.js";
import { releaseProfile } from "./release-profile.js";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH, webHealthProof } from "./web-control-token.js";

/** The Home's own web entry answers, proved by its control token; a Host of another Home, or anything else on the port, does not. */
async function webHealthy(homeDirectory: string, expectedProcessId?: number): Promise<boolean> {
  try {
    const token = (await fs.readFile(path.join(homeDirectory, WEB_CONTROL_TOKEN_RELATIVE_PATH), "utf8")).trim();
    if (token.length < 32 || token.length > 512 || /[\r\n\0]/.test(token)) return false;
    const port = readHostEndpoint(homeDirectory)?.port ?? DEFAULT_HOST_PORT;
    const challenge = randomBytes(32).toString("base64url");
    const response = await fetch(`${loopbackOrigin(port)}/health?challenge=${challenge}`, {
      headers: { accept: "application/json", "x-molis-work-home-id": actionGatewayHomeId(homeDirectory) },
      redirect: "error",
      signal: AbortSignal.timeout(1_000),
    });
    if (response.status !== 200) return false;
    const proof = response.headers.get("x-molis-work-proof");
    if (!proof || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return false;
    const raw = Buffer.from(await response.arrayBuffer());
    if (raw.length > 4096) return false;
    const expected = webHealthProof(token, challenge, raw);
    const supplied = Buffer.from(proof, "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return false;
    const body = JSON.parse(raw.toString("utf8")) as { status?: unknown; process_id?: unknown; service_process_id?: unknown };
    return body.status === "ok" && (expectedProcessId == null || (body.service_process_id ?? body.process_id) === expectedProcessId);
  } catch { return false; }
}

/** This Host's installer: the one place the installer package is given what it needs of the Host. */
export const hostInstaller: Installer = createInstaller({
  resolveHome: resolveConfiguredHome,
  commandText: cliText,
  prepareMemory: prepareMemoryForInstall,
  stores: homeStores,
  agentRuntimeDirectory,
  acquireHome: home => acquireHomeOwner(home),
  controlTokenPath: home => path.join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH),
  webHealthy,
  webPortsBusy: async () => await selectAvailableHostPort() === null,
  webPortSpan: HOST_PORT_SPAN,
  clientCredentials: { storePath: mcpClientCredentialStorePath, held: hasMcpClientCredential, change: changeMcpClientCredential },
  validateLauncher: validateMolisWorkMcpLauncher,
  accountEnvironmentOf: profile => releaseProfile(profile).accountEnvironment,
});

/** The running Host an uninstall is asked for in, as the installer takes it. */
export const runningHost = (host: HostProjects): RunningHost => ({
  running: () => host.lifecycle() === "running",
  ownHome: home => ensureHomeStorageOwner(host, home),
  retain: settled => retainHomeStorageResources(host, settled),
});
