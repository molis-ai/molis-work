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
 * b was made from changed in a afterwards; `both_use`: both hold or use the same thing.
 */
export const RELATION_REASONS = ["waits", "both_change", "basis_changed", "both_use"] as const;
export type RelationReasonCode = (typeof RELATION_REASONS)[number];

export interface RelationMatter { item_id: string; title: string }
/**
 * Who did what to the thing, for which matter. `conversation`: an AI's, whichever it was; `matter`: the thing is simply in it. `by`: that conversation, with
 * the name it has now; left out where whoever asks may not read it.
 */
export interface RelationEvidence { who: "person" | "conversation" | "matter"; item_id: string; did: "changed" | "used" | "holds" | "waits"; at?: string; by?: ActionSubject & { title: string } }

export interface Relation {
  /** The same for as long as what it rests on is the same: put away, it does not come back; once that changes it is another one. */
  relation_id: string;
  kind: RelationKind;
  /** `order`: `a` goes first. `affected`: `a` changed it and `b` rests on it. Otherwise neither comes first. */
  a: RelationMatter;
  b: RelationMatter;
  /** The thing it is about; a wait is about none, and an order the person made may stand without: the thing is gone, or cannot be read. */
  reason: { code: RelationReasonCode; subject?: ActionSubject & { title: string } };
  evidence: RelationEvidence[];
  found_by: "platform";
  /** `fact`: it stands already and nobody is asked; `open`: for the person to settle; `linked`: they put one after the other. */
  state: "fact" | "open" | "linked";
  /** A linked order whose first matter is done: it is the other one's turn. */
  first_done?: true;
}

/**
 * A stretch of the work records that was not there to look at, so that "nothing found" is not read as "not related". `off`: the person does not
 * let them be used; `paused`: none were being kept; `lost` and `expired`: that stretch is gone. `unread`: a relation is left out because what it is
 * about could not be read just now, which is not the same as being kept from the caller: that is never said.
 */
export interface RelationsMissing { code: "off" | "paused" | "lost" | "expired" | "unread"; from?: string; to?: string }

/**
 * One thing done to one object, whatever kind of record said so. `session`: the conversation that did it; absent, the person themself. `changed`: it
 * has a new version since; `used`: an AI was given it; `other`: something was done about it that left it as it was, as far as is known (put into a
 * matter, marked as read, a round begun), so it only says that whoever did it went on.
 */
export interface ObjectTouch { readonly at: string; readonly session?: string; readonly did: "changed" | "used" | "other"; readonly subject: ActionSubject; readonly version?: string }
/** What the work records hold of it (`horizontal/observation`), and what of them was not there. */
export interface ObjectTouches { readonly touches: readonly ObjectTouch[]; readonly missing: readonly RelationsMissing[] }

export interface RelationsFindRequest { item_id?: string; subject?: ActionSubject }
/** `since`: from when on the records were looked at. */
export interface RelationsFindResult { relations: Relation[]; since: string; missing: RelationsMissing[] }
export interface RelationDecideRequest {
  relation_id: string;
  /**
   * `first`: the matter named in `first` goes before the other, also before one the person had chosen to do first until then: what they say last holds.
   * `dismiss`: seen, or not wanted, an order the person made too: neither goes first then.
   */
  choice: "first" | "dismiss";
  first?: string;
}
export interface RelationDecideResult { relation_id: string; state: "linked" | "dismissed" }
export interface RelationUndoRequest { relation_id: string }

const id = { type: "string", minLength: 1, maxLength: 200 } as const, at = { type: "string", minLength: 1, maxLength: 64 } as const;
const matter = { type: "object", properties: { item_id: id, title: { type: "string" } }, required: ["item_id", "title"] } as const;
const named = { ...ACTION_SUBJECT_SCHEMA, properties: { ...ACTION_SUBJECT_SCHEMA.properties, title: { type: "string" } }, required: ["kind", "id", "title"] } as const;
const RELATION_SCHEMA = { type: "object", properties: { relation_id: id, kind: { enum: RELATION_KINDS }, a: matter, b: matter,
  reason: { type: "object", properties: { code: { enum: RELATION_REASONS }, subject: named }, required: ["code"] },
  evidence: { type: "array", items: { type: "object", properties: { who: { enum: ["person", "conversation", "matter"] }, item_id: id, did: { enum: ["changed", "used", "holds", "waits"] }, at, by: named }, required: ["who", "item_id", "did"] } },
  found_by: { const: "platform" }, state: { enum: ["fact", "open", "linked"] }, first_done: { const: true } },
  required: ["relation_id", "kind", "a", "b", "reason", "evidence", "found_by", "state"] } as const;

/** No plugin is offered any of them: what the person is working on is told to a plugin only through `context.*` (S-plugin-context). */
const metadata = { scope: "project" as const, scheduling: "concurrent" as const, subject_kinds: [], plugin: false as const };
const settles = { ...metadata, kind: "operation" as const, effect: "local_write" as const, audiences: ["user" as const, "agent" as const], permissions: [MAINLINE_ARRANGE_PERMISSION] };

export const relationActions = {
  find: { capability_id: "relations.find", operation: "query", action: { ...metadata,
    title: "Find how work items are related", description: "Find which open work items wait for each other, change the same thing, rest on something that changed since, or use the same thing, with the evidence. Give item_id or subject to ask about one. missing names records that could not be looked at: then no result does not mean unrelated.",
    kind: "query", effect: "read", audiences: ["user", "agent", "workflow", "mcp"], permissions: [MAINLINE_READ_PERMISSION],
    result_items: { list: "relations", id: "relation_id" },
    input_schema: inputSchemaFor<RelationsFindRequest>()({ type: "object", properties: { item_id: id, subject: ACTION_SUBJECT_SCHEMA } } as const),
    output_schema: { type: "object", properties: { relations: { type: "array", items: RELATION_SCHEMA }, since: at,
      missing: { type: "array", items: { type: "object", properties: { code: { enum: ["off", "paused", "lost", "expired", "unread"] }, from: at, to: at }, required: ["code"] } } }, required: ["relations", "since", "missing"] } } } as ActionDefinition<RelationsFindRequest, RelationsFindResult>,
  decide: { capability_id: "relations.decide", operation: "command", action: { ...settles,
    title: "Settle how two work items are related", description: "Record the person's answer to one relation from relations.find: put one work item before the other (choice first, with its item_id in first; an order they set can be turned round the same way), or put the relation away (dismiss). Use only when the person says so. Refused once what it rests on has changed.",
    input_schema: inputSchemaFor<RelationDecideRequest>()({ type: "object", properties: { relation_id: id, choice: { enum: ["first", "dismiss"] }, first: id }, required: ["relation_id", "choice"] } as const),
    output_schema: { type: "object", properties: { relation_id: id, state: { enum: ["linked", "dismissed"] } }, required: ["relation_id", "state"] },
    undo: { capability_id: "relations.undo", input: { relation_id: "relation_id" } } } } as ActionDefinition<RelationDecideRequest, RelationDecideResult>,
  undo: { capability_id: "relations.undo", operation: "command", action: { ...settles,
    title: "Take back a relation answer", description: "Take back what was settled with relations.decide: the order no longer holds, or the relation is shown again while it still stands.",
    input_schema: inputSchemaFor<RelationUndoRequest>()({ type: "object", properties: { relation_id: id }, required: ["relation_id"] } as const),
    output_schema: { type: "object", properties: { relation_id: id }, required: ["relation_id"] } } } as ActionDefinition<RelationUndoRequest, RelationUndoRequest>,
};
