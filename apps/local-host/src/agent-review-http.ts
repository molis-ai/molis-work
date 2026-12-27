import { drawReviewDocument } from "./ui-text-provider.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isDecidable, renderAgentReviewDocument, renderAgentReviewRecovery, renderAgentReviewSurface, reviewSourceSummary } from "@molis-ai/molis-work-app-workbench";
export { reviewSourceSummary };
import { ActionError, PERSONAL_SPACE_PROJECT_ID, requireSynchronous, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  agentAuthorizationActions,
  type AgentReviewDecisionAvailability,
  type AgentReviewObservation,
  type AgentReviewRecoveryView,
  type AgentReviewRequest,
  type AgentReviewRow,
  type AgentReviewStatus,
  AGENT_REVIEW_REMEMBER,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { BackgroundTaskHeldReview } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { actionErrorKind, isReviewDocumentReadable, reviewTextChange } from "@molis-ai/molis-work-plugin-sdk";
import { escapeHtml, format, icon, say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { reviewProposalVersion, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { localizeActionErrorResponse, runWithRegisteredText, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { authorizationOwnerTitles, invokeAuthorizationManagement, type AuthorizationManagementPorts } from "./authorization-management.js";
import { authorizationSettingsControl, webEffectControl } from "./authorization-settings-control.js";
import { commandSandbox, commandSandboxConsent, commandTierCall, storedCommandTier, type CommandTier } from "./board-permission.js";
import { reviewProjectFor, type ComputerRoundHolder } from "@molis-ai/molis-work-service-computer";
import { entryUserAction } from "./entry-user-action.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { HostActionClients, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { projectRulesFromSettings } from "./project-review-entry.js";
import { runningHomePluginText, type RunningPluginText, type RunningRelease } from "./running-plugin-text.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed, writeLocalJson } from "./web-http.js";
import type { WebRequestContext } from "./web-routing.js";

/**
 * The Host's review queue over HTTP.
 *
 * Deciding is the person's alone. Its two writes are actions (B9) that only this route's door can call: no Agent, MCP client,
 * workflow or plugin reaches them, and the route sits under `/api/`, so the local-control guard already requires same-origin,
 * the control token and a one-time key before any decision is recorded. Reading the queue stays HTTP.
 */

export interface AgentReviewHttpPorts {
  /** The Host whose action service carries the person's decision. */
  host: HostActionClients & HostAuthorizationAccess & HostHomeParts & HostProjects;
  projectId: string;
  agentHost: AgentHost;
  /** Who the decision is recorded against. */
  actorId: string;
  /** Asks the kind's reconcile action about an uncertain plugin operation (batch 109-2); absent, nothing can be checked. */
  observe?: (request: AgentReviewRequest) => Promise<AgentReviewObservation>;
  /** The round holding the computer, when this process has a desk. Absent on a forwarder. */
  computerHolder?: () => ComputerRoundHolder | null;
  assertAccountCurrent?: () => void;
  /** Clock for the self-approval quiet period. Defaults to the wall clock. */
  now?: () => number;
  /** The running release behind a plugin's card, whose language files word it (`runningPluginTextIn`); absent, a plugin's words cannot be shown. */
  pluginWords?: (release: RunningRelease) => Promise<RunningPluginText | null>;
}

type RowWords = (row: Pick<AgentReviewRow, "request">, draw: () => string) => string;

/** Each asking installation's language files, read once for the rows drawn now: only the very installation that asked words its cards. */
async function reviewRowWords(rows: readonly Pick<AgentReviewRow, "request">[], words: AgentReviewHttpPorts["pluginWords"]): Promise<RowWords> {
  const readers = new Map<string, PluginTextReader | null>();
  if (words) for (const { request: { reference: { owner } } } of rows) {
    if (owner.kind !== "agent-review" || readers.has(owner.install_id)) continue;
    readers.set(owner.install_id, (await words({ plugin_id: owner.plugin_id, install_id: owner.install_id }))?.reader ?? null);
  }
  return (row, draw) => {
    const { document, reference: { owner } } = row.request;
    if (document.kind === "tool-operation" && isReviewDocumentReadable(document)) return drawReviewDocument(document, draw);
    const reader = owner.kind === "agent-review" ? readers.get(owner.install_id) : null;
    return reader ? runWithRegisteredText(reader, draw) : draw();
  };
}

/** What the route knows about one request: its ports, and the plugin page's fence when a plugin page asked. */
interface ReviewEntry { readonly ports: AgentReviewHttpPorts; readonly page: ReturnType<typeof pluginPageRequest> }
const door = webEntryDoor<ReviewEntry>("agent:reviews");
const reviewId = { type: "string", minLength: 1, maxLength: 200 } as const;
const choice = { type: "object", properties: { review_id: reviewId, version: reviewId, decision: { enum: ["approve", "reject"] },
  note: { type: "string" }, remember: { enum: [...AGENT_REVIEW_REMEMBER] }, lifespan: { enum: ["permanent", "once"] }, folder: reviewId }, required: ["review_id", "version", "decision"] } as const;
const missingReview = () => new ActionError("actions.missing", "Pending review not found", { text_key: "workbench.agent-review.review-missing" });
const missingOperation = () => new ActionError("actions.missing", "Original operation not found", { text_key: "workbench.agent-review.operation-missing" });
const REVIEW_CONFLICT = "agent.review_conflict";
const unavailable = () => new ActionError(REVIEW_CONFLICT, "Reconciliation unavailable", { kind: "conflict", text_key: "workbench.agent-review.reconcile-unavailable" });
const reviewFailure = { decide: "workbench.agent-review.cannot-decide", check: "workbench.agent-review.check-failed" } as const;
/** A decision or a check that cannot be recorded (decided, cancelled, too soon, nothing to check against) is a conflict, not a fault. */
const conflict = (error: unknown, operation: keyof typeof reviewFailure) => {
  if (
    ["forbidden", "not_found", "cancelled"].includes(actionErrorKind(error))
    || (error instanceof ActionError && (error.code === "actions.unavailable" || error.code === "actions.host_closed"))
  ) return error;
  const code = (error as { code?: unknown } | null)?.code;
  const decision = (error as { details?: { review_decision?: AgentReviewDecisionAvailability } } | null)?.details?.review_decision;
  const reason: OwnedTextRef | undefined = decision?.available === false ? decision.reason : undefined;
  const text_key = reason && "owner" in reason && reason.owner === "workbench" ? reason.key
    : (error instanceof ActionError ? error.text_key : undefined) ?? reviewFailure[operation];
  return new ActionError(typeof code === "string" ? code : REVIEW_CONFLICT, "Review decision or reconciliation failed", {
    kind: "conflict", cause: error, text_key,
    ...(error instanceof ActionError && error.text_key === text_key && error.text_args ? { text_args: error.text_args } : {}),
  });
};

export const agentReviewActions = {
  permission: door.define({ capability_id: "agent.reviews.permission.set", scope: "home", effect: "local_write",
    title: "保存原操作的后续工作权限", description: "本人从原审查中选择后续工作的权限方式。",
    input_schema: { type: "object", properties: { review_id: reviewId, version: reviewId,
      mode: { enum: ["read-only", "confirm", "automatic"] }, lifetime: { enum: ["work", "ongoing"] },
      expected_version: { type: "integer", minimum: 0 }, scope_version: reviewId },
      required: ["review_id", "version", "mode", "lifetime", "expected_version", "scope_version"] } },
  async (entry, input, caller) => {
    const held = await exactReviewPermission(entry.ports, input.review_id, input.version, input.lifetime);
    if (input.scope_version !== held.scopeVersion) throw new ActionError("actions.conflict", "Original operation scope changed", { text_key: "workbench.agent-review.error.scope-changed" });
    const assertCurrent = () => {
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.()); entry.page?.assertCurrent(); held.assertPending();
      if (input.mode === "automatic") held.assertCurrent();
    };
    const beforeEffect = async () => {
      await caller.beforeEffect(); await entry.page?.beforeEffect();
      if (input.mode === "automatic") await held.beforeEffect();
      assertCurrent();
    };
    assertCurrent();
    return { permission: await held.store.grant(held.subject, { expected_version: input.expected_version,
      mode: input.mode, scopes: input.mode === "automatic" ? [held.scope] : [], expires_at: null }, { beforeEffect, assertCurrent }) };
  }),
  decide: door.define({ capability_id: "agent.reviews.decide", scope: "home", effect: "local_write",
    title: "决定待审操作", description: "本人逐项批准或拒绝 Agent 请求的操作，实际执行结果见各项回执。",
    input_schema: { type: "object", oneOf: [
      choice,
      { type: "object", properties: { items: { type: "array", items: choice, minItems: 1 } }, required: ["items"] },
    ] } },
  async ({ ports, page }, input, caller) => {
    const queue = ports.agentHost.reviews;
    const sessions = new Set<string | null>();
    let projectId: string | undefined;
    // Only one project can own this selection. Retain the session ids for the live computer-holder check, not the documents.
    for (const item of "items" in input ? input.items : [input]) {
      const review = queue.get(item.review_id);
      if (!review || page && onlyPerson(review) || projectId !== undefined && review.project_id !== projectId) throw missingReview();
      projectId = review.project_id;
      sessions.add(review.run?.session_id ?? null);
    }
    if (!projectId) throw missingReview();
    const assertCurrent = () => {
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.());
      page?.assertCurrent();
      const holder = page ? null : ports.computerHolder?.() ?? null;
      const held = holder && sessions.has(holder.sessionId) ? holder.sessionId : null;
      if (projectId !== reviewProjectFor(ports.projectId, held, holder) || sessions.size > 1 && projectId !== ports.projectId) throw missingReview();
    };
    assertCurrent();
    await queue.refresh(projectId);
    assertCurrent();
    const boundary = { submissionId: caller.user_action!.message_ref, beforeEffect: async () => { await caller.beforeEffect(); await page?.beforeEffect(); }, assertCurrent };
    try {
      if ("items" in input) {
        // The door binds the transport's one-time key to the person's action, independently of the body.
        const results = await queue.respondMany({ items: input.items, actor_id: ports.actorId, submission_id: boundary.submissionId }, boundary);
        assertCurrent();
        return { results };
      }
      return { receipt: await queue.respond({ review_id: input.review_id, version: input.version, decision: input.decision, actor_id: ports.actorId,
        ...(input.note ? { note: input.note } : {}), ...(input.remember ? { remember: input.remember } : {}), ...(input.lifespan ? { lifespan: input.lifespan } : {}), ...(input.folder ? { folder: input.folder } : {}) }, boundary) };
    } catch (error) { throw conflict(error, "decide"); }
  }),
  recover: door.define({ capability_id: "agent.reviews.recover", scope: "home", effect: "local_write",
    title: "核对一项结果未知的原操作", description: "本人按原执行记录重新核对，说明原操作已经发生或没有发生，看过现状后继续用这个文件夹（结果仍未知），或撤销未发生收口（SUP-04）。",
    input_schema: { type: "object", properties: { review_id: reviewId, action: { enum: ["refresh", "happened", "not-happened", "acknowledge", "undo"] },
      revision: { type: "string", maxLength: 200 }, reason: { type: "string" } }, required: ["review_id", "action"] } },
  async ({ ports, page }, input, caller) => {
    const assertCurrent = () => {
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.());
      page?.assertCurrent();
    };
    assertCurrent();
    await ports.agentHost.reviews.refresh(ports.projectId);
    assertCurrent();
    if (ports.agentHost.reviews.get(input.review_id)?.project_id !== ports.projectId) throw missingOperation();
    const observe = observerFor(ports, input.review_id);
    try {
      if (!observe) throw unavailable();
      const view = await ports.agentHost.reviews.recover({ review_id: input.review_id, action: input.action, actor_id: ports.actorId,
        ...(input.revision !== undefined ? { revision: input.revision } : {}), ...(input.reason !== undefined ? { reason: input.reason } : {}) }, observe, {
        beforeEffect: async () => { await caller.beforeEffect(); await page?.beforeEffect(); }, assertCurrent,
      });
      // Answered, it waits for the person nowhere any more: the pages that say so look again now.
      if (input.action !== "refresh") attentionChanged(ports.projectId);
      return { view };
    } catch (error) { throw conflict(error, "check"); }
  }),
};
export const agentReviewProvider = () => webEntryProvider("system.agent-reviews", "审批", Object.values(agentReviewActions), { owner: "workbench", key: "workbench.provider.agent-reviews" });

/** The person picks a folder with their yes: only a card that draws the choice takes the answer, and an event card leads to the conversation instead. */
export const picksFolder = ({ document }: Pick<AgentReviewRequest, "document">): boolean => document.kind === "tool-operation" && document.folders !== undefined;
/** Who looks at how things stand for an uncertain operation. An agent's own write has nobody who could (`holds_session`): the person alone says. */
const observerFor = (ports: AgentReviewHttpPorts, id: string): AgentReviewHttpPorts["observe"] =>
  ports.observe ?? (ports.agentHost.reviews.receipt(id)?.holds_session ? async () => { throw unavailable(); } : undefined);

/** Give an authorized event card the same original document and available answers as the review surface. */
export function projectReviewForTask(row: AgentReviewRow): BackgroundTaskHeldReview | null {
  const { request, decisions } = row;
  if (picksFolder(request)) return null;
  const change = request.document.kind === "text-edit" ? reviewTextChange(request.document) : undefined;
  const readable = isReviewDocumentReadable(request.document, change);
  if (!isDecidable(row, readable)) return null;
  const summary = drawReviewDocument(request.document, () => reviewSourceSummary(row)).title.trim();
  return { id: request.review_id, reference: request.reference, ask: summary || uiText.text("workbench.agent-review.tool"),
    ...(readable && !decisions.approve.available ? { why: say.text(decisions.approve.reason) } : {}),
    changes: [], review_html: drawReviewDocument(request.document,
      () => renderAgentReviewDocument(request.document, { escape: escapeHtml, icon }, change)),
    answers: (["approve", "reject"] as const).filter(role => decisions[role].available && (role === "reject" || readable)).map(role => ({ role })) };
}

const asPerson = (request: IncomingMessage, ports: AgentReviewHttpPorts, signal: AbortSignal) => ({ host: ports.host, request, entry: { ports, page: pluginPageRequest(request) }, signal });
/** What went wrong, answered with the status its kind gives (gone 404, conflict 409, refused 403): it must not read as success. */
const refuse = (response: ServerResponse, error: unknown) => { const refusal = localizeActionErrorResponse(error); writeLocalJson(response, refusal.status, refusal.body); };

async function exactReviewPermission(ports: AgentReviewHttpPorts, id: string, version: string, lifetime: "work" | "ongoing") {
  const queue = ports.agentHost.reviews;
  const request = queue.get(id);
  if (!request?.run || request.project_id !== ports.projectId) throw missingReview();
  try {
    if (!(await queue.decisions(id)).approve.available) throw new ActionError("actions.conflict", "Review no longer decidable", { text_key: "workbench.agent-review.cannot-decide" });
    const held = queue.exactPermission(id, version), store = ports.agentHost.workDelegations("prologue");
    if (!held || !store || held.subject.kind !== "work" || held.subject.actor_id !== ports.actorId
      || held.subject.project_id !== request.project_id || held.subject.executor.plugin_id !== request.plugin_id
      || held.subject.executor.install_id !== request.reference.owner.install_id || held.subject.work.id !== request.run.session_id) {
      throw missingReview();
    }
    const subject = lifetime === "work" ? held.subject : { kind: "ongoing" as const, actor_id: held.subject.actor_id,
      project_id: held.subject.project_id, executor: held.subject.executor };
    const current = await store.read(subject);
    held.assertPending();
    return { ...held, subject, current, store, session: request.run.session_id, scopeVersion: reviewProposalVersion(held.scope) };
  } catch (error) { throw conflict(error, "decide"); }
}

const STATUSES: readonly AgentReviewStatus[] = [
  "pending", "approved", "rejected", "cancelled",
];

export async function handleAgentReviewHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: AgentReviewHttpPorts,
): Promise<boolean> {
  if ((request.method === "GET" || request.method === "POST") && url.pathname === "/api/agent/reviews/permission") {
    return handleReviewPermissionHttp(request, response, url, ports);
  }
  if ((request.method === "GET" || request.method === "POST") && url.pathname === "/api/agent/reviews/recovery") {
    return handleReviewRecoveryHttp(request, response, url, ports);
  }
  if (request.method === "GET" && url.pathname === "/api/agent/reviews") {
    return handleReviewListHttp(request, response, url, ports);
  }
  if (request.method === "POST" && url.pathname === "/api/agent/reviews/workspace-tier") {
    return handleReviewWorkspaceTierHttp(request, response, ports);
  }
  if (request.method === "POST" && url.pathname === "/api/agent/reviews/decide") {
    return handleReviewDecideHttp(request, response, ports);
  }
  return false;
}

