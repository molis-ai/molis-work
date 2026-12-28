import type { HostPersonEntry } from "./project-host-ports.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference, LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import {
  ACCEPTANCE_PROVIDER_ID, acceptanceActions, acceptanceRequestId,
  type AcceptanceDecideRequest, type AcceptanceReadResult, type AcceptanceSubject, type AcceptanceView,
} from "@molis-ai/molis-work-contracts/modules/acceptance";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { ACCEPTANCE_DECIDE_ACTION, acceptanceStateDigest } from "./acceptance-review.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { LOCAL_JSON_CONTROL_BYTES, dispatchNativePluginJsonHttp } from "./native-plugin-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { decideProjectReview, readProjectReview, type ProtectedReviewEntry } from "./project-review-commands.js";
import { projectReviewPerson } from "./project-review-entry.js";

/** The decide body as the action declares it: an undeclared field is dropped here, as on the action chain (batch 113 W1-b). */
function acceptanceDecideInput(value: unknown): AcceptanceDecideRequest {
  return assertActionInput(acceptanceActions.decide.action.input_schema, value) as AcceptanceDecideRequest;
}

export function resolveHostProjectReference(
  openProjects: LocalHostStatus["projects"],
  homeDirectory: string,
  catalogRunner: ((options: { homeDirectory: string }, operation: (catalog: { getProject(id: string): { project_id: string; database_path: string } | null | undefined }) => Promise<LocalHostProjectReference | null>) => Promise<LocalHostProjectReference | null>) | undefined,
  makeReference: (input: { projectId: string; databasePath: string }) => LocalHostProjectReference,
  projectId: string,
): Promise<LocalHostProjectReference | null> {
  const open = openProjects.find(row => row.project_id === projectId && row.state !== "closing");
  if (open) return Promise.resolve({ project_id: open.project_id, storage_key: open.storage_key });
  if (!catalogRunner) return Promise.resolve(null);
  return catalogRunner({ homeDirectory }, async catalog => {
    const found = catalog.getProject(projectId);
    return found ? makeReference({ projectId: found.project_id, databasePath: found.database_path }) : null;
  });
}

async function attachReviewReference(host: HostPersonEntry, project: LocalHostProjectReference, view: AcceptanceView, entry: ProtectedReviewEntry): Promise<AcceptanceView> {
  if (!view.requirements.length || view.version === null) return view;
  try {
    const review = await readProjectReview(host, project, { action: ACCEPTANCE_DECIDE_ACTION, request_id: acceptanceRequestId(view.subject) }, entry);
    return { ...view, review_reference: review.reference };
  } catch {
    return view;
  }
}

async function submitAcceptanceDecision(host: HostPersonEntry, project: LocalHostProjectReference, input: AcceptanceDecideRequest, entry: ProtectedReviewEntry, requestKey: string): Promise<AcceptanceView> {
  const requestId = acceptanceRequestId(input.subject);
  // The column always sends a single item. It uses "apply" below and never selects the whole-delivery choice.
  if (input.returns.length === 0 && input.accepts.length > 1 && new Set(input.accepts.map(item => item.id)).size === input.accepts.length) {
    const current = (await host.actionClient(project).invoke(entry.caller, { capability_id: acceptanceActions.read.capability_id, provider_id: ACCEPTANCE_DECIDE_ACTION.provider_id }, { subjects: [input.subject as AcceptanceSubject] }) as AcceptanceReadResult).views[0];
    if (current && current.version === input.version.trim() && input.accepts.every(selected => current.requirements.some(item => item.id === selected.id && item.version === selected.version))) {
      const standing = await readProjectReview(host, project, { action: ACCEPTANCE_DECIDE_ACTION, request_id: requestId }, entry);
      if (standing.target.version !== acceptanceStateDigest(current)) throw new ActionError("actions.conflict", "The review changed while selecting an acceptance choice", { text_key: "workbench.acceptance.error.review-changed" });
      const match = standing.choices.find(choice => choice.id === "accept_all" && choice.availability.available
        && choice.accepts.length === input.accepts.length && input.accepts.every(item => choice.accepts.includes(item.id)));
      if (match) {
        const decided = await decideProjectReview(host, project, { reference: standing.reference, choice_id: match.id, request_key: requestKey }, entry);
        const result = "result" in decided && decided.result ? decided.result as AcceptanceView
          : (await host.actionClient(project).invoke(entry.caller, { capability_id: acceptanceActions.read.capability_id, provider_id: ACCEPTANCE_DECIDE_ACTION.provider_id }, { subjects: [input.subject] }) as AcceptanceReadResult).views[0]!;
        return attachReviewReference(host, project, result, entry);
      }
    }
  }
  const prepared = await readProjectReview(host, project, {
    action: ACCEPTANCE_DECIDE_ACTION,
    request_id: requestId,
    draft: { version: input.version, accepts: input.accepts, returns: input.returns },
  }, entry);
  const decided = await decideProjectReview(host, project, { reference: prepared.reference, choice_id: "apply", request_key: requestKey }, entry);
  const result = "result" in decided && decided.result ? decided.result as AcceptanceView
    : (await host.actionClient(project).invoke(entry.caller, { capability_id: acceptanceActions.read.capability_id, provider_id: ACCEPTANCE_DECIDE_ACTION.provider_id }, { subjects: [input.subject] }) as AcceptanceReadResult).views[0]!;
  return attachReviewReference(host, project, result, entry);
}

