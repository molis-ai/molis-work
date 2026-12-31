import { inputSchemaFor } from "../platform/action-types-meta.js";
import { ACTION_SUBJECT_SCHEMA, defineSubjectContextAction, type ActionDefinition, type ActionSubject, type OpenTarget, type WorkEvent } from "../platform/actions.js";
import { MAINLINE_READ_PERMISSION } from "./mainline.js";
import { mergeInOrder, reasonOrder, type WorkPathAhead, type WorkPathReason } from "./work-line.js";

/**
 * A project's line of matters in a few facts, as it stood when it was last read while the project was open. The project list shows it, and the personal
 * space puts it on its own line for the projects the person joined to it. Kept as facts, never as sentences: "tomorrow" is worked out when it is read.
 * It is only looked at from outside; answering is in the project.
 */
export type ProjectLineOpen = Pick<NonNullable<WorkEvent["open"]>, "surface" | "id" | "title" | "view"> | null;
/** What follows: one more that waits for the person, one that comes by itself, or a matter nobody is on. */
export type ProjectLineWay = { code: "waiting"; reason: WorkPathReason } | WorkPathAhead["way"] | { code: "resting" };
/**
 * `subjects`: the thing itself, then the object its matter is: what the title is taken from, so that what the person keeps from the AI is found by them.
 * `matter`: the one it is in, where that has another name. `other`: the matter it follows, or that waits for it, by an order the person gave.
 * `item_id`: the matter it is of, so that what is known of that one is shown here.
 */
interface ProjectLineStep { title: string; subjects: ActionSubject[]; open: ProjectLineOpen; item_id?: string; matter?: string; other?: string }
/** `then`: what it is for the person once its time has come, so that a line kept days ago still says what is due. */
export interface ProjectLineRow extends ProjectLineStep { way: ProjectLineWay; then?: WorkPathAhead["then"] }
export interface ProjectLine {
  read_at: string;
  /** How many things have stopped for the person there. */
  waiting: number;
  /** How many are theirs to do, with what is due and what came. `now` and `rows` name the first few of them. */
  yours: number;
  past: { title: string; at: string } | null;
  now: ProjectLineStep & { reason: WorkPathReason; said?: string; source?: { icon: string; title: string } } | null;
  rows: ProjectLineRow[];
  /** A source did not answer, so there may be more than this. Kept all the same: one that never answers must not hold the line where it was. */
  partial?: true;
  /** With nothing on the line: what its long-term notes say it is. */
  about?: string;
}

/**
 * A line that was kept, as it stands at `now`: what was for a day that has come since is before the person, what was only a time is gone once it is
 * over, and what was due that day is overdue. Every reader of a kept line reads it through this. `dayOf`: the person's local day of a moment.
 */
export function projectLineAt(line: ProjectLine, now: Date, dayOf: (at: string) => string): ProjectLine {
  type Theirs = NonNullable<ProjectLine["now"]>;
  const today = dayOf(now.toISOString()), own = (reason: WorkPathReason) => reason.code === "turn" ? reason.of : reason;
  const late = <Reason extends WorkPathReason>(reason: Reason): Reason => reason.code === "turn" && reason.of ? { ...reason, of: late(reason.of) } : reason.code === "due" && !reason.planned && dayOf(reason.at) < today ? { ...reason, code: "overdue" } : reason;
  const over = (at: string, whole: boolean) => whole ? dayOf(at) <= today : at.length === today.length ? dayOf(at) < today : Date.parse(at) < now.getTime();
  const had: Theirs[] = line.now ? [{ ...line.now, reason: late(line.now.reason) }] : [], came: Theirs[] = [], rest: ProjectLineRow[] = [];
  for (const row of line.rows) {
    const { way, then, ...step } = row;
    if (way.code === "waiting") had.push({ ...step, reason: late(way.reason) });
    else if (way.code !== "dated" && way.code !== "put_off" || way.at === null || !over(way.at, way.code === "dated" && then !== undefined)) rest.push(row);
    else if (then?.code === "after") rest.push({ ...step, way: then });
    else if (then) came.push({ ...step, reason: late(then) });
  }
  const [first, ...others] = mergeInOrder(had, came, (a, b) => reasonOrder(a.reason, b.reason));
  const stopped = came.filter(({ reason }) => ["asked", "stuck"].includes(own(reason)?.code ?? "")).length;
  return { ...line, waiting: line.waiting + stopped, yours: line.yours + came.length, now: first ?? null,
    rows: [...others.map(({ reason, said: _said, source: _source, ...step }): ProjectLineRow => ({ ...step, way: { code: "waiting", reason } })), ...rest] };
}

/** The Assistant has no numbers: they would count what it is not told, or pass for all there is. */
export type ElsewhereLine = Omit<ProjectLine, "waiting" | "yours"> & Partial<Pick<ProjectLine, "waiting" | "yours">>;
/**
 * `joined`: the person lets the personal space use it (the cross-space switch). `live`: it is open here, so its line is read now and not only kept.
 * `unread`: it is, and did not answer when it was asked again just now, so its line is still the one that was kept.
 */
