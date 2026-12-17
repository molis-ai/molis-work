import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { arraySchema as array, createActionDefinition, nullableSchema, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_SUBJECT_SCHEMA, type ActionAudience, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { InvalidateTopic, Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { BRIEF_KIND } from "./identity.js";
import { BRIEF_LIMITS, type BriefChange, type BriefEdit, type BriefProposal, type BriefRecord, type BriefVersion, type BriefVersionHead, type NextMark } from "./model.js";

export const WORK_BRIEF_READ = ["work-brief:read"], WORK_BRIEF_WRITE = ["work-brief:read", "work-brief:write"];

const text = (maxLength?: number) => ({ type: "string", minLength: 1, ...(maxLength === undefined ? {} : { maxLength }), pattern: "\\S" } as const);
const id = text(BRIEF_LIMITS.id);
const revision = { type: "integer", minimum: 1 } as const;
const versionNumber = { type: "integer", minimum: 1 } as const;
const loose = { type: "object" } as const;
const reference = object({ capability_id: text(200), provider_id: text(400) });

/** A draft as the assistant (or the person) hands it in: sentences with what they stand on, what waits for the person, and next steps. */
const draft = object({
  claims: array(object({ claim_id: id, text: text(), cites: array(ACTION_SUBJECT_SCHEMA),
    supplied_by: { enum: ["owner"] } }, ["text"])),
  attention: array(object({ subject: ACTION_SUBJECT_SCHEMA, why: text(), blocked: { type: "boolean" } }, ["subject", "why"])),
  next: array(object({ text: text(), why: text(), subject: ACTION_SUBJECT_SCHEMA,
    act: { oneOf: [object({ kind: { const: "assistant" } }), object({ kind: { const: "action" }, reference, input: loose })] } }, ["text", "why", "act"])),
}, ["claims"]);

const stamp = { type: "string" } as const;
/** The brief's head: `brief_id` and `revision` are what a command's result points at. */
const brief = object({ brief_id: id, project_id: { type: "string" }, scope: { enum: ["home", "topic"] }, title: { type: "string" }, current_version: { type: "integer", minimum: 0 },
  revision, created_at: stamp, updated_at: stamp, fixed: loose });
const version = loose, changes = array(loose);
const cursor = nullableSchema({ type: "string" } as const);
const pageFields = { cursor, page_size: { type: "integer", minimum: 1 } } as const satisfies Record<keyof PageRequest, ActionSchema>;
const pageOf = (item: ActionSchema) => object({ items: array(item), next_cursor: cursor });

type Audiences = readonly ActionAudience[];
const PEOPLE_AND_TOOLS: Audiences = ["user", "agent", "plugin", "mcp"], WRITERS: Audiences = ["user", "agent"], PERSON: Audiences = ["user"];

/** `define<Output>()(…)`: the input type comes from the schema, so no handler writes an input type of its own. */
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape,
  audiences: Audiences, input: S, output: ActionSchema,
  extra: { concurrent?: true; result?: "brief" | "brief_id"; artifact?: true; invalidates?: readonly InvalidateTopic[] } = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`work-brief.${name}`, operation, {
    title, description, audiences: [...audiences], subject_kinds: [BRIEF_KIND], input_schema: input, output_schema: output,
    permissions: [...(operation === "query" ? WORK_BRIEF_READ : WORK_BRIEF_WRITE), ...(extra.artifact ? ["artifact:write"] : [])], ...(extra.concurrent ? { scheduling: "concurrent" as const } : {}),
    ...(extra.result ? { result_subject: extra.result === "brief" ? { id: "brief.brief_id", revision: "brief.revision" } : { id: "brief_id" } } : {}),
    ...(extra.invalidates ? { invalidates: extra.invalidates } : {}),
  });

export interface BriefView {
  brief: BriefRecord | null;
  version: BriefVersion | null;
  proposal: BriefProposal | null;
  edits: BriefEdit[];
  marks: NextMark[];
  /** With `compare_with`: that version, and what differs from it to `version`. */
  compared?: BriefVersion;
  changes?: BriefChange[];
}
export interface BriefSaved { brief: BriefRecord; version: BriefVersion | null; proposal: BriefProposal | null }
export interface BriefRefreshed { brief: BriefRecord; version: BriefVersion; changed: boolean; changes: BriefChange[] }

const saved = object({ brief, version: nullableSchema(version), proposal: nullableSchema(loose) });

export const workBriefActions = {
  directoryList: defineDirectoryListAction("work-brief.directory.list", WORK_BRIEF_READ),
  list: define<Page<BriefRecord>>()("briefs.list", "简报列表",
    "List briefs and current version numbers in this partition, one page at a time. The main brief comes first, then topic briefs by most recent update.", "query", PEOPLE_AND_TOOLS, object(pageFields, []), pageOf(brief)),
  versions: define<Page<BriefVersionHead>>()("versions.list", "简报版本列表",
    "List versions of a brief in pages, newest first, with authors and pin status. Omit brief_id for this partition’s main brief.", "query", PEOPLE_AND_TOOLS,
    object({ brief_id: id, ...pageFields }, []), pageOf(loose)),
  get: define<BriefView>()("briefs.get", "读取简报",
    "Read a brief. Omit brief_id for the main brief and version for the current version. Return source status, claims and citations, attention items, next steps, manual edits, a pending proposal and step decisions. With compare_with, include that version and the differences. Recheck citations with the caller’s current access. Unreadable citations show gaps without their old titles. If there is no main brief, return brief=null.",
    "query", PEOPLE_AND_TOOLS, object({ brief_id: id, version: versionNumber, compare_with: versionNumber }, []),
    object({ brief: nullableSchema(brief), version: nullableSchema(version), proposal: nullableSchema(loose), edits: array(loose), marks: array(loose),
      compared: version, changes }, ["brief", "version", "proposal", "edits", "marks"]), { concurrent: true }),
  save: define<BriefSaved>()("briefs.save", "保存简报",
    [
      "Save a draft against the current version. Omit brief_id for the main brief (created if missing). To create a topic, set new_topic to true, supply title and omit brief_id. Retry the same payload with the same request_id for the same result. Reusing it for different input is a conflict.",
      "For each sentence in draft.claims, reuse its claim_id if retained and list supporting objects (kind and id) in cites. The caller’s access determines which titles and revisions can be saved. Missing or unreadable citations are saved with gap set to gone or unreadable. For the person’s own words without a source, set supplied_by to owner and omit cites. Other uncited claims are saved with no_basis.",
      "In draft.attention, give each subject and why it needs attention. For draft.next, use act.kind assistant to offer a handoff, or action with reference and input to prepare an action. Saving checks availability and input schema. Invalid or unavailable actions stay marked unavailable. Only the person can run a prepared action.",
      "If the draft conflicts with manual edits, keep the edits and replace any pending proposal with a new one listing each conflict in proposal.conflicts. Otherwise save a new version and clear the pending proposal.",
    ].join(" "),
    "local_write", WRITERS, object({ brief_id: id, new_topic: { type: "boolean" }, title: text(), request_id: text(BRIEF_LIMITS.request_id),
      task: ACTION_SUBJECT_SCHEMA, draft }, ["request_id", "draft"]), saved, { concurrent: true, result: "brief", invalidates: [] }),
  refresh: define<BriefRefreshed>()("briefs.refresh", "刷新简报",
    "Recheck source overviews and current citations as the caller without using a model. Omit brief_id for the main brief, creating it if missing. Return only differences in changes. Save a version only when something changes, otherwise return changed=false. Mark inaccessible sources as unauthorized and failed reads as stale with the last content and time or unreadable if none. A narrower agent view cannot erase previously available evidence. Preserve manual wording and pinned versions.",
    "local_write", ["user", "agent", "workflow"], object({ brief_id: id, task: ACTION_SUBJECT_SCHEMA }, []),
    object({ brief, version, changed: { type: "boolean" }, changes }), { concurrent: true, result: "brief", invalidates: [] }),
  edit: define<BriefSaved>()("briefs.edit", "修改简报的一句",
    "Only the person can edit the current brief. Supply claim_id and text to replace a sentence, null text to remove it, or text without claim_id to add the person’s words. Editing a sentence removed since it was read restores it as the person’s words. Save a new version and protect manual edits from conflicting drafts.",
    "local_write", PERSON, object({ brief_id: id, claim_id: id, text: nullableSchema(text()) },
      ["brief_id", "text"]), saved, { result: "brief", invalidates: [] }),
  resolve: define<BriefSaved>()("proposals.resolve", "处理简报提案",
    "Only the person can resolve a proposal. In choices, choose mine for the person’s wording or theirs for the draft for every conflicting claim_id. Resolving all conflicts saves a new version. Set discard to true to drop the entire proposal without changing the brief.",
    "local_write", PERSON, object({ brief_id: id, proposal_id: id, discard: { type: "boolean" },
      choices: array(object({ claim_id: id, take: { enum: ["mine", "theirs"] } })) }, ["brief_id", "proposal_id"]), saved, { result: "brief", invalidates: [] }),
  fix: define<{ brief: BriefRecord; version: BriefVersion; artifact: { version_uuid: string } }>()("versions.fix", "固定简报版本",
    "Pin the currently visible content of a specified brief version (default current) as a read-only artifact to keep, cite or share. Reuse the latest pin that has not been withdrawn only if its content matches. Later edits do not change a pinned version.",
    "local_write", PERSON, object({ brief_id: id, version: versionNumber }, ["brief_id"]),
    object({ brief, version, artifact: ARTIFACT_REFERENCE_SCHEMA }), { concurrent: true, result: "brief", artifact: true, invalidates: [] }),
  runNext: define<{ brief_id: string; mark: NextMark }>()("next.run", "执行简报的下一步",
    "Run a prepared step from the current version once, only when the person selects it. Act as the person and record the outcome. If the target changed or the action is no longer available, refuse with work_brief.option_stale without running it.",
    "local_write", PERSON, object({ brief_id: id, option_id: id }), object({ brief_id: id, mark: loose }), { concurrent: true, result: "brief_id" }),
  setNext: define<{ brief_id: string; marks: NextMark[] }>()("next.set", "处置简报的下一步",
    "Record a deferral (later), a handoff to the assistant (handed) or clear the mark (null). This changes only the brief. Executed steps cannot be changed. Only the person can clear an unknown outcome after checking the original action.",
    "local_write", PERSON, object({ brief_id: id, option_id: id, state: nullableSchema({ enum: ["later", "handed"] }) }), object({ brief_id: id, marks: array(loose) }), { result: "brief_id" }),
};
