import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, pinProvider, requireSynchronous, type ActionCallContext, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { agentDelegationActions, type AgentActionReviewControl, type AgentDelegationActionChoice, type AgentDelegationGrantInput, type AgentDelegationProposal } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, type AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { MEMORY_PROVIDER_ID, MEMORY_WRITE_PERMISSION, memoryActions as memoryContract } from "@molis-ai/molis-work-contracts/services/memory";
import type { SurfaceRequest } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { pluginTabTitles } from "@molis-ai/molis-work-app-workbench";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { authorizationSettingsControl, webEffectControl } from "../authorization-settings-control.js";
import { entryUserAction } from "../entry-user-action.js";
import { hostLog, readText, captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import { LOCAL_OWNER_PERMISSIONS } from "../local-web-actions.js";
import { bindLocalWebActions, localWebActionContext } from "../local-web-actions.js";
import { receiveFile } from "../received-file.js";
import { dispatchNativePluginJsonHttp, writeNativePluginJsonResponse, type NativePluginJsonResult } from "../native-plugin-http.js";
import { effectivePageDirectory } from "../plugin-directory.js";
import { pluginPageRequest } from "../plugin-page-authority.js";
import type { HostHomeParts, HostPersonEntry } from "../project-host-ports.js";
import { needsPositionWindow } from "../surface-position-offers.js";
import { positionCorrection, positionRecovery } from "../surface-position-offers.js";
import { confirmPositionOffer, positionOfferScope, surfaceClick, withSurfaceResponse } from "../surface-home-http.js";
import { positionOfferIntent, takePositionOffer, withPositionOfferWindow, type CaptureOfferSource } from "../surface-position-offers.js";
import { TEAM_PAGE_DRAFT_BODY_BYTES, teamPageDraft } from "../team-page-drafts.js";
import { responseAbortSignal } from "../web-entry-actions.js";
import { markSyncUnchanged, readLocalWebBody, sendLocalWebJson } from "../web-http.js";
import type { LocalWebCatalogRunner } from "../web-project-settings.js";
import { assistantActionPolicies, changeAssistantActionPolicy } from "./assistant-action-policy.js";
import { ASSISTANT_AGENT, ASSISTANT_ROLE_ID } from "./assistant-agent.js";
import { assistantErrors } from "./assistant-errors.js";
import type { AssistantHttpPorts, assistantNotices, assistantServiceFor } from "./assistant-http.js";
import { checkDelivery } from "./assistant-inputs.js";
import { assistantThreadActions } from "./assistant-line-actions.js";
import { identity } from "./assistant-relations.js";
import { assistantContributions } from "./assistant-round-actions.js";
import { ownerOf, workPartition, workReference } from "./assistant-service-shared.js";
import { assistantSettingActions, assistantSettingOwner } from "./assistant-setting-records.js";
import { AssistantQuestionDrafts, type AssistantStore } from "./assistant-store.js";
import { followAssistantWork, readableWorkPartitions, withAssistantPageRead, withAssistantWork } from "./assistant-stream.js";
import { drawAssistantReply, drawAssistantRounds } from "./assistant-view-html.js";
import { assistantConnectionCard } from "./assistant-work-connections.js";

export const WEB_ACTOR = LOCAL_PERSON_ACTOR_ID;
export const memoryActions = pinProvider(memoryContract, MEMORY_PROVIDER_ID);
const key = (object: ActionSubject) => JSON.stringify([object.kind, object.id]);
const changed = () => new ActionError("actions.provider_changed", "Conversation reference changed", { text_key: "workbench.assistant.error.conversation-changed" });
export const questionDrafts = (store: AssistantStore) => new AssistantQuestionDrafts({ store, actorId: WEB_ACTOR });

type ScopedPorts = AssistantHttpPorts & { projectRef?: LocalHostProjectReference };
type WorkControl = { signal: AbortSignal; assertCurrent(): void };
/** `received`: the file this request brought, where the Host put it. */
type PanelControl = WorkControl & { received?: string };
type InWorkRunner = (id: string, project: string | undefined, handle: (control: WorkControl) => Promise<NativePluginJsonResult | null>) => Promise<NativePluginJsonResult | null>;

export interface AssistantHttpRouteDeps {
  serviceFor: typeof assistantServiceFor;
  notices: typeof assistantNotices;
  panelWrite(parts: readonly string[], body: Readonly<Record<string, unknown>>, ports: ScopedPorts, request: IncomingMessage, control: PanelControl): Promise<{ result: unknown } | undefined>;
  settleMemoryCandidate(ports: AssistantHttpPorts, candidateId: string, decision: "accept" | "discard", body: Record<string, unknown>, signal: AbortSignal, assertCurrent?: () => void): Promise<unknown>;
}

interface RouteContext {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  method: "GET" | "POST";
  pathname: string;
  body: Record<string, unknown>;
  parts: string[];
  received?: string;
  ports: ScopedPorts;
  deps: AssistantHttpRouteDeps;
  policyControl: ReturnType<typeof authorizationSettingsControl>;
  requestControl: ReturnType<typeof webEffectControl>;
  accountCurrent?: () => void;
  entry: ReturnType<typeof assistantServiceFor>;
  inWork: InWorkRunner;
}

export async function handleAssistantActions(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: ScopedPorts,
  deps: AssistantHttpRouteDeps,
  accountCurrent?: () => void,
): Promise<boolean> {
  const policyControl = authorizationSettingsControl(request, response, ports.localHost, accountCurrent);
  const requestControl = webEffectControl(request, response, ports.localHost, accountCurrent);
  const composerDraft = url.pathname === "/api/assistant/composer-draft";
  // Uploads carry base64. Sending can carry a complete unsaved Pages draft, including UTF-8 and JSON escaping.
  const carriesMaterial = url.pathname.endsWith("/api/assistant/attachments") || url.pathname.endsWith("/api/assistant/send");
  const filename = url.pathname === "/api/assistant/attachments" ? request.headers["x-molis-work-filename"] : undefined;
  let directory: string | undefined, received: string | undefined;
  try { return await dispatchNativePluginJsonHttp(request, response, url, {
    prefix: "/api/assistant",
    maxBodyBytes: composerDraft ? TEAM_PAGE_DRAFT_BODY_BYTES : carriesMaterial ? 11_500_000 : 400_000,
    // A single chosen file goes to disk as it arrives, under its own byte contract. The same panel action still owns validation and admission.
    ...(typeof filename === "string" ? {
      async readBody(upload: IncomingMessage) {
        let name: string;
        try { name = decodeURIComponent(filename); } catch { throw assistantErrors.invalid("Cannot decode attachment filename", { key: "common.error.invalid" }); }
        const max_bytes = CONVERSATION_ATTACHMENT_LIMITS.document_bytes;
        const too_large = () => new ActionError("actions.input_too_large", "Attachment exceeds size limits", { text_key: "workbench.assistant.error.file-large", text_args: { title: name } });
        // What is refused by its stated size is let run out unread, so the page still gets the answer.
        if (Number(upload.headers["content-length"]) > max_bytes) { upload.resume(); throw too_large(); }
        directory = await mkdtemp(join(tmpdir(), "molis-attachment-"));
        received = join(directory, "file");
        await receiveFile(upload, received, { signal: responseAbortSignal(response), max_bytes, too_large });
        return { name };
      },
    } : {}),
    async handle({ method, pathname, body }) {
      if (composerDraft) {
        const project = ports.projectRef;
        if (method !== "POST" || !project || project.project_id === PERSONAL_SPACE_PROJECT_ID) return null;
        if (!body || Array.isArray(body) || Object.keys(body).some(k => !["key", "value", "expected", "typedBase"].includes(k)))
          throw assistantErrors.invalid("Invalid draft payload", { key: "common.error.invalid" });
        markSyncUnchanged(response);
        policyControl.assertCurrent();
        return { status: 200, body: teamPageDraft(ports.homeDirectory, { actor_id: WEB_ACTOR, plugin_id: "assistant", install_id: ASSISTANT_INSTALL_ID, project_id: project.project_id }, body) };
      }
      const entry = deps.serviceFor(ports);
      const parts = pathname.slice("/api/assistant/".length).split("/").map(decodeURIComponent);
      const inWork: InWorkRunner = (id, project, handle) => withAssistantWork(response, ports, entry.store, id, project, policyControl.assertCurrent, entry.service.continuations.signal,
        method === "GET" ? "read" : parts[0] === "works" && (parts[2] === "cards" && parts[4] === "run" || parts[2] === "undo") ? "decision" : "write", handle);
      const ctx: RouteContext = { request, response, url, method, pathname, body, parts, ...(received ? { received } : {}), ports, deps, policyControl, requestControl, accountCurrent, entry, inWork };
      const top = await handleTopLevelRoute(ctx);
      if (top !== undefined) return top;
      return handleWorkRoute(ctx);
    },
    // Questions, cards and next steps are drawn by their Host owner; common refusals keep the shared error envelope.
    write: composerDraft ? writeNativePluginJsonResponse : (res, result) => writeDrawn(ports, deps.serviceFor, res, result),
  }); } finally { if (directory) await rm(directory, { recursive: true, force: true }); }
}

async function handleTopLevelRoute(ctx: RouteContext): Promise<NativePluginJsonResult | null | undefined> {
  const { request, response, url, method, pathname, body, parts, ports, policyControl, requestControl, accountCurrent, entry } = ctx;
  const { service, store } = entry;
  const pagePartition = () => service.partitionOf(ports.projectRef);
  if (parts.length === 3 && parts[0] === "works" && parts[2] === "permission") {
    return workPermissionHttp(parts[1]!, method, method === "GET" ? url.searchParams : body, { ...ports, projectRef: await pagePartition() }, store, policyControl);
  }
  if (parts.length === 1 && parts[0] === "preferences") {
    policyControl.assertCurrent();
    const client = bindLocalWebActions(ports.localHost, ports.projectRef, [], { assertCurrent: policyControl.assertCurrent, signal: responseAbortSignal(response) });
    if (method === "GET") return { status: 200, body: await client.invoke({ ...assistantSettingActions.read, provider_id: assistantSettingOwner.provider_id }, { keys: assistantSettingOwner.settings_entries.entries.map(item => item.key) }) };
    if (method === "POST") return { status: 200, body: await client.invoke<unknown, SettingsValues>({ ...assistantSettingActions.write, provider_id: assistantSettingOwner.provider_id }, body) };
  }
  // The places the person may grant the assistant's cross-project overview reads in (设置 › 个人助理, overview-readers): every partition now.
  if (method === "GET" && pathname === "/api/assistant/folders") {
    if (pluginPageRequest(request)) throw assistantErrors.scope("Only the workbench can choose a folder", { key: "common.error.forbidden" });
    const project = await pagePartition();
    policyControl.assertCurrent();
    return { status: 200, body: ports.localHost.assistantFolders(project.project_id) };
  }
  if (method === "GET" && parts.length === 1 && parts[0] === "overview-places") {
    policyControl.assertCurrent();
    return { status: 200, body: { places: (await ports.localHost.partitions()).map(place => ({ project_id: place.project_id, display_name: place.display_name })) } };
  }
  const sessionCurrent = captureWebSessionAuthority();
  const retainedAssertCurrent = () => {
    sessionCurrent();
    requireSynchronous(accountCurrent?.(), "Final authority check must be synchronous");
    if (ports.localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Local host is closing", { text_key: "common.error.unavailable" });
  };
  const thread = await handleThreadHttp(parts, method, url, body, ports, { signal: responseAbortSignal(response), assertCurrent: requestControl.assertCurrent, retainedAssertCurrent });
  if (thread) return thread;
  // The search text stays out of URLs. Page exactly the same partition-filtered lists as the directory.
  if (method === "POST" && pathname === "/api/assistant/works/search") {
    if (pluginPageRequest(request)) throw assistantErrors.scope("Only the workbench can search conversations", { key: "common.error.forbidden" });
    if (typeof body.query !== "string" || !body.query.trim() || typeof body.archived !== "boolean"
      || (body.cursor != null && typeof body.cursor !== "string")) throw assistantErrors.invalid("Invalid search", { key: "common.error.invalid" });
    markSyncUnchanged(response);
    policyControl.assertCurrent();
    const query = body.query.trim().toLocaleLowerCase();
    const page = store.workPage(WEB_ACTOR, { archived: body.archived, cursor: body.cursor ?? null, page_size: 12 });
    const allowed = readableWorkPartitions(ports, page.items);
    const matches = [];
    for (const work of page.items) {
      if (!allowed.has(work.scope.project_id)) continue;
      const match = await withAssistantWork(response, ports, store, work.work_id, work.scope.project_id,
        policyControl.assertCurrent, service.continuations.signal, "read",
        control => service.reads.matchesConversation(work, query, service.dispatcher, control.assertCurrent));
      if (match) matches.push(work);
    }
    policyControl.assertCurrent();
    const visible = readableWorkPartitions(ports, matches);
    return { status: 200, body: { items: matches.filter(work => visible.has(work.scope.project_id)).map(work => work.work_id), next_cursor: page.next_cursor } };
  }
  if (method === "GET" && parts.length === 1 && parts[0] === "works") {
    const size = url.searchParams.get("page_size");
    policyControl.assertCurrent();
    const page = await service.workPage({ archived: url.searchParams.get("archived") === "true", cursor: url.searchParams.get("cursor"), ...(size !== null ? { page_size: Number(size) } : {}) },
      rows => readableWorkPartitions(ports, rows));
    policyControl.assertCurrent();
    return { status: 200, body: page };
  }
  // The works that relate to one object here: for that object's own page ("belongs to …", continue it).
  if (method === "GET" && parts.length === 1 && parts[0] === "related") {
    const kind = url.searchParams.get("kind") ?? "", id = url.searchParams.get("id") ?? "";
    if (!kind || !id) throw assistantErrors.invalid("Missing object kind or ID", { key: "common.error.invalid" });
    const project = await pagePartition();
    return withAssistantPageRead(response, ports, project, policyControl.assertCurrent, service.continuations.signal,
      async control => ({ status: 200, body: { works: await service.reads.related(project.project_id, { kind, id }, control.assertCurrent) } }));
  }
  return handleCollectionRoute(ctx);
}

async function handleCollectionRoute(ctx: RouteContext): Promise<NativePluginJsonResult | null | undefined> {
  const { request, response, url, method, body, parts, received, ports, deps, policyControl, requestControl, entry, inWork } = ctx;
  const { service, store } = entry;
  const pagePartition = () => service.partitionOf(ports.projectRef);
  const partition = ports.projectRef?.project_id ?? PERSONAL_SPACE_PROJECT_ID;
  // Characters the person may choose here: for a work (its own project), or for a new work on this page.
  if (method === "GET" && parts.length === 1 && parts[0] === "characters") {
    const work = url.searchParams.get("work") ?? undefined;
    const role_tools = ASSISTANT_AGENT.roles.find(role => role.role_id === ASSISTANT_ROLE_ID)?.host_tools ?? [];
    const read = async () => ({ status: 200, body: { catalog: await service.characters(work, ports.projectRef), role_tools } });
    return work ? inWork(work, ports.projectRef?.project_id, read) : read();
  }
  // The plugins that can carry a work here: the person picks one for a new work, or hands an open one over.
  if (method === "GET" && parts.length === 1 && parts[0] === "executors") {
    return { status: 200, body: { executors: await service.dispatcher.executors(await pagePartition()) } };
  }
  // The panel's own writes (send, a card a page prepared, an attachment, notices, a follow-up) are actions behind its door (B9).
  if (method === "POST" && parts[0] !== "works") {
    const write = async (control: WorkControl) => {
      const written = await deps.panelWrite(parts, body, ports, request, { ...control, ...(received ? { received } : {}) });
      return written ? { status: 200, body: written.result } : null;
    };
    if (parts.length === 1 && parts[0] === "send") {
      checkDelivery(body as unknown as AssistantSendInput);
      // Repetition without a work id still returns the first work's receipt.
      const id = typeof body.work_id === "string" && body.work_id
        || (typeof body.request_id === "string" && store.requests.workOf(WEB_ACTOR, body.request_id));
      if (id) return inWork(id, partition, write);
    }
    const written = await write({ signal: responseAbortSignal(response), assertCurrent: requestControl.assertCurrent });
    if (written) return written;
  }
  if (method === "GET" && parts.length === 2 && parts[0] === "requests") {
    policyControl.assertCurrent();
    const requestKey = parts[1]!, id = store.requests.workOf(WEB_ACTOR, requestKey);
    const receipt = async () => ({ status: 200, body: store.requests.read(WEB_ACTOR, requestKey) });
    return id ? inWork(id, ports.projectRef?.project_id, receipt) : receipt();
  }
  // What the Assistant may use here, and what the person switched off for it.
  if (method === "GET" && parts.length === 1 && parts[0] === "capabilities") {
    return { status: 200, body: { capabilities: await assistantActionPolicies(ports.localHost, store, await pagePartition()) } };
  }
  // The runtime's assembly and the latest rounds with their exact identities (developer diagnostics).
  if (method === "GET" && parts.length === 1 && parts[0] === "diagnostics") return { status: 200, body: await service.reads.diagnostics() };
  // What each plugin here contributes for the Assistant, and exactly what is missing (developer diagnostics).
  if (method === "GET" && parts.length === 1 && parts[0] === "contributions") {
    const reference = ports.projectRef;
    const caller = { actor_id: WEB_ACTOR, project_id: reference?.project_id ?? null, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: [] };
    const catalog = (await ports.localHost.inspectActions(caller, reference)).filter(view => !view.provider.project_id || view.provider.project_id === caller.project_id);
    return { status: 200, body: { contributions: assistantContributions(catalog) } };
  }
  if (method === "POST" && parts.length === 1 && parts[0] === "capabilities") {
    policyControl.assertCurrent();
    const { capability_id, provider_id, expected, enabled, confirm_always } = body;
    if (typeof capability_id !== "string" || !capability_id
      || typeof provider_id !== "string" || !provider_id || typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)
      || (enabled !== undefined && typeof enabled !== "boolean") || (confirm_always !== undefined && typeof confirm_always !== "boolean")
      || (enabled === undefined && confirm_always === undefined)) throw assistantErrors.invalid("Missing action identity or policy revision", { key: "common.error.invalid" });
    const current = await changeAssistantActionPolicy(ports.localHost, store, await pagePartition(), { capability_id, provider_id }, { expected, enabled, confirm_always }, policyControl);
    return { status: 200, body: { ok: true, ...current } };
  }
  if (method === "GET" && parts.length === 1 && parts[0] === "notices") return { status: 200, body: { notices: await deps.notices(ports, url.searchParams.get("surface") || null) } };
  // Methods Plugins offer that this scope can use (for “/”).
  if (method === "GET" && parts.length === 1 && parts[0] === "methods") return { status: 200, body: { methods: await service.reads.methods(await pagePartition()) } };
  // Which object kind each surface's tab items are, and each kind's icon, from the plugins' search source declarations.
  if (method === "GET" && parts.length === 1 && parts[0] === "surface-kinds") {
    const project = await pagePartition();
    return withAssistantPageRead(response, ports, project, policyControl.assertCurrent, service.continuations.signal,
      async control => ({ status: 200, body: await service.reads.surfaceKinds(project, control.signal) }));
  }
  // What the Assistant's own rounds used today, and the person's daily cap.
  if (method === "GET" && parts.length === 1 && parts[0] === "usage") return { status: 200, body: { today: await service.usage.today() } };
  // What the person asked the Assistant to keep: personal, and this project's when on a project's page.
  if (method === "GET" && parts.length === 1 && parts[0] === "memories") {
    return { status: 200, body: { memories: await service.memory.memories(ports.projectRef?.project_id ?? null), prefs: service.memory.memoryPrefs() } };
  }
  if (method === "POST" && parts.length === 1 && parts[0] === "memories") {
    requestControl.assertCurrent();
    const action = body.action === "update" || body.action === "disable" || body.action === "enable" || body.action === "remove" ? body.action : null;
    if (!action) throw assistantErrors.invalid("Unknown assistant operation", { key: "common.error.invalid" });
    const person = bindLocalWebActions(ports.localHost, ports.projectRef, [MEMORY_WRITE_PERMISSION], { signal: responseAbortSignal(response), assertCurrent: requestControl.assertCurrent });
    const version = body.expected_version === undefined ? {} : { expected_version: body.expected_version as number };
    if (action === "remove") await person.invoke(memoryActions.remove, { memory_id: body.memory_id as string, ...version });
    else await person.invoke(memoryActions.change, { memory_id: body.memory_id as string, action, ...version,
      ...(body.text === undefined ? {} : { text: body.text as string }) });
    return { status: 200, body: { memories: await service.memory.memories(ports.projectRef?.project_id ?? null) } };
  }
  if (method === "POST" && parts.length === 1 && parts[0] === "memory-prefs") {
    requestControl.assertCurrent();
    return { status: 200, body: { prefs: service.memory.saveMemoryPrefs(body as never) } };
  }
  // What works suggest keeping: the person accepts (optionally reworded) or declines each.
  if (method === "GET" && parts.length === 1 && parts[0] === "memory-candidates") return { status: 200, body: { candidates: await service.memory.memoryCandidates().catch(error => {
    if (error instanceof ActionError && actionErrorKind(error) !== "internal") throw error;
    throw new ActionError("actions.execution_failed", "Failed to read memory candidates", { text_key: "workbench.assistant-island.memory-candidates-unavailable", cause: error });
  }) } };
  // Keeping or declining a suggestion is Memory's own action, with the version the panel saw (B9).
  if (method === "POST" && parts.length === 3 && parts[0] === "memory-candidates" && (parts[2] === "accept" || parts[2] === "discard")) {
    requestControl.assertCurrent();
    return { status: 200, body: await deps.settleMemoryCandidate(ports, parts[1]!, parts[2], body, responseAbortSignal(response), requestControl.assertCurrent) };
  }
  if (method === "GET" && parts.length === 1 && parts[0] === "rules") return { status: 200, body: { rules: service.followUps.rules(), pages: pageChoices(await ports.pages(), ports.homeDirectory) } };
  return undefined;
}

async function handleWorkReadRoute(ctx: RouteContext, workId: string, partition: string, control: WorkControl): Promise<NativePluginJsonResult> {
  const { request, url, parts, entry: { service, store, surroundings } } = ctx;
  const { signal } = control;
  if (parts.length === 2) return { status: 200, body: await service.read(workId) };
  if (parts.length === 3 && parts[2] === "handoff") {
    if (pluginPageRequest(request)) throw assistantErrors.scope("Only the workbench can preview a handoff", { key: "common.error.forbidden" });
    return { status: 200, body: await service.handoff.preview(workId, partition) };
  }
  if (parts.length === 3 && parts[2] === "objects") {
    const size = url.searchParams.get("page_size");
    return { status: 200, body: await service.objects(workId, { cursor: url.searchParams.get("cursor"), ...(size === null ? {} : { page_size: Number(size) }) }) };
  }
  // The earlier rounds of a work, a page at a time before the round named (`AssistantWorkView.earlier_rounds`).
  if (parts.length === 3 && parts[2] === "rounds") {
    const page = await service.rounds(workId, url.searchParams.get("before") ?? "");
    control.assertCurrent();
    const work = store.get(WEB_ACTOR, workId);
    drawAssistantRounds(page.rounds, [], readText, questionDrafts(store).read(workId), work.executor.kind === "assistant");
    return { status: 200, body: page };
  }
  if (parts.length === 3 && parts[2] === "sdk-subtasks") return { status: 200, body: { children: await service.sdkSubtasks.list(workId) } };
  if (parts.length >= 5 && parts[2] === "sdk-subtasks") {
    const parentRun = parts[3]!, child = parts[4]!;
    if (parts.length === 5) return { status: 200, body: await service.sdkSubtasks.read(workId, parentRun, child) };
    if (parts.length === 7 && parts[5] === "requests") return { status: 200, body: await service.sdkSubtasks.check(workId, parentRun, child, parts[6]!) };
  }
  if (parts.length === 3 && parts[2] === "subtask") return { status: 200, body: await service.readSubtask(workId) };
  if (parts.length === 5 && parts[2] === "subtask" && parts[3] === "requests") {
    return { status: 200, body: await service.checkSubtaskRequest(workId, parts[4]!) };
  }
  if (parts.length === 3 && parts[2] === "recovery") return { status: 200, body: await service.recovery(workId) };
  if (parts.length === 3 && parts[2] === "surroundings") {
    const size = url.searchParams.get("page_size");
    return { status: 200, body: await surroundings(workId, { cursor: url.searchParams.get("cursor"), ...(size === null ? {} : { page_size: Number(size) }) }) };
  }
  if (parts[2] === "materials" && parts[3] && (parts.length === 4 || parts.length === 5)) {
    const id = parts[3], run = url.searchParams.get("run") ?? undefined;
    if (parts.length === 4) return { status: 200, body: { material: await service.materialAccess.material(workId, id, { runId: run, signal }) } };
    if (parts[4] === "image") return { status: 200, body: { image: await service.materialAccess.materialImage(workId, id, run, signal) } };
    if (parts[4] === "original") return { status: 200, ...await service.materialAccess.materialOriginal(workId, id, signal, run) };
  }
  throw assistantErrors.not_found("Unknown Assistant work route.", { key: "common.error.not-found" });
}

async function handleWorkRoute(ctx: RouteContext): Promise<NativePluginJsonResult | null> {
  const { request, response, method, body, parts, ports, deps, policyControl, entry: { service, store }, inWork } = ctx;
  if (parts[0] !== "works" || !parts[1]) return null;
  const workId = parts[1];
  const partition = ports.projectRef?.project_id ?? PERSONAL_SPACE_PROJECT_ID;
  if (method === "GET" && parts.length === 3 && parts[2] === "stream") {
    // A plugin follows its own runs and boards through its bound SDK port.
    policyControl.assertCurrent();
    await followAssistantWork(response, ports, workId, partition,
      { service, store }, policyControl.assertCurrent, view => drawWork(ports, deps.serviceFor, view));
    return { status: 200, body: null };
  }
  // Home opens the person's work and saves its draft across windows before
  // a project is selected. No explicit partition can be substituted.
  const global = method === "GET" && parts.length === 2 || method === "POST" && parts.length === 3 && parts[2] === "draft";
  const project = global ? ports.projectRef?.project_id : partition;
  return inWork(workId, project, async control => {
    if (method === "GET" && parts[2] !== "cards") return handleWorkReadRoute(ctx, workId, partition, control);
    // The connection card of a result that left a connection to finish (ASC-69): read, and cancelled, as whoever prepared it.
    if (parts.length === 5 && parts[2] === "cards" && parts[4] === "connection" && (method === "GET" || method === "POST" && body.step === "cancel")) {
      control.assertCurrent();
      return { status: 200, body: await assistantConnectionCard(ports.localHost, ports.homeDirectory, store.get(WEB_ACTOR, workId), service.offers.card(workId, parts[3]!), method === "GET" ? "read" : "cancel", readText, control) };
    }
    if (method !== "POST") throw assistantErrors.not_found("Unknown Assistant work route.", { key: "common.error.not-found" });
    const threadWork = await threadWorkRoute(workId, parts, body, ports, deps.serviceFor, control);
    if (threadWork) return threadWork;
    const written = await deps.panelWrite(parts, body, ports, request, control);
    if (!written) throw assistantErrors.not_found("Unknown Assistant work route.", { key: "common.error.not-found" });
    return { status: 200, body: written.result };
  });
}

/** The one caller the thread routes use; the action gateway still checks the current authority on every call. */
const threadCaller = (host: HostPersonEntry, reference: LocalHostProjectReference, control?: { signal?: AbortSignal; assertCurrent?: () => void }) =>
  localWebActionContext(host, reference, LOCAL_OWNER_PERMISSIONS, control?.signal, control?.assertCurrent ? { assertCurrent: control.assertCurrent } : {});

/** Thread requests keep the page's trusted project and pass through the common action gateway. */
async function handleThreadHttp(parts: string[], method: "GET" | "POST", url: URL, body: Record<string, unknown>,
  ports: ScopedPorts,
  control?: { signal?: AbortSignal; assertCurrent?: () => void; retainedAssertCurrent?: () => void }) {
  if (parts.length !== 2 || parts[0] !== "threads" || !ports.projectRef) return null;
  const action = parts[1] === "start" ? assistantThreadActions.start : parts[1] === "status" ? assistantThreadActions.status
    : parts[1] === "retry" ? assistantThreadActions.retry : parts[1] === "stop" ? assistantThreadActions.stop : null;
  if (!action || method === "GET" && parts[1] !== "status") return null;
  if (method === "POST") control?.assertCurrent?.();
  // `start` and `retry` retain caller authority past the HTTP response for background thread replies:
  // bind retained checks to session/account/host lifecycle rather than the finished HTTP response stream.
  const retainsBackground = parts[1] === "start" || parts[1] === "retry";
  const callerControl = retainsBackground
    ? (control?.retainedAssertCurrent ? { assertCurrent: control.retainedAssertCurrent } : undefined)
    : control;
  const input = method === "GET" ? { target: { provider_id: url.searchParams.get("provider_id"), subject_kind: url.searchParams.get("subject_kind"), subject_id: url.searchParams.get("subject_id"), thread_id: url.searchParams.get("thread_id") } } : body;
  const result = await ports.localHost.actionClient(ports.projectRef).invoke(await threadCaller(ports.localHost, ports.projectRef, callerControl), action, input);
  return { status: 200, body: parts[1] === "status" ? { status: result } : result };
}

/** Thread replies keep their original gateway authority even when stopped from the Assistant view. */
async function threadWorkRoute(workId: string, parts: string[], body: Record<string, unknown>, ports: AssistantHttpPorts,
  serviceFor: typeof assistantServiceFor, control?: { signal?: AbortSignal; assertCurrent?: () => void }): Promise<NativePluginJsonResult | null> {
  const { service, store } = serviceFor(ports);
  const bound = store.get(WEB_ACTOR, workId);
  if (!bound.reply_target || ["rename", "archive", "recovery"].includes(parts[2] ?? "")) return null;
  if (parts[2] !== "control" || body.kind !== "stop" || !bound.project_ref) throw assistantErrors.scope("Reply must continue in the original thread", { key: "workbench.assistant.error.original-comment" });
  control?.assertCurrent?.();
  await ports.localHost.actionClient(bound.project_ref).invoke(await threadCaller(ports.localHost, bound.project_ref, control), assistantThreadActions.stop, { work_id: workId });
  return { status: 200, body: await service.read(workId) };
}

/** What a file the person downloads is sent with: saved under its own name, never shown or run as a page. */
function downloadHeaders(name: string | undefined): Record<string, string> {
  const filename = encodeURIComponent(Buffer.from(name ?? "attachment", "utf8").toString("utf8"))
    .replace(/['()*]/gu, character => "%" + character.charCodeAt(0).toString(16).toUpperCase());
  return { "content-type": "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox", "content-disposition": `attachment; filename*=UTF-8''${filename}` };
}

/** A reply with its questions, cards and next steps drawn (the page only binds them). */
function writeDrawn(ports: AssistantHttpPorts, serviceFor: typeof assistantServiceFor, response: ServerResponse, result: NativePluginJsonResult): void {
  if (result.file !== undefined) {
    // Checked by its owner just before; a disconnect stops the reading.
    const file = createReadStream(result.file);
    file.once("open", () => { response.writeHead(result.status, { ...downloadHeaders(result.filename), "content-length": String(statSync(result.file!).size) }); file.pipe(response); });
    file.once("error", error => { hostLog.warn("assistant", "attachment_download_failed", error); response.destroy(); });
    response.once("close", () => file.destroy());
    return;
  }
  if (result.bytes) {
    response.writeHead(result.status, { ...downloadHeaders(result.filename), "content-length": String(result.bytes.length) });
    response.end(result.bytes);
    return;
  }
  if (response.headersSent || response.destroyed) return; // A followed work wrote its own SSE response.
  drawWork(ports, serviceFor, result.body);
  writeNativePluginJsonResponse(response, result);
}

function drawWork(ports: AssistantHttpPorts, serviceFor: typeof assistantServiceFor, body: unknown) {
  const { service, store } = serviceFor(ports);
  drawAssistantReply(body, { say: readText, card: card => service.offers.html(card, readText),
    drafts: workId => { try { return questionDrafts(store).read(workId); } catch (error) {
      if (!(error instanceof ActionError && error.code === "assistant.not_found")) hostLog.warn("assistant", "question_drafts_read_failed", error);
      return {};
    } } });
}

function conversationSource(store: AssistantStore, workId: string, projectId: string) {
  const workHere = () => {
    const work = store.get(LOCAL_PERSON_ACTOR_ID, workId);
    if (work.scope.project_id !== projectId)
      throw new ActionError("actions.scope_mismatch", "Object must be opened in its work partition", { text_key: "workbench.assistant.error.object-scope" });
    return work;
  };
  const read = (expanded: boolean, capture = false) => {
    const relations = store.relations.forWork(identity(workHere()));
    const result = new Set(relations.filter(row => row.relation === "result").map(row => key(row.object)));
    const unique = new Map<string, ActionSubject>(), witnesses = new Map<string, string[]>();
    const include = ({ kind, id }: ActionSubject, evidence: readonly unknown[]) => {
      const item = key({ kind, id });
      unique.set(item, { kind, id });
      if (!capture) return;
      const original = witnesses.get(item);
      if (original) original.push(JSON.stringify(evidence));
      else witnesses.set(item, [JSON.stringify(evidence)]);
    };
    for (const { object, relation, recorded_at } of relations)
      include(object, [relation, recorded_at, object.revision]);
    for (const round of store.rounds(workId))
      for (const material of round.materials) if (material.object)
        include(material.object, [round.run_id, material.material_id, material.object.version]);
    const subjects = [...unique.values()];
    const request = { slot: { kind: "conversation" }, subjects, delivery_subjects: subjects.filter(subject => result.has(key(subject))),
      ...(expanded ? { expanded: true } : {}) } satisfies SurfaceRequest;
    return { request, witnesses };
  };
  const guard = (subject: ActionSubject, expected: string[] | undefined) => {
    const id = key(subject);
    if (!expected?.length) throw changed();
    const stamp = JSON.stringify(expected);
    return { current() {
      const actual = read(false, true);
      if (!actual.request.subjects.some(subject => key(subject) === id) || JSON.stringify(actual.witnesses.get(id)) !== stamp) throw changed();
    } };
  };
  return { read, current: () => { workHere(); }, guard };
}

/** A work's original edges and object materials select the objects. No model or message text participates. */
export function handleAssistantSurfaceHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  host: HostHomeParts, reference: LocalHostProjectReference | undefined, openStore: () => AssistantStore) {
  const match = /^\/api\/assistant\/works\/([A-Za-z0-9_-]{1,200})\/surfaces$/u.exec(url.pathname);
  if (!match) return undefined;
  return withSurfaceResponse(request, response, async signal => {
    const workId = match[1]!, body = await readLocalWebBody(request, 16_000);
    if (Object.keys(body).some(k => !["expanded", "click", "offer", "correct", "recovery"].includes(k)) || body.expanded !== undefined && body.expanded !== true
      || [body.click, body.offer, body.correct, body.recovery].filter(value => value !== undefined).length > 1 || body.offer !== undefined && body.expanded !== undefined)
      throw new ActionError("actions.input_invalid", "Invalid conversation object request", { text_key: "common.error.invalid" });
    if (!reference) throw new ActionError("actions.scope_mismatch", "Object must be opened in its work partition", { text_key: "workbench.assistant.error.object-scope" });
    const source = conversationSource(openStore(), workId, reference.project_id), click = surfaceClick(body.click);
    const intent = positionOfferIntent(body.offer), correction = positionCorrection(body.correct), recovery = positionRecovery(body.recovery);
    const scope = positionOfferScope(reference.project_id, "conversation", workId);
    if (intent) {
      source.current();
      const claimed = takePositionOffer(scope, intent);
      if (!claimed) { sendLocalWebJson(response, 200, { closed: true }); return true; }
      try { return await confirmPositionOffer(host, reference, signal, source.current, claimed, response); }
      finally { claimed.window.close(); }
    }
    return withPositionOfferWindow(scope, needsPositionWindow(click?.target.kind), window => {
      const { request: selection, witnesses } = source.read(body.expanded === true, Boolean(window)), stamp = JSON.stringify(selection);
      const capture: CaptureOfferSource = (_owner, subject) => source.guard(subject, witnesses.get(key(subject)));
      const exactSource = () => { if (JSON.stringify(source.read(body.expanded === true).request) !== stamp) throw changed(); };
      return host.surfacePosition(reference, selection, "/projects/" + encodeURIComponent(reference.project_id), signal,
        correction?.subject ? exactSource : source.current, async access => {
        const value = correction ? await access.correct(correction) : click ? await access.open(click.owner, click.target, 0, window && { window, source: capture })
          : await access.display(recovery);
        access.current();
        exactSource();
        sendLocalWebJson(response, 200, value);
        return true;
      }, undefined, window);
    });
  });
}

/** This settings entry uses the original work and live review. The browser never sends business parameters back as authority. */
export async function workPermissionHttp(workId: string, method: "GET" | "POST", source: URLSearchParams | Record<string, unknown>,
  ports: AssistantHttpPorts & { projectRef: LocalHostProjectReference }, owner: AssistantStore, control: AgentActionReviewControl): Promise<NativePluginJsonResult> {
  control.assertCurrent();
  const fields = source instanceof URLSearchParams ? Object.fromEntries(source) : source;
  const { lifetime = "work", review_id, version, mode, expected_version, candidate_digest, selected } = fields;
  if ((lifetime !== "work" && lifetime !== "ongoing") || (review_id !== undefined || version !== undefined)
    && (typeof review_id !== "string" || !review_id || typeof version !== "string" || !version)) throw assistantErrors.invalid("Invalid work permission request", { key: "common.error.invalid" });
  const subsetPreview = method === "POST" && fields.kind === "preview";
  const keys = ["lifetime", "review_id", "version"];
  if (subsetPreview) keys.push("kind", "selected");
  else if (method === "POST") keys.push("mode", "expected_version", "candidate_digest", "selected");
  if (Object.keys(fields).some(k => !keys.includes(k))) {
    throw assistantErrors.invalid("Unsupported work permission fields", { key: "common.error.invalid" });
  }
  const work = owner.get(LOCAL_PERSON_ACTOR_ID, workId);
  // From the work's own partition; a Home page speaks for the person, so it may manage personal work (which runs in the personal space).
  if (ports.projectRef.project_id !== workPartition(work)) throw assistantErrors.scope("Work permission project mismatch", { key: "workbench.assistant.error.permission-project" });
  await ports.agentReady(); control.assertCurrent();
  const reviewChoice = () => {
    if (typeof review_id !== "string" || typeof version !== "string") return undefined;
    const review = ports.agentHost.reviews.get(review_id);
    if (!work.session_id || !review || review.project_id !== ownerOf(work) || review.run?.session_id !== work.session_id) {
      throw assistantErrors.scope("Operation belongs to another work", { key: "common.error.forbidden" });
    }
    return ports.agentHost.reviews.delegationChoice(review_id, version);
  };
  const needsReview = method === "GET" || subsetPreview || mode === "automatic", original = needsReview ? reviewChoice() : undefined;
  const wanted = original?.choice;
  const assertCurrent = () => {
    control.assertCurrent(); original?.assertPending();
  };
  const project = workReference(work);
  const request: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id,
    user_action: entryUserAction("web", project.project_id, { id: randomUUID() }),
    permissions: [], validate_authority: control.beforeEffect, assert_authority_current: assertCurrent };
  const client = bindActionClient(ports.localHost.actionClient(project, false), () => request);
  const proposal = { work_id: work.work_id, lifetime } satisfies Omit<AgentDelegationProposal, "choices">;
  if (subsetPreview) {
    const preview = await client.invoke(agentDelegationActions.prepare, { ...proposal, choices: selectWorkPermission(wanted, "automatic", selected) });
    assertCurrent();
    return { status: 200, body: { preview } };
  }
  if (method === "GET") {
    const current = await client.invoke(agentDelegationActions.prepare, { ...proposal, choices: [] });
    const automatic = wanted ? await client.invoke(agentDelegationActions.prepare, { ...proposal, choices: [wanted] }) : null;
    if (automatic && current.storage_version !== automatic.storage_version) throw new ActionError("actions.conflict", "Work permissions changed", { text_key: "workbench.assistant.error.permissions-changed" });
    assertCurrent();
    return { status: 200, body: { current, automatic, preview: automatic } };
  }
  const choices = selectWorkPermission(wanted, mode, selected);
  if (typeof expected_version !== "number" || typeof candidate_digest !== "string" || !modeValid(mode)) throw assistantErrors.invalid("Permission snapshot required", { key: "workbench.assistant.error.review-first" });
  const input: AgentDelegationGrantInput = { ...proposal, choices, expected_version, candidate_digest, mode, expires_at: null };
  return { status: 200, body: await client.invoke(agentDelegationActions.grant, input) };
}

const modeValid = (mode: unknown): mode is AgentDelegationGrantInput["mode"] => mode === "read-only" || mode === "confirm" || mode === "automatic";

function selectWorkPermission(choice: AgentDelegationActionChoice | undefined, mode: unknown, selected: unknown): AgentDelegationActionChoice[] {
  if (mode !== "automatic") return [];
  if (!choice) throw assistantErrors.invalid("No reusable scope for operation", { key: "workbench.authorization.candidate.scope-unavailable" });
  if (choice.kind === "exact") return [choice];
  if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length) throw assistantErrors.invalid("Missing or duplicate operation selection", { key: "workbench.assistant.error.select-action" });
  const operations = choice.operations.filter(operation => selected.includes(operation.key));
  if (operations.length !== selected.length) throw assistantErrors.invalid("Selection exceeds the original grant", { key: "workbench.assistant.error.original-scope" });
  return [{ ...choice, operations }];
}