async function handleReviewPermissionHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: AgentReviewHttpPorts): Promise<true> {
  const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
  try {
    control.assertCurrent();
    const page = pluginPageRequest(request);
    if (!webManagementAuthenticated(request) || request.headers["x-molis-plugin-page"] !== undefined) throw new ActionError("actions.forbidden", "Review management access denied", { text_key: "common.error.forbidden" });
    if (request.method === "GET") {
      const { review_id, version, lifetime } = Object.fromEntries(url.searchParams);
      if (!review_id || !version || lifetime !== "work" && lifetime !== "ongoing") throw new ActionError("actions.input_invalid", "Invalid review permission request", { text_key: "common.error.invalid" });
      const held = await exactReviewPermission(ports, review_id, version, lifetime);
      let automatic = true;
      try { await held.beforeEffect(); held.assertCurrent(); } catch { automatic = false; }
      control.assertCurrent(); page?.assertCurrent(); held.assertPending();
      const selected = held.current?.selections.find(row => row.id === held.current?.selection_id);
      sendLocalWebJson(response, 200, { title: held.title, scope: held.scope, automatic, scope_version: held.scopeVersion,
        storage_version: held.current?.storage_version ?? 0, selection: selected ? { mode: selected.mode, revoked_at: selected.revoked_at } : null });
    } else {
      const input = await readLocalWebBody(request);
      type Input = typeof agentReviewActions.permission.definition extends ActionDefinition<infer Value, unknown> ? Value : never;
      sendLocalWebJson(response, 200, await door.invoke({ ...asPerson(request, ports, responseAbortSignal(response)), assertCurrent: control.assertCurrent },
        agentReviewActions.permission.definition, input as Input));
    }
  } catch (error) { refuse(response, error); }
  return true;
}

