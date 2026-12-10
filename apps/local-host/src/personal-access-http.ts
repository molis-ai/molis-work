import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type PermissionScope } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { MolisWorkLocalHost } from "./project-host.js";
import { mcpErrors } from "./mcp-errors.js";
import { clientSubjectKey, isExternalRuntimeClient, settingsPerson } from "./mcp-client-calls.js";
import { settingsReader } from "./mcp-action-access.js";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { recordGrantChanges } from "./observation-grants.js";
import { readLocalWebBody as readBody, respondLocalWebRefusal, sendLocalWebJson as sendJson } from "./web-http.js";
import { ADAPTERS } from "./installer/runtime-config-adapters.js";
import type { PersonalAccessRequest } from "./personal-access-requests.js";

/** The person's three answers on the personal-space card (user 12-10): allow (lasting), this conversation only, don't allow (remembered). */
export const PERSONAL_ACCESS_ANSWERS = ["allow", "conversation", "deny"] as const;
export type PersonalAccessAnswer = typeof PERSONAL_ACCESS_ANSWERS[number];

export interface PersonalAccessAttention extends PersonalAccessRequest {
  /** The client's name as the person knows it (Claude Code, Codex); the client's id when it is none the Host installs. */
  readonly client_title: string;
}

const PERSONAL: PermissionScope = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID };

/** What the card on the person's page lists: the outside clients waiting to use the personal space, named as the person knows them. */
export function personalAccessAttention(host: Pick<MolisWorkLocalHost, "permissions">): () => readonly PersonalAccessAttention[] {
  return () => (host.permissions?.personalRequests.pending() ?? []).map(request => ({ ...request,
    client_title: ADAPTERS.find(adapter => `runtime:${adapter.id}` === request.client_id)?.displayName ?? request.client_id }));
}

/**
 * Stores the person's answer in the permission service (S-mcp-personal-binding). "allow" turns the client's switch on in the personal space, a
 * lasting allow the person can take back on the permissions page; "conversation" lets the one Runtime session in, held in memory only; "deny"
 * is a lasting deny, so the client is refused without asking again until the person turns its switch on.
 */
export async function answerPersonalAccess(home: string, host: MolisWorkLocalHost, clientId: string, answer: PersonalAccessAnswer,
  conversationId: string | null, control: { beforeEffect(): void | Promise<void>; assertCurrent(): void }) {
  const service = host.permissions?.service;
  if (!service) throw new ActionError("actions.service_unavailable", "授权暂时无法修改");
  const person = settingsPerson(PERSONAL_SPACE_PROJECT_ID), subjectKey = clientSubjectKey(clientId);
  await control.beforeEffect();
  control.assertCurrent();
  if (answer === "allow") await service.patchToggle(person, { scope: PERSONAL, subjectKey, capability: capability.clientUse, enabled: true });
  else if (answer === "conversation") {
    await service.recordGrant(person, { scope: PERSONAL, subjectKey, capability: capability.clientUse, origin: "explicit_grant", effect: "allow",
      source: "approval_card", lifespan: "conversation", conversation_id: conversationId! });
  } else {
    await service.recordGrant(person, { scope: PERSONAL, subjectKey, capability: capability.clientUse, origin: "explicit_grant", effect: "deny", source: "approval_card" });
  }
  host.permissions?.personalRequests.answered(clientId);
  recordGrantChanges(home, settingsReader(PERSONAL_SPACE_PROJECT_ID), [{ fact: "grants.mcp", change: answer === "deny" ? "revoked" : "granted",
    project_id: PERSONAL_SPACE_PROJECT_ID, subjects: [{ kind: "action_client", id: clientId }], detail: { switch: "client:use", answer } }]);
  return { client_id: clientId, answer };
}

/** `POST /api/settings/mcp/personal-access`: the person answers the card. Only the local management entry reaches it, never a plugin page. */
export async function handlePersonalAccessHttp(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined,
  host: MolisWorkLocalHost, accountCurrent?: () => void): Promise<boolean> {
  if (url.pathname !== "/api/settings/mcp/personal-access") return false;
  if (!homeDirectory) { sendJson(response, 400, { error: "缺少本机目录" }); return true; }
  if (request.method !== "POST") { sendJson(response, 405, { error: "不支持此方法" }); return true; }
  const control = authorizationSettingsControl(request, response, host, accountCurrent);
  try {
    control.assertCurrent();
    const input = await readBody(request);
    const { client_id: clientId, answer, conversation_id: conversationId } = input;
    if (Object.keys(input).some(key => !["client_id", "answer", "conversation_id"].includes(key)) || typeof clientId !== "string"
      || !isExternalRuntimeClient(clientId) || !PERSONAL_ACCESS_ANSWERS.includes(answer as PersonalAccessAnswer)
      || (conversationId !== undefined && conversationId !== null && (typeof conversationId !== "string" || !conversationId.trim()))
      || (answer === "conversation" && typeof conversationId !== "string")) {
      throw mcpErrors.grant_invalid("请选择一个外部工具和一个回答；「仅这次对话」要带上对话编号");
    }
    sendJson(response, 200, await answerPersonalAccess(homeDirectory, host, clientId, answer as PersonalAccessAnswer,
      typeof conversationId === "string" ? conversationId : null, control));
  } catch (error) {
    respondLocalWebRefusal({ respond: (status, body) => sendJson(response, status, body) }, error);
  }
  return true;
}
