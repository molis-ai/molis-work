import { inputSchemaFor } from "../platform/action-types-meta.js";
import { ACTION_SUBJECT_SCHEMA, type ActionDefinition, type ActionSubject } from "../platform/actions.js";
import { MAINLINE_ARRANGE_PERMISSION, MAINLINE_READ_PERMISSION } from "./mainline.js";

/**
 * How two matters of the person bear on each other (decision 128, specs/work-mainline/contract-design.md §11). There are five ways, by what the
 * person can do about it: put one after the other, settle who goes first, look at what changed, put two things together, or nothing. Why two
 * matters are related has no such list: it is a reason with its evidence. The platform finds them from what was done to which object, whichever
 * plugin's it is; `system.mainline` answers these actions.
 */
export const RELATION_KINDS = ["order", "contention", "affected", "together", "related"] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

/**
 * What the platform saw. `waits`: b's conversation is queued behind a's; `both_change`: both are changing the same thing; `basis_changed`: what
 * b was made from changed in a afterwards; `both_use`: both hold or use the same thing; `opened_together`: the person had a thing of each before them
 * within half an hour, on several days; `goes_along`: whenever a thing in a was changed, one in b was as well, and this time it was not. `read` it did not see: an assistant read both and says why in its own words, with what is written in each.
 */
export const RELATION_REASONS = ["waits", "both_change", "basis_changed", "both_use", "opened_together", "goes_along", "read"] as const;
export type RelationReasonCode = (typeof RELATION_REASONS)[number];

/** A project of the person's own, by its name now. */
export interface RelationProject { project_id: string; title: string }
/** `project`: another project's matter, looked at from the personal space (§14 of the contract design): what is done about it is done there. */
export interface RelationMatter { item_id: string; title: string; project?: RelationProject }
/**
 * Who did what to the thing, for which matter. `wants`: it was about to change it and stopped, for the person to say which goes first. `conversation`: an AI's, whichever it was; `matter`: the thing is simply in it. `by`: that conversation, with
 * the name it has now; left out where whoever asks may not read it.
 */
export interface RelationEvidence { who: "person" | "conversation" | "matter"; item_id: string; did: "changed" | "used" | "holds" | "waits" | "wants"; at?: string; by?: ActionSubject & { title: string } }

/** What stands in one of the two, word for word: `quote` is a sentence of the thing, `mark` the few words in it to hold against the other's. */
export interface RelationPart { item_id: string; subject: ActionSubject & { title: string }; quote: string; mark: string; open?: { surface: string; id: string } }

/**
 * A thing that goes together with one of the other matter by habit. `times`: when it was before the person, or was changed, the latest few, the earliest
 * first; null where it was not, that time.
 */
export interface RelationHabitThing { item_id: string; subject: ActionSubject & { title: string }; times: (string | null)[] }

export interface Relation {
  /** The same for as long as what it rests on is the same: put away, it does not come back; once that changes it is another one. */
  relation_id: string;
  kind: RelationKind;
  /** `order`: `a` goes first. `affected`: `a` changed it and `b` rests on it. Otherwise neither comes first. */
  a: RelationMatter;
  b: RelationMatter;
  /** The thing it is about; a wait is about none, and an order the person made may stand without: the thing is gone, or cannot be read. */
  reason: { code: RelationReasonCode; subject?: ActionSubject & { title: string }; words?: string };
  evidence: RelationEvidence[];
  /** With `read`, while it is open: what is written in `a` and in `b`. Told only as long as both still say so. */
  read?: { at: string; parts: [RelationPart, RelationPart] };
  /**
   * With `opened_together` and `goes_along`: the thing in `a` and the one in `b`, and on how many days they went together. `now`: the one in `a` was
   * changed then, and since then the other was not. Told to the person alone.
   */
  habit?: { days: number; things: [RelationHabitThing, RelationHabitThing]; now?: string };
  found_by: "platform" | "assistant";
  /** `fact`: it stands already and nobody is asked; `open`: for the person to settle; `linked`: they put one after the other. */
  state: "fact" | "open" | "linked";
  /** A linked order whose first matter is done: it is the other one's turn. */
  first_done?: true;
}

/**
 * A stretch of the work records that was not there to look at, so that "nothing found" is not read as "not related". `off`: the person does not
 * let them be used; `paused`: none were being kept; `lost` and `expired`: that stretch is gone. `unread`: a relation is left out because what it is
 * about could not be read just now, which is not the same as being kept from the caller: that is never said. `asleep`: one was found with a matter of
 * these projects, and they are not open, so whether it still stands is not known.
 */