/** How the place stands and why it could not be read are the asking plugin's words, so they are drawn with its language files. */
async function recoveryHtml(view: AgentReviewRecoveryView, ports: AgentReviewHttpPorts): Promise<string> {
  const request = ports.agentHost.reviews.get(view.review_id), draw = () => renderAgentReviewRecovery(view, escapeHtml);
  return request ? (await reviewRowWords([{ request }], ports.pluginWords))({ request }, draw) : draw();
}

async function handleReviewRecoveryHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: AgentReviewHttpPorts): Promise<true> {
  if (request.method === "POST") {
    const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
    const body = await readLocalWebBody(request);
    if (typeof body.review_id !== "string" || body.review_id === "") { refuse(response, missingOperation()); return true; }
    if (body.action !== "refresh" && body.action !== "happened" && body.action !== "not-happened" && body.action !== "acknowledge" && body.action !== "undo") { refuse(response, new ActionError("actions.conflict", "Invalid recovery action", { text_key: "workbench.agent-review.bad-recovery-action" })); return true; }
    try {
      const { view } = await door.invoke({ ...asPerson(request, ports, responseAbortSignal(response)), assertCurrent: control.assertCurrent },
        agentReviewActions.recover.definition, { review_id: body.review_id, action: body.action,
        ...(typeof body.revision === "string" ? { revision: body.revision } : {}), ...(typeof body.reason === "string" ? { reason: body.reason } : {}) });
      sendLocalWebJson(response, 200, { view, html: await recoveryHtml(view, ports) });
    } catch (error) { refuse(response, error); }
    return true;
  }
  await ports.agentHost.reviews.refresh(ports.projectId);
  pluginPageRequest(request)?.assertCurrent();
  const id = url.searchParams.get("review_id");
  if (typeof id !== "string" || ports.agentHost.reviews.get(id)?.project_id !== ports.projectId) {
    refuse(response, missingOperation()); return true;
  }
  const observe = observerFor(ports, id);
  if (!observe) { refuse(response, unavailable()); return true; }
  try {
    const view = await ports.agentHost.reviews.inspectRecovery(id, observe);
    sendLocalWebJson(response, 200, { view, html: await recoveryHtml(view, ports) });
  } catch (error) {
    refuse(response, conflict(error, "check"));
  }
  return true;
}

