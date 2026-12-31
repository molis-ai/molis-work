import { ACTION_SUBJECT_SCHEMA, type ActionDefinition, type ActionMetadata, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { arraySchema as array, createActionDefinition, defineSelfRunningAction, nullableSchema, objectSchema as object, recurrenceTimingSchema } from "@molis-ai/molis-work-plugin-sdk";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { BRIEF_KIND, ISSUE_LENGTHS, PRIVATE_READS, type IssueFacts, type IssueKind, type IssueProblem, type PrivateRead, type Rhythm, type RhythmUndo } from "./model.js";

const READ = ["work-brief:read"], WRITE = ["work-brief:read", "work-brief:write"];
const id = { type: "string", minLength: 1, maxLength: 200 } as const, words = { type: "string", minLength: 1, pattern: "\\S" } as const, loose = { type: "object" } as const, stamp = { type: "string" } as const;

export interface RhythmView extends Omit<Rhythm, "for_plugins"> { kind: IssueKind; /** Null while it is off. */ next_at: string | null;
  /** Other plugins that set it: its issues are read from only what these may read too. A name is null once one is not there any more. */ for?: { plugin_id: string; name: string | null }[] }
/** One line of the list: an issue as it reads, without its body. */
export interface IssueLine { brief_id: string; revision: number; title: string; written_at: string; issue: IssueFacts; opening: string | null }
/** An issue that is being written, or was not. `doing`: the source it looks something up at now, by the platform's record of its steps. */
export interface RunLine { run_id: string; rhythm_id: string; kind: IssueKind; title: string; due_at: string; asked: "due" | "now"; state: "writing" | "failed"; work_id: string | null; problem: IssueProblem | null; /** Its conversation stands still until the person goes on with it. */ waits?: true;
  looked?: readonly { name: OwnedTextRef; state: "reading" | "read" | "failed" | "refused" }[] }
export interface MissedLine { rhythm_id: string; kind: IssueKind; due_at: string }
export interface IssuesView { rhythms: RhythmView[]; /** The person's own content, and whether issues here are written from it. */ reads: { permission: PrivateRead; on: boolean }[]; runs: RunLine[]; missed: MissedLine[]; latest: IssueLine[]; issues: Page<IssueLine>;
  /** In the personal space: the joined projects whose overviews are read as well; null when they could not be told. */
  joined?: { project_id: string; title: string }[] | null }

const rhythmFields = {
  repeat: { ...recurrenceTimingSchema, title: "When", title_text: { key: "work-brief.rhythm.field.when" }, description: "When an issue is written, by this rule. time_zone null follows the clock of the computer it runs on." },
  length: { enum: ISSUE_LENGTHS, title: "How long", title_text: { key: "work-brief.rhythm.field.length" }, description: "three: three sentences. page: one page in parts." },
  focus: { type: "string", title: "Anything to watch for", title_text: { key: "work-brief.rhythm.field.focus" }, description: "What the person wants to hear of most, in their own words, unchanged. Empty for nothing in particular." },
  enabled: { type: "boolean", title: "On", title_text: { key: "work-brief.rhythm.field.enabled" }, description: "Whether issues are written at those times. Off keeps it as it is." },
} as const;
const rhythmWas = nullableSchema(object({ timing: recurrenceTimingSchema, length: rhythmFields.length, focus: rhythmFields.focus, enabled: rhythmFields.enabled, for_plugins: { type: "array", items: id } }));
const rhythmUndo = object({ rhythm_id: id, before: rhythmWas, after: rhythmWas });
const UNDO = { undo: { capability_id: "work-brief.rhythms.restore", input: { undo: "undo" } } } as const;
const CHANGED = { invalidates: ["self", "overview"], subject_kinds: [] } as const;
const PEOPLE = { audiences: ["user", "agent", "mcp"] } as const;
/** `define<Output>()(…)`: what an action takes is read off its schema, here and in its handler. */
const define = <O>() => <const S extends ActionSchema>(name: string, shape: "query" | "local_write", action: Omit<ActionMetadata, "kind" | "scope" | "effect" | "input_schema"> & { input_schema: S }) =>
  createActionDefinition<InferActionInput<S>, O>(`work-brief.${name}`, shape, action);

const draftSchema = object({ run_id: id, changed: { type: "boolean", description: "Whether anything is different now from what the issue before this one tells; for a first issue, whether there is anything to tell. When false the page says so by itself in one line, so `claims` and `next` stay empty." }, claims: array(object({ text: words, cites: array(ACTION_SUBJECT_SCHEMA), section: words, catch_up: { type: "boolean" } }, ["text"])),
  next: { ...array(object({ text: words, why: words, subject: ACTION_SUBJECT_SCHEMA }, ["text", "why"])), maxItems: 3 } }, ["run_id", "changed", "claims"]);

export const issueActions = {
  read: define<IssuesView>()("issues.list", "query", { title: "定时简报", description:
    "List the briefs written at the times the person set (issues), the newest first, one page at a time, with when they are written (rhythms), the ones being written or not written, and the times missed. Read an issue with work-brief.briefs.get and its brief_id.",
    audiences: ["user", "agent", "plugin", "mcp"], permissions: READ, subject_kinds: [BRIEF_KIND], scheduling: "concurrent", input_schema: object({ rhythm_id: id, cursor: nullableSchema(stamp), page_size: { type: "integer", minimum: 1 } }, []),
    output_schema: object({ rhythms: array(loose), reads: array(loose), runs: array(loose), missed: array(loose), latest: array(loose), joined: nullableSchema(array(loose)), issues: object({ items: array(loose), next_cursor: nullableSchema(stamp) }) }, ["rhythms", "reads", "runs", "missed", "latest", "issues"]) }),
  save: define<{ rhythm: RhythmView; undo?: RhythmUndo }>()("rhythms.save", "local_write", { title: "设置定时简报", description:
    "Set when a brief is written by itself, how long it is and what to watch for. Without rhythm_id it adds one and needs repeat and length; with it, only the given fields change, from the next issue on. A space can have several, such as a daily and a weekly one, each following its own last issue. At each time the Assistant reads this project, and the private content the person let Work Brief read, and writes one issue. Times missed are not made up.",
    ...PEOPLE, ...CHANGED, ...UNDO, permissions: WRITE, input_schema: object({ rhythm_id: id, ...rhythmFields }, []), output_schema: object({ rhythm: loose, undo: rhythmUndo }, ["rhythm"]) }),
  setEnabled: define<{ rhythm: RhythmView; undo?: RhythmUndo }>()("rhythms.enabled", "local_write", { title: "停用或打开定时简报", description:
    "Turn one of the times a brief is written at off or on again. Off, an issue being written for it is stopped and not kept. Issues already written stay.", audiences: ["user", "agent", "workflow", "mcp"], ...CHANGED, ...UNDO, permissions: WRITE,
    input_schema: object({ rhythm_id: id, enabled: { type: "boolean" } }), output_schema: object({ rhythm: loose, undo: rhythmUndo }, ["rhythm"]) }),
  /** What of their own content is read is the person's to say, so no AI or plugin calls it. */
  read_from: define<{ reads: IssuesView["reads"] }>()("reads.save", "local_write", { title: "定时简报读不读这类内容", description:
    "Have the scheduled briefs of this space read one kind of the person's own content, or leave it alone. Left alone, an issue being written is stopped and not kept, and later ones say it was not read.", audiences: ["user"], ...CHANGED, permissions: WRITE,
    input_schema: object({ permission: { enum: PRIVATE_READS }, on: { type: "boolean" } }), output_schema: object({ reads: array(loose) }) }),
  remove: define<{ deleted: true; undo: RhythmUndo }>()("rhythms.delete", "local_write", { title: "删掉一条定时", description:
    "Remove one of the times a brief is written at. Issues already written stay. work-brief.rhythms.save with the same rhythm_id and all fields brings it back.", ...PEOPLE, ...CHANGED, ...UNDO, permissions: WRITE, input_schema: object({ rhythm_id: id }), output_schema: object({ deleted: { const: true }, undo: rhythmUndo }) }),
  restore: define<{ restored: true }>()("rhythms.restore", "local_write", { title: "撤销对定时简报的改动", description:
    "Take back one change to a time briefs are written at, given its undo unchanged. Refused when it changed since. Issues already written stay, and one that was stopped is not written.", ...PEOPLE, ...CHANGED, permissions: WRITE,
    input_schema: object({ undo: rhythmUndo }), output_schema: object({ restored: { const: true } }) }),
  running: defineSelfRunningAction("work-brief.rhythms.running", "会自己写的简报", READ),
  write: define<{ run: RunLine }>()("issues.write", "local_write", { title: "现在写一期", description:
    "Have the Assistant write one issue of this rhythm now, in a conversation of its own, from where its last issue ended. Its times stay as they are. Answers once it has started.", ...PEOPLE, ...CHANGED, permissions: WRITE,
    scheduling: "concurrent", execution: { cost: "metered" }, input_schema: object({ rhythm_id: id }), output_schema: object({ run: loose }) }),
  stop: define<{ stopped: boolean }>()("issues.stop", "local_write", { title: "停下正在写的一期", description: "Stop an issue that is being written. What it had is not kept.", ...PEOPLE, ...CHANGED, nothing_to_undo: true, permissions: WRITE,
    scheduling: "concurrent", input_schema: object({ run_id: id }), output_schema: object({ stopped: { type: "boolean" } }) }),
  /** Only the round that writes an issue can call it: the platform gives it that one command and fills in `run_id`. */
  take: define<{ kept: true }>()("issues.hand-in", "local_write", { title: "交一期简报", description: [
    "Hand in the issue this round was opened to write. The person reads it at a glance, in large type.",
    "`claims` are its sentences, the most important change first, in the language of the request. One sentence tells one change within the period: what is different now, in everyday words, about 40 Chinese characters or 25 English words. A detail that does not change what the person would do stays in its source. Say what a stored status or level means instead of its value.",
    "`cites` names the objects a sentence was read from in this round, with kind and id exactly as their readers gave them (a `subject`, never the short `ref` that knowledge lists beside it). In the personal space, what the overview of another project says is read from that project: kind `project`, id its partition_id. A sentence without cites is kept and shown as having no source.",
    "Three sentences are the most there may be, not a number to reach, and take no `section`. For a page, begin with one that sums it up, then group the others, giving a short heading in `section` with the first sentence of each group.",
    "Say what is; what did not happen, or was not found, is not worth a sentence. Tell of the person's own work. Adding plugins, setting up this schedule and what the app did by itself are not part of it, and a project with nothing in it yet has nothing to tell.",
    "The page itself shows the period, whether it is the first issue, each sentence's sources and what could not be read, so none of that belongs in the text. Neither do numbering or lists.",
    "What still stands from the issue before this one is known to the person already: a matter that only goes on is no change, and `changed` is then false.",
    "Set `catch_up` on a sentence about the earlier time the request asks to make up for.",
    "`next` holds at most three things the person could pick up now: `text` is the action in a few words, `why` says in half a sentence why now, `subject` is the object it is about.",
  ].join(" "), audiences: ["agent"], permissions: WRITE, subject_kinds: [], scheduling: "concurrent", invalidates: ["self"],
    input_schema: draftSchema, output_schema: object({ kept: { const: true } }) }),
};
export type IssueDraft = InferActionInput<typeof draftSchema>;
export type IssueHandedIn = Omit<IssueDraft, "run_id">;


/** A time came, or a conversation ended: the platform wakes Work Brief, which does what is due inside an action of its own, so that it is recorded and may call others. */
export const issueWakeAction = define<{ taken: true }>()("times.wake", "local_write", { title: "到点写简报", description: "The platform woke Work Brief for one of its times: write what is due then.",
  audiences: ["plugin"], permissions: WRITE, subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" }, invalidates: ["self", "overview"], input_schema: object({ entry_key: stamp, due_at: stamp }), output_schema: object({ taken: { const: true } }) });
/** Tells the person of an issue that could not begin (`run_id`) or of missed times (`rhythm_id`). By itself, so that without the right to notify the rest goes on. */
export const issueTellAction = define<{ told: boolean }>()("times.tell", "local_write", { title: "告诉本人没写成或错过了", description: "Notify the person that a scheduled brief could not begin, or that its time was missed.",
  audiences: ["plugin"], permissions: [...WRITE, "notifications:write"], subject_kinds: [], scheduling: "concurrent", input_schema: object({ run_id: id, rhythm_id: id }, []), output_schema: object({ told: { type: "boolean" } }) });
export const ISSUE_ACTIONS: readonly ActionDefinition[] = [...Object.values(issueActions), issueWakeAction, issueTellAction];