/** The workbench's own doors to requirements and acceptance in one project, as the person (S-acceptance-person-decides, S-work-line-person-doors). */
export async function handleAcceptanceHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry,
  project: LocalHostProjectReference): Promise<boolean> {
  if (!url.pathname.startsWith("/api/acceptance/")) return false;
  const controller = new AbortController(), cancel = () => controller.abort(new ActionError("actions.cancelled", "Request cancelled", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel); response.once("close", disconnected);
  try {
    return await dispatchNativePluginJsonHttp(request, response, url, {
      prefix: "/api/acceptance",
      maxBodyBytes: LOCAL_JSON_CONTROL_BYTES,
      async handle({ method, pathname, body }) {
        const door = pathname.slice("/api/acceptance/".length);
        const written = door === "requirements" ? acceptanceActions.set : door === "attach" ? acceptanceActions.attach : door === "withdraw" ? acceptanceActions.withdraw : null;
        if (method !== "POST" || (!written && door !== "read" && door !== "decide")) return null;
        if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Only the person may manage acceptance decisions", { text_key: "workbench.acceptance.error.personal" });
        const message = `web:${randomUUID()}`;
        const action = Object.freeze({ source: "web" as const, conversation_ref: `web:${project.project_id}`, message_ref: message });
        const assertCurrent = () => { controller.signal.throwIfAborted(); if (host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host is closing", { text_key: "common.error.unavailable" }); };
        if (written) {
          const client = bindLocalWebActions(host, project, LOCAL_OWNER_PERMISSIONS, { signal: controller.signal, user_action: () => action });
          const view = await client.invoke({ ...written, provider_id: ACCEPTANCE_PROVIDER_ID } as ActionDefinition, body) as AcceptanceView;
          const caller = await projectReviewPerson({ host, project }, controller.signal, assertCurrent);
          return { status: 200, body: await attachReviewReference(host, project, view, { caller, action, assertCurrent }) };
        }
        if (door === "read") {
          const client = bindLocalWebActions(host, project, LOCAL_OWNER_PERMISSIONS, { signal: controller.signal, user_action: () => action });
          const read = await client.invoke({ ...acceptanceActions.read, provider_id: ACCEPTANCE_PROVIDER_ID } as ActionDefinition, body) as AcceptanceReadResult;
          const caller = await projectReviewPerson({ host, project }, controller.signal, assertCurrent);
          const entry: ProtectedReviewEntry = { caller, action, assertCurrent };
          const views = await Promise.all(read.views.map(view => attachReviewReference(host, project, view, entry)));
          return { status: 200, body: { views } };
        }
        const decided = acceptanceDecideInput(body);
        const caller = await projectReviewPerson({ host, project }, controller.signal, assertCurrent);
        const entry: ProtectedReviewEntry = { caller, action, assertCurrent };
        return { status: 200, body: await submitAcceptanceDecision(host, project, decided, entry, message) };
      },
    });
  } finally { request.off("aborted", cancel); response.off("close", disconnected); }
}
