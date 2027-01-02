import type { IncomingMessage, ServerResponse } from "node:http";
import { otherMatter, matterPlaceOf, PROJECT_LINE_ROWS, projectLineNow, projectLineRunning, renderProjectLine } from "@molis-ai/molis-work-app-workbench";
import { ActionError, type ActionDefinition, type ActionSubject, type BoundActionClient, type WorkEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { mainlineActions, WORK_ITEM_KIND, type WorkItem } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ProjectLine, ProjectLineRow } from "@molis-ai/molis-work-contracts/services/project-line";
import { WORK_LINE_UNDER_WAY_STATES, type WorkPathAhead } from "@molis-ai/molis-work-contracts/services/work-line";
import { hostLog, runWithLocale } from "@molis-ai/molis-work-host-base";
import { readPersonPath } from "@molis-ai/molis-work-service-assistant";
import { bindLocalWebActions, LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { withPersonNotices } from "./notifications/person-notices.js";
import type { PeriodicTasks } from "./periodic-tasks.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { descriptionFromSummary, keepProjectLine, readProjectArrival } from "./project-arrival.js";
import { pinnedProjectGuidanceRead } from "./project-guidance-actions.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { projectStandingOf } from "./project-standing.js";
import { requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import { DEFAULT_WEB_LOCALE } from "./web-locale.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

/**
 * Each project's line of matters for the project list (docs/design/whole-product, 项目入口). It is read from a project only while that
 * project is open, and kept in the list's own memory (`project-arrival.ts`); the list shows what was kept. Nothing here opens a project,
 * wakes one, or keeps one awake: it is read `quietly`, and one that is not open is not read at all. Reading asks every plugin there for its
 * events and so starts them, which is why it follows the person only: a project a reminder or a background task opened is not read for having
 * been opened (S-partition-wake-scope).
 */

/** A project that takes longer than this keeps the line it had. */
const READ_TIMEOUT_MS = 15_000;
/** What the person was in since it was last read is read again this often, so a project that goes to sleep, or a Host that ends, leaves a line of their last minutes. */
const KEEP_EVERY_MS = 60_000;

/**
 * The line in a few facts: what the person's own page would show first, by the same order. A thing goes by its own name here, never by what it
 * asks: a proposal's words are for the page the person answers it on, and this is kept.
 */
async function readLine(host: HostPersonEntry, home: string, project: LocalHostProjectReference, signal: AbortSignal): Promise<{ line: ProjectLine; underWay: boolean }> {
  const client = bindLocalWebActions(host, project, LOCAL_OWNER_PERMISSIONS, { signal }), now = new Date();
  const { path, mainline, issues, table } = await readPersonPath({ invoke: (action, input) => client.invoke(action as ActionDefinition, input) }, putOffsOf(home, project.project_id), now);
  const nameOf = matterNames(client, mainline.items);
  /** The matter it is in, by its name too where that is another one, and the other one an order puts it before or behind. */
  const about = async (title: string, item: string | undefined, other: string | undefined) => {
    const [matter, by] = await Promise.all([nameOf(item), nameOf(other)]);
    return { ...(item === undefined ? {} : { item_id: item }), ...(matter && matter !== title ? { matter } : {}), ...(by ? { other: by } : {}) };
  };
  const from = (subject: ActionSubject, item: string | undefined) => { const source = mainline.items.find(one => one.item_id === item)?.source; return source && (source.kind !== subject.kind || source.id !== subject.id) ? [subject, source] : [subject]; };
  const [first, ...others] = path.now, rows: ProjectLineRow[] = [];
  for (const step of others.slice(0, PROJECT_LINE_ROWS - 1)) if (step.title) rows.push({ title: step.title, subjects: from(step.subject, step.item_id), way: { code: "waiting", reason: step.reason }, open: openOf(matterPlaceOf(step)), ...await about(step.title, step.item_id, otherMatter(step.reason)) });
  // What runs now is told before what has a day.
  const ahead = [...path.ahead.filter(step => step.way.code === "running"), ...path.ahead.filter(step => step.way.code !== "running")];
  for (const step of ahead.slice(0, PROJECT_LINE_ROWS - rows.length)) rows.push({ title: await nameOf(step.item_id) ?? step.title, subjects: from(step.subject, step.item_id), way: step.way, ...(step.then ? { then: step.then } : {}), open: openOf(matterPlaceOf(step)), ...(step.item_id ? { item_id: step.item_id } : {}), ...await about("", undefined, firstOf(step.way.code === "after" ? step.way : step.then)) });
  for (const id of path.idle.slice(0, Math.max(0, PROJECT_LINE_ROWS - rows.length))) {
    const title = await nameOf(id);
    if (title) rows.push({ title, subjects: from({ kind: WORK_ITEM_KIND, id }, id), way: { code: "resting" }, open: null, item_id: id });
  }
  for (const step of path.resting.slice(0, Math.max(0, PROJECT_LINE_ROWS - rows.length))) rows.push({ title: step.title, subjects: [step.subject], way: { code: "resting" }, open: openOf(matterPlaceOf(step)) });
  // What was settled in a conversation on the way is told there: it carries the words that were approved, a whole command among them.
  const done = path.done.find(event => !event.along_the_way), matter = first && await nameOf(first.item_id), its = first && await about(first.title || matter || "", first.item_id, otherMatter(first.reason)), source = first && (first.asks[0]?.origin ?? first.event?.origin);
  const nothing = !first && !rows.length && !done && !issues.length;
  return { underWay: table.tasks.some(task => WORK_LINE_UNDER_WAY_STATES.includes(task.state)), line: {
    // Counted as the head of the line counts: what stopped for them. A day that went by is shown, and is no one waiting.
    read_at: now.toISOString(), waiting: path.now.filter(step => step.asks.length || step.event?.waiting).length, yours: path.now.length, past: done ? { title: done.title, at: done.occurred_at } : null, rows,
    now: first ? { title: first.title || matter || "", subjects: from(first.subject, first.item_id), reason: first.reason, ...its, open: openOf(matterPlaceOf(first)), ...(first.reason.code === "arrived" && first.event?.summary ? { said: first.event.summary } : {}),
      ...(source ? { source: { icon: source.icon, title: source.title } } : {}) } : null,
    ...(issues.length ? { partial: true as const } : {}), ...(nothing ? await aboutOf(client) : {}),
  } };
}

const readPutOffs = (home: string) => withPersonNotices(home, false, ({ all }) => all.putOffs()) || [];
/** What the person put off in this project. */
const putOffsOf = (home: string, projectId: string, all = readPutOffs(home)) => all.filter(one => one.partition_id === projectId);

/** The matter this one waits for, or waits for it, now or once its time has come. */
const firstOf = (to: WorkPathAhead["then"]) => to && (to.code === "after" ? to.first : otherMatter(to));
const openOf = (open: WorkEvent["open"]) => open && {
  surface: open.surface, id: open.kind === "surface" ? null : open.id, title: open.title,
  ...(open.kind === "item" && open.view ? { view: open.view } : {}),
};

/** What a matter is called: its own name, or that of the object it is. One that cannot be read has no name here, and the step says its own. */
function matterNames(client: BoundActionClient, items: readonly WorkItem[]) {
  const known = new Map<string, Promise<string | undefined>>();
  return (id: string | undefined): Promise<string | undefined> => {
    const item = id === undefined ? undefined : items.find(one => one.item_id === id);
    if (!item) return Promise.resolve(undefined);
    let name = known.get(item.item_id);
    if (!name) known.set(item.item_id, name = item.source ? client.invoke(mainlineActions.open, { subject: item.source }).then(({ title }) => title, () => undefined) : Promise.resolve(item.name));
    return name;
  };
}

/** A project with nothing on its line may still carry a long-term note of what it is. */
async function aboutOf(client: BoundActionClient): Promise<Pick<ProjectLine, "about">> {
  const { entries } = await client.invoke(pinnedProjectGuidanceRead, {}), note = entries.find(entry => entry.active && entry.kind === "context");
  const about = note && descriptionFromSummary(note.content);
  return about ? { about } : {};
}

/**
 * Reads the open projects' lines. One at a time and once each: a reading asked for while one is under way is that one. An open project where
 * nothing was used or written since its line was read says what was kept, as a sleeping one does: a reading takes every plugin there, so reading
 * them all whenever the list is looked at made each look cost more with every project that was open.
 */
export function createProjectLines(host: HostPersonEntry, home: string) {
  /** How each project stood as its line was read; none where a next look reads it again whatever happened. */
  const readAt = new Map<string, string>(), stands = projectStandingOf(host);
  const standing = (project: LocalHostProjectReference, putOffs = readPutOffs(home)) => JSON.stringify([stands(project), putOffsOf(home, project.project_id, putOffs)]);
  const reading = new Map<string, Promise<boolean>>(), visited = new Set<string>();
  let turn: Promise<unknown> = Promise.resolve();
  const openProjects = () => host.projects().filter(project => project.state === "ready");

  // All of it is quiet, the hold too: neither looking at the list nor keeping a line counts as using the project.
  const readOne = (project: LocalHostProjectReference): Promise<boolean> => host.quietly(async () => {
    const hold = new AbortController();
    try {
      // Held while it is read, so a project about to go to sleep is either read or gone, never opened again for this.
      const open = host.observeProjectActivity(project, hold.signal);
      // Taken off as it begins: one that cannot be read is tried again once the person is in it again, not every minute.
      visited.delete(project.project_id);
      readAt.delete(project.project_id);
      const stood = standing(project), { line, underWay } = await readLine(host, home, project, AbortSignal.any([open, AbortSignal.timeout(READ_TIMEOUT_MS)]));
      keepProjectLine(home, project.project_id, line);
      // Work under way may end without writing there, and the personal space shows matters of the projects that joined it.
      if (!line.partial && !underWay && project.project_id !== PERSONAL_SPACE_PROJECT_ID) readAt.set(project.project_id, stood);
      return true;
    } catch (error) {
      if (host.lifecycle() === "running" && openProjects().some(one => one.project_id === project.project_id)) hostLog.warn("home", "project_line_not_read", error, { project_id: project.project_id });
      return false;
    } finally { hold.abort(); }
  });
  const read = (project: LocalHostProjectReference): Promise<boolean> => {
    let under = reading.get(project.project_id);
    if (!under) {
      const next = turn.then(() => openProjects().some(one => one.project_id === project.project_id) ? readOne(project) : false);
      turn = next;
      reading.set(project.project_id, under = next.finally(() => reading.delete(project.project_id)));
    }
    return under;
  };

  return {
    live: (): ReadonlySet<string> => new Set(openProjects().map(project => project.project_id)),
    /** Reads again those of them that are open, or every open one, where something may have changed, and answers which did not say. */
    async readOpen(these?: ReadonlySet<string>): Promise<ReadonlySet<string>> {
      const open = openProjects(), { projects } = readProjectArrival(home), putOffs = readPutOffs(home);
      for (const id of readAt.keys()) if (!open.some(project => project.project_id === id)) readAt.delete(id);
      const unchanged = (project: LocalHostProjectReference) => readAt.has(project.project_id) && projects[project.project_id]?.line && readAt.get(project.project_id) === standing(project, putOffs);
      const asked = open.filter(project => !these || these.has(project.project_id)), answers = await Promise.all(asked.map(project => unchanged(project) || read(project)));
      return new Set(asked.filter((_, at) => !answers[at]).map(({ project_id }) => project_id));
    },
    /** The person's own page asked something of this project, which is open. */
    visit(projectId: string): void { visited.add(projectId); },
    /** Reads again what the person was in since it was last read, in the language they last used. */
    async keep(signal: AbortSignal): Promise<void> {
      const open = openProjects();
      // One that closed meanwhile is not read when something else opens it.
      for (const id of visited) if (!open.some(project => project.project_id === id)) visited.delete(id);
      for (const project of open) {
        if (signal.aborted) return;
        if (!visited.has(project.project_id)) continue;
        await runWithLocale(readProjectArrival(home).language ?? DEFAULT_WEB_LOCALE, () => read(project));
      }
    },
  };
}
export type ProjectLines = ReturnType<typeof createProjectLines>;

const linesOf = new WeakMap<HostPersonEntry, ProjectLines>();
export function projectLinesFor(host: HostPersonEntry, home: string): ProjectLines {
  let lines = linesOf.get(host);
  if (!lines) linesOf.set(host, lines = createProjectLines(host, home));
  return lines;
}

export function keepProjectLines(host: HostPersonEntry, home: string, periodic: PeriodicTasks): () => void {
  const lines = projectLinesFor(host, home);
  return periodic.every({ id: "projects.lines", title: { key: "workbench.periodic-tasks.project-lines" }, owner: "local-host", intervalMs: KEEP_EVERY_MS, run: signal => lines.keep(signal) });
}

/** `GET /api/projects/lines`: what stands at each name's right, the open projects' read again first. The page has the kept ones already. */
export async function handleProjectLinesHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry, home: string, withCatalog: LocalWebCatalogRunner): Promise<boolean> {
  if (url.pathname !== "/api/projects/lines" || request.method !== "GET") return false;
  const connection = requestAbortSignal(request, response);
  try {
    const lines = projectLinesFor(host, home);
    const ids = await withCatalog({ homeDirectory: home }, catalog => catalog.listProjects().map(project => project.project_id));
    await lines.readOpen();
    if (connection.signal.aborted) return true;
    const { projects } = readProjectArrival(home), live = lines.live();
    sendLocalWebJson(response, 200, { lines: [...new Set([PERSONAL_SPACE_PROJECT_ID, ...ids])].map(project_id => {
      const view = { project_id, personal: project_id === PERSONAL_SPACE_PROJECT_ID, line: projectLineNow(projects[project_id]?.line), live: live.has(project_id), description: projects[project_id]?.description ?? null };
      return { project_id, html: renderProjectLine(view, true), waiting: view.line?.waiting ?? 0, running: projectLineRunning(view) };
    }) });
  } catch (error) {
    if (!connection.signal.aborted) sendLocalWebRefusal(response, error instanceof ActionError ? error
      : new ActionError("actions.execution_failed", "Project lines were not read", { text_key: "workbench.project-arrival-http.can-t-read-project-summary-right-now", cause: error }));
  } finally { connection.dispose(); }
  return true;
}
