import { ACTION_SUBJECT_SCHEMA, type ActionDefinition, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { arraySchema as array, createActionDefinition, defineSelfRunningAction, nullableSchema, objectSchema as object, recurrenceTimingSchema } from "@molis-ai/molis-work-plugin-sdk";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { BRIEF_KIND, ISSUE_LENGTHS, type IssueFacts, type IssueKind, type IssueProblem, type PrivateRead, type Rhythm } from "./model.js";

const READ = ["work-brief:read"], WRITE = ["work-brief:read", "work-brief:write"];
const id = { type: "string", minLength: 1, maxLength: 200 } as const, words = { type: "string", minLength: 1, pattern: "\\S" } as const, loose = { type: "object" } as const, stamp = { type: "string" } as const;

export interface RhythmView extends Rhythm { kind: IssueKind; /** Null while it is off. */ next_at: string | null }
/** One line of the list: an issue as it reads, without its body. */
export interface IssueLine { brief_id: string; revision: number; title: string; written_at: string; issue: IssueFacts; opening: string | null }
/** An issue that is being written, or was not. `doing`: the source it looks something up at now, by the platform's record of its steps. */
export interface RunLine { run_id: string; rhythm_id: string; kind: IssueKind; title: string; due_at: string; asked: "due" | "now"; state: "writing" | "failed"; work_id: string | null; problem: IssueProblem | null;
  looked?: readonly { name: OwnedTextRef; state: "reading" | "read" | "failed" }[] }
export interface MissedLine { rhythm_id: string; kind: IssueKind; due_at: string }
export interface IssuesView { rhythms: RhythmView[]; reads: { permission: PrivateRead; held: boolean }[]; runs: RunLine[]; missed: MissedLine[]; latest: IssueLine[]; issues: Page<IssueLine> }

const rhythmFields = {
  repeat: { ...recurrenceTimingSchema, title: "When", title_text: { key: "work-brief.rhythm.field.when" }, description: "When an issue is written, by this rule. time_zone null follows the clock of the computer it runs on." },
  length: { enum: ISSUE_LENGTHS, title: "How long", title_text: { key: "work-brief.rhythm.field.length" }, description: "three: three sentences. page: one page in parts." },
  focus: { type: "string", title: "Anything to watch for", title_text: { key: "work-brief.rhythm.field.focus" }, description: "What the person wants to hear of most, in their own words, unchanged. Empty for nothing in particular." },
  enabled: { type: "boolean", title: "On", title_text: { key: "work-brief.rhythm.field.enabled" }, description: "Whether issues are written at those times. Off keeps it as it is." },
} as const;
const CHANGED = { invalidates: ["self", "overview"], subject_kinds: [] } as const;
const PEOPLE = { audiences: ["user", "agent", "mcp"] } as const;

export const issueActions = {
  read: createActionDefinition<{ rhythm_id?: string; cursor?: string | null; page_size?: number }, IssuesView>("work-brief.issues.list", "query", { title: "定时简报", description:
    "List the briefs written at the times the person set (issues), the newest first, one page at a time, with when they are written (rhythms), the ones being written or not written, and the times missed. Read an issue with work-brief.briefs.get and its brief_id.",
    audiences: ["user", "agent", "plugin", "mcp"], permissions: READ, subject_kinds: [BRIEF_KIND], scheduling: "concurrent", input_schema: object({ rhythm_id: id, cursor: nullableSchema(stamp), page_size: { type: "integer", minimum: 1 } }, []),
    output_schema: object({ rhythms: array(loose), reads: array(loose), runs: array(loose), missed: array(loose), latest: array(loose), issues: object({ items: array(loose), next_cursor: nullableSchema(stamp) }) }) }),
  save: createActionDefinition<Partial<Pick<Rhythm, "rhythm_id" | "length" | "focus" | "enabled">> & { repeat?: Rhythm["timing"] }, { rhythm: RhythmView }>("work-brief.rhythms.save", "local_write", { title: "设置定时简报", description:
    "Set when a brief is written by itself, how long it is and what to watch for. Without rhythm_id it adds one and needs repeat and length; with it, only the given fields change, from the next issue on. A space can have several, such as a daily and a weekly one, each following its own last issue. At each time the Assistant reads this project, and the private content the person let Work Brief read, and writes one issue. Times missed are not made up.",
    ...PEOPLE, ...CHANGED, permissions: WRITE, input_schema: object({ rhythm_id: id, ...rhythmFields }, []), output_schema: object({ rhythm: loose }) }),
  setEnabled: createActionDefinition<{ rhythm_id: string; enabled: boolean }, { rhythm: RhythmView }>("work-brief.rhythms.enabled", "local_write", { title: "停用或打开定时简报", description:
    "Turn one of the times a brief is written at off or on again. Off, an issue being written for it is stopped and not kept. Issues already written stay.", audiences: ["user", "agent", "workflow", "mcp"], ...CHANGED, permissions: WRITE,
    input_schema: object({ rhythm_id: id, enabled: { type: "boolean" } }), output_schema: object({ rhythm: loose }) }),
  remove: createActionDefinition<{ rhythm_id: string }, { deleted: true }>("work-brief.rhythms.delete", "local_write", { title: "删掉一条定时", description:
    "Remove one of the times a brief is written at. Issues already written stay. work-brief.rhythms.save with the same rhythm_id and all fields brings it back.", ...PEOPLE, ...CHANGED, permissions: WRITE, input_schema: object({ rhythm_id: id }), output_schema: object({ deleted: { const: true } }) }),
  running: defineSelfRunningAction("work-brief.rhythms.running", "会自己写的简报", READ),
  write: createActionDefinition<{ rhythm_id: string }, { run: RunLine }>("work-brief.issues.write", "local_write", { title: "现在写一期", description:
    "Have the Assistant write one issue of this rhythm now, in a conversation of its own, from where its last issue ended. Its times stay as they are. Answers once it has started.", ...PEOPLE, ...CHANGED, permissions: WRITE,
    scheduling: "concurrent", execution: { cost: "metered" }, input_schema: object({ rhythm_id: id }), output_schema: object({ run: loose }) }),
  stop: createActionDefinition<{ run_id: string }, { stopped: boolean }>("work-brief.issues.stop", "local_write", { title: "停下正在写的一期", description: "Stop an issue that is being written. What it had is not kept.", ...PEOPLE, ...CHANGED, permissions: WRITE,
    scheduling: "concurrent", input_schema: object({ run_id: id }), output_schema: object({ stopped: { type: "boolean" } }) }),
  /** Only the round that writes an issue can call it: the platform gives it that one command and fills in `run_id`. */
  take: createActionDefinition<IssueDraft, { kept: true }>("work-brief.issues.hand-in", "local_write", { title: "交一期简报", description: [
    "Hand in the issue this round was opened to write.",
    "`claims` are its sentences, the most important change first. Each tells one change within the period in a sentence that stands on its own, in the language of the request, and names in `cites` the objects it was read from, with kind and id exactly as their readers gave them. A sentence without cites is kept and shown as having no source.",
    "For three sentences, give at most three claims. For a page, begin with one that sums it up, then group the others, giving a short heading in `section` with the first sentence of each group.",
    "The page itself shows the period, each sentence's sources and what could not be read, so none of that belongs in the text. Neither do numbering or lists.",
    "When everything was read and nothing changed in the period, give an empty `claims`.",
    "Set `catch_up` on a sentence about the earlier time the request asks to make up for.",
    "`next` holds at most three things the person could pick up now, each with why now and the object it is about.",
  ].join(" "), audiences: ["agent"], permissions: WRITE, subject_kinds: [], scheduling: "concurrent", invalidates: ["self"],
    input_schema: object({ run_id: id, claims: array(object({ text: words, cites: array(ACTION_SUBJECT_SCHEMA), section: words, catch_up: { type: "boolean" } }, ["text"])),
      next: { ...array(object({ text: words, why: words, subject: ACTION_SUBJECT_SCHEMA }, ["text", "why"])), maxItems: 3 } }, ["run_id", "claims"]), output_schema: object({ kept: { const: true } }) }),
};
export type IssueHandedIn = Omit<IssueDraft, "run_id">;
export interface IssueDraft { run_id: string; claims: { text: string; cites?: { kind: string; id: string }[]; section?: string; catch_up?: boolean }[]; next?: { text: string; why: string; subject?: { kind: string; id: string } }[] }

const wakeInput = object({ entry_key: stamp, due_at: stamp });
/** A time came, or a conversation ended: the platform wakes Work Brief, which does what is due inside an action of its own, so that it is recorded and may call others. */
export const issueWakeAction = createActionDefinition<InferActionInput<typeof wakeInput>, { taken: true }>("work-brief.times.wake", "local_write", { title: "到点写简报", description: "The platform woke Work Brief for one of its times: write what is due then.",
  audiences: ["plugin"], permissions: [...WRITE, "notifications:write"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" }, invalidates: ["self", "overview"], input_schema: wakeInput, output_schema: object({ taken: { const: true } }) });
export const ISSUE_ACTIONS: readonly ActionDefinition[] = [...Object.values(issueActions), issueWakeAction];