export interface RelationsMissing { code: "off" | "paused" | "lost" | "expired" | "unread" | "asleep"; from?: string; to?: string; projects?: RelationProject[] }

/**
 * One thing done to one object, whatever kind of record said so. `session`: the conversation that did it; absent, the person themself. `changed`: it
 * has a new version since; `used`: an AI was given it; `other`: something was done about it that left it as it was, as far as is known (put into a
 * matter, marked as read, a round begun), so it only says that whoever did it went on.
 */
export interface ObjectTouch { readonly at: string; readonly session?: string; readonly did: "changed" | "used" | "other"; readonly subject: ActionSubject; readonly version?: string }
/** What the work records hold of it (`horizontal/observation`), and what of them was not there. */
export interface ObjectTouches { readonly touches: readonly ObjectTouch[]; readonly missing: readonly RelationsMissing[] }

/**
 * An object the person had before them in the minute that begins at `at`: where it stood and its id there, as its own plugin says it opens, and for how
 * many seconds. Never its name or anything in it. Read to find what they use together, and given to nobody but the person themself.
 */
export interface ObjectView { readonly at: string; readonly surface: string; readonly id: string; readonly seconds: number }

/** `also`: these as well, by their id, whatever else is told between the same two. */
export interface RelationsFindRequest { item_id?: string; subject?: ActionSubject; also?: string[]; /** Asked for by the person's own page alone: what is in other projects is read again to tell them. */ across?: boolean }
/**
 * `since`: from when on the records were looked at. `also`: those asked for by id that stand, an answered order too. `free`: those of them a
 * conversation stopped for before a change, where nothing is in its way any more and it has not gone on: `by` is that conversation. `across`: those
 * with a matter of another project, for the person alone.
 */
export interface RelationsFindResult { relations: Relation[]; since: string; missing: RelationsMissing[]; also?: Relation[]; free?: { relation_id: string; by: ActionSubject }[]; across?: { relations: Relation[]; missing: RelationsMissing[] } }
export interface RelationDecideRequest {
  relation_id: string;
  /**
   * `first`: the matter named in `first` goes before the other, also before one the person had chosen to do first until then: what they say last holds.
   * `dismiss`: seen, or not wanted, an order the person made too: neither goes first then. `join`: of two things that are used together, the other
   * matter's goes into the one named in `into` as well, and stays where it is.
   */
  choice: "first" | "dismiss" | "join";
  first?: string;
  into?: string;
}
export interface RelationDecideResult { relation_id: string; state: "linked" | "dismissed" | "joined" }
export interface RelationUndoRequest { relation_id: string }

/** What an assistant may say of two matters: the kinds that ask something of the person, but for `together`, which is found from habit. */
export const SUGGESTED_KINDS = ["order", "contention", "affected"] as const satisfies readonly RelationKind[];
/** Why, in a phrase: a row shows its beginning, the two at the front show all of it. */
export const RELATION_WORDS_CHARS = 160;
/** `subject`: a thing in that matter. */
export type RelationSuggestPart = Pick<RelationPart, "item_id" | "quote" | "mark"> & { subject: ActionSubject };
/** `order`: `a` goes first. `words`: why, in a phrase that fits at the end of a row. */
export interface RelationSuggestRequest { kind: (typeof SUGGESTED_KINDS)[number]; words: string; a: RelationSuggestPart; b: RelationSuggestPart }
/** `settled`: the person has answered it before, and both still say the same; they are not asked again. */
export interface RelationSuggestResult { relation_id: string; state: "open" | "settled" }
export type RelationWithdrawRequest = RelationUndoRequest;

/** The stage of a check that is not a matter being read (then it is that one's `item_id`). */
export const RELATIONS_COMPARING = "compare";
/**
 * `checked`: how many matters were read. `compared`: whether two of them had something in them to compare; else no model was asked. `found`: how many
 * relations this check found are told now. `unread`: the matters something of which could not be read just now, or is not given to a model; without a name where that could not be read either.
 * In the personal space the open ones of the projects joined to it are read as well: `projects` are those, `asleep` the joined ones that are not open and were left as they are, `refused` those that did not answer, `withheld` those where the person does not let their Assistant read.
 */
export interface RelationsCheckResult { checked: number; compared: boolean; found: number; unread: { item_id: string; title?: string; project?: RelationProject }[]; projects?: RelationProject[]; asleep?: RelationProject[]; refused?: RelationProject[]; withheld?: RelationProject[] }

