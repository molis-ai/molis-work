import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { actionErrorFromResponse, actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from "./action-gateway.js";
import { createHomeSnapshot, createOnlineHomeSnapshot, type HomeSnapshotResult } from "./home-backup.js";
import { readHostEndpoint } from "./host-endpoint.js";
import { probeMcpResident, probeMcpResidentReport } from "./mcp-resident-health.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { RESIDENT_HOST_URL_ENV, postToResidentHost, residentHostOrigin } from "./resident-host-request.js";
import { cliText } from "@molis-ai/molis-work-app-cli";
import { requestAbortSignal, sendLocalWebRefusal, sendLocalGatewayJson as sendJson } from "./web-http.js";

const ALLOWED_FIELDS = ["operation", "home_id", "destination"];

/**
 * S-07 online Home maintenance (an online SQLite backup while the resident Host holds `storage-owner`): the gateway's `home.snapshot`.
 * Reached only after the resident service's loopback/Origin/control-token/idempotency gate (S-02, S-03, S-21). The body is read
 * (`readBody`) only once the caller has passed this operation's own checks.
 */
export async function serveHomeSnapshot(
  request: IncomingMessage,
  response: ServerResponse,
  readBody: () => Promise<Record<string, unknown>>,
  home: string,
  host: MolisWorkLocalHost | null,
): Promise<void> {
  // S-07 defense-in-depth: maintenance gateway accepts only local CLI/Host control-token callers, never browser page sessions.
  if (
    request.headers["x-molis-work-page-session"] !== undefined
    || request.headers["sec-fetch-site"] !== undefined
    || typeof request.headers["x-molis-work-control-token"] !== "string"
    || !request.headers["x-molis-work-control-token"]
  ) {
    sendLocalWebRefusal(response, new ActionError("actions.forbidden", "Maintenance requires local control authority", { text_key: "common.error.forbidden" }));
    return;
  }
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Maintenance connection closed", { text_key: "common.error.cancelled" }));
  try {
    const body = await readBody();
    if (
      Object.keys(body).some(key => !ALLOWED_FIELDS.includes(key))
      || typeof body.home_id !== "string"
      || typeof body.destination !== "string"
      || !body.destination.trim()
      || !path.isAbsolute(body.destination)
    ) {
      throw new ActionError("actions.input_invalid", "Invalid Home maintenance request", { text_key: "common.error.invalid" });
    }
    if (body.home_id !== actionGatewayHomeId(home)) {
      throw new ActionError("actions.home_mismatch", "Maintenance request belongs to another Home", { text_key: "common.error.forbidden" });
    }
    const result = host
      ? await createOnlineHomeSnapshot(host, {
        homeDirectory: home,
        destination: body.destination,
        signal: disconnected.signal,
      })
      : await createHomeSnapshot({
        homeDirectory: home,
        destination: body.destination,
        signal: disconnected.signal,
      });
    if (!response.destroyed) sendJson(response, 200, { result });
    else if (!response.writableEnded) {
      response.statusCode = 200;
      response.end();
    }
  } catch (error) {
    const refused = actionErrorResponse(error);
    if (!response.destroyed) sendJson(response, refused.status, refused.body);
  } finally {
    disconnected.dispose();
  }
}

/**
 * Forwards `molis-work home snapshot` to the verified resident Host when this Home has an active HTTP listener.
 * Returns `null` ONLY when no resident HTTP listener answers for this Home (caller then runs offline under `storage-owner`).
 * Never falls back to direct offline disk access after a resident Host refuses or disconnects (`S-07`).
 */
export async function requestResidentHomeSnapshot(options: {
  readonly homeDirectory?: string;
  readonly destination: string;
  readonly signal?: AbortSignal;
}): Promise<HomeSnapshotResult | null> {
  const home = resolveConfiguredHome(options.homeDirectory);
  const explicitUrl = process.env[RESIDENT_HOST_URL_ENV]?.trim();
  const ownEndpoint = explicitUrl ? null : readHostEndpoint(home);
  const installationRoot = !explicitUrl && !ownEndpoint && path.basename(path.dirname(home)) === "spaces"
    ? path.dirname(path.dirname(home))
    : null;
  const endpoint = ownEndpoint ?? (installationRoot ? readHostEndpoint(installationRoot) : null);
  const address = explicitUrl || (endpoint ? loopbackOrigin(endpoint.port) : null);
  if (!address) return null;
  const origin = residentHostOrigin(address);
  const probeSignal = options.signal ?? new AbortController().signal;
  let health: Awaited<ReturnType<typeof probeMcpResident>>;
  try {
    health = await probeMcpResident(home, origin, probeSignal);
  } catch (error) {
    // A personal space under `<root>/spaces/<spaceId>` may be logged out / inactive while the genuine
    // installation Host answers on `<root>/run/endpoint.json` using `<root>`'s token. Only if `<root>`
    // itself passes HMAC verification as steady `ready` (no space transition/retirement in flight) may
    // we treat this space as unmounted and proceed offline under `storage-owner`.
    if (installationRoot && error instanceof ActionError && error.code === "actions.transport_invalid") {
      const rootHealth = await probeMcpResidentReport(installationRoot, origin, probeSignal).catch(() => null);
      if (rootHealth?.status === "ready") {
        if (rootHealth.spaceTransitioning) {
          throw new ActionError("actions.service_unavailable", "Account space is switching or not ready", { text_key: "common.error.account-not-ready" });
        }
        return null;
      }
      if (rootHealth?.status === "starting" || rootHealth?.status === "pending") {
        throw new ActionError("actions.service_unavailable", "Resident Home service not ready", { text_key: "common.error.unavailable" });
      }
    }
    throw error;
  }
  if (health === "absent") return null;
  if (health !== "ready") {
    throw new ActionError("actions.service_unavailable", "Resident Home service not ready", { text_key: "common.error.unavailable" });
  }
  const homeId = actionGatewayHomeId(home);
  const answer = await postToResidentHost({
    origin,
    homeDirectory: home,
    homeId,
    path: ACTION_GATEWAY_PATH,
    body: { operation: "home.snapshot", home_id: homeId, destination: path.resolve(options.destination) },
    uncertain: stage => cliText(stage === "interrupted" ? "workbench.cli.home-snapshot-interrupted" : "workbench.cli.home-snapshot-incomplete"),
    signal: options.signal,
  });
  if (!answer) {
    throw new ActionError("actions.service_unavailable", "Resident service unreachable before snapshot dispatch", { text_key: "workbench.home-backup.error.not-sent" });
  }
  if (!answer.ok) throw actionErrorFromResponse(answer.status, answer.body);
  const result = answer.body.result as Partial<HomeSnapshotResult> | undefined;
  if (
    !result || result.status !== "created"
    || typeof result.home_directory !== "string"
    || typeof result.snapshot_directory !== "string"
    || typeof result.files !== "number"
    || typeof result.databases !== "number"
  ) {
    throw new ActionError("actions.delivery_unknown", "Incomplete online snapshot receipt", { text_key: "workbench.home-backup.error.check-destination" });
  }
  return result as HomeSnapshotResult;
}