export interface ElsewhereProject { project_id: string; title: string; joined: boolean; live: boolean; unread?: true; line: ElsewhereLine | null }
/** `all`: the projects that are not joined too, for the person who chooses among them. `fresh`: read the open ones again first; else what was kept is answered at once. */
export interface ElsewhereReadRequest { all?: boolean; fresh?: boolean }
/** `everything`: every project is joined, those to come as well, so none can be left out by itself. `others`: how many are not joined; only the person is told. */
export interface ElsewhereReadResult { everything: boolean; projects: ElsewhereProject[]; others?: number }

const text = { type: "string" } as const, step = { title: text, subjects: { type: "array", items: ACTION_SUBJECT_SCHEMA }, item_id: text, matter: text, other: text, open: { anyOf: [{ type: "null" }, { type: "object", properties: { surface: text, id: { anyOf: [{ type: "null" }, text] }, title: text, view: text }, required: ["surface", "id", "title"] }] } } as const;
const LINE_SCHEMA = { type: "object", properties: { read_at: text, waiting: { type: "integer" }, yours: { type: "integer" }, partial: { const: true }, about: text,
  past: { anyOf: [{ type: "null" }, { type: "object", properties: { title: text, at: text }, required: ["title", "at"] }] },
  now: { anyOf: [{ type: "null" }, { type: "object", properties: { ...step, said: text, source: { type: "object", properties: { icon: text, title: text }, required: ["icon", "title"] }, reason: { type: "object", properties: { code: text }, required: ["code"] } }, required: ["title", "reason", "open"] }] },
  rows: { type: "array", items: { type: "object", properties: { ...step, way: { type: "object", properties: { code: text }, required: ["code"] } }, required: ["title", "way", "open"] } } },
  required: ["read_at", "past", "now", "rows"] } as const;

const forPages = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, audiences: ["user", "plugin", "workflow"] } });
/** A project as an object of the personal space: what a brief there names as the source of a sentence. */
export const PROJECT_KIND = "project";
export interface JoinedProjectNames { projects: { project_id: string; title: string }[] }

/** The one way a line of matters is read from outside its project (S-mainline-own-line): in the personal space, by the person or their own Assistant, to look at only. */
export const elsewhereActions = {
  read: { capability_id: "mainline.elsewhere.read", operation: "query", action: { scope: "project", scheduling: "concurrent", kind: "query", effect: "read", subject_kinds: [], plugin: false,
    title: "View work items of joined projects", description: "Personal space only. Read what waits for the person, what is under way and what has a day in the projects they joined to the personal space, only the first few of each, so there may be more than is listed. Look only: to answer or change something, the person goes to that project. read_at says when a line was read; a project with no line has not been read yet. Pass fresh to read open projects again; unread means one did not answer and its line is the one kept before. planned means the day is when the person means to do it, not a deadline.",
    audiences: ["user", "agent"], permissions: [MAINLINE_READ_PERMISSION],
    result_items: { list: "projects", id: "project_id", title: "title" },
    input_schema: inputSchemaFor<ElsewhereReadRequest>()({ type: "object", properties: { all: { type: "boolean" }, fresh: { type: "boolean" } } } as const),
    output_schema: { type: "object", properties: { everything: { type: "boolean" }, others: { type: "integer" }, projects: { type: "array", items: { type: "object", properties: { project_id: text, title: text, joined: { type: "boolean" }, live: { type: "boolean" }, unread: { const: true }, line: { anyOf: [{ type: "null" }, LINE_SCHEMA] } }, required: ["project_id", "title", "joined", "live", "line"] } } }, required: ["everything", "projects"] } } } as ActionDefinition<ElsewhereReadRequest, ElsewhereReadResult>,
  /** Only their names: for a plugin there that has the Assistant work for it (`agent:run`), whose rounds read the overviews of these projects. */
  joined: { capability_id: "mainline.elsewhere.joined", operation: "query", action: { scope: "project", scheduling: "concurrent", kind: "query", effect: "read", subject_kinds: [],
    title: "List joined projects", description: "Personal space only. List the names of the projects the person joined to it, which the rounds an Agent runs there read overviews of. Nothing else of them.",
    audiences: ["user", "plugin"], permissions: ["agent:run"], input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} } as const),
    output_schema: { type: "object", properties: { projects: { type: "array", items: { type: "object", properties: { project_id: text, title: text }, required: ["project_id", "title"] } } }, required: ["projects"] } } } as ActionDefinition<Record<string, never>, JoinedProjectNames>,
  /** A joined project by its id: its name and nothing in it, so not for a model, which would take it for an empty project. */
  project: forPages(defineSubjectContextAction("mainline.elsewhere.project", PROJECT_KIND, "project", [])),
};