const id = { type: "string", minLength: 1, maxLength: 200 } as const, at = { type: "string", minLength: 1, maxLength: 64 } as const;
const project = { type: "object", properties: { project_id: id, title: { type: "string" } }, required: ["project_id", "title"] } as const, projects = { type: "array", items: project } as const;
const matter = { type: "object", properties: { item_id: id, title: { type: "string" }, project }, required: ["item_id", "title"] } as const;
const named = { ...ACTION_SUBJECT_SCHEMA, properties: { ...ACTION_SUBJECT_SCHEMA.properties, title: { type: "string" } }, required: ["kind", "id", "title"] } as const;
const RELATION_SCHEMA = { type: "object", properties: { relation_id: id, kind: { enum: RELATION_KINDS }, a: matter, b: matter,
  reason: { type: "object", properties: { code: { enum: RELATION_REASONS }, subject: named, words: { type: "string" } }, required: ["code"] },
  habit: { type: "object", properties: { days: { type: "integer" }, things: { type: "array", minItems: 2, maxItems: 2, items: { type: "object", properties: { item_id: id, subject: named, times: { type: "array", items: { anyOf: [at, { type: "null" }] } } }, required: ["item_id", "subject", "times"] } }, now: at }, required: ["days", "things"] },
  read: { type: "object", properties: { at, parts: { type: "array", minItems: 2, maxItems: 2, items: { type: "object", properties: { item_id: id, subject: named, quote: { type: "string" }, mark: { type: "string" }, open: { type: "object", properties: { surface: id, id: { type: "string" } }, required: ["surface", "id"] } }, required: ["item_id", "subject", "quote", "mark"] } } }, required: ["at", "parts"] },
  evidence: { type: "array", items: { type: "object", properties: { who: { enum: ["person", "conversation", "matter"] }, item_id: id, did: { enum: ["changed", "used", "holds", "waits", "wants"] }, at, by: named }, required: ["who", "item_id", "did"] } },
  found_by: { enum: ["platform", "assistant"] }, state: { enum: ["fact", "open", "linked"] }, first_done: { const: true } },
  required: ["relation_id", "kind", "a", "b", "reason", "evidence", "found_by", "state"] } as const;

const MISSING_SCHEMA = { type: "array", items: { type: "object", properties: { code: { enum: ["off", "paused", "lost", "expired", "unread", "asleep"] }, from: at, to: at, projects }, required: ["code"] } } as const;

const SUGGEST_PART = { type: "object", properties: { item_id: id, subject: ACTION_SUBJECT_SCHEMA,
  quote: { type: "string", minLength: 1, maxLength: 600, description: "One sentence of that thing, copied word for word." }, mark: { type: "string", minLength: 1, maxLength: 80, description: "The few words inside quote that matter, copied word for word." } }, required: ["item_id", "subject", "quote", "mark"] } as const;

/** No plugin is offered any of them: what the person is working on is told to a plugin only through `context.*` (S-plugin-context). `theirs`: some of it is told to nobody but the person. */
const metadata = { scope: "project" as const, scheduling: "concurrent" as const, subject_kinds: [], plugin: false as const };
const byId = inputSchemaFor<RelationUndoRequest>()({ type: "object", properties: { relation_id: id }, required: ["relation_id"] } as const), justId = { type: "object", properties: { relation_id: id }, required: ["relation_id"] } as const;
const theirs = { person_only: true as const }, settles = { ...metadata, kind: "operation" as const, effect: "local_write" as const, audiences: ["user" as const, "agent" as const], permissions: [MAINLINE_ARRANGE_PERMISSION] };