/** What another tool asks in a session of the person's is theirs alone: no plugin's page is told of it or answers it (S-sessions-control-person). */
const onlyPerson = (review: AgentReviewRequest) => review.operation?.kind === "external-session";
/** Work that plugin's own call hands to another one (`permitWork`). */
const handedBy = (review: AgentReviewRequest, plugin_id: string | undefined) => review.operation?.kind === "hand-work" && review.plugin_id === plugin_id;

async function handleReviewListHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: AgentReviewHttpPorts): Promise<true> {
  // Every run of one runtime session, without naming each: a long session's history is not a list of ids.
  const runSessionId = url.searchParams.get("run_session_id");
  const projectId = pluginPageRequest(request) ? ports.projectId : reviewProjectFor(ports.projectId, runSessionId, ports.computerHolder?.() ?? null);
  await ports.agentHost.reviews.refresh(projectId);
  const requested = url.searchParams.get("status");
  const status = STATUSES.find(entry => entry === requested);
  const runIds = url.searchParams.getAll("run_id");
  const sessionId = url.searchParams.get("session_id");
  const workspaceId = url.searchParams.get("workspace_id");
  // What the page's own plugin asks for work it hands to another one, outside any round.
  const handing = url.searchParams.has("handing"), asker = handing ? pluginPageRequest(request)?.plugin_id : undefined;
  const limitParam = url.searchParams.get("limit"), limit = limitParam === null ? undefined : Number(limitParam);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0 || limit > 1000)) {
    refuse(response, new ActionError("actions.input_invalid", "Invalid review limit", { text_key: "workbench.agent-review.bad-limit" }));
    return true;
  }
  // What works for that conversation, a sub-task or a part it handed out, asks the person there as well while it waits for their yes; so does whatever holds it
  // for a write that nobody else can say the outcome of, work its AI asked a plugin for included.
  const below = new Set<string>(), held = runSessionId ? await ports.agentHost.unsettledBelow(runSessionId) : [];
  if (runSessionId) for (const { review_id, run } of ports.agentHost.reviews.list(projectId)) {
    const receipt = ports.agentHost.reviews.receipt(review_id);
    if (receipt?.holds_session ? held.includes(receipt.holds_session) : run && receipt?.status === "pending" && (await ports.agentHost.allAbove(run.session_id)).includes(runSessionId)) below.add(review_id);
  }
  const candidates = ports.agentHost.reviews.list(projectId, status)
    .filter(review => !(pluginPageRequest(request) && onlyPerson(review)))
    .filter(review => handing ? handedBy(review, asker) : runIds.length === 0 && !sessionId && !workspaceId && !runSessionId || review.run && runIds.includes(review.run.run_id)
      || runSessionId && (review.run?.session_id === runSessionId || ports.agentHost.reviews.receipt(review.review_id)?.holds_session === runSessionId) || below.has(review.review_id)
      || sessionId && review.operation?.session_id === sessionId || workspaceId && review.operation?.workspace_id === workspaceId);
  const key = url.searchParams.get("submission_key");
  if (key) {
    const page = pluginPageRequest(request), frame = page && request.headers["x-molis-plugin-page"];
    const id = typeof frame === "string" ? frame + ":" + key : key;
    const submission = entryUserAction("web", projectId, { id }).message_ref;
    const selected = new Set(url.searchParams.getAll("review_id"));
    const checked = await Promise.all(candidates.filter(item => selected.has(item.review_id)).map(async item => ({
      item: { review_id: item.review_id, version: item.reference.version },
      result: await ports.agentHost.reviews.submitted(item, submission, ports.actorId),
    })));
    page?.assertCurrent();
    ports.assertAccountCurrent?.();
    const current = page ? ports.projectId : reviewProjectFor(ports.projectId, runSessionId, ports.computerHolder?.() ?? null);
    const visible = current === projectId ? checked : [];
    sendLocalWebJson(response, 200, {
      results: visible.flatMap(({ item, result }) => result && result !== "not_saved" ? [{ ...item, receipt: result }] : []),
      not_saved: visible.flatMap(({ item, result }) => result === "not_saved" ? [item] : []),
    });
    return true;
  }
  const projected = await ports.agentHost.reviews.readMany(candidates.map(review => review.review_id));
  pluginPageRequest(request)?.assertCurrent();
  const currentProject = pluginPageRequest(request) ? ports.projectId : reviewProjectFor(ports.projectId, runSessionId, ports.computerHolder?.() ?? null);
  const matched = currentProject === projectId ? projected.filter(row => !status || row.receipt?.status === status) : [];
  const open = (row: typeof matched[number]) => !row.receipt || row.receipt.status === "pending" || row.receipt.status === "approved" && !row.receipt.effect_settled && !row.receipt.effect_error && !row.receipt.acknowledged;
  const settled = matched.filter(row => !open(row));
  const kept = limit === undefined ? null : new Set(settled.sort((a, b) => b.request.requested_at.localeCompare(a.request.requested_at)).slice(0, limit));
  const rows = (kept ? matched.filter(row => open(row) || kept.has(row)) : matched).map(row =>
    row.decisions.approve.available && ports.agentHost.reviews.hasExactPermission(row.request.review_id)
      ? { ...row, work_permission_available: true as const }
      : row);
  const rowWords = await reviewRowWords(rows, ports.pluginWords);
  const permissions = ports.host.permissions?.service;
  const tierOn = permissions !== undefined && storedCommandTier(permissions, projectId).tier === "workspace-auto";
  const html = renderAgentReviewSurface({ rows, primitives: {
    escape: escapeHtml, icon, formatDate: value => format.date(value, "datetime-with-seconds"), rowWords,
    ...(tierOn ? { commandTierOn: true } : {}),
  } });
  sendLocalWebJson(response, 200, { reviews: rows, html, total: matched.length, omitted: matched.length - rows.length });
  return true;
}

