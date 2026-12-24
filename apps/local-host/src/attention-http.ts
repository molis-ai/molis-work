import { AsyncLocalStorage } from "node:async_hooks";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, READ_ONLY_EFFECTS, narrowAllowedEffects, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { automationRecommendationActions } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import type { HomeBackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { captureWebSessionAuthority, repeatingFailure, webManagementAuthenticated, webSurfaceSession } from "@molis-ai/molis-work-host-base";
import { resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { isSurfaceFallbackReader } from "@molis-ai/molis-work-service-surfaces";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { invokeAutomationRecommendation, type AutomationOfferHooks } from "./automation-recommendations.js";
import { matchingActions } from "./local-host-project-line.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { HostActionClients, HostProjects } from "./project-host-ports.js";
import type { CheckSubjects, ShellEvents } from "./shell-events.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";
import type { ProjectRequestContext } from "./web-project-context.js";

const attentionPartFailures = repeatingFailure("attention", "part_failed");

/** Where each part of what waits on the person is read; every reader belongs to the part's owner. */
export interface AttentionSources {
  backgroundTasks?(): HomeBackgroundTasksReadResult | Promise<HomeBackgroundTasksReadResult>;
  currentBackgroundTasks?(result: HomeBackgroundTasksReadResult): HomeBackgroundTasksReadResult;
  notices(surface: string | null): Promise<unknown[]>;
  pluginEventsPending?(): Promise<number>;
  boardCursor?(): number;
  mainline?: {
    line(item?: string | null, slice?: { plugin: string; partition: string | null; now: string }): Promise<{ table: unknown }>;
    summary?(): Promise<{ has_items: boolean; current: string | null; source_kinds?: string[] }>;
  } | null;
  personalAccess?(): readonly unknown[];
}

/**
 * `GET /api/attention`: what waits on the person, read in one request (W4-10). The page has a single subscription for it,
 * read while the page is visible and again when the person comes back, moves to another surface or acts; a part whose reader fails is null
 * and the page keeps what it last showed for that part.
 */
export async function handleAttentionHttp(request: IncomingMessage, response: ServerResponse, url: URL, sources: AttentionSources): Promise<boolean> {
  if (request.method !== "GET" || url.pathname !== "/api/attention") return false;
  const part = async <T>(name: string, read: () => T | Promise<T>): Promise<T | null> => {
    try {
      const value = await read();
      attentionPartFailures.worked(name);
      return value;
    } catch (error) {
      attentionPartFailures.failed(name, error, { part: name });
      return null; /* that part keeps its last answer on the page */
    }
  };
  const surface = url.searchParams.get("surface") || null;
  const item = url.searchParams.get("item")?.trim() || null;
  const absent = Promise.resolve(null), mainline = sources.mainline;
  const plugin = url.searchParams.get("line_source"), now = url.searchParams.get("line_at"), partition = url.searchParams.get("line_partition");
  if (plugin && now && partition !== null && Number.isFinite(Date.parse(now)) && mainline) {
    sendLocalWebJson(response, 200, { line: await part("line", () => mainline.line(item, { plugin, now, partition: partition || null })) }); return true;
  }
  const [background_tasks, notices, plugin_events_pending, board_cursor, line, mainline_summary] = await Promise.all([
    sources.backgroundTasks ? part("background_tasks", () => sources.backgroundTasks!()) : absent, part("notices", () => sources.notices(surface)),
    sources.pluginEventsPending ? part("plugin_events_pending", () => sources.pluginEventsPending!()) : Promise.resolve(0), sources.boardCursor ? part("board_cursor", () => sources.boardCursor!()) : absent,
    mainline ? part("line", () => mainline.line(item)) : absent,
    mainline?.summary ? part("mainline_summary", () => mainline.summary!()) : absent]);
  const personal_access = sources.personalAccess && !pluginPageRequest(request) ? await part("personal_access", () => sources.personalAccess!()) : null;
  sendLocalWebJson(response, 200, { background_tasks: background_tasks && sources.currentBackgroundTasks ? sources.currentBackgroundTasks(background_tasks) : background_tasks, notices, plugin_events_pending, board_cursor, line, tasks: line ? line.table : null,
    ...(mainline_summary ? { mainline_summary } : {}), ...(personal_access ? { personal_access } : {}) });
  return true;
}

/**
 * Resolve subjects once under the publishing Home’s local person and the installation’s own read action. The proof is the platform
 * checking who may hear a change, not the person’s work: its reads are recorded as a system check, apart from real work.
 */
export function shellSubjectReader(host: HostActionClients & HostProjects, home: string): CheckSubjects {
  return (frame, signal) => withObservationSource("system_check", async () => {
    const partition = frame.partition_id;
    const project = partition === null ? undefined : host.projects().find(item => item.project_id === partition && item.state === "ready");
    if (partition !== null && !project) return [];
    // Nobody has it open: one of its plugins was woken for something of its own. The proof would start all the others (S-partition-wake-scope), so
    // whoever hears of it hears the topic alone.
    if (partition !== null && !existingPartitionPluginHost(home)?.isPartitionOpen(partition)) return [];
    const base = await host.localPersonContext(project, signal);
    const caller = { ...base, query_only: true as const, allowed_effects: narrowAllowedEffects(base.allowed_effects, READ_ONLY_EFFECTS) };
    const client = project ? host.actionClient(project, false) : host.homeActionClient();
    const directory = (await matchingActions(client, caller, (definition, provider) =>
      provider.plugin_id === frame.plugin_uuid
      && (provider.project_id ?? null) === partition
      && definition.operation === "query"
      && definition.action.kind === "query"
      && definition.action.effect === "read"
      && !definition.action.external)).filter(isSurfaceFallbackReader);
    const answers = await Promise.all((frame.subjects ?? []).map(async subject => {
      try {
        const { reader } = await resolveActionSubject(client, caller, subject, directory);
        return { subject, reader };
      } catch { return undefined; }
    }));
    return answers.flatMap(answer => {
      if (!answer) return [];
      try { caller.assert_authority_current?.(answer.reader); return [answer.subject]; } catch { return []; }
    });
  });
}

/** Every delivery checks the Home session again, including history replay. The cursor is host transport metadata. */
export function serveShellEvents(request: IncomingMessage, response: ServerResponse, events: Pick<ShellEvents, "subscribe">,
  canReadPartition: (id: string) => boolean, assertAccountCurrent?: () => void): void {
  if (pluginPageRequest(request) || request.headers["x-molis-plugin-page"] !== undefined || request.headers["x-molis-context-page"] !== undefined) {
    sendLocalWebRefusal(response, new ActionError("actions.forbidden", "Attention stream access denied", { text_key: "common.error.forbidden" })); return;
  }
  const sessionCurrent = captureWebSessionAuthority(), session = webSurfaceSession();
  const current = () => { sessionCurrent(); assertAccountCurrent?.(); };
  current();
  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
  response.flushHeaders();
  const cursor = request.headers["last-event-id"];
  const closed = new AbortController();
  const signal = session ? AbortSignal.any([closed.signal, session]) : closed.signal;
  const end = () => { closed.abort(); response.end(); };
  let behind: { seq: number; id: string } | undefined;
  response.on("drain", () => {
    if (!behind || signal.aborted || response.writableEnded) return;
    const { seq, id } = behind;
    behind = undefined;
    response.write(`id: ${id}\nevent: reset\ndata: ${JSON.stringify({ kind: "reset", seq })}\n\n`);
  });
  const deliver: Parameters<ShellEvents["subscribe"]>[1] = AsyncLocalStorage.bind((frame, sourceCurrent, id) => {
    if (signal.aborted || response.destroyed || response.writableEnded) return;
    try { current(); } catch { end(); return; }
    if (frame.kind !== "reset" && frame.partition_id !== null && !canReadPartition(frame.partition_id)) return;
    if (frame.kind === "invalidate" && frame.reader_partition_id != null && !canReadPartition(frame.reader_partition_id)) return;
    if (!sourceCurrent() || signal.aborted) return;
    if (frame.kind === "transfer_hint" && (behind || response.writableNeedDrain)) return;
    if (behind || response.writableNeedDrain) { behind = { seq: frame.seq, id }; return; }
    response.write(`id: ${id}\nevent: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`);
  });
  const stop = events.subscribe(Array.isArray(cursor) ? "" : cursor, deliver, session, end);
  session?.addEventListener("abort", end, { once: true });
  response.once("close", () => { closed.abort(); stop(); session?.removeEventListener("abort", end); });
}

/**
 * The project's suggestions as the page asks for them (the report, a preference, saving it), and — only from a project page that has the
 * Assistant (`assistant`) — the Assistant's own look (`/offer`) and the person's switch for it (`/offers`).
 */
export async function handleAutomationRecommendationsHttp(context: ProjectRequestContext, assistant?: AutomationOfferHooks): Promise<boolean> {
  const { request, response, url, hostReference, localHost: host, serverOptions } = context;
  const root = "/api/automation/recommendations";
  const paths: Record<string, { method: string; definition: ActionDefinition<never, unknown>; scan: boolean }> = {
    [root]: { method: "GET", definition: automationRecommendationActions.scan as ActionDefinition<never, unknown>, scan: true },
    [root + "/preference"]: { method: "POST", definition: automationRecommendationActions.preference as ActionDefinition<never, unknown>, scan: false },
    [root + "/save"]: { method: "POST", definition: automationRecommendationActions.save as ActionDefinition<never, unknown>, scan: false },
    ...(assistant ? { [root + "/offer"]: { method: "POST", definition: automationRecommendationActions.offer as ActionDefinition<never, unknown>, scan: true } } : {}),
  };
  const offers = url.pathname === root + "/offers";
  const route = offers ? { method: request.method === "POST" ? "POST" : "GET", definition: (request.method === "POST" ? automationRecommendationActions.setOffers : automationRecommendationActions.offers) as ActionDefinition<never, unknown>, scan: false }
    : Object.hasOwn(paths, url.pathname) ? paths[url.pathname]! : undefined;
  if (!route) return false;
  const control = authorizationSettingsControl(request, response, host, serverOptions.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request)) throw new ActionError("actions.forbidden", "Project page required for suggestions", { text_key: "workbench.automation.error.entry-required" });
    if (request.method !== route.method) { sendMethodNotAllowed(response, [route.method]); return true; }
    if (!serverOptions.homeDirectory || !context.options.project) throw new ActionError("actions.missing", "Project selection required", { text_key: "workbench.authorization.error.project-required" });
    const input = route.method === "GET" || route.definition === automationRecommendationActions.offer ? {} : await readLocalWebBody(request);
    const entry = await host.automationRecommendationEntry(hostReference, route.scan, assistant);
    const result = await invokeAutomationRecommendation({ host: { actionClient: host.projectCatalogActions.passiveClient, homeActionClient: () => host.homeActionClient() },
      request, reference: hostReference, entry, assertCurrent: control.assertCurrent }, route.definition, input as never);
    control.assertCurrent();
    sendLocalWebJson(response, 200, result);
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  }
  return true;
}
