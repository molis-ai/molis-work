import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { NATIVE_SESSION_HEADER } from "./personal-native-session.js";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH } from "./web-control-token.js";
import { homeHostUrl } from "./host-endpoint.js";
import { ACTION_GATEWAY_OPERATION_HEADER } from "./action-gateway-identity.js";

/**
 * The variable that names another address for a process that only forwards (the stdio MCP, the CLI); the launcher the Runtime starts
 * reads the same one. With none, the Home's address file says where the Host is (`homeHostUrl`).
 */
export const RESIDENT_HOST_URL_ENV = "MOLIS_WORK_WEB_URL";

/** The address to ask this Home's Host at: `MOLIS_WORK_WEB_URL`, else the port in the Home's address file, else the default. */
export function residentHostAddress(homeDirectory: string | undefined): string {
  return process.env[RESIDENT_HOST_URL_ENV]?.trim() || homeHostUrl(homeDirectory);
}

/**
 * The address a forwarding process may ask: a numeric loopback HTTP origin, nothing else. This is the one place that rule is
 * written for every process that talks to the resident Host (the action gateway's client, the project-deletion client and the CLI).
 */
export function residentHostOrigin(address: string): string {
  const url = new URL(address);
  if (!isLoopbackHttpOrigin(url, { numeric: true })) throw new ActionError("actions.transport_invalid", "Expected a numeric HTTP loopback origin", { text_key: "common.error.invalid" });
  return url.origin;
}

export interface ResidentHostAnswer {
  status: number;
  ok: boolean;
  body: Record<string, unknown>;
}

/** How far a request got before its result became unknown: the connection broke after it left, or the answer never completed. */
export type UncertainStage = "interrupted" | "incomplete";

/**
 * The whole sentence a caller's reader is told when a request left and its result is unknown, with how to ask again safely. A
 * person reads it from the catalog in their language (one key per stage, hint included); the model reads `modelUncertainDelivery`.
 */
export type UncertainDelivery = (stage: UncertainStage) => string;

/** The sentence for a reply the model reads: the stage and the caller's hint on asking again, in English. */
export function modelUncertainDelivery(retryHint: string): UncertainDelivery {
  return stage => `${stage === "interrupted" ? "The connection to the resident service broke" : "No complete answer came from the resident service"}; the result is not known yet. ${retryHint}`;
}

/** A disconnected write is never repeated here. Keep the operation-specific advice until the caller reads it. */
function unknownDelivery(operation: unknown, stage: UncertainStage) {
  const interrupted = stage === "interrupted";
  const text_key = operation === "home.snapshot" ? (interrupted ? "workbench.cli.home-snapshot-interrupted" : "workbench.cli.home-snapshot-incomplete")
    : operation === "plugin.install" ? (interrupted ? "workbench.cli.plugin-install-interrupted" : "workbench.cli.plugin-install-incomplete")
    : operation === "management.invoke" ? (interrupted ? "workbench.cli.management-interrupted" : "workbench.cli.management-incomplete")
    : operation === "account.connect" ? (interrupted ? "workbench.cli.account-connect-interrupted" : "workbench.cli.account-connect-incomplete")
    : typeof operation === "string" && operation.startsWith("context.") ? "workbench.mcp-access.error.context-outcome-unknown"
    : "common.error.outcome-unknown";
  return new ActionError("actions.delivery_unknown", interrupted ? "Resident request interrupted after dispatch" : "Incomplete resident response", { text_key });
}

/**
 * The one POST to the Home's resident Host, whoever asks: the Home's own control token (read from the Home, so a Host of
 * another Home refuses it; `controlToken` is one the caller already holds, used instead of the file), a numeric loopback
 * address, no redirect and a fresh one-time key. The answer is whatever the Host said, success or failure. Null when no Host
 * answers at the address: the Home has no control token yet, or nothing listens, so nothing was sent and there are no
 * terminals or runtime to ask about. A connection that breaks after the request left is not that: the answer is unknown, and
 * the operation determines how to check the outcome. The body is serialized before anything is sent, so one that cannot be (a cycle,
 * a BigInt, a throwing `toJSON`) throws that error as it is: nothing left, so there is nothing to check afterwards. A body that
 * names an `operation` (the action gateway's) also names it in a header, so the Host picks that operation's checks and size limit
 * before it reads the body.
 */
export async function postToResidentHost(options: {
  origin: string; homeDirectory: string; controlToken?: string; nativeSession?: string; clientProof?: string; homeId?: string; path: string; body: Record<string, unknown>; uncertain: UncertainDelivery; signal?: AbortSignal;
}): Promise<ResidentHostAnswer | null> {
  let token: string;
  try { token = options.controlToken ?? (await readFile(path.join(options.homeDirectory, WEB_CONTROL_TOKEN_RELATIVE_PATH), "utf8")).trim(); }
  catch { return null; /* No control token written: no resident Host to forward to, which the caller answers. */ }
  const payload = JSON.stringify(options.body);
  let response: Response;
  try {
    response = await fetch(options.origin + options.path, { method: "POST", redirect: "error", signal: options.signal,
      headers: { origin: options.origin, "content-type": "application/json", "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID(),
        ...(options.homeId === undefined ? {} : { "x-molis-work-home-id": options.homeId }),
        ...(typeof options.body.operation === "string" ? { [ACTION_GATEWAY_OPERATION_HEADER]: options.body.operation } : {}),
        ...(options.clientProof === undefined ? {} : { "x-molis-work-client-proof": options.clientProof }),
        ...(options.nativeSession === undefined ? {} : { [NATIVE_SESSION_HEADER]: options.nativeSession }) },
      body: payload });
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if ((error as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED") return null;
    throw unknownDelivery(options.body.operation, "interrupted");
  }
  let body: unknown;
  try { body = await response.json(); }
  catch { body = null; }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw unknownDelivery(options.body.operation, "incomplete");
  }
  return { status: response.status, ok: response.ok, body: body as Record<string, unknown> };
}