export const relationActions = {
  find: { capability_id: "relations.find", operation: "query", action: { ...metadata, ...theirs,
    title: "Find how work items are related", description: "Find which open work items wait for each other, change the same thing, rest on something that changed since, or use the same thing, with the evidence, and what an assistant suggested from reading them (reason read). Give item_id or subject to ask about one. missing names records that could not be looked at: then no result does not mean unrelated.",
    kind: "query", effect: "read", audiences: ["user", "agent", "workflow", "mcp"], permissions: [MAINLINE_READ_PERMISSION],
    result_items: { list: "relations", id: "relation_id" },
    input_schema: inputSchemaFor<RelationsFindRequest>()({ type: "object", properties: { item_id: id, subject: ACTION_SUBJECT_SCHEMA, also: { type: "array", maxItems: 100, items: id, description: "Relations to tell by their id besides, also when another one is told between the same two." }, across: { type: "boolean", description: "Only for the page of the person's personal space; nothing is told to anyone else." } } } as const),
    output_schema: { type: "object", properties: { relations: { type: "array", items: RELATION_SCHEMA }, since: at, also: { type: "array", items: RELATION_SCHEMA }, free: { type: "array", items: { type: "object", properties: { relation_id: id, by: ACTION_SUBJECT_SCHEMA }, required: ["relation_id", "by"] } },
      missing: MISSING_SCHEMA, across: { type: "object", properties: { relations: { type: "array", items: RELATION_SCHEMA }, missing: MISSING_SCHEMA }, required: ["relations", "missing"] } }, required: ["relations", "since", "missing"] } } } as ActionDefinition<RelationsFindRequest, RelationsFindResult>,
  decide: { capability_id: "relations.decide", operation: "command", action: { ...settles, ...theirs,
    title: "Settle how two work items are related", description: "Record the person's answer to one relation from relations.find: put one work item before the other (choice first, with its item_id in first; an order they set can be turned round the same way), or put the relation away (dismiss). join answers what only the person is shown. Use only when the person says so. Refused once what it rests on has changed.",
    input_schema: inputSchemaFor<RelationDecideRequest>()({ type: "object", properties: { relation_id: id, choice: { enum: ["first", "dismiss", "join"] }, first: id, into: id }, required: ["relation_id", "choice"] } as const),
    output_schema: { type: "object", properties: { relation_id: id, state: { enum: ["linked", "dismissed", "joined"] } }, required: ["relation_id", "state"] },
    undo: { capability_id: "relations.undo", input: { relation_id: "relation_id" } } } } as ActionDefinition<RelationDecideRequest, RelationDecideResult>,
  undo: { capability_id: "relations.undo", operation: "command", action: { ...settles, ...theirs,
    title: "Take back a relation answer", description: "Take back what was settled with relations.decide: the order no longer holds, or the relation is shown again while it still stands.",
    input_schema: byId, output_schema: justId } } as ActionDefinition<RelationUndoRequest, RelationUndoRequest>,
  suggest: { capability_id: "relations.suggest", operation: "command", action: { ...settles, audiences: ["agent" as const],
    title: "Suggest how two work items are related", description: "Tell the person that two of their open work items bear on each other, when you read it in what is in them and nothing else shows it: one has to wait for something the other settles (order, a goes first), both need the same thing at the same time (contention), or what they say does not agree (affected). words is why, in a short phrase in the person's language. For each, name a thing that is in that work item and copy the sentence. It is shown to them once and goes away by itself when either sentence changes. state settled means they answered it before.",
    input_schema: inputSchemaFor<RelationSuggestRequest>()({ type: "object", properties: { kind: { enum: SUGGESTED_KINDS }, words: { type: "string", minLength: 1, maxLength: RELATION_WORDS_CHARS }, a: SUGGEST_PART, b: SUGGEST_PART }, required: ["kind", "words", "a", "b"] } as const),
    output_schema: { type: "object", properties: { relation_id: id, state: { enum: ["open", "settled"] } }, required: ["relation_id", "state"] },
    undo: { capability_id: "relations.withdraw", input: { relation_id: "relation_id" } } } } as ActionDefinition<RelationSuggestRequest, RelationSuggestResult>,
  withdraw: { capability_id: "relations.withdraw", operation: "command", action: { ...settles,
    title: "Take back a suggested relation", description: "Take back what was suggested with relations.suggest. An order the person made from it stays.",
    input_schema: byId, output_schema: justId } } as ActionDefinition<RelationWithdrawRequest, RelationWithdrawRequest>,
  check: { capability_id: "relations.check", operation: "command", action: { ...settles, ...theirs, audiences: ["user" as const], execution: { cost: "metered" as const }, permissions: [MAINLINE_ARRANGE_PERMISSION, "model:invoke"],
    title: "Check how work items are related", description: "Have the assistant read what is in the open work items and suggest how they bear on each other. In the personal space, also in those of the joined projects that are open, to read only. Uses the text model once. Runs only when the person asks for it.",
    input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} } as const),
    output_schema: { type: "object", properties: { checked: { type: "integer" }, compared: { type: "boolean" }, found: { type: "integer" }, unread: { type: "array", items: { ...matter, required: ["item_id"] } }, projects, asleep: projects, refused: projects, withheld: projects }, required: ["checked", "compared", "found", "unread"] } } } as ActionDefinition<Record<string, never>, RelationsCheckResult>,
};
