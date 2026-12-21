import type { HostActionClients, HostProjects } from "./project-host-ports.js";
import { resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError, READ_ONLY_EFFECTS, narrowAllowedEffects } from "@molis-ai/molis-work-contracts/platform/actions";
import { isSurfaceFallbackReader } from "@molis-ai/molis-work-service-surfaces";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import type { HomeBackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import { matchingActions } from "./local-host-types.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { repeatingFailure, captureWebSessionAuthority, webSurfaceSession } from "@molis-ai/molis-work-host-base";

import type { CheckSubjects, ShellEvents } from "./shell-events.js";

const attentionPartFailures = repeatingFailure("attention", "part_failed");

/** Where each part of what waits on the person is read; every reader belongs to the part's owner. */
export interface AttentionSources {
  /**
   * Background tasks running or waiting on the person, in every partition, as their plugins wrote them into the overview (`home-overview.ts`, V17).
   * Only on the Home page, whose title bar lists them; a project page reads its own tasks with its line (specs/work-line §4.5).
   */
  backgroundTasks?(): HomeBackgroundTasksReadResult | Promise<HomeBackgroundTasksReadResult>;
  /** Recheck live project access when every part is ready to send. */
  currentBackgroundTasks?(result: HomeBackgroundTasksReadResult): HomeBackgroundTasksReadResult;
  /** The Assistant's notices for the surface the person is on. */
  notices(surface: string | null): Promise<unknown[]>;
  /** Plugin deliveries waiting in the market; only where a project's plugins run. */
  pluginEventsPending?(): Promise<number>;
  /** The project's event cursor: the page refreshes what it shows from the board when it moved (only on a project page). */
  boardCursor?(): number;
  /**
   * The project's work line and the tasks behind it, read as the person through the mainline service (only on a project page, and
   * not for a plugin's page). The bottom line, its waiting count and the task panel paint from this one read: none of them has a
   * beat of its own (specs/work-line contract-design §11).
   */
  mainline?: {
    line(item?: string | null, slice?: { plugin: string; partition: string | null; now: string }): Promise<{ table: unknown }>;
    summary?(): Promise<{ has_items: boolean; current: string | null; source_kinds?: string[] }>;
  } | null;
  /**
   * Outside clients waiting for the person to let them into the personal space (S-mcp-personal-binding): the card the page shows. Only for the
   * person's own pages, never a plugin's page, which may not answer it.
   */
  personalAccess?(): readonly unknown[];
}

/**
 * `GET /api/attention`: what waits on the person, read in one request (W4-10). The page has a single subscription for it,
 * read while the page is visible and again when the person comes back, moves to another surface or acts; the Home page's
 * title bar, the Assistant's bell and its plugin notification count, and on a project page the work line and the task panel,
 * paint from the one answer. A part whose reader fails is null and
 * the page keeps what it last showed for that part; Home also marks its background list incomplete. The others still answer.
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
  // The task panel's table is the one the line was placed with: read once, sent beside the line it came with.
  const personal_access = sources.personalAccess && !pluginPageRequest(request) ? await part("personal_access", () => sources.personalAccess!()) : null;
  sendLocalWebJson(response, 200, { background_tasks: background_tasks && sources.currentBackgroundTasks ? sources.currentBackgroundTasks(background_tasks) : background_tasks, notices, plugin_events_pending, board_cursor, line, tasks: line ? line.table : null,
    ...(mainline_summary ? { mainline_summary } : {}), ...(personal_access ? { personal_access } : {}) });
  return true;
}

/**
 * Resolve subjects once under the publishing Home’s local person and the installation’s own read action. The proof is the platform
 * checking who may hear a change, not the person’s work: its reads are recorded as a system check, apart from real work.
 */
export function shellSubjectReader(host: HostActionClients & HostProjects): CheckSubjects {
  return (frame, signal) => withObservationSource("system_check", async () => {
    const partition = frame.partition_id;
    const project = partition === null ? undefined : host.projects().find(item => item.project_id === partition && item.state === "ready");
    if (partition !== null && !project) return [];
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
  // A page that does not read is not queued for: hints that come while its buffer is full are dropped, and once it has read it gets
  // one `reset`, so it reads again what it shows. The last hint dropped gives the reset its place in the stream.
  let behind: { seq: number; id: string } | undefined;
  response.on("drain", () => {
    if (!behind || signal.aborted || response.writableEnded) return;
    const { seq, id } = behind;
    behind = undefined;
    response.write(`id: ${id}\nevent: reset\ndata: ${JSON.stringify({ kind: "reset", seq })}\n\n`);
  });
  // Live publication and replay both enter the receiving request’s context for this final synchronous check and write.
  const deliver: Parameters<ShellEvents["subscribe"]>[1] = AsyncLocalStorage.bind((frame, sourceCurrent, id) => {
    if (signal.aborted || response.destroyed || response.writableEnded) return;
    try { current(); } catch { end(); return; }
    if (frame.kind !== "reset" && frame.partition_id !== null && !canReadPartition(frame.partition_id)) return;
    if (frame.kind === "invalidate" && frame.reader_partition_id != null && !canReadPartition(frame.reader_partition_id)) return;
    if (!sourceCurrent() || signal.aborted) return;
    // A picture dropped for a slow page is not something to read again.
    if (frame.kind === "transfer_hint" && (behind || response.writableNeedDrain)) return;
    if (behind || response.writableNeedDrain) { behind = { seq: frame.seq, id }; return; }
    response.write(`id: ${id}\nevent: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`);
  });
  const stop = events.subscribe(Array.isArray(cursor) ? "" : cursor, deliver, session, end);
  session?.addEventListener("abort", end, { once: true });
  response.once("close", () => { closed.abort(); stop(); session?.removeEventListener("abort", end); });
}