async function handleReviewWorkspaceTierHttp(request: IncomingMessage, response: ServerResponse, ports: AgentReviewHttpPorts): Promise<true> {
  const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request) || request.headers["x-molis-plugin-page"] !== undefined) throw new ActionError("actions.forbidden", "Review management access denied", { text_key: "common.error.forbidden" });
    const body = await readLocalWebBody(request);
    await ports.agentHost.reviews.refresh(ports.projectId);
    const review = typeof body.review_id === "string" ? ports.agentHost.reviews.get(body.review_id) : undefined;
    if (review?.project_id !== ports.projectId) throw missingReview();
    const permissions = ports.host.permissions?.service;
    if (!permissions) throw new ActionError("actions.service_unavailable", "Permission service not configured", { text_key: "common.error.unavailable" });
    const page = pluginPageRequest(request);
    const entry = { partitionId: ports.projectId, exists: true, permissions, sandbox: () => commandSandbox(ports.agentHost, async () => {}), ...(page ? { page } : {}) };
    sendLocalWebJson(response, 200, await commandTierCall({ host: ports.host, request, entry, signal: responseAbortSignal(response), assertCurrent: control.assertCurrent },
      { tier: "cautious" }));
  } catch (error) { refuse(response, error); }
  return true;
}

async function handleReviewDecideHttp(request: IncomingMessage, response: ServerResponse, ports: AgentReviewHttpPorts): Promise<true> {
  const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
  const body = await readLocalWebBody(request);
  if (!("items" in body) && (!body.review_id || body.decision !== "approve" && body.decision !== "reject")) {
    refuse(response, new ActionError("actions.input_invalid", "Missing review decision", { text_key: "workbench.agent-review.decision-required" }));
    return true;
  }
  if (body.note !== undefined && typeof body.note !== "string") {
    refuse(response, new ActionError("actions.input_invalid", "Invalid review feedback", { text_key: "workbench.agent-review.feedback-invalid" })); return true;
  }
  if (body.remember !== undefined && !AGENT_REVIEW_REMEMBER.some(kind => kind === body.remember)) {
    refuse(response, new ActionError("actions.input_invalid", "Invalid review permission lifetime", { text_key: "workbench.agent-review.bad-remember" })); return true;
  }
  if (body.lifespan !== undefined && body.lifespan !== "permanent" && body.lifespan !== "once") {
    refuse(response, new ActionError("actions.input_invalid", "Invalid review permission lifetime", { text_key: "workbench.agent-review.bad-remember" })); return true;
  }
  try {
    control.assertCurrent();
    type Input = typeof agentReviewActions.decide.definition extends ActionDefinition<infer Value, unknown> ? Value : never;
    sendLocalWebJson(response, 200, await door.invoke({ ...asPerson(request, ports, responseAbortSignal(response)), assertCurrent: control.assertCurrent },
      agentReviewActions.decide.definition, body as Input));
  } catch (error) { refuse(response, error); }
  return true;
}

