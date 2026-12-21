import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TRUSTED_REVIEW_COMMAND_SCHEMA, TRUSTED_REVIEW_READ_SCHEMA, trustedReviewActions } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { LocalSqliteStorage } from "@molis-ai/molis-work-storage";
import { currentCallId, markCallRecorded, newCallId, assertActionInput } from "@molis-ai/molis-work-kernel";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { invokeProjectReviewManagement } from "./project-review-entry.js";
import { actionErrorFromResponse } from "@molis-ai/molis-work-plugin-sdk";
import { assertOwnedCatalog, assertCurrentCatalog } from "./catalog-schema.js";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from "./action-gateway.js";
import { postToResidentHost, residentHostOrigin, type UncertainDelivery } from "./resident-host-request.js";
import type { ManagementActionReference } from "./management-reference.js";

/** Catalog ownership is read without creating or writing a Home. Project facts stay in Projects. */
export function catalogManagementProjects(home:string) {
  const file=join(home,"projects","catalog.db");if(!existsSync(file))return [];
  const storage=new LocalSqliteStorage(file,{readonly:true});
  try{
    assertOwnedCatalog(storage,file);assertCurrentCatalog(storage,file);
    return new ProjectsModule({db:storage.db,projects_directory:join(home,"projects"),outputs_directory:join(home,"outputs"),plugins:{has:()=>false,companions:()=>[]}}).query.listPartitions();
  }finally{storage.close();}
}
export function catalogManagementProject(home: string, databasePath: string): { project_id: string; database_path: string } | undefined {
  if(!existsSync(databasePath))return undefined;
  const target=realpathSync(databasePath);
  const matches=catalogManagementProjects(home).filter(project=>existsSync(project.database_path)&&realpathSync(project.database_path)===target);
  if(matches.length>1)throw new ActionError("actions.scope_mismatch", "Multiple projects share this database", { text_key: "common.error.forbidden" });
  const project=matches[0];return project&&{project_id:project.project_id,database_path:project.database_path};
}

function reviewOperation(reference: ManagementActionReference): keyof typeof trustedReviewActions | undefined {
  return (Object.keys(trustedReviewActions) as Array<keyof typeof trustedReviewActions>).find(name => {
    const action = trustedReviewActions[name];
    return action.capability_id === reference.capability_id;
  });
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
  return { project_id: port.project_id, async invoke<Output>(reference: ManagementActionReference, input: object, evidence?: unknown) {
    requireReview(reference, evidence);
    return await port.invoke<Output>(reference, input);
  } };
}

/** The standalone local entry of the command line and the management MCP: the protected review entry on the bound project, and nothing else. */
export function bindStandaloneReviewActions(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, project: LocalHostProjectReference, signal?: AbortSignal): ReviewManagementActions {
  return { project_id: project.project_id, async invoke<Output>(reference: ManagementActionReference, input: object, evidence?: unknown) {
    const name = requireReview(reference, evidence);
    return await invokeProjectReviewManagement(host, project, name, input, currentCallId() ?? newCallId(), signal) as Output;
  } };
}

/** Only a never-delivered call may use its original in-process path. Refusal and unknown delivery never fall back. */
export function residentManagementActions(options: {
  home: string; origin: string; controlToken?:string; databasePath: string; projectId: string; signal?: AbortSignal;
  ensureResident?(): Promise<void>;
  fallback(): Pick<ReviewManagementActions, "invoke">;
  /** What the caller's reader (a person at the command line, or the model behind the management MCP) is told when the result is unknown. */
  uncertain: UncertainDelivery;
}): ReviewManagementActions {
  const origin = residentHostOrigin(options.origin);
  let delivered = false;
  return { project_id: options.projectId, async invoke<Output = unknown>(reference: ManagementActionReference, input: object, evidence?: unknown): Promise<Output> {
    options.signal?.throwIfAborted();
    const review = requireReview(reference, evidence);
    if (options.ensureResident) {
      assertActionInput(review === "read" ? TRUSTED_REVIEW_READ_SCHEMA : TRUSTED_REVIEW_COMMAND_SCHEMA, input);
      await options.ensureResident(); options.signal?.throwIfAborted();
    }
    const callId = currentCallId() ?? newCallId();
    const answer = await postToResidentHost({ origin, homeDirectory: options.home, controlToken:options.controlToken, homeId:actionGatewayHomeId(options.home), path: ACTION_GATEWAY_PATH, signal: options.signal,
      uncertain: options.uncertain,
      body: { operation: "management.invoke", home_id: actionGatewayHomeId(options.home), database_path: options.databasePath, project_id: options.projectId, call_id: callId,
        capability: { capability_id: reference.capability_id }, input, ...(evidence !== undefined ? { evidence } : {}) } });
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
  } };
}