/** The project's first page. It is a fixed entry of the workbench rail, not a plugin, so no project lists it. */
const PROJECT_HOME_PAGE = "home";

/**
 * Attention rules use the page ids reported by the workbench rail (PG-036). A page is available when the plugin
 * declares a rail or island entry and is a member of at least one partition in the current catalog. The project home is always included.
 */
export function installedPagesPort(withCatalog: LocalWebCatalogRunner, homeDirectory: string): () => Promise<readonly string[]> {
  return () => withCatalog({ homeDirectory }, catalog => {
    const pages = new Set<string>([PROJECT_HOME_PAGE]);
    for (const project of catalog.listPartitions()) {
      const members = new Set(catalog.projectPluginMembership(project.project_id).plugins);
      for (const entry of effectivePageDirectory(project.project_id, homeDirectory)) {
        if (members.has(entry.plugin_id) && entry.ui.views.some(view => view.slot === "navigator" || view.slot === "island")) pages.add(entry.plugin_id);
      }
    }
    return [...pages];
  });
}

/**
 * The pages a person can pick when writing a rule: each page id from `installedPagesPort` with the name the workbench rail
 * shows for it. The rules apply across projects, so names come from the whole Home’s directory.
 */
export function pageChoices(pages: readonly string[], homeDirectory: string): Array<{ page_id: string; label: string }> {
  const titles = pluginTabTitles(effectivePageDirectory(undefined, homeDirectory));
  return pages.map(page => ({ page_id: page, label: page === PROJECT_HOME_PAGE ? t.text("workbench.project-home.project-home") : titles[page] ?? t.text("workbench.immersive-shell.plugin") }));
}