/**
 * What a plugin's own call waits for lives no longer than that call. With none waiting that is said without waking the Agents: the shell asks it of
 * every plugin's page it opens, for the ones that keep no place for such a card.
 */
export function noneHandedOver(request: IncomingMessage, response: ServerResponse, url: URL, { agentHost, projectId }: Pick<AgentReviewHttpPorts, "agentHost" | "projectId">): boolean {
  if (request.method !== "GET" || url.pathname !== "/api/agent/reviews" || !url.searchParams.has("handing")) return false;
  const asker = pluginPageRequest(request)?.plugin_id;
  if (agentHost.reviews.list(projectId).some(review => handedBy(review, asker))) return false;
  sendLocalWebJson(response, 200, { reviews: [], html: "", total: 0, omitted: 0 });
  return true;
}

/**
 * Confirm cards on the project list, where no project is open.
 * Personal work stores them under the home owner. A round that holds the computer
 * still resolves to that round's project when the request names its session.
 */
export async function handleUnscopedAgentReviews(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: Pick<AgentReviewHttpPorts, "host" | "agentHost" | "actorId" | "computerHolder" | "assertAccountCurrent" | "now"> & { ready?: () => Promise<void> },
): Promise<boolean> {
  if (!["", "/decide", "/recovery", "/workspace-tier"].some(path => url.pathname === "/api/agent/reviews" + path)) return false;
  if (noneHandedOver(request, response, url, { agentHost: ports.agentHost, projectId: PERSONAL_SPACE_PROJECT_ID })) return true;
  await ports.ready?.();
  return handleAgentReviewHttp(request, response, url, {
    host: ports.host,
    projectId: PERSONAL_SPACE_PROJECT_ID,
    agentHost: ports.agentHost,
    actorId: ports.actorId,
    computerHolder: ports.computerHolder,
    assertAccountCurrent: ports.assertAccountCurrent,
    now: ports.now,
    pluginWords: runningHomePluginText(ports.host),
  });
}

