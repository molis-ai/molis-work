import type { HostAuthorizationAccess, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, isExternalRuntimeClient, type PermissionScope } from "@molis-ai/molis-work-contracts/platform/permissions";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import type { RuntimeIntegrationService } from "./installer/runtime-integration.js";
import { settingsReader } from "./mcp-action-access.js";
import { clientSubjectKey, settingsPerson } from "./mcp-client-calls.js";
import { mcpErrors } from "./mcp-errors.js";
import { recordGrantChanges } from "./observation-grants.js";
import type { PersonalAccessRequest } from "./personal-access-requests.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";

/** The person's three answers on the personal-space card (user 12-10): allow (lasting), this conversation only, don't allow (remembered). */
export const PERSONAL_ACCESS_ANSWERS = ["allow", "conversation", "deny"] as const;
export type PersonalAccessAnswer = typeof PERSONAL_ACCESS_ANSWERS[number];

export interface PersonalAccessAttention extends PersonalAccessRequest {
  /** The client's name as the person knows it (Claude Code, Codex); the client's id when it is none the Host installs. */
  readonly client_title: string;
}

const PERSONAL: PermissionScope = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID };

/** What the card on the person's page lists: the outside clients waiting to use the personal space, named as the person knows them. */
export function personalAccessAttention(host: Pick<MolisWorkLocalHost, "permissions">, integrations: Pick<RuntimeIntegrationService, "clientDescriptors">): () => readonly PersonalAccessAttention[] {
  return () => {
    const clients = integrations.clientDescriptors();
    return (host.permissions?.personalRequests.pending() ?? []).map(request => ({ ...request,
      client_title: clients.find(client => client.id === request.client_id)?.title ?? request.client_id }));
  };
}

/**
 * Stores the person's answer to a waiting card in the permission service (S-mcp-personal-binding). "allow" turns the client's switch on in the
 * personal space, a lasting allow the person can take back on the permissions page; "conversation" lets the one Runtime session the card named
 * in, held in memory only; "deny" is a lasting deny, so the client is refused without asking again until the person turns its switch on.
 * The card is taken once, after the request checks and before the first write: an answer to a card that is no longer waiting (answered,
 * expired, raced by a second press) or naming another conversation than the card's is refused and changes nothing.
 */
export async function answerPersonalAccess(home: string, host: HostAuthorizationAccess, clientId: string, answer: PersonalAccessAnswer,
  conversationId: string | null, control: { beforeEffect(): void | Promise<void>; assertCurrent(): void }) {
  const service = host.permissions?.service, requests = host.permissions?.personalRequests;
  if (!service || !requests) throw new ActionError("actions.service_unavailable", "Personal access service unavailable", { text_key: "common.error.unavailable" });
  const person = settingsPerson(PERSONAL_SPACE_PROJECT_ID), subjectKey = clientSubjectKey(clientId);
  await control.beforeEffect();
  control.assertCurrent();
  const request = requests.take(clientId, answer === "conversation" ? conversationId ?? "" : undefined);
  if (!request) throw mcpErrors.grant_invalid("Personal access request no longer pending", { key: "workbench.personal.error.request-expired" });
  try {
    if (answer === "allow") await service.patchToggle(person, { scope: PERSONAL, subjectKey, capability: capability.clientUse, enabled: true });
    else if (answer === "conversation") {
      await service.recordGrant(person, { scope: PERSONAL, subjectKey, capability: capability.clientUse, origin: "explicit_grant", effect: "allow",
        source: "approval_card", lifespan: "conversation", conversation_id: request.conversation_id! });
    } else {
      await service.recordGrant(person, { scope: PERSONAL, subjectKey, capability: capability.clientUse, origin: "explicit_grant", effect: "deny", source: "approval_card" });
    }
  } catch (error) {
    requests.restore(request);
    throw error;
  }
  recordGrantChanges(home, settingsReader(PERSONAL_SPACE_PROJECT_ID), [{ fact: "grants.mcp", change: answer === "deny" ? "revoked" : "granted",
    project_id: PERSONAL_SPACE_PROJECT_ID, subjects: [{ kind: "action_client", id: clientId }], detail: { switch: "client:use", answer } }]);
  return { client_id: clientId, answer };
}

/** `POST /api/settings/mcp/personal-access`: the person answers the card. Only the local management entry reaches it, never a plugin page. */
export async function handlePersonalAccessHttp(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined,
  host: HostAuthorizationAccess & HostProjects, accountCurrent?: () => void): Promise<boolean> {
  if (url.pathname !== "/api/settings/mcp/personal-access") return false;
  if (!homeDirectory) { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Personal access requires Home", { text_key: "common.error.invalid" })); return true; }
  if (request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
  const control = authorizationSettingsControl(request, response, host, accountCurrent);
  try {
    control.assertCurrent();
    const input = await readBody(request);
    const { client_id: clientId, answer, conversation_id: conversationId } = input;
    if (Object.keys(input).some(key => !["client_id", "answer", "conversation_id"].includes(key)) || typeof clientId !== "string"
      || !isExternalRuntimeClient(clientId) || !PERSONAL_ACCESS_ANSWERS.includes(answer as PersonalAccessAnswer)
      || (conversationId !== undefined && conversationId !== null && (typeof conversationId !== "string" || !conversationId.trim()))
      || (answer === "conversation" && typeof conversationId !== "string")) {
      throw mcpErrors.grant_invalid("Invalid personal access decision", { key: "common.error.invalid" });
    }
    sendJson(response, 200, await answerPersonalAccess(homeDirectory, host, clientId, answer as PersonalAccessAnswer,
      typeof conversationId === "string" ? conversationId : null, control));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}
