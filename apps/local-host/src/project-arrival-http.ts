import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { homeEventWindow, type HomeEventView } from "./home-event-actions.js";
import { collectPages } from "@molis-ai/molis-work-plugin-sdk";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import os from "node:os";
import { projectOrNull } from "./catalog-lookup.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { lookingForArea } from "./web-view.js";
import { composeProjectBrief, summarizeProjectBrief, type BriefEvent, type BriefProgressItem, type ProjectBriefInput, type ProjectBriefModel, type ProjectBriefSummary } from "@molis-ai/molis-work-app-workbench";
import { ActionError, isResumeSummaryAction, type ResumeSummary, type ResumeSummaryInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { homeActions } from "./home-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { isPersonalSpace, PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { descriptionFromSummary, readProjectArrival } from "./project-arrival.js";
import { requestAbortSignal, sendLocalWebRefusal, sendLocalWebJson as sendJson } from "./web-http.js";
import { currentLocale } from "./web-locale.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import { pinnedProjectGuidanceRead } from "./project-guidance-actions.js";

/**
 * What the project chooser asks of a project it is only looking at: its brief. Read as the person, through the same
 * public readers Home uses (plugins' resume summaries, Home's events), for one project at a time; nothing here writes, and a
 * reader that cannot answer is left out of the brief rather than guessed.
 */
interface ProjectBriefResponse { html: string; summary: ProjectBriefSummary }

interface ProjectArrivalHttpPorts {
  localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects;
  withCatalog: LocalWebCatalogRunner;
  renderBrief(model: ProjectBriefModel): string;
}

/** A reader that does not answer in time is as good as unreadable: the sheet says so and the project still opens. */
const READ_TIMEOUT_MS = 8_000;
/** Looking from project to project and back asks the same questions; one answer is good for a few seconds. */
const BRIEF_TTL_MS = 5_000;
/** Reading a project opens it, which is not free: however quickly the person moves down the list, only this many are read at once. */
const MAX_CONCURRENT_READS = 2;

/** At most `max` runs at a time; the rest wait their turn in the order they came, and a failure gives its place to the next. */
export function createReadLimiter(max: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function limited<T>(run: () => Promise<T>): Promise<T> {
    if (active < max) active++;
    else await new Promise<void>(resolve => waiting.push(resolve)); // the finisher hands its place over, so the count never passes max
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}

async function settle<T>(read: Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([read, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), READ_TIMEOUT_MS); })]);
    return { ok: true, value };
  } catch {
    return { ok: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function briefEvent(event: HomeEventView): BriefEvent {
  const open = event.open;
  return {
    event_id: event.event_id, recent: event.recent, title: event.title, summary: event.summary, occurred_at: event.occurred_at, placement: event.placement, needs_attention: event.needs_attention,
    open: open ? { surface: open.surface, id: open.kind === "surface" ? null : open.id, title: open.title } : null,
    source_title: event.origin.title,
  };
}

/** A sentence from a goal's record, on one line and no longer than the card has room for. */
function oneLine(value: string): string {
  const flat = value.replace(/\s+/gu, " ").trim();
  return cutWithEllipsis(flat, 140, { trimEnd: true });
}

/** The workspace path as the person knows it: from their home folder. */
function tildePath(value: string): string {
  const home = os.homedir();
  return value === home ? "~" : value.startsWith(`${home}/`) ? `~${value.slice(home.length)}` : value;
}

export function createProjectArrivalHttp(ports: ProjectArrivalHttpPorts) {
  const cache = new Map<string, { at: number; value: ProjectBriefResponse }>();
  const inflight = new Map<string, { result: Promise<ProjectBriefResponse | null>; stop: AbortController; readers: number }>();
  const limited = createReadLimiter(MAX_CONCURRENT_READS);

  async function readBrief(homeDirectory: string | undefined, projectId: string, connection: AbortSignal): Promise<ProjectBriefResponse | null> {
    connection.throwIfAborted();
    const found = await ports.withCatalog({ homeDirectory }, catalog => {
      const project = projectOrNull(catalog, projectId);
      if (!project) return null;
      const workspace = catalog.listWorkspaceDirectory(project.project_id)[0] ?? null;
      return { project, workspace_path: workspace?.canonical_path ?? null };
    });
    if (!found) {
      // The personal space is made the first time it is opened; until then it has nothing to read.
      if (projectId !== PERSONAL_SPACE_PROJECT_ID) return null;
      const model = composeProjectBrief({ project_id: projectId, name: uiText.text("workbench.project-arrival-http.personal-space"), personal: true, demo: false, opened_at: null, description: null, progress: [], events: [], workspace_path: null, now: new Date().toISOString() });
      return { html: ports.renderBrief(model), summary: summarizeProjectBrief(model, [], []) };
    }
    const { project } = found;
    const personal = isPersonalSpace(project);
    const now = new Date();
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    const signal = AbortSignal.any([connection, AbortSignal.timeout(READ_TIMEOUT_MS)]);
    const actions = bindLocalWebActions(ports.localHost, reference, LOCAL_OWNER_PERMISSIONS, { signal });
    const arrival = readProjectArrival(homeDirectory);
    const remembered = arrival.projects[project.project_id];
    // The brief's track comes from the plugins that publish progress in their resume summary (`progress`); a summary without it names
    // no counts or times, so the brief invents none. Several publishers: the first by provider id, so the brief does not change with
    // discovery order.
    const readResume = async (): Promise<{ items: BriefProgressItem[]; detail: string | null; focusId?: string } | null> => {
      const views = (await lookingForArea(() => actions.declaredMatching(definition => isResumeSummaryAction(definition.action))))
        .slice().sort((left, right) => left.provider.provider_id.localeCompare(right.provider.provider_id));
      if (!views.length) return null;
      const sources = await Promise.all(views.map(view => {
        const action = { ...view, provider_id: view.provider.provider_id };
        const read = (page: ResumeSummaryInput) => lookingForArea(() => actions.invoke<ResumeSummaryInput, ResumeSummary>(action, page));
        return settle(read({}).then(summary => ({ summary, read })));
      }));
      const source = sources.flatMap(entry => entry.ok ? [entry.value] : []).find(entry => entry.summary.progress);
      if (!source?.summary.progress) return null;
      const progress = await collectPages(async page => {
        const next = page.cursor == null ? source.summary : await source.read(page);
        if (!next.progress) throw new ActionError("actions.output_invalid", "Project summary has no progress field", { text_key: "common.error.internal" });
        return next.progress;
      }, signal);
      return {
        items: progress.map(item => ({
          item_id: item.id, title: item.title, work_status: item.status,
          next_hint: item.next_hint, pending_decision_count: item.pending_decision_count, updated_at: item.updated_at,
        })),
        detail: source.summary.focus?.detail ?? null,
        focusId: source.summary.focus?.subject.id,
      };
    };
    const [resume, events, guidance] = await Promise.all([
      personal ? Promise.resolve({ ok: true as const, value: { items: [] as BriefProgressItem[], detail: null, focusId: undefined } }) : settle(readResume()),
      settle(actions.invoke(homeActions.events, homeEventWindow(now))),
      // The introduction the person accepted at creation is kept here; a project made another way may carry long-term notes instead.
      remembered?.description || personal ? Promise.resolve({ ok: false as const }) : settle(actions.invoke(pinnedProjectGuidanceRead, {})),
    ]);
    const progressList: BriefProgressItem[] | null = resume.ok && resume.value !== null ? resume.value.items : null;
    const eventList: BriefEvent[] | null = events.ok ? events.value.events.map(briefEvent) : null;
    const detail = resume.ok && resume.value !== null ? resume.value.detail : null;
    const context = guidance.ok ? guidance.value.entries.find(entry => entry.active && entry.kind === "context") : undefined;
    const input: ProjectBriefInput = {
      project_id: project.project_id,
      name: personal ? uiText.text("workbench.project-arrival-http.personal-space") : project.display_name,
      personal,
      demo: false,
      opened_at: remembered?.last_opened_at ?? null,
      description: remembered?.description ?? (context ? descriptionFromSummary(context.content) : null),
      progress: progressList,
      events: eventList,
      current_id: resume.ok ? resume.value?.focusId : undefined,
      current_detail: detail ? oneLine(detail) : null,
      workspace_path: found.workspace_path ? tildePath(found.workspace_path) : null,
      now: now.toISOString(),
    };
    const model = composeProjectBrief(input);
    return { html: ports.renderBrief(model), summary: summarizeProjectBrief(model, eventList, progressList) };
  }

  return async function handleProjectArrivalHttp(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined): Promise<boolean> {
    const match = /^\/api\/projects\/([^/]+)\/brief$/u.exec(url.pathname);
    if (!match || request.method !== "GET") return false;
    let projectId: string;
    try { projectId = decodeURIComponent(match[1]!); } catch { sendLocalWebRefusal(response, new ActionError("actions.missing", "Project not found", { text_key: "workbench.project-arrival-http.that-molis-work-project-was-not-found" })); return true; }
    // The sheet is worded in the request's language, so a brief read in one is not served in another.
    const key = `${currentLocale()}\n${homeDirectory ?? ""}\n${projectId}`;
    const fresh = cache.get(key);
    if (fresh && Date.now() - fresh.at < BRIEF_TTL_MS) { sendJson(response, 200, fresh.value); return true; }
    const connection = requestAbortSignal(request, response);
    let shared = inflight.get(key);
    if (!shared || shared.stop.signal.aborted) {
      const stop = new AbortController();
      const result = limited(() => readBrief(homeDirectory, projectId, stop.signal)).finally(() => {
        if (inflight.get(key)?.stop === stop) inflight.delete(key);
      });
      shared = { result, stop, readers: 0 };
      inflight.set(key, shared);
    }
    shared.readers++;
    const release = () => { if (--shared.readers === 0) shared.stop.abort(); };
    connection.signal.addEventListener("abort", release, { once: true });
    if (connection.signal.aborted) release();
    try {
      const brief = await shared.result;
      if (connection.signal.aborted) return true;
      if (!brief) { sendLocalWebRefusal(response, new ActionError("actions.missing", "Project not found", { text_key: "workbench.project-arrival-http.that-molis-work-project-was-not-found" })); return true; }
      cache.set(key, { at: Date.now(), value: brief });
      if (cache.size > 64) cache.delete(cache.keys().next().value!);
      sendJson(response, 200, brief);
    } catch (error) {
      if (!connection.signal.aborted) sendLocalWebRefusal(response, error instanceof ActionError ? error
        : new ActionError("actions.execution_failed", "Project summary read failed", { text_key: "workbench.project-arrival-http.can-t-read-project-summary-right-now", cause: error }));
    } finally {
      connection.signal.removeEventListener("abort", release);
      if (!connection.signal.aborted) release();
      connection.dispose();
    }
    return true;
  };
}
