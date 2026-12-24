import type { HostPersonEntry } from "./project-host-ports.js";
import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path, { join } from "node:path";
import { cliText } from "./cli-protocol.js";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { TRUSTED_REVIEW_COMMAND_SCHEMA, TRUSTED_REVIEW_READ_SCHEMA, trustedReviewActions } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { assertActionInput, currentCallId, markCallRecorded, newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { actionErrorFromResponse, actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { LocalSqliteStorage } from "@molis-ai/molis-work-storage";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from "./action-gateway.js";
import { assertCurrentCatalog, assertOwnedCatalog } from "./catalog-schema.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { probeMcpResident } from "./mcp-resident-start.js";
import { recordedCallIdField } from "./native-plugin-http.js";
import { readPersonalNativeSession } from "./personal-auth.js";
import { invokeProjectReviewManagement } from "./project-review-entry.js";
import { modelUncertainDelivery, postToResidentHost, residentHostOrigin, type UncertainDelivery } from "./resident-host-request.js";
import { requestAbortSignal, sendLocalGatewayJson as sendJson } from "./web-http.js";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH } from "./web-control-token.js";

/** An action as a management entry names it: by id and version. Only the platform's protected review operations are served (44B). */
export type ManagementActionReference = Pick<ActionDefinition, "capability_id">;

/** The host decides who writes (the person on this machine, or a plugin's own call context); the arguments carry no identity. */
export function refusePayloadIdentity(input: object, more: readonly string[] = []): void {
  const named = ["actor_id", "actor_kind", ...more].filter(field => Object.hasOwn(input, field));
  if (named.length) {
    throw new ActionError("actions.input_invalid", "Caller supplied writer identity", { text_key: "common.error.invalid" });
  }
}

/** Catalog ownership is read without creating or writing a Home. Project facts stay in Projects. */
export function catalogManagementProjects(home: string) {
  const file = join(home, "projects", "catalog.db");
  if (!existsSync(file)) return [];
  const storage = new LocalSqliteStorage(file, { readonly: true });
  try {
    assertOwnedCatalog(storage, file);
    assertCurrentCatalog(storage, file);
    return new ProjectsModule({
      db: storage.db,
      projects_directory: join(home, "projects"),
      outputs_directory: join(home, "outputs"),
      plugins: { has: () => false, companions: () => [] },
    }).query.listPartitions();
  } finally {
    storage.close();
  }
}

export function catalogManagementProject(home: string, databasePath: string): { project_id: string; database_path: string } | undefined {
  if (!existsSync(databasePath)) return undefined;
  const target = realpathSync(databasePath);
  const matches = catalogManagementProjects(home).filter(project => existsSync(project.database_path) && realpathSync(project.database_path) === target);
  if (matches.length > 1) throw new ActionError("actions.scope_mismatch", "Multiple projects share this database", { text_key: "common.error.forbidden" });
  const project = matches[0];
  return project && { project_id: project.project_id, database_path: project.database_path };
}

function reviewOperation(reference: ManagementActionReference): keyof typeof trustedReviewActions | undefined {
  return (Object.keys(trustedReviewActions) as Array<keyof typeof trustedReviewActions>).find(name =>
    trustedReviewActions[name].capability_id === reference.capability_id);
}

/**
 * What the command line and the management MCP are handed (PEQ-15, H6, 44B): the platform's two protected review operations on the one
 * project they are bound to, as the person on this machine. No plugin's action: any other reference is refused here, before it reaches a
 * resident or a local Host.
 */
export interface ReviewManagementActions {
  readonly project_id: string;
  invoke<Output = unknown>(reference: ManagementActionReference, input: object, evidence?: unknown): Promise<Output>;
}

function requireReview(reference: ManagementActionReference, evidence: unknown): keyof typeof trustedReviewActions {
  const name = reviewOperation(reference);
  if (!name) throw new ActionError("actions.forbidden", "Management exposes only system review actions", { text_key: "common.error.forbidden" });
  if (evidence !== undefined) throw new ActionError("actions.input_invalid", "Management supplies decision evidence", { text_key: "common.error.invalid" });
  return name;
}

/** The resident's port, narrowed to the review operations before anything is sent. */
export function reviewOnly(port: ReviewManagementActions): ReviewManagementActions {
  return {
    project_id: port.project_id,
    async invoke<Output>(reference: ManagementActionReference, input: object, evidence?: unknown) {
      requireReview(reference, evidence);
      return await port.invoke<Output>(reference, input);
    },
  };
}

/** The standalone local entry of the command line and the management MCP: the protected review entry on the bound project, and nothing else. */
export function bindStandaloneReviewActions(host: HostPersonEntry, project: LocalHostProjectReference, signal?: AbortSignal): ReviewManagementActions {
  return {
    project_id: project.project_id,
    async invoke<Output>(reference: ManagementActionReference, input: object, evidence?: unknown) {
      const name = requireReview(reference, evidence);
      return await invokeProjectReviewManagement(host, project, name, input, currentCallId() ?? newCallId(), signal) as Output;
    },
  };
}

/** Only a never-delivered call may use its original in-process path. Refusal and unknown delivery never fall back. */
export function residentManagementActions(options: {
  home: string;
  origin: string;
  controlToken?: string;
  databasePath: string;
  projectId: string;
  signal?: AbortSignal;
  ensureResident?(): Promise<void>;
  fallback(): Pick<ReviewManagementActions, "invoke">;
  /** What the caller's reader (a person at the command line, or the model behind the management MCP) is told when the result is unknown. */
  uncertain: UncertainDelivery;
}): ReviewManagementActions {
  const origin = residentHostOrigin(options.origin);
  let delivered = false;
  return {
    project_id: options.projectId,
    async invoke<Output = unknown>(reference: ManagementActionReference, input: object, evidence?: unknown): Promise<Output> {
      options.signal?.throwIfAborted();
      const review = requireReview(reference, evidence);
      if (options.ensureResident) {
        assertActionInput(review === "read" ? TRUSTED_REVIEW_READ_SCHEMA : TRUSTED_REVIEW_COMMAND_SCHEMA, input);
        await options.ensureResident();
        options.signal?.throwIfAborted();
      }
      const callId = currentCallId() ?? newCallId();
      const answer = await postToResidentHost({
        origin,
        homeDirectory: options.home,
        controlToken: options.controlToken,
        homeId: actionGatewayHomeId(options.home),
        path: ACTION_GATEWAY_PATH,
        signal: options.signal,
        uncertain: options.uncertain,
        body: {
          operation: "management.invoke",
          home_id: actionGatewayHomeId(options.home),
          database_path: options.databasePath,
          project_id: options.projectId,
          call_id: callId,
          capability: { capability_id: reference.capability_id },
          input,
          ...(evidence !== undefined ? { evidence } : {}),
        },
      });
      if (!answer) {
        options.signal?.throwIfAborted();
        if (delivered) throw new ActionError("actions.delivery_unknown", "Management request already handed to the resident service", { text_key: "common.error.outcome-unknown" });
        if (options.ensureResident) throw new ActionError("actions.service_unavailable", "Resident management endpoint unavailable", { text_key: "workbench.management.error.recheck" });
        return options.fallback().invoke<Output>(reference, input, evidence);
      }
      delivered = true;
      if (answer.body.call_id === callId && currentCallId() === callId) markCallRecorded();
      if (!answer.ok) throw actionErrorFromResponse(answer.status, answer.body);
      if (!("result" in answer.body)) throw new ActionError("actions.delivery_unknown", "Resident service returned an incomplete management result", { text_key: "common.error.outcome-unknown" });
      return answer.body.result as Output;
    },
  };
}

/** The gateway's `management.invoke`, reached only after the resident service's Origin/token/one-time-key gate. */
export async function serveManagementAction(
  request: IncomingMessage,
  response: ServerResponse,
  body: Record<string, unknown>,
  home: string,
  host: HostPersonEntry,
  accountCurrent?: () => void,
): Promise<void> {
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Management connection closed", { text_key: "common.error.cancelled" }));
  try {
    const fields = ["operation", "home_id", "database_path", "project_id", "call_id", "capability", "input", "evidence"];
    if (Object.keys(body).some(key => !fields.includes(key))
      || typeof body.database_path !== "string" || typeof body.project_id !== "string" || !body.project_id.trim()
      || !isUuid(body.call_id)) {
      throw new ActionError("actions.input_invalid", "Invalid management transport arguments", { text_key: "common.error.invalid" });
    }
    if (body.home_id !== actionGatewayHomeId(home)) {
      throw new ActionError("actions.home_mismatch", "Management call belongs to another Home", { text_key: "common.error.forbidden" });
    }
    const capability = body.capability;
    if (!capability || typeof capability !== "object" || Array.isArray(capability) || Object.keys(capability).some(key => !["capability_id"].includes(key))
      || !("capability_id" in capability) || typeof capability.capability_id !== "string") {
      throw new ActionError("actions.input_invalid", "Invalid management capability reference", { text_key: "common.error.invalid" });
    }
    // Only the platform's protected review operations (44B: no plugin declares management actions).
    const review = reviewOperation({ capability_id: capability.capability_id });
    if (!review) throw new ActionError("actions.missing", "Management action or version unavailable", { text_key: "common.error.not-found" });
    const project = catalogManagementProject(home, body.database_path);
    if (!project || project.project_id !== body.project_id) {
      throw new ActionError("actions.scope_mismatch", "Project database does not belong to this Home", { text_key: "common.error.forbidden" });
    }
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    await withCallId(body.call_id, async () => {
      try {
        if (body.evidence !== undefined) throw new ActionError("actions.input_invalid", "Management supplies decision evidence", { text_key: "common.error.invalid" });
        const result = await invokeProjectReviewManagement(host, reference, review, body.input, String(body.call_id), disconnected.signal, accountCurrent);
        if (!response.destroyed) sendJson(response, 200, { result, ...recordedCallIdField() });
        else if (!response.writableEnded) {
          response.statusCode = 200;
          response.end();
        }
      } catch (error) {
        const refused = actionErrorResponse(error);
        if (!response.destroyed) sendJson(response, refused.status, { ...refused.body, ...recordedCallIdField() });
      }
    });
  } catch (error) {
    const refused = actionErrorResponse(error);
    if (!response.destroyed) sendJson(response, refused.status, refused.body);
  } finally {
    disconnected.dispose();
  }
}

export interface ResidentAccountConnection {
  homeDirectory: string;
  controlToken: string;
  installation: boolean;
}

/** What a person at the command line is told when the account connection left and its result is unknown. */
export const cliAccountUncertain: UncertainDelivery = stage =>
  cliText(stage === "interrupted" ? "workbench.cli.account-connect-interrupted" : "workbench.cli.account-connect-incomplete");

/** The same for the MCP process, whose reply the model reads. */
export const modelAccountUncertain = modelUncertainDelivery("Reconnect the current account explicitly.");

/**
 * How long a new process waits for a workbench that listens but does not answer yet, as on a busy computer, before it says that none runs. With
 * nothing listening it says so at once.
 */
const RESIDENT_ANSWER_MS = 10_000;

/** A new OS process explicitly attaches to the installation owner's current account once; never follows later switches. */
export async function connectResidentAccount(
  homeDirectory: string,
  address: string,
  uncertain: UncertainDelivery,
  signal: AbortSignal = new AbortController().signal,
  requireInstallation = false,
): Promise<ResidentAccountConnection> {
  const origin = residentHostOrigin(address);
  signal.throwIfAborted();
  let nativeSession: string | undefined;
  try {
    nativeSession = readPersonalNativeSession(homeDirectory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (requireInstallation && !nativeSession) {
    throw new ActionError("actions.forbidden", "Missing installation credential", { text_key: "workbench.mcp-access.error.installation-credential" });
  }
  let controlToken: string;
  try {
    controlToken = (await readFile(path.join(homeDirectory, WEB_CONTROL_TOKEN_RELATIVE_PATH), { encoding: "utf8", signal })).trim();
  } catch {
    signal.throwIfAborted();
    throw new ActionError("actions.service_unavailable", "No resident service for this Home", { text_key: "common.error.unavailable" });
  }
  // A directly selected Home already has its scope. Only an installation owns the native capability and may choose an account.
  if (!nativeSession) return { homeDirectory, controlToken, installation: false };
  const health = await probeMcpResident(homeDirectory, origin, signal, RESIDENT_ANSWER_MS);
  if (health !== "ready") {
    throw new ActionError("actions.service_unavailable", "Workbench is not running or signed in", { text_key: "workbench.mcp-access.error.sign-in" });
  }
  const answer = await postToResidentHost({
    origin,
    homeDirectory,
    controlToken,
    nativeSession,
    path: ACTION_GATEWAY_PATH,
    body: { operation: "account.connect" },
    signal,
    uncertain,
  });
  if (!answer) throw new ActionError("actions.service_unavailable", "Installation is not connected", { text_key: "common.error.connection-required" });
  if (!answer.ok) throw actionErrorFromResponse(answer.status, answer.body);
  const { homeDirectory: target, controlToken: credential } = answer.body;
  if (typeof target !== "string" || !path.isAbsolute(target) || typeof credential !== "string" || credential.length < 32 || credential.length > 512 || /[\r\n\0]/.test(credential)) {
    throw new ActionError("actions.transport_invalid", "Invalid account connection response", { text_key: "common.error.invalid" });
  }
  return { homeDirectory: target, controlToken: credential, installation: true };
}
