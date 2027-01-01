import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError, bindActionHandler,
  type ActionDefinition, type ActionHandlerBinding, type ActionProviderRegistration, type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_TOOLS, externalTool, type ExternalToolEntry, type ExternalToolGap, type ExternalToolRegion, type ExternalToolSurface } from "@molis-ai/molis-work-contracts/platform/external-tools";
import {
  EXTERNAL_SESSION_SUBJECT_KIND, SESSIONS_PROVIDER_ID, sessionsActions,
  type ExternalSessionHistoryInput, type ExternalSessionListInput, type ExternalSessionListOutput,
  type ExternalSessionScopeSource, type ExternalSessionScopeView,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { type SessionStanding, SessionsService } from "@molis-ai/molis-work-service-sessions";
import { homeBinding, hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { hostSearchPathNow, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { bindPresentationOverviewHandler } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { liveObservation } from "./observation-live.js";
import { platformChanged } from "./platform-sync-catalog.js";
import { partitionObjectsChanged, runningPartitionPlatformServices } from "./partition-platform-services.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { projectDeletedRegistrar } from "./project-deleted-hooks.js";
import { EXTERNAL_SESSIONS_OWNER } from "./project-deletion-service.js";
import { createHostSessionsPorts, type HostSessionsOptions } from "./sessions-ports.js";
import { localizedToolName } from "./sessions-tool-name.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

/** How the platform's change register has a session: one that says more, or stops or goes on, stands otherwise. */
export const sessionStands = ({ total, stopped }: Pick<SessionStanding, "total" | "stopped">) => { const state = stopped ? "stopped" : "working"; return { state, revision: `${total}:${state}` }; };

// ---- Live sessions registry ----

export interface HostSessions {
  readonly service: SessionsService;
  readonly provider: ActionProviderRegistration;
  /** Settles once the tools that were running on the person's sessions are gone. */
  close(): Promise<void>;
}

const running = homeBinding<HostSessions>("sessions");

export const liveSessions = (home: string): HostSessions | undefined => running.get(home);

export const setLiveSessions = (home: string, host: HostSessions): (() => void) => running.bind(home, host);

export function notifySessionsDirectoriesChanged(home: string): void {
  running.get(home)?.service.directoriesChanged();
}

// ---- Host sessions action provider ----

export function createHostSessions(
  homeDirectory: string,
  catalogRunner: () => LocalWebCatalogRunner | undefined,
  onSearchChanged: () => void,
  options: HostSessionsOptions = {},
): HostSessions {
  const ports = createHostSessionsPorts(homeDirectory, catalogRunner, onSearchChanged, options);
  const service = new SessionsService(homeDirectory, ports);

  const definitions: ActionDefinition<unknown, unknown>[] = [
    sessionsActions.list as ActionDefinition<unknown, unknown>,
    sessionsActions.historyRead as ActionDefinition<unknown, unknown>,
    sessionsActions.textSearch as ActionDefinition<unknown, unknown>,
    sessionsActions.historyAuthorize as ActionDefinition<unknown, unknown>,
    sessionsActions.scopeRead as ActionDefinition<unknown, unknown>,
    sessionsActions.scopeSet as ActionDefinition<unknown, unknown>,
    sessionsActions.projectAiReadSet as ActionDefinition<unknown, unknown>,
    sessionsActions.discoveryRun as ActionDefinition<unknown, unknown>,
    sessionsActions.attributionSet as ActionDefinition<unknown, unknown>,
    sessionsActions.attributionSuggest as ActionDefinition<unknown, unknown>,
    sessionsActions.toolSearch as ActionDefinition<unknown, unknown>,
    sessionsActions.searchEntries as ActionDefinition<unknown, unknown>,
    sessionsActions.subject as ActionDefinition<unknown, unknown>,
    sessionsActions.projectSubject as ActionDefinition<unknown, unknown>,
    sessionsActions.overview as ActionDefinition<unknown, unknown>,
    sessionsActions.connectorUsages as ActionDefinition<unknown, unknown>,
    sessionsActions.directory as ActionDefinition<unknown, unknown>,
    sessionsActions.controlRead as ActionDefinition<unknown, unknown>,
    sessionsActions.controlOpen as ActionDefinition<unknown, unknown>,
    sessionsActions.controlSend as ActionDefinition<unknown, unknown>,
    sessionsActions.controlCheck as ActionDefinition<unknown, unknown>,
    sessionsActions.controlStop as ActionDefinition<unknown, unknown>,
    sessionsActions.handoffRead as ActionDefinition<unknown, unknown>,
    sessionsActions.handoffPrepare as ActionDefinition<unknown, unknown>,
    sessionsActions.handoffBegin as ActionDefinition<unknown, unknown>,
    sessionsActions.handoffSettle as ActionDefinition<unknown, unknown>,
    sessionsActions.handoffRetry as ActionDefinition<unknown, unknown>,
    sessionsActions.handoffCancel as ActionDefinition<unknown, unknown>,
    sessionsActions.followRead as ActionDefinition<unknown, unknown>,
    sessionsActions.followSet as ActionDefinition<unknown, unknown>,
    sessionsActions.followRunning as ActionDefinition<unknown, unknown>,
    sessionsActions.followStop as ActionDefinition<unknown, unknown>,
    sessionsActions.followSkip as ActionDefinition<unknown, unknown>,
    sessionsActions.followSeen as ActionDefinition<unknown, unknown>,
    sessionsActions.boardRead as ActionDefinition<unknown, unknown>,
    sessionsActions.boardSet as ActionDefinition<unknown, unknown>,
  ];

  const handlers: ActionHandlerBinding[] = [
    bindActionHandler(sessionsActions.list, (input, caller) => service.list(input, caller)),
    bindActionHandler(sessionsActions.historyRead, (input, caller) => service.historyRead(input, caller)),
    bindActionHandler(sessionsActions.textSearch, (input, caller) => service.texts.search(input, caller)),
    bindActionHandler(sessionsActions.historyAuthorize, (input, caller) => service.historyAuthorize(input, caller)),
    bindActionHandler(sessionsActions.scopeRead, (input, caller) => service.scopeRead(input, caller)),
    bindActionHandler(sessionsActions.scopeSet, (input, caller) => service.scopeSet(input, caller)),
    bindActionHandler(sessionsActions.projectAiReadSet, (input, caller) => service.projectAiReadSet(input, caller)),
    bindActionHandler(sessionsActions.discoveryRun, (input, caller) => service.discoveryRun(input, caller)),
    bindActionHandler(sessionsActions.attributionSet, (input, caller) => service.attributionSet(input, caller)),
    bindActionHandler(sessionsActions.attributionSuggest, (input, caller) => service.attributionSuggest(input, caller)),
    bindActionHandler(sessionsActions.toolSearch, (input, caller) => service.toolSearch(input, caller)),
    bindActionHandler(sessionsActions.searchEntries, (input, caller) => service.searchEntries(input, caller)),
    bindActionHandler(sessionsActions.subject, (input, caller) => service.subjectRead(input, caller)),
    bindActionHandler(sessionsActions.projectSubject, (input, caller) => service.texts.projectSubject(input, caller)),
    bindPresentationOverviewHandler(sessionsActions.overview, 50, async (_input, caller) => {
      const { sessions, fresh, messages } = await service.follows.overview(caller);
      return { summary: fresh ? { key: "workbench.sessions.follow.summary", args: textArgs({ count: fresh, messages }) } : { key: "workbench.sessions.follow.summary-none" },
        subjects: sessions.map(session => ({ kind: EXTERNAL_SESSION_SUBJECT_KIND, id: session.session_key })), start: [] };
    }),
    bindActionHandler(sessionsActions.connectorUsages, (input, caller) => service.connectorUsages(input, caller)),
    bindActionHandler(sessionsActions.directory, (input, caller) => service.directory(input, caller)),
    bindActionHandler(sessionsActions.controlRead, (input, caller) => service.control.read(input, caller)),
    bindActionHandler(sessionsActions.controlOpen, (input, caller) => service.control.open(input, caller)),
    bindActionHandler(sessionsActions.controlSend, (input, caller) => service.control.send(input, caller)),
    bindActionHandler(sessionsActions.controlCheck, (input, caller) => service.control.checkMessage(input, caller)),
    bindActionHandler(sessionsActions.controlStop, (input, caller) => service.control.stop(input, caller)),
    bindActionHandler(sessionsActions.handoffRead, (input, caller) => service.handoffs.read(input, caller)),
    bindActionHandler(sessionsActions.handoffPrepare, (input, caller) => service.handoffs.prepare(input, caller)),
    bindActionHandler(sessionsActions.handoffBegin, (input, caller) => service.handoffs.begin(input, caller)),
    bindActionHandler(sessionsActions.handoffSettle, (input, caller) => service.handoffs.settle(input, caller)),
    bindActionHandler(sessionsActions.handoffRetry, (input, caller) => service.handoffs.retry(input, caller)),
    bindActionHandler(sessionsActions.handoffCancel, (input, caller) => service.handoffs.cancel(input, caller)),
    bindActionHandler(sessionsActions.followRead, (input, caller) => service.follows.read(input, caller)),
    bindActionHandler(sessionsActions.followSet, (input, caller) => service.follows.set(input, caller)),
    bindActionHandler(sessionsActions.followRunning, (_input, caller) => ({ items: service.follows.running(caller.project_id, {
      title: readWorkbenchText("workbench.sessions.follow.runs"), label: readWorkbenchText("workbench.sessions.navigation-name") }) })),
    bindActionHandler(sessionsActions.followStop, (_input, caller) => service.follows.stop(caller)),
    bindActionHandler(sessionsActions.followSkip, (input, caller) => service.follows.skip(input, caller)),
    bindActionHandler(sessionsActions.followSeen, (input, caller) => service.follows.seen(input, caller)),
    bindActionHandler(sessionsActions.boardRead, (input, caller) => service.pins.read(input, caller)),
    bindActionHandler(sessionsActions.boardSet, (input, caller) => service.pins.set(input, caller)),
  ];

  // The pages that show them read them again then, and ask nothing in between.
  service.follows.onChecked(project_id => platformChanged(homeDirectory, "sessions-checked", project_id));
  service.follows.onChanged(project_id => platformChanged(homeDirectory, "sessions", project_id));
  // What a session was like when it was first looked at is no news, unless somebody was told of it before the Host was started again.
  service.follows.onStands((stands, first) => {
    const { session_key, project_id } = stands, due = runningPartitionPlatformServices(homeDirectory)?.due;
    if (!due || first && !due.lastOf(project_id, { plugin_uuid: SESSIONS_PROVIDER_ID, kind: EXTERNAL_SESSION_SUBJECT_KIND, id: session_key })) return;
    partitionObjectsChanged(homeDirectory, project_id, SESSIONS_PROVIDER_ID, [{ kind: EXTERNAL_SESSION_SUBJECT_KIND, id: session_key }], undefined, sessionStands(stands));
  });
  service.follows.onNews(({ session, project_id, news, added }) => {
    if (!added) return;
    try {
      liveObservation(homeDirectory)?.sink("sessions").bind({ kind: "background", entry: "background", actor_id: `tool:${session.entry_id}`, project_id }).record({
        fact: "sessions.news", outcome: "succeeded", occurred_at: news.changed_at ?? news.read_at!, subjects: [{ kind: EXTERNAL_SESSION_SUBJECT_KIND, id: session.session_key }],
        detail: { entry_id: session.entry_id, messages: added, total: news.total, ...(news.last_position ? { up_to: news.last_position } : {}) } });
    } catch (error) { hostLog.warn("observation", "session_news_record_failed", error); }
  });

  let closed = false;
  let stepDown = () => {};
  const disposeOwner = projectDeletedRegistrar(homeDirectory).register({
    ...EXTERNAL_SESSIONS_OWNER,
    survivesRebuild: false,
    alive: () => !closed,
    clear: projectId => { service.purgeProject(projectId); },
  });

  const host: HostSessions = {
    service,
    provider: {
      provider: { provider_id: SESSIONS_PROVIDER_ID, title: "外部会话", title_text: { owner: "workbench", key: "workbench.provider.sessions" }, kind: "system" },
      definitions,
      handlers,
    },
    close: () => {
      if (!closed) {
        closed = true;
        stepDown();
        disposeOwner();
      }
      return service.close();
    },
  };

  stepDown = setLiveSessions(homeDirectory, host);
  return host;
}

// ---- Sessions HTTP transport ----

function invokeBody<Input, Output>(client: BoundActionClient, definition: ActionDefinition<Input, Output>, body: unknown): Promise<Output> {
  return client.invoke(definition as ActionDefinition<unknown, Output>, body);
}

export interface SessionToolMetaEntry {
  readonly session_feature?: ExternalToolEntry["session_feature"];
  readonly id: string;
  readonly display_name: string;
  readonly vendor: string;
  readonly surface: ExternalToolSurface;
  readonly region: ExternalToolRegion;
  readonly group: "connected" | "export_only" | "unsupported";
  readonly gap: ExternalToolGap | null;
  /** What Molis does with its sessions: hands the tool work too, reads them, or only tells that they are there. Null for a tool that is not connected. */
  readonly does: "work" | "read" | "list" | null;
  /** The versions whose sessions were read on a computer; null where the row goes by what is written about the tool. */
  readonly tried: string | null;
  /** Its program is on this computer. A cloud service needs none. */
  readonly here: boolean;
  readonly can_tool_search: boolean;
  readonly export_command: string | null;
}

export function buildSessionToolMeta(sources: readonly ExternalSessionScopeSource[], onThisComputer: (program: string) => boolean = program => resolveLocalExecutable(program, hostSearchPathNow()) !== null): SessionToolMetaEntry[] {
  const byId = new Map<string, ExternalSessionScopeSource>(sources.map((source) => [source.entry_id, source]));
  return EXTERNAL_TOOLS.map((tool) => {
    const adapter = byId.get(tool.id)?.adapter ?? "none";
    const group = adapter === "available"
      ? "connected"
      : tool.sessions.export.via === "command"
        ? "export_only"
        : "unsupported";
    const discoverGap = tool.sessions.discover.via === "gap" ? tool.sessions.discover.gap : null;
    const { read, send, stop } = tool.sessions;
    const cmd = tool.terminal?.command ?? tool.detect?.commands[0] ?? tool.id;
    const exportCommand = tool.sessions.export.via === "command" ? `${cmd} ${tool.sessions.export.argv.join(" ")}` : null;
    return {
      id: tool.id,
      display_name: localizedToolName(tool.id, tool.display_name),
      session_feature: tool.session_feature,
      vendor: tool.vendor,
      surface: tool.surface,
      region: tool.region,
      group,
      gap: read.via === "gap" ? read.gap : discoverGap,
      does: group !== "connected" ? null : read.via === "gap" ? "list" : send.via === "protocol" && stop.via === "protocol" ? "work" : "read",
      tried: tool.tried ? tool.tried.versions.join(" · ") : null,
      here: tool.surface === "cloud" || [tool.terminal?.command, ...tool.detect?.commands ?? []].some(program => program !== undefined && onThisComputer(program)),
      can_tool_search: tool.sessions.search.via === "command",
      export_command: exportCommand,
    };
  });
}

function localizeSessionRow<Row extends { tool: { entry_id: string; display_name: string } }>(row: Row): Row {
  const displayName = localizedToolName(row.tool.entry_id, row.tool.display_name);
  const feature = externalTool(row.tool.entry_id)?.session_feature;
  return !feature && displayName === row.tool.display_name
    ? row
    : { ...row, tool: { ...row.tool, display_name: displayName, session_feature: feature } };
}

function withToolMeta(view: ExternalSessionScopeView) {
  return {
    ...view,
    sources: view.sources.map((s) => ({ ...s, display_name: localizedToolName(s.entry_id, s.display_name) })),
    project_ai_reads: view.project_ai_reads.map((row) => row.counts
      ? { ...row, counts: { ...row.counts, blocked: row.counts.blocked.map((b) => ({ ...b, display_name: localizedToolName(b.entry_id, b.display_name) })) } }
      : row),
    tool_meta: buildSessionToolMeta(view.sources),
  };
}

function localizeListOutput(out: ExternalSessionListOutput): ExternalSessionListOutput {
  return {
    ...out,
    sessions: out.sessions.map(localizeSessionRow) as ExternalSessionListOutput["sessions"],
    sources: out.sources.map((s) => ({ ...s, display_name: localizedToolName(s.entry_id, s.display_name) })) as ExternalSessionListOutput["sources"],
  };
}

function parseListQuery(url: URL, hasProject: boolean): ExternalSessionListInput {
  const rawView = url.searchParams.get("view");
  const view = rawView === "project" || rawView === "unfiled" || rawView === "all" ? rawView : hasProject ? "project" : "all";
  const rawEntries = url.searchParams.getAll("entry_id").flatMap((item) => item.split(",")).map((item) => item.trim()).filter(Boolean);
  const cursor = url.searchParams.get("cursor");
  const query = url.searchParams.get("query");
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
  return {
    view,
    ...(rawEntries.length > 0 ? { entry_ids: rawEntries as ExternalSessionListInput["entry_ids"] } : {}),
    ...(cursor ? { cursor } : {}),
    ...(query ? { query } : {}),
    ...(Number.isFinite(limit) ? { limit } : {}),
  };
}

function parseHistoryQuery(url: URL): ExternalSessionHistoryInput {
  const sessionKey = url.searchParams.get("session_key") ?? "";
  const before = url.searchParams.get("before"), after = url.searchParams.get("after"), around = url.searchParams.get("around");
  const from = before ? { before } : after ? { after } : around ? { around } : undefined;
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
  const query = url.searchParams.get("query");
  return {
    session_key: sessionKey,
    ...(from ? { from } : {}),
    ...(Number.isFinite(limit) ? { limit } : {}),
    ...(query && query.trim() ? { query } : {}),
  };
}

const CONTROL_ROUTES = {
  "/api/sessions/control/open": sessionsActions.controlOpen,
  "/api/sessions/control/send": sessionsActions.controlSend,
  "/api/sessions/control/check": sessionsActions.controlCheck,
  "/api/sessions/control/stop": sessionsActions.controlStop,
  "/api/sessions/handoff/prepare": sessionsActions.handoffPrepare,
  "/api/sessions/handoff/begin": sessionsActions.handoffBegin,
  "/api/sessions/handoff/settle": sessionsActions.handoffSettle,
  "/api/sessions/handoff/retry": sessionsActions.handoffRetry,
  "/api/sessions/handoff/cancel": sessionsActions.handoffCancel,
  "/api/sessions/follow": sessionsActions.followRead,
  "/api/sessions/follow/set": sessionsActions.followSet,
  "/api/sessions/follow/skip": sessionsActions.followSkip,
  "/api/sessions/follow/seen": sessionsActions.followSeen,
  "/api/sessions/board": sessionsActions.boardRead,
  "/api/sessions/board/set": sessionsActions.boardSet,
} as const;

export async function handleSessionsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  actions: (signal?: AbortSignal) => BoundActionClient,
  hasProject = false,
): Promise<boolean> {
  if (!url.pathname.startsWith("/api/sessions/")) return false;
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.on("aborted", abort);
  response.on("close", () => { if (!response.writableEnded) controller.abort(); });
  const method = request.method ?? "GET";

  try {
    if (pluginPageRequest(request)) {
      throw new ActionError("actions.forbidden", "Plugin pages cannot manage external sessions for the person", { text_key: "common.error.forbidden" });
    }
    const client = actions(controller.signal);
    switch (url.pathname) {
      case "/api/sessions/list": {
        if (method !== "GET" && method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        const out = method === "POST"
          ? await invokeBody(client, sessionsActions.list, await readBody(request))
          : await client.invoke(sessionsActions.list, parseListQuery(url, hasProject));
        sendJson(response, 200, localizeListOutput(out));
        return true;
      }
      case "/api/sessions/history": {
        if (method !== "GET" && method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        const out = method === "POST"
          ? await invokeBody(client, sessionsActions.historyRead, await readBody(request))
          : await client.invoke(sessionsActions.historyRead, parseHistoryQuery(url));
        sendJson(response, 200, { ...out, session: localizeSessionRow(out.session) });
        return true;
      }
      case "/api/sessions/scope": {
        if (method === "GET") {
          const includeCounts = url.searchParams.get("counts") !== "0";
          sendJson(response, 200, withToolMeta(await client.invoke(sessionsActions.scopeRead, { include_counts: includeCounts })));
          return true;
        }
        if (method === "POST") {
          sendJson(response, 200, withToolMeta(await invokeBody(client, sessionsActions.scopeSet, await readBody(request))));
          return true;
        }
        sendJson(response, 405, { error: "Method not allowed" });
        return true;
      }
      case "/api/sessions/project-ai-read": {
        if (method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        sendJson(response, 200, await invokeBody(client, sessionsActions.projectAiReadSet, await readBody(request)));
        return true;
      }
      case "/api/sessions/discovery": {
        if (method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        sendJson(response, 200, await invokeBody(client, sessionsActions.discoveryRun, await readBody(request)));
        return true;
      }
      case "/api/sessions/attribution": {
        if (method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        sendJson(response, 200, localizeSessionRow(await invokeBody(client, sessionsActions.attributionSet, await readBody(request))));
        return true;
      }
      case "/api/sessions/suggest": {
        if (method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        sendJson(response, 200, await invokeBody(client, sessionsActions.attributionSuggest, await readBody(request)));
        return true;
      }
      case "/api/sessions/control": {
        if (method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        sendJson(response, 200, await invokeBody(client, sessionsActions.controlRead, await readBody(request)));
        return true;
      }
      case "/api/sessions/handoff": {
        if (method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        sendJson(response, 200, await invokeBody(client, sessionsActions.handoffRead, await readBody(request)));
        return true;
      }
      case "/api/sessions/control/open":
      case "/api/sessions/control/send":
      case "/api/sessions/control/check":
      case "/api/sessions/control/stop":
      case "/api/sessions/handoff/prepare":
      case "/api/sessions/handoff/begin":
      case "/api/sessions/handoff/settle":
      case "/api/sessions/handoff/retry":
      case "/api/sessions/handoff/cancel":
      case "/api/sessions/follow":
      case "/api/sessions/follow/set":
      case "/api/sessions/follow/skip":
      case "/api/sessions/follow/seen":
      case "/api/sessions/board":
      case "/api/sessions/board/set": {
        if (method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        sendJson(response, 200, await invokeBody(client, CONTROL_ROUTES[url.pathname] as ActionDefinition<unknown, unknown>, await readBody(request)));
        return true;
      }
      case "/api/sessions/tool-search": {
        if (method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
        const out = await invokeBody(client, sessionsActions.toolSearch, await readBody(request));
        sendJson(response, 200, { ...out, sessions: out.sessions.map(localizeSessionRow) });
        return true;
      }
      default:
        return false;
    }
  } catch (error) {
    sendLocalWebRefusal(response, error);
    return true;
  } finally {
    request.off("aborted", abort);
  }
}