// ── Authorization management settings HTTP routes (S-authorization-settings) ─────────────────────────────────────────

const historyPageSize = 100;

function projectDecisionSource(project: string, record: ProjectTrustedDecision): ReturnType<typeof reviewSourceSummary> {
  const chosen = record.presentation?.choices.find(row => row.id === record.decision);
  const decision = chosen ? say.text(chosen.label) : null;
  return { id: record.decision_id, project_id: project, title: record.presentation?.summary ?? uiText.text("workbench.authorization.project-review"),
    phase: decision ?? uiText.text("workbench.authorization.project-review-recorded"), decision,
    source: uiText.text("workbench.agent-review.source-person"), person: record.actor_id, at: record.decided_at,
    detail: record.note };
}

export async function handleAuthorizationManagementHttp(context: WebRequestContext): Promise<boolean> {
  const { request, response, url, serverOptions, localHost: host } = context;
  const history = url.pathname === "/api/settings/authorizations/reviews";
  const rules = url.pathname === "/api/settings/authorizations/project-rules";
  const tier = url.pathname === "/api/settings/authorizations/command-tier";
  if (!rules && !history && !tier && url.pathname !== "/api/settings/authorizations") return false;
  const home = serverOptions.homeDirectory, assistant = host.assistantStore;
  const control = authorizationSettingsControl(request, response, host, serverOptions.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request)) {
      throw new ActionError("actions.forbidden", "Management entry required for permissions", { text_key: "workbench.authorization.error.personal" });
    }
    if (!home) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
    const list = await context.composition.withCatalog({ homeDirectory: home }, catalog => catalog.listPartitions());
    const projects = new Map(list.map(project => [project.project_id, molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path })]));
    const projectId = url.searchParams.get("project") || null;
    if (tier) {
      if (request.method !== "GET" && request.method !== "POST") { sendMethodNotAllowed(response, ["GET", "POST"]); return true; }
      if (!projectId) throw new ActionError("actions.project_required", "Missing permission space", { text_key: "workbench.authorization.error.space-required" });
      const permissions = host.permissions?.service;
      if (!permissions) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
      // A space that is gone reads as gone rather than failing the page; only a space the catalog has can be changed.
      const entry = { partitionId: projectId, exists: projects.has(projectId), permissions, sandbox: () => commandSandbox(context.agentHost, context.agentReady),
        consent: () => commandSandboxConsent(context.agentHost, permissions) };
      const body = request.method === "POST" ? await readLocalWebBody(request) : undefined;
      const change = body === undefined ? undefined : typeof body.unsandboxed === "boolean" ? { unsandboxed: body.unsandboxed } : { tier: body.tier as CommandTier };
      const answer = await commandTierCall({ host, request, entry, assertCurrent: control.assertCurrent }, change);
      control.assertCurrent();
      sendLocalWebJson(response, 200, answer);
      return true;
    }
    if (projectId && !projects.has(projectId)) throw new ActionError("actions.missing", "Grant project not found", { text_key: "workbench.mcp-access.project-gone" });
    if (rules) {
      if (request.method !== "GET" && request.method !== "POST") { sendMethodNotAllowed(response, ["GET", "POST"]); return true; }
      const project = projectId ? projects.get(projectId) : undefined;
      if (!project) throw new ActionError("actions.project_required", "Project selection required", { text_key: "workbench.authorization.error.project-required" });
      const id = url.searchParams.get("before_id"), order = url.searchParams.get("before_order");
      const cursor = id === null && order === null ? undefined : { id, order: Number(order) };
      if (cursor && (!cursor.id?.trim() || !order || !/^[1-9]\d*$/u.test(order) || !Number.isSafeInteger(cursor.order))) {
        throw new ActionError("actions.input_invalid", "Invalid approval rule cursor", { text_key: "common.error.invalid" });
      }
      const answer = await projectRulesFromSettings({ host, project, request, assertCurrent: control.assertCurrent },
        request.method === "POST" ? await readLocalWebBody(request) : undefined, cursor?.id ? { id: cursor.id, order: cursor.order } : undefined);
      const names = await authorizationOwnerTitles(host, project);
      const rulesWithTitles = answer.rules.map(rule => {
        const owner = rule.scope.owner, id = owner ? ("plugin_id" in owner ? owner.plugin_id : owner.provider_id) : undefined;
        const owner_title = id ? (names.get(id) ?? id) : undefined;
        return owner_title ? { ...rule, owner_title } : rule;
      });
      control.assertCurrent();
      sendLocalWebJson(response, 200, { ...answer, rules: rulesWithTitles });
      return true;
    }
    if (history) {
      if (request.method !== "GET") { sendMethodNotAllowed(response, ["GET"]); return true; }
      await context.agentReady();
      control.assertCurrent();
      const historyLimit = Number(url.searchParams.get("take") ?? historyPageSize);
      if (!Number.isSafeInteger(historyLimit) || historyLimit <= 0) throw new ActionError("actions.input_invalid", "Invalid approval record limit", { text_key: "common.error.invalid" });
      const queue = context.agentHost.reviews;
      const targetProjects = projectId ? [projects.get(projectId)!] : url.searchParams.has("project") ? [] : [...projects.values()];
      const scopes = targetProjects.map(project => project.project_id);
      // A failed owner may still have stale rows in the queue. Keep independent project decisions available.
      let missingRecords = false;
      const refreshed = await Promise.allSettled(scopes.map(scope => queue.refresh(scope, () => { missingRecords = true; })));
      control.assertCurrent();
      const incomplete = missingRecords || refreshed.some(result => result.status === "rejected");
      const seenReviews = new Set<string>();
      const candidates = scopes.flatMap((scope, i) => refreshed[i]?.status === "fulfilled" ? queue.list(scope) : [])
        .filter(review => !seenReviews.has(review.review_id) && Boolean(seenReviews.add(review.review_id)));
      let platformTotal = 0;
      const platformRows: ReturnType<typeof reviewSourceSummary>[] = [];
      for (const project of targetProjects) {
        const part = await host.withProject(project, runtime => {
          const decisions = projectReviewDecisions(runtime.store.db, project.project_id);
          const total = decisions.count();
          return { rows: decisions.recent(Math.min(total, historyLimit)).map(record => projectDecisionSource(project.project_id, record)), total };
        });
        control.assertCurrent();
        platformTotal += part.total;
        platformRows.push(...part.rows);
      }
      const rows = [...candidates.map(review => drawReviewDocument(review.document, () => reviewSourceSummary({
        request: review, receipt: queue.receipt(review.review_id) ?? undefined,
      }))), ...platformRows]
        .sort((a, b) => b.at.localeCompare(a.at)).slice(0, historyLimit);
      control.assertCurrent();
      sendLocalWebJson(response, 200, { rows, ...(incomplete ? { incomplete } : {}), omitted: Math.max(candidates.length + platformTotal - rows.length, 0) });
      return true;
    }
    if (!assistant) throw new ActionError("actions.service_unavailable", "Permission service unavailable", { text_key: "workbench.authorization.failed" });
    const ports: AuthorizationManagementPorts = { host, home, assistant, projects, contextProject: projectId,
      clientNames: context.runtimeIntegrations.clientDescriptors(), agents: async () => { await context.agentReady(); return context.agentHost; } };
    const run = async <Input, Output>(definition: ActionDefinition<Input, Output>, input: unknown) => {
      const answer = await invokeAuthorizationManagement({ host, request, entry: ports, assertCurrent: control.assertCurrent }, definition, input as Input);
      control.assertCurrent();
      sendLocalWebJson(response, 200, answer);
    };
    if (request.method === "POST") await run(agentAuthorizationActions.change, await readLocalWebBody(request));
    else if (request.method === "GET" && url.searchParams.has("id")) await run(agentAuthorizationActions.read, {
      owner: url.searchParams.get("owner"), id: url.searchParams.get("id"),
    });
    else if (request.method === "GET") {
      const owners = url.searchParams.getAll("owner"), client = url.searchParams.get("client");
      await run(agentAuthorizationActions.list, { ...(owners.length ? { owners } : {}), ...(client ? { client_id: client } : {}),
        ...(url.searchParams.has("project") ? { project_id: projectId } : {}) });
    } else { sendMethodNotAllowed(response, ["GET", "POST"]); }
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  } finally { control.dispose(); }
  return true;
}
