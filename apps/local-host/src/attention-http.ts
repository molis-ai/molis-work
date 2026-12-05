import type { IncomingMessage, ServerResponse } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { resolveActionSubject, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { isSurfaceFallbackReader } from "@molis-ai/molis-work-service-surfaces";
import type { MolisWorkLocalHost } from "./project-host.js";
import type { HomeBackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { sendLocalWebJson } from "./web-http.js";
import { readErrorWord } from "./ui-error-words.js";
import { homePageRequestBound } from "./home-page-authority.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { repeatingFailure } from "./host-log.js";

import type { ShellEvents } from "./shell-events.js";
import { captureWebSessionAuthority, webSurfaceSession } from "./web-sessions.js";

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
  sendLocalWebJson(response, 200, { background_tasks: background_tasks && sources.currentBackgroundTasks ? sources.currentBackgroundTasks(background_tasks) : background_tasks, notices, plugin_events_pending, board_cursor, line, tasks: line ? line.table : null, ...(mainline_summary ? { mainline_summary } : {}) });
  return true;
}

type Invalidation = Extract<ShellEventFrame, { kind: "invalidate" }>;
type CheckSubjects = (frame: Invalidation, signal: AbortSignal) => Promise<readonly ActionSubject[]>;

/** Resolve object identities through the publishing installation's own local reader under the receiving person's grants. */
export function shellSubjectReader(host: MolisWorkLocalHost): CheckSubjects {
  return async (frame, signal) => {
    const partition = frame.partition_id;
    const project = partition === null ? undefined : host.projects().find(item => item.project_id === partition && item.state === "ready");
    if (partition !== null && !project) return [];
    const caller = { ...await host.localPersonContext(project, signal), query_only: true as const, read_only_effects: true as const };
    const client = project ? host.actionClient(project, false) : host.homeActionClient();
    const directory = (await client.discover(caller)).filter(view => view.provider.plugin_id === frame.plugin_uuid
      && (view.provider.project_id ?? null) === partition && isSurfaceFallbackReader(view));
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
  };
}

/** Every delivery checks the Home session again, including history replay. The cursor is host transport metadata. */
export function serveShellEvents(request: IncomingMessage, response: ServerResponse, events: Pick<ShellEvents, "subscribe">,
  canReadPartition: (id: string) => boolean, access: { readSubjects?: CheckSubjects; assertAccountCurrent?(): void } = {}): void {
  if (pluginPageRequest(request) || homePageRequestBound(request) || request.headers["x-molis-plugin-page"] !== undefined || request.headers["x-molis-context-page"] !== undefined) {
    sendLocalWebJson(response, 403, { error: readErrorWord("common.error.forbidden"), code: "actions.forbidden" }); return;
  }
  const sessionCurrent = captureWebSessionAuthority(), session = webSurfaceSession();
  const current = () => { sessionCurrent(); access.assertAccountCurrent?.(); };
  current();
  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
  response.flushHeaders();
  const cursor = request.headers["last-event-id"];
  const closed = new AbortController();
  const signal = session ? AbortSignal.any([closed.signal, session]) : closed.signal;
  const end = () => { closed.abort(); response.end(); };
  // Live events run in the publisher's async context. Object reads must retain the request which opened this connection.
  const deliver = AsyncLocalStorage.bind(async (frame: ShellEventFrame, sourceCurrent: () => boolean) => {
    const readable = () => {
      if (signal.aborted || response.destroyed || response.writableEnded || !sourceCurrent()) return false;
      try { current(); } catch { end(); return false; }
      if (frame.kind === "reset") return true;
      if (frame.partition_id !== null && !canReadPartition(frame.partition_id)) return false;
      return frame.kind !== "invalidate" || frame.reader_partition_id == null || canReadPartition(frame.reader_partition_id);
    };
    if (!readable()) return;
    if (frame.kind === "invalidate" && frame.subjects?.length) {
      const subjects = await access.readSubjects?.(frame, signal);
      if (!subjects?.length || !readable()) return;
      frame = { ...frame, subjects };
    }
    response.write(`id: ${frame.seq}\nevent: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`);
  });
  let pending = Promise.resolve();
  const stop = events.subscribe(cursor === undefined ? undefined : Number(cursor), (frame, sourceCurrent) => {
    pending = pending.then(() => deliver(frame, sourceCurrent)).catch(() => { /* An unreadable frame carries no hint. */ });
  }, session);
  session?.addEventListener("abort", end, { once: true });
  response.once("close", () => { closed.abort(); stop(); session?.removeEventListener("abort", end); });
}
