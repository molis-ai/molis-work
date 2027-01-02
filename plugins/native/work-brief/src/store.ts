import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ACTION_SUBJECT_SCHEMA, searchRevisionOf, type ActionAudience, type ActionMetadata, type ActionSchema, type ActionSubject, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_TABLE_SQL, type PartitionPluginDatabaseDeclaration, type PluginDatabase, type PluginDatabaseTransaction, type PluginSqlRow, type PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginSyncCollectionDefinition, SyncPortableRow, SyncTrackedTable } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { pageSize as validatePageSize, type InvalidateTopic, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { arraySchema as array, createActionDefinition, defineErrorCodes, finishCursorPage, finishMappedPage, isIsoTimestamp, isRecord, mergeOwnFields, mergeRowExtras, nullableSchema, objectSchema as object, overviewRows, parseJson, parseJsonTupleCursor, setOwnProperty, splitFields, sqlPlaceholders, type ActionShape, type OverviewRowsWriter } from "@molis-ai/molis-work-plugin-sdk";
import { LOCALE_TAG } from "@molis-ai/molis-work-contracts/platform/ui";
import { textRefProblems } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ISSUE_TABLES, IssueRows } from "./issue-store.js";
import { issueTitle } from "./rhythm.js";
import { BRIEF_KIND, BRIEF_LIMITS, ISSUE_KINDS, ISSUE_LENGTHS, PRIVATE_READS, WORK_BRIEF_PLUGIN_ID, briefFixed, emptyBriefBody, type BriefBody, type BriefChange, type BriefEdit, type BriefFixed, type BriefProposal, type BriefRecord, type BriefScope, type BriefVersion, type BriefVersionHead, type IssueFacts, type NextMark, type NextMarkState, type ProducedBy, type ProposalConflict, type NextCard } from "./model.js";

/** Work Brief's own error codes, every one `work_brief.<reason>`; the kind decides the status at the Host's edge (SDK `actionHttpStatus`). */
export const workBriefErrors = defineErrorCodes("work_brief", {
  /** The brief or version is not there, or not in the caller's scope. */
  not_found: "not_found",
  /** The brief changed since the caller read it. */
  conflict: "conflict",
  /** The input's shape is wrong: a sentence told by the person that carries cites, an unknown choice. */
  invalid: "invalid",
  /** A handed-in issue names a source by the short name knowledge has for it. The code is all the round reads of a refusal, so it says what to give. */
  give_the_subject_not_its_knowledge_ref: "invalid",
  /** The object of a next step moved on, or its action is no longer offered: the old card does not run. */
  option_stale: "conflict",
  /** The service this needs (the Home library, the artifact store, the action directory) is not given here. */
  unavailable: "unavailable",
});

/**
 * Work Brief's library in each partition it is enabled in, the personal space as well as each project (`databases.partition`,
 * specs/unified-partition-plugins §5, batch 109): `<partition>/libraries/<plugin_uuid>.db`, so no row names its partition and deleting a project
 * takes the whole file. Only this plugin reads and writes these tables. Versions are append-only; a brief's `version` is its row revision
 * for editing. An issue is a brief of its own (`scope` 'issue'); when issues are written and how one that is being written stands are this
 * computer's (`issue-store.ts`) and are not synced. Fixed editions belong to the platform version store. A stable sync key lets two devices reconcile a home
 * brief while the published object keeps a random identity. The partition's brief stays in the overview.
 */
export const WORK_BRIEF_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "work-brief.project-deletion.data" }, order: 45 },
  version: 1,
  read_permission: "work-brief:read", write_permission: "work-brief:write",
  schema: `
  CREATE TABLE briefs (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('home', 'topic', 'issue')),
    title TEXT NOT NULL,
    current_version INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    sync_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    issue_json TEXT CHECK ((issue_json IS NOT NULL) = (scope = 'issue'))
  );
  CREATE UNIQUE INDEX briefs_home ON briefs (scope) WHERE scope = 'home';
  CREATE INDEX briefs_updated ON briefs (scope, updated_at DESC, id);
  CREATE TABLE brief_versions (
    brief_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    edition_id TEXT NOT NULL UNIQUE,
    base_version INTEGER,
    as_of TEXT NOT NULL,
    created_at TEXT NOT NULL,
    produced_by_json TEXT NOT NULL,
    body_json TEXT NOT NULL,
    PRIMARY KEY (brief_id, version)
  );
  CREATE TABLE brief_edits (
    id TEXT PRIMARY KEY,
    brief_id TEXT NOT NULL,
    claim_id TEXT NOT NULL,
    text TEXT,
    base_version INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX brief_edits_brief ON brief_edits (brief_id, at);
  CREATE TABLE brief_proposals (
    id TEXT PRIMARY KEY,
    brief_id TEXT NOT NULL UNIQUE,
    base_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    produced_by_json TEXT NOT NULL,
    body_json TEXT NOT NULL,
    conflicts_json TEXT NOT NULL
  );
  CREATE TABLE brief_next_marks (
    brief_id TEXT NOT NULL,
    option_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('later', 'handed', 'running', 'done', 'failed', 'stale')),
    card_json TEXT,
    actor_id TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (brief_id, option_id)
  );
  -- What a saved draft replaced, kept a while so the person can take it back (single use).
  CREATE TABLE brief_undos (change_id TEXT PRIMARY KEY, brief_id TEXT NOT NULL, revision INTEGER NOT NULL, proposal_id TEXT, before_json TEXT, at TEXT NOT NULL);
  CREATE TABLE brief_editor_versions (id TEXT PRIMARY KEY, version INTEGER NOT NULL);
  ${ISSUE_TABLES}
  ${OVERVIEW_TABLE_SQL}
` };

export const WORK_BRIEF_READ = ["work-brief:read"], WORK_BRIEF_WRITE = ["work-brief:read", "work-brief:write"];

const textSchema = (maxLength?: number) => ({ type: "string", minLength: 1, ...(maxLength === undefined ? {} : { maxLength }), pattern: "\\S" } as const);
const idSchema = textSchema(BRIEF_LIMITS.id);
const revisionSchema = { type: "integer", minimum: 1 } as const;
const loose = { type: "object" } as const;
const reference = object({ capability_id: textSchema(200), provider_id: textSchema(400) });

/** A draft as the assistant (or the person) hands it in: sentences with what they stand on, what waits for the person, and next steps. */
const draftSchema = object({
  claims: array(object({ claim_id: idSchema, text: textSchema(), cites: array(ACTION_SUBJECT_SCHEMA),
    supplied_by: { enum: ["owner"] } }, ["text"])),
  attention: array(object({ subject: ACTION_SUBJECT_SCHEMA, why: textSchema(), blocked: { type: "boolean" } }, ["subject", "why"])),
  next: array(object({ text: textSchema(), why: textSchema(), subject: ACTION_SUBJECT_SCHEMA,
    act: { oneOf: [object({ kind: { const: "assistant" } }), object({ kind: { const: "action" }, reference, input: loose })] } }, ["text", "why", "act"])),
}, ["claims"]);

const stampSchema = { type: "string" } as const;
/** The brief's head: `brief_id` and `revision` are what a command's result points at. */
const briefSchema = object({ brief_id: idSchema, project_id: { type: "string" }, scope: { enum: ["home", "topic", "issue"] }, title: { type: "string" }, current_version: { type: "integer", minimum: 0 },
  revision: revisionSchema, created_at: stampSchema, updated_at: stampSchema, fixed: loose, issue: loose }, ["brief_id", "project_id", "scope", "title", "current_version", "revision", "created_at", "updated_at", "fixed"]);
const changesSchema = array(loose);
const cursorSchema = nullableSchema({ type: "string" } as const);
const pageFields = { cursor: cursorSchema, page_size: { type: "integer", minimum: 1 } } as const satisfies Record<keyof PageRequest, ActionSchema>;
const pageOf = (item: ActionSchema) => object({ items: array(item), next_cursor: cursorSchema });

type Audiences = readonly ActionAudience[];
const PEOPLE_AND_TOOLS: Audiences = ["user", "agent", "plugin", "mcp"], WRITERS: Audiences = ["user", "agent"], PERSON: Audiences = ["user"];

/** `define<Output>()(…)`: the input type comes from the schema, so no handler writes an input type of its own. */
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape,
  audiences: Audiences, input: S, output: ActionSchema,
  extra: { concurrent?: true; /** What it answers comes from the other plugins of the project. */ reads_project?: true; /** `brief`: the brief at its new revision. `refreshed`: at a new one only when it moved on. `brief_kept`, `brief_id`: which one, as it was. */
    more?: Pick<ActionMetadata, "undo" | "nothing_to_undo" | "result_subject">;
    result?: "brief" | "refreshed" | "brief_kept" | "brief_id"; artifact?: true; invalidates?: readonly InvalidateTopic[] } = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`work-brief.${name}`, operation, {
    title, description, audiences: [...audiences], subject_kinds: [BRIEF_KIND], input_schema: input, output_schema: output,
    permissions: [...(operation === "query" ? WORK_BRIEF_READ : WORK_BRIEF_WRITE), ...(extra.artifact ? ["artifact:write"] : [])], ...(extra.concurrent ? { scheduling: "concurrent" as const } : {}), ...(extra.reads_project ? { reads_project: true as const } : {}),
    ...(extra.result ? { result_subject: extra.result === "brief_id" ? { id: "brief_id" }
      : { id: "brief.brief_id", ...(extra.result === "brief" ? { revision: "brief.revision" } : extra.result === "refreshed" ? { revision: "revision" } : {}) } } : {}),
    ...(extra.invalidates ? { invalidates: extra.invalidates } : {}), ...extra.more,
    ...(operation === "query" && (input.properties as Readonly<Record<string, unknown>> | undefined)?.brief_id ? { input_subject: { id: "brief_id" } } : {}),
  });

/** Only the local mark remembers the step's source. The step may no longer exist in the requested version. */
export type StoredNextMark = Omit<NextMark, "card"> & { card?: NextCard & { option_subject?: ActionSubject; source_owner?: string; target_owner?: string } };

export interface BriefView {
  brief: BriefRecord | null;
  version: BriefVersion | null;
  proposal: BriefProposal | null;
  edits: BriefEdit[];
  marks: NextMark[];
  /** Of an issue, for the person: the conversation that wrote it, where that was on this computer. */
  work_id?: string;
  /** With `compare_with`: that version, and what differs from it to `version`. */
  compared?: BriefVersion;
  changes?: BriefChange[];
}
export interface BriefSaved { brief: BriefRecord; version: BriefVersion | null; proposal: BriefProposal | null }
/** What a brief was before a draft was saved to it. */
export interface BriefWas { title: string; version: number; proposal: BriefProposal | null; edits: BriefEdit[] }
/** `revision`: the brief's new one, only when a version was saved. */
export interface BriefRefreshed { brief: BriefRecord; version: BriefVersion; changed: boolean; changes: BriefChange[]; revision?: number }

const savedFields = { brief: briefSchema, version: nullableSchema(loose), proposal: nullableSchema(loose) };
const savedSchema = object(savedFields);

export const workBriefActions = {
  directoryList: defineDirectoryListAction("work-brief.directory.list", WORK_BRIEF_READ),
  list: define<Page<BriefRecord>>()("briefs.list", "简报列表",
    "List briefs and current version numbers in this partition, one page at a time. The main brief comes first, then topic briefs by most recent update. Briefs written at a set time are listed by work-brief.issues.list.", "query", PEOPLE_AND_TOOLS, object(pageFields, []), pageOf(briefSchema)),
  versions: define<Page<BriefVersionHead>>()("versions.list", "简报版本列表",
    "List versions of a brief in pages, newest first, with authors and pin status. Omit brief_id for this partition’s main brief.", "query", PEOPLE_AND_TOOLS,
    object({ brief_id: idSchema, ...pageFields }, []), pageOf(loose)),
  get: define<BriefView>()("briefs.get", "读取简报",
    "Read a brief. Omit brief_id for the main brief and version for the current version. Return source status, claims and citations, attention items, next steps, manual edits, a pending proposal and step decisions. With compare_with, include that version and the differences. Recheck citations with the caller’s current access. Unreadable citations show gaps without their old titles. If there is no main brief, return brief=null.",
    "query", PEOPLE_AND_TOOLS, object({ brief_id: idSchema, version: revisionSchema, compare_with: revisionSchema }, []),
    object({ brief: nullableSchema(briefSchema), version: nullableSchema(loose), proposal: nullableSchema(loose), edits: array(loose), marks: array(loose),
      compared: loose, changes: changesSchema, work_id: { type: "string" } }, ["brief", "version", "proposal", "edits", "marks"]), { concurrent: true }),
  save: define<BriefSaved & { change_id: string }>()("briefs.save", "保存简报",
    [
      "Save a draft against the current version. Omit brief_id for the main brief (created if missing). To create a topic, set new_topic to true, supply title and omit brief_id. Retry the same payload with the same request_id for the original result, filtered by current access. Reusing it for different input is a conflict.",
      "For each sentence in draft.claims, reuse its claim_id if retained and list supporting objects (kind and id) in cites. The caller’s access determines which titles and revisions can be saved. Missing or unreadable citations are saved with gap set to gone or unreadable. For the person’s own words without a source, set supplied_by to owner and omit cites. Other uncited claims are saved with no_basis.",
      "In draft.attention, give each subject and why it needs attention. For draft.next, use act.kind assistant to offer a handoff, or action with reference and input to prepare an action. Saving checks availability and input schema. Invalid or unavailable actions stay marked unavailable. Only the person can run a prepared action.",
      "If the draft conflicts with manual edits, keep the edits and replace any pending proposal with a new one listing each conflict in proposal.conflicts. Otherwise save a new version and clear the pending proposal.",
    ].join(" "),
    "local_write", WRITERS, object({ brief_id: idSchema, new_topic: { type: "boolean" }, title: textSchema(), request_id: textSchema(BRIEF_LIMITS.request_id),
      task: ACTION_SUBJECT_SCHEMA, draft: draftSchema }, ["request_id", "draft"]), object({ ...savedFields, change_id: idSchema }), { concurrent: true, result: "brief", invalidates: [],
      more: { undo: { capability_id: "work-brief.briefs.revert", input: { change_id: "change_id" } } } }),
  revert: define<{ reverted: true }>()("briefs.revert", "撤销保存简报", "Take back one saved draft by its change_id: the brief says what it said before, with the person's edits and the proposal that waited, and one the draft made goes. Refused when the brief changed since.",
    "local_write", WRITERS, object({ change_id: idSchema }), object({ reverted: { const: true } }), { invalidates: [], more: { result_subject: false } }),
  refresh: define<BriefRefreshed>()("briefs.refresh", "刷新简报",
    "Recheck source overviews and current citations as the caller without using a model. Omit brief_id for the main brief, creating it if missing. Return only differences in changes. Save a version only when something changes, otherwise return changed=false. Mark inaccessible sources as unauthorized and failed reads as stale with the last content and time or unreadable if none. A narrower agent view cannot erase previously available evidence. Preserve manual wording and pinned versions.",
    "local_write", ["user", "agent", "workflow"], object({ brief_id: idSchema, task: ACTION_SUBJECT_SCHEMA }, []),
    object({ brief: briefSchema, version: loose, changed: { type: "boolean" }, changes: changesSchema, revision: { type: "integer", minimum: 1 } }, ["brief", "version", "changed", "changes"]), { concurrent: true, reads_project: true, result: "refreshed", invalidates: [], more: { nothing_to_undo: true } }),
  edit: define<BriefSaved>()("briefs.edit", "修改简报的一句",
    "Only the person can edit the current brief. Supply claim_id and text to replace a sentence, null text to remove it, or text without claim_id to add the person’s words. Editing a sentence removed since it was read restores it as the person’s words. Save a new version and protect manual edits from conflicting drafts.",
    "local_write", PERSON, object({ brief_id: idSchema, claim_id: idSchema, text: nullableSchema(textSchema()), request_id: textSchema(BRIEF_LIMITS.request_id) },
      ["brief_id", "text"]), savedSchema, { concurrent: true, result: "brief", invalidates: [] }),
  resolve: define<BriefSaved>()("proposals.resolve", "处理简报提案",
    "Only the person can resolve a proposal. For each conflicting claim_id in choices, pass the edit_id shown by briefs.get as expected_edit_id and choose mine for the person’s wording or theirs for the draft. If an edit changed, read again and ask the person to reconsider just the changed sentences. Resolving all conflicts saves a new version. Set discard to true to drop the entire proposal without changing the brief.",
    "local_write", PERSON, object({ brief_id: idSchema, proposal_id: idSchema, discard: { type: "boolean" },
      choices: array(object({ claim_id: idSchema, expected_edit_id: idSchema, take: { enum: ["mine", "theirs"] } })) }, ["brief_id", "proposal_id"]), savedSchema, { concurrent: true, result: "brief", invalidates: [] }),
  fix: define<{ brief: BriefRecord; version: BriefVersion; artifact: { version_uuid: string } }>()("versions.fix", "固定简报版本",
    "Pin the currently visible content of a specified brief version (default current) as a read-only artifact to keep, cite or share. Reuse the latest pin that has not been withdrawn only if its content matches. Later edits do not change a pinned version.",
    "local_write", PERSON, object({ brief_id: idSchema, version: revisionSchema }, ["brief_id"]),
    object({ brief: briefSchema, version: loose, artifact: ARTIFACT_REFERENCE_SCHEMA }), { concurrent: true, result: "brief_kept", artifact: true, invalidates: [] }),
  runNext: define<{ brief_id: string; mark: NextMark }>()("next.run", "执行简报的下一步",
    "Run a prepared step from the current version once, only when the person selects it. Act as the person and record the outcome. If the target changed or the action is no longer available, refuse with work_brief.option_stale without running it.",
    "local_write", PERSON, object({ brief_id: idSchema, option_id: idSchema }), object({ brief_id: idSchema, mark: loose }), { concurrent: true, result: "brief_id" }),
  setNext: define<{ brief_id: string; marks: NextMark[] }>()("next.set", "处置简报的下一步",
    "Record a deferral (later), a handoff to the assistant (handed) or clear the mark (null). This changes only the brief. Executed steps cannot be changed. Only the person can clear an unknown outcome after checking the original action.",
    "local_write", PERSON, object({ brief_id: idSchema, option_id: idSchema, state: nullableSchema({ enum: ["later", "handed"] }) }), object({ brief_id: idSchema, marks: array(loose) }), { concurrent: true, result: "brief_id" }),
};

const str = (value: unknown) => String(value ?? "");
const pageSize = (request: PageRequest) => validatePageSize(request.page_size, 20);

function briefPosition(cursor: string | null | undefined): [BriefScope, string, string] | null {
  return parseJsonTupleCursor(
    cursor,
    value => (Array.isArray(value) && value.length === 3 && (value[0] === "home" || value[0] === "topic")
      && typeof value[1] === "string" && typeof value[2] === "string" ? [value[0], value[1], value[2]] as [BriefScope, string, string] : null),
    () => { throw workBriefErrors.invalid("Invalid brief list cursor", { key: "common.error.invalid" }); },
  );
}

/**
 * The partition's own brief as one `brief` row of the platform's overview table, in the transaction of the version it sums up (a local
 * write or a synced one): its first sentence as the title and the next few as the summary, as written. A brief with no sentence yet has no row.
 */
export function writeBriefOverview(writer: OverviewRowsWriter | PluginDatabaseTransaction, brief: Pick<BriefRecord, "brief_id" | "title" | "updated_at">, body: { claims: readonly { text: string }[] }): void {
  const rows = overviewRows(writer), sentences = body.claims.map(claim => claim.text.trim()).filter(Boolean);
  if (!sentences.length) {
    rows.remove("brief", brief.brief_id);
    return;
  }
  rows.upsert("brief", { row_id: brief.brief_id, title: brief.title.trim() || sentences[0]!,
    summary: sentences.slice(brief.title.trim() ? 0 : 1, 4).join("\n") || null, updated_at: brief.updated_at });
}

// Two independently created home briefs have random IDs but must conflict on one sync key.
export const briefSyncId = (scope: string, id: string) => scope === "home" ? "home" : id;

function headOf(row: PluginSqlRow, fixed: Record<string, BriefFixed>): BriefVersionHead {
  return { version: Number(row.version), base_version: row.base_version === null ? null : Number(row.base_version), as_of: str(row.as_of), created_at: str(row.created_at),
    produced_by: parseJson<ProducedBy>(row.produced_by_json, { kind: "person" }), fixed: fixed[String(row.version)] ?? null };
}

/** The library as a read sees it. */
type BriefReader = Pick<PluginDatabase, "get" | "all" | "requests">;
/** The platform's name for what a save is, among the requests that are done once. */
const SAVE = "save";
const UNDO_RETENTION_DAYS = 30;

/**
 * Work Brief's rows in one partition's library, read through whichever connection the caller holds (the library for a read, a transaction
 * for a write). The library is the partition's own, so every row is this partition's; `partitionId` is the trusted partition the instance
 * was started for, stamped on the records it hands out.
 */
export class BriefStore {
  constructor(private readonly db: BriefReader | PluginDatabaseTransaction, private readonly partitionId: string, private readonly fixed?: PluginFixedVersionsClient) {}

  /** The rhythms and the issues under way on this computer, in the same transaction. */
  get issues(): IssueRows { return new IssueRows(this.db, () => this.tx); }

  private get tx(): PluginDatabaseTransaction {
    if (!("run" in this.db)) throw workBriefErrors.unavailable("Cannot write through a brief reader", { key: "common.error.unavailable" });
    return this.db;
  }

  private briefOf(row: PluginSqlRow): BriefRecord {
    const id = str(row.id), fixed: Record<string, BriefFixed> = {};
    const pins = this.fixed?.list(BRIEF_KIND, id) ?? [];
    // Two offline edits can have the same display number. Only the edition kept by sync gets its pin.
    if (pins.length) {
      const editions = new Map(this.db.all("SELECT edition_id, version FROM brief_versions WHERE brief_id = ?", [id])
        .map(edition => [str(edition.edition_id), str(edition.version)]));
      for (const pin of pins) {
        const number = pin.source_revision && editions.get(pin.source_revision);
        if (number && !pin.withdrawn_at) fixed[number] ??= briefFixed(pin);
      }
    }
    const issue = row.issue_json === null ? undefined : parseJson<IssueFacts>(row.issue_json, undefined!);
    // An issue is called by what it is, in the language it is read in; its row keeps no words for that.
    return { brief_id: id, project_id: this.partitionId, scope: str(row.scope) as BriefScope, title: issue ? issueTitle(issue) : str(row.title), current_version: Number(row.current_version),
      revision: Number(row.version), created_at: str(row.created_at), updated_at: str(row.updated_at), fixed,
      ...(issue ? { issue } : {}) };
  }

  /** The partition's briefs, newest change first; its own (home) brief leads. */
  list(request: PageRequest): Page<BriefRecord> {
    const size = pageSize(request);
    const after = briefPosition(request.cursor);
    const where = `WHERE scope <> 'issue'${after ? " AND (scope > ? OR (scope = ? AND (updated_at < ? OR (updated_at = ? AND id > ?))))" : ""}`;
    const parameters = after ? [after[0], after[0], after[1], after[1], after[2]] : [];
    const rows = this.db.all(`SELECT * FROM briefs ${where} ORDER BY scope, updated_at DESC, id LIMIT ?`, [...parameters, size + 1]);
    return finishMappedPage(rows, size, row => [str(row.scope), str(row.updated_at), str(row.id)], row => this.briefOf(row));
  }
  /** The issues, the newest first; of one rhythm when it is named. */
  issueList(request: PageRequest & { readonly rhythm_id?: string | undefined }): Page<BriefRecord> {
    const size = pageSize(request), after = request.cursor == null ? null : parseJsonTupleCursor(request.cursor, value => Array.isArray(value) && value.length === 2 && value.every(one => typeof one === "string") ? value as [string, string] : null,
      () => { throw workBriefErrors.invalid("Invalid issue list cursor", { key: "common.error.invalid" }); });
    const rows = this.db.all(`SELECT * FROM briefs WHERE scope = 'issue' ${request.rhythm_id ? "AND json_extract(issue_json, '$.rhythm_id') = ?" : ""} ${after ? "AND (created_at < ? OR (created_at = ? AND id > ?))" : ""}
      ORDER BY created_at DESC, id LIMIT ?`, [...request.rhythm_id ? [request.rhythm_id] : [], ...after ? [after[0], after[0], after[1]] : [], size + 1]);
    return finishMappedPage(rows, size, row => [str(row.created_at), str(row.id)], row => this.briefOf(row));
  }
  /** The newest issue of each rhythm that has one, the newest first. */
  latestIssues(): BriefRecord[] {
    return this.db.all(`SELECT * FROM briefs AS one WHERE scope = 'issue' AND NOT EXISTS (SELECT 1 FROM briefs AS later WHERE later.scope = 'issue'
      AND json_extract(later.issue_json, '$.rhythm_id') = json_extract(one.issue_json, '$.rhythm_id') AND (later.created_at > one.created_at OR (later.created_at = one.created_at AND later.id < one.id))) ORDER BY created_at DESC, id`).map(row => this.briefOf(row));
  }
  /**
   * What the newest issue of a rhythm told of, and which sources it was read from. `forPlugins`: the newest that one written for these can go on from.
   * One that was for another plugin too may have been read from less, so whatever it left out would never be told.
   */
  lastIssue(rhythmId: string, forPlugins?: readonly string[]): { readonly brief: BriefRecord; readonly version: BriefVersion } | null {
    const row = this.db.get(`SELECT * FROM briefs WHERE scope = 'issue' AND json_extract(issue_json, '$.rhythm_id') = ? ${forPlugins ? "AND NOT EXISTS (SELECT 1 FROM json_each(issue_json, '$.for') AS one WHERE one.value NOT IN (SELECT value FROM json_each(?)))" : ""}
      ORDER BY created_at DESC, id LIMIT 1`, [rhythmId, ...forPlugins ? [JSON.stringify(forPlugins)] : []]);
    const brief = row && this.briefOf(row), version = brief && this.version(brief, 1);
    return brief && version ? { brief, version } : null;
  }
  /**
   * Counts cover the main brief and the topics, and every topic is listed: the overview's caller pages through them. Of the issues only the newest
   * is there, so that one a day never fills a page or adds up.
   */
  overviewSummary() {
    const counts = this.db.get(`SELECT COUNT(*) AS briefs, SUM(json_array_length(v.body_json, '$.attention')) AS waiting
      FROM briefs b LEFT JOIN brief_versions v ON v.brief_id = b.id AND v.version = b.current_version WHERE b.scope <> 'issue'`);
    const topics = this.db.all("SELECT id FROM briefs WHERE scope = 'topic' ORDER BY updated_at DESC, id");
    return { count: Number(counts?.briefs ?? 0), waiting: Number(counts?.waiting ?? 0), topics: topics.map(row => str(row.id)) };
  }
  searchable(request: PageRequest): Page<BriefRecord> {
    const size = pageSize(request);
    const rows = this.db.all("SELECT * FROM briefs WHERE current_version > 0 AND id > ? ORDER BY id LIMIT ?", [request.cursor ?? "", size + 1]);
    return finishCursorPage(rows.map(row => this.briefOf(row)), size, brief => brief.brief_id);
  }
  searchRevision(): string {
    const keys = this.db.all("SELECT id, version FROM briefs WHERE current_version > 0 ORDER BY id");
    return searchRevisionOf(keys.map(row => `${BRIEF_KIND}\u0000${row.id}\u0000${row.version}`));
  }
  find(briefId: string): BriefRecord | null {
    const row = this.db.get("SELECT * FROM briefs WHERE id = ?", [briefId]);
    return row ? this.briefOf(row) : null;
  }
  get(briefId: string): BriefRecord {
    const brief = this.find(briefId);
    if (!brief) throw workBriefErrors.not_found("Brief not found", { key: "work-brief.error.not-found" }, { brief_id: briefId });
    return brief;
  }
  home(): BriefRecord | null {
    const row = this.db.get("SELECT * FROM briefs WHERE scope = 'home'", []);
    return row ? this.briefOf(row) : null;
  }

  create(input: { brief_id: string; scope: BriefScope; title?: string; issue?: IssueFacts }, at: string): BriefRecord {
    this.tx.run("INSERT INTO briefs (id, sync_id, scope, title, created_at, updated_at, issue_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [input.brief_id, briefSyncId(input.scope, input.brief_id), input.scope, input.title ?? "", at, at, input.issue ? JSON.stringify(input.issue) : null]);
    return this.get(input.brief_id);
  }

  versions(brief: BriefRecord, request: PageRequest): Page<BriefVersionHead> {
    const size = pageSize(request), before = request.cursor == null ? null : Number(request.cursor);
    if (before !== null && (!Number.isSafeInteger(before) || before < 1)) throw workBriefErrors.invalid("Invalid brief version cursor", { key: "common.error.invalid" });
    const rows = this.db.all(`SELECT version, base_version, as_of, created_at, produced_by_json FROM brief_versions
      WHERE brief_id = ? ${before === null ? "" : "AND version < ?"} ORDER BY version DESC LIMIT ?`,
      before === null ? [brief.brief_id, size + 1] : [brief.brief_id, before, size + 1]);
    return finishCursorPage(rows.map(row => headOf(row, brief.fixed)), size, head => String(head.version));
  }
  version(brief: BriefRecord, version = brief.current_version): BriefVersion | null {
    const row = this.db.get("SELECT * FROM brief_versions WHERE brief_id = ? AND version = ?", [brief.brief_id, version]);
    // Retain extensions in body_json, but only the version row and local pins supply the header.
    return row ? { ...parseJson<BriefBody>(row.body_json, emptyBriefBody()), brief_id: brief.brief_id, edition_id: str(row.edition_id), ...headOf(row, brief.fixed) } : null;
  }

  /**
   * Appends a version and makes it current, when the brief is still at `expectedRevision`; every earlier version stays.
   * Returns the brief as it is now.
   */
  append(brief: BriefRecord, expectedRevision: number, body: BriefBody, producedBy: ProducedBy, at: string, title?: string): BriefRecord {
    const version = Number(this.db.get("SELECT COALESCE(MAX(version), 0) AS top FROM brief_versions WHERE brief_id = ?", [brief.brief_id])?.top ?? 0) + 1;
    const moved = this.tx.run("UPDATE briefs SET current_version = ?, version = version + 1, updated_at = ?, title = ? WHERE id = ? AND version = ?",
      [version, at, brief.issue ? "" : title ?? brief.title, brief.brief_id, expectedRevision]);
    if (Number(moved.changes) !== 1) throw workBriefErrors.conflict("Brief revision changed before append", { key: "work-brief.error.changed" }, { brief_id: brief.brief_id });
    this.tx.run("INSERT INTO brief_versions (brief_id, version, edition_id, base_version, as_of, created_at, produced_by_json, body_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [brief.brief_id, version, crypto.randomUUID(), brief.current_version || null, at, at, JSON.stringify(producedBy), JSON.stringify(body)]);
    const now = this.get(brief.brief_id);
    if (now.scope === "home") writeBriefOverview(this.tx, now, body);
    return now;
  }

  edits(briefId: string): BriefEdit[] {
    return this.db.all("SELECT * FROM brief_edits WHERE brief_id = ? ORDER BY at, id", [briefId]).map(row => ({ edit_id: str(row.id), claim_id: str(row.claim_id),
      text: row.text === null ? null : str(row.text), base_version: Number(row.base_version), actor_id: str(row.actor_id), at: str(row.at) }));
  }
  /** One open edit per sentence: a later change of the same sentence replaces the earlier one. */
  recordEdit(briefId: string, edit: BriefEdit): void {
    this.tx.run("DELETE FROM brief_edits WHERE brief_id = ? AND claim_id = ?", [briefId, edit.claim_id]);
    this.tx.run("INSERT INTO brief_edits (id, brief_id, claim_id, text, base_version, actor_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [edit.edit_id, briefId, edit.claim_id, edit.text, edit.base_version, edit.actor_id, edit.at]);
  }
  clearEdits(briefId: string, claimIds?: readonly string[]): void {
    if (!claimIds) { this.tx.run("DELETE FROM brief_edits WHERE brief_id = ?", [briefId]); return; }
    for (const claimId of claimIds) this.tx.run("DELETE FROM brief_edits WHERE brief_id = ? AND claim_id = ?", [briefId, claimId]);
  }

  proposal(briefId: string): BriefProposal | null {
    const row = this.db.get("SELECT * FROM brief_proposals WHERE brief_id = ?", [briefId]);
    return row ? { proposal_id: str(row.id), base_version: Number(row.base_version), created_at: str(row.created_at), produced_by: parseJson<ProducedBy>(row.produced_by_json, { kind: "assistant" }),
      body: parseJson<BriefBody>(row.body_json, emptyBriefBody()), conflicts: parseJson<ProposalConflict[]>(row.conflicts_json, []) } : null;
  }
  putProposal(briefId: string, proposal: BriefProposal): void {
    this.tx.run("INSERT INTO brief_proposals (id, brief_id, base_version, created_at, produced_by_json, body_json, conflicts_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [proposal.proposal_id, briefId, proposal.base_version, proposal.created_at, JSON.stringify(proposal.produced_by), JSON.stringify(proposal.body), JSON.stringify(proposal.conflicts)]);
  }
  dropProposal(briefId: string): void { this.tx.run("DELETE FROM brief_proposals WHERE brief_id = ?", [briefId]); }

  marks(briefId: string): StoredNextMark[] {
    return this.db.all("SELECT * FROM brief_next_marks WHERE brief_id = ? ORDER BY at, option_id", [briefId]).map(row => ({ option_id: str(row.option_id),
      state: str(row.state) as NextMarkState, ...(row.card_json ? { card: parseJson<StoredNextMark["card"]>(row.card_json, undefined) } : {}), actor_id: str(row.actor_id), at: str(row.at) }));
  }
  mark(briefId: string, mark: StoredNextMark | { option_id: string; state: null }): void {
    this.tx.run("DELETE FROM brief_next_marks WHERE brief_id = ? AND option_id = ?", [briefId, mark.option_id]);
    if (mark.state === null) return;
    this.tx.run("INSERT INTO brief_next_marks (brief_id, option_id, state, card_json, actor_id, at) VALUES (?, ?, ?, ?, ?, ?)",
      [briefId, mark.option_id, mark.state, mark.card ? JSON.stringify(mark.card) : null, mark.actor_id, mark.at]);
  }

  /** Keeps what a saved draft replaced (null: it made the brief), to be taken back while the brief is as the draft left it. */
  keepUndo(brief: BriefRecord, before: BriefWas | null, at: string): string {
    const changeId = crypto.randomUUID();
    this.tx.run("DELETE FROM brief_undos WHERE at < ?", [new Date(Date.parse(at) - UNDO_RETENTION_DAYS * 86_400_000).toISOString()]);
    this.tx.run("INSERT INTO brief_undos (change_id, brief_id, revision, proposal_id, before_json, at) VALUES (?, ?, ?, ?, ?, ?)",
      [changeId, brief.brief_id, brief.revision, this.proposal(brief.brief_id)?.proposal_id ?? null, before && JSON.stringify(before), at]);
    return changeId;
  }
  /** Every version stays, so what the brief said before comes back as a version after the draft's. A brief the draft made goes, unless something was kept with it since. */
  revertSave(changeId: string, at: string): BriefRecord {
    const row = this.db.get("SELECT * FROM brief_undos WHERE change_id = ?", [changeId]);
    if (!row) throw workBriefErrors.not_found("Saved draft to take back is gone", { key: "work-brief.error.change-gone" });
    const brief = this.get(str(row.brief_id)), id = brief.brief_id, before = row.before_json === null ? null : JSON.parse(str(row.before_json)) as BriefWas;
    if (brief.revision !== Number(row.revision) || (this.proposal(id)?.proposal_id ?? null) !== row.proposal_id || !before && (Object.keys(brief.fixed).length || this.marks(id).length))
      throw workBriefErrors.conflict("Brief changed since the draft was saved", { key: "work-brief.error.changed-since" }, { brief_id: id });
    this.tx.run("DELETE FROM brief_undos WHERE change_id = ?", [changeId]);
    this.dropProposal(id);
    this.clearEdits(id);
    if (!before) {
      for (const table of ["brief_next_marks", "brief_versions"]) this.tx.run(`DELETE FROM ${table} WHERE brief_id = ?`, [id]);
      this.tx.run("DELETE FROM briefs WHERE id = ?", [id]);
      overviewRows(this.tx).remove("brief", id);
      return brief;
    }
    const was = this.version(brief, before.version), { sources, claims, attention, next } = was ?? emptyBriefBody();
    const back = brief.current_version === before.version ? brief : this.append(brief, brief.revision, { sources, claims, attention, next }, was?.produced_by ?? { kind: "person" }, at, before.title);
    for (const edit of before.edits) this.recordEdit(id, edit);
    if (before.proposal) this.putProposal(id, before.proposal);
    return back;
  }

  /** Whether a save asked under this key was answered. */
  wasAnswered(key: string): boolean { return this.db.requests.done(SAVE, key) !== null; }
  /** A save asked for again returns its answer; the same key with another draft is refused, so a retry never lands a second version. */
  answerOnce<T>(key: string, input: unknown, save: () => T): T { return this.tx.requests.once({ operation: SAVE, key, input }, save).value; }
  /** Repeating a manual edit reads the current version. Never apply its words again over a later edit. */
  editOnce(actor: string, request: string | undefined, input: unknown, edit: () => BriefRecord | undefined): BriefRecord | undefined {
    if (request === undefined) return edit();
    let changed: BriefRecord | undefined;
    this.tx.requests.once({ operation: "edit", key: JSON.stringify([actor, request]), input }, () => {
      changed = edit();
      return changed?.current_version ?? null;
    });
    return changed;
  }
}

// Replication schema and validation for synced brief records.

const refuseBriefSync = (): never => { throw workBriefErrors.invalid("Synced brief content is not valid", { key: "common.error.invalid" }); };
function requireBriefSync(value: unknown): asserts value {
  if (!value) refuseBriefSync();
}

/** Decision 105: keep unknown extra fields on synced brief JSON objects while still requiring every named field. */
function syncObject(value: unknown, required: readonly string[] = []): Record<string, unknown> {
  requireBriefSync(isRecord(value));
  const record = value;
  requireBriefSync(required.every(key => Object.hasOwn(record, key) && record[key] !== undefined));
  return record;
}

function splitObject<F extends string>(value: unknown, required: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const split = splitFields(value, required, refuseBriefSync);
  for (const key of required) requireBriefSync(Object.hasOwn(split.fields, key));
  return split as { fields: Record<F, unknown>; rest: Record<string, unknown> };
}

const INVALID_SYNC_JSON = Symbol("invalid-brief-sync-json");
function parseSyncJson(value: unknown): unknown {
  requireBriefSync(typeof value === "string");
  const parsed = parseJson<unknown>(value, INVALID_SYNC_JSON);
  if (parsed === INVALID_SYNC_JSON) throw workBriefErrors.invalid("Synced brief content is not JSON", { key: "common.error.invalid" });
  return parsed;
}

const isText = (value: unknown, maximum = Number.POSITIVE_INFINITY): value is string => typeof value === "string" && [...value].length <= maximum;
const isIdentifier = (value: unknown): value is string => typeof value === "string" && !!value && !/^(?:[\\/]|[a-z]:[\\/]|file:)/iu.test(value);
const isId = (value: unknown): value is string => isText(value, BRIEF_LIMITS.id) && isIdentifier(value);
const isVersion = (value: unknown, minimum = 1) => Number.isSafeInteger(value) && Number(value) >= minimum;
const isStamp = (value: unknown) => isText(value, 40) && isIsoTimestamp(value);

function syncList(value: unknown, maximum = Number.POSITIVE_INFINITY): unknown[] {
  requireBriefSync(Array.isArray(value) && value.length <= maximum);
  return value;
}

function checkSubject(value: unknown): void {
  const { kind, id: subjectId } = syncObject(value, ["kind", "id"]);
  requireBriefSync(isIdentifier(kind) && isIdentifier(subjectId));
}

function checkProducer(value: unknown): void {
  const producer = syncObject(value, ["kind"]);
  if (producer.kind === "task") checkSubject(producer.subject);
  else requireBriefSync((producer.kind === "assistant" || producer.kind === "person") && producer.subject === undefined);
}

function portableBody(raw: unknown, fromLocal: boolean): string {
  const body = syncObject(parseSyncJson(raw), ["sources", "claims", "attention", "next"]);
  for (const value of syncList(body.sources)) {
    const row = syncObject(value, ["plugin_id", "name", "read", "subjects", "turn"]);
    requireBriefSync(isId(row.plugin_id) && typeof row.read === "string" && ["ok", "stale", "unreadable", "unauthorized", "none"].includes(row.read)
      && typeof row.turn === "string" && ["idle", "moving", "waiting", "blocked"].includes(row.turn) && (row.read_at === undefined || isStamp(row.read_at)));
    requireBriefSync(textRefProblems(row.name, { owned: true }).length === 0
      && (row.summary === undefined || textRefProblems(row.summary, { owned: true }).length === 0));
    if (row.names !== undefined) requireBriefSync(isRecord(row.names)
      && Object.entries(row.names).every(([tag, name]) => LOCALE_TAG.test(tag) && isText(name)));
    for (const reference of syncList(row.subjects)) checkSubject(reference);
  }
  for (const value of syncList(body.claims)) {
    const row = syncObject(value, ["claim_id", "text", "cites"]);
    requireBriefSync(isId(row.claim_id) && isText(row.text) && (row.supplied_by === undefined || row.supplied_by === "owner")
      && (row.no_basis === undefined || row.no_basis === true) && (row.edited === undefined || row.edited === true)
      && (row.section === undefined || isText(row.section)) && (row.catch_up === undefined || row.catch_up === true));
    for (const item of syncList(row.cites)) {
      const cite = syncObject(item, ["subject", "owner_plugin_id", "revision", "title", "read_at"]);
      checkSubject(cite.subject);
      requireBriefSync(isText(cite.owner_plugin_id, 200) && (cite.revision === "" || isIdentifier(cite.revision))
        && typeof cite.title === "string" && isStamp(cite.read_at)
        && (cite.gap === undefined || typeof cite.gap === "string" && ["changed", "gone", "unreadable"].includes(cite.gap)));
    }
  }
  for (const value of syncList(body.attention)) {
    const row = syncObject(value, ["item_id", "subject", "owner_plugin_id", "why"]);
    checkSubject(row.subject);
    requireBriefSync(isIdentifier(row.item_id) && (row.owner_plugin_id === "" || isId(row.owner_plugin_id)) && isText(row.why) && (row.blocked === undefined || row.blocked === true));
  }
  for (const value of syncList(body.next)) {
    const row = syncObject(value, ["option_id", "text", "why", "act"]);
    requireBriefSync(isId(row.option_id) && isText(row.text) && isText(row.why));
    if (row.subject !== undefined) {
      checkSubject(row.subject);
      requireBriefSync(row.source_owner === "" || isIdentifier(row.source_owner));
    }
    if (fromLocal) row.act = { kind: "assistant" };
    else requireBriefSync(syncObject(row.act, ["kind"]).kind === "assistant");
  }
  return JSON.stringify(body);
}

/** An issue's facts as another device may hand them over: every field this one shows is there and reads. */
function portableIssue(raw: unknown): string {
  const facts = syncObject(parseSyncJson(raw), ["rhythm_id", "kind", "length", "from", "to", "gaps", "behind"]);
  requireBriefSync(isId(facts.rhythm_id) && (ISSUE_KINDS as readonly unknown[]).includes(facts.kind) && (ISSUE_LENGTHS as readonly unknown[]).includes(facts.length) && isStamp(facts.from) && isStamp(facts.to)
    && (["first", "quiet", "raw"] as const).every(flag => facts[flag] === undefined || facts[flag] === true) && (facts.missed === undefined || isVersion(facts.missed)) && (facts.for === undefined || syncList(facts.for).every(isId)));
  for (const [list, sources] of [[facts.gaps, false], [facts.behind, true]] as const) for (const value of syncList(list)) {
    const gap = syncObject(value, ["since"]);
    requireBriefSync(isStamp(gap.since) && (gap.left === undefined || gap.left === true) && (gap.permission === undefined ? isId(gap.source) && textRefProblems(gap.name, { owned: true }).length === 0 : !sources && (PRIVATE_READS as readonly unknown[]).includes(gap.permission)));
  }
  return JSON.stringify(facts);
}

const SYNC_ROOT = ["id", "scope", "title", "current_version", "created_at", "updated_at", "issue_json"];
const SYNC_CHILDREN = {
  brief_versions: ["version", "edition_id", "base_version", "as_of", "created_at", "produced_by_json", "body_json"],
  brief_edits: ["id", "claim_id", "text", "base_version", "actor_id", "at"],
  brief_proposals: ["id", "base_version", "created_at", "produced_by_json", "body_json", "conflicts_json"],
  brief_next_marks: ["option_id", "state", "actor_id", "at"],
} as const;
const CHILD_TABLES = Object.keys(SYNC_CHILDREN) as (keyof typeof SYNC_CHILDREN)[];
// The partition is the one the platform bound the library to (`{ scope: "projectId" }`): no row names it.
const SYNC_KEY: SyncTrackedTable["key"] = [{ scope: "projectId" }, { literal: "brief" }, { column: "sync_id" }];
const SYNC_TRACKING: SyncTrackedTable[] = [{ table: "briefs", key: SYNC_KEY,
  revision: { table: "brief_editor_versions", key: [{ column: "id", rowColumn: "id" }], column: "version", rowColumn: "version" } },
...CHILD_TABLES.map(table => ({ table, key: SYNC_KEY, lookup: { table: "briefs", match: [{ column: "id", rowColumn: "brief_id" }] } }))];

export const workBriefSync: PluginSyncDeclaration = { protocol_version: 1, collections: [
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  { id: "briefs",
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", location: { surface: WORK_BRIEF_PLUGIN_ID, project: true, record: 2 } },
    title: "简报", schema_version: 1, requires: [], tracking: SYNC_TRACKING },
] };

type BriefKey = { projectId: string; briefId: string };
const CHILD_IDENTITY = {
  brief_versions: "edition_id",
  brief_edits: "id",
  brief_proposals: "id",
  brief_next_marks: "option_id",
} as const satisfies Record<keyof typeof SYNC_CHILDREN, string>;
type BriefExtras = {
  envelope?: Record<string, unknown>;
  brief?: Record<string, unknown>;
  children?: Record<string, unknown>;
  rows?: Partial<Record<keyof typeof SYNC_CHILDREN, Record<string, Record<string, unknown>>>>;
};
const inScope = (row: Record<string, unknown>) => row.scope === "topic" || row.scope === "home" || row.scope === "issue";
function withExtras(
  value: { spaceId: string; brief: Record<string, unknown>; children: Record<keyof typeof SYNC_CHILDREN, Record<string, unknown>[]> },
  extras: BriefExtras | undefined,
) {
  if (!extras) return value;
  const mergedChildren: Record<string, unknown> = {};
  if (extras.children) for (const [name, extraTable] of Object.entries(extras.children)) setOwnProperty(mergedChildren, name, extraTable);
  for (const table of CHILD_TABLES) {
    const kept = extras.rows && Object.hasOwn(extras.rows, table) ? extras.rows[table] : undefined;
    const identityColumn = CHILD_IDENTITY[table];
    setOwnProperty(mergedChildren, table, mergeRowExtras(value.children[table], row => String(row[identityColumn]), kept));
  }
  return mergeOwnFields(extras.envelope, {
    spaceId: value.spaceId,
    brief: mergeOwnFields(extras.brief, value.brief),
    children: mergedChildren,
  });
}

function portableRoot(value: unknown, key: BriefKey) {
  const { fields: row, rest } = splitObject(value, SYNC_ROOT);
  requireBriefSync(isId(row.id) && row.id !== "home" && inScope(row) && isText(row.title)
    && briefSyncId(String(row.scope), row.id) === key.briefId
    && isVersion(row.current_version, 0) && isStamp(row.created_at) && isStamp(row.updated_at) && (row.issue_json === null) === (row.scope !== "issue"));
  return { row: { ...row, issue_json: row.issue_json === null ? null : portableIssue(row.issue_json) } as SyncPortableRow, rest };
}

function portableChildren(value: unknown, fromLocal: boolean) {
  const dataSplit = splitObject(value, CHILD_TABLES);
  const data = dataSplit.fields;
  const rowExtras: NonNullable<BriefExtras["rows"]> = {};
  const recordExtra = (table: keyof typeof SYNC_CHILDREN, rowId: string, rest: Record<string, unknown>) => {
    if (!Object.keys(rest).length) return;
    const bucket = rowExtras[table] ?? (rowExtras[table] = {});
    setOwnProperty(bucket, rowId, rest);
  };
  const versions = syncList(data.brief_versions).map(entry => {
    const { fields: row, rest } = splitObject(entry, SYNC_CHILDREN.brief_versions);
    requireBriefSync(isVersion(row.version) && isUuid(row.edition_id) && (row.base_version === null || (isVersion(row.base_version) && Number(row.base_version) < Number(row.version)))
      && isStamp(row.created_at) && isStamp(row.as_of));
    checkProducer(parseSyncJson(row.produced_by_json));
    recordExtra("brief_versions", String(row.edition_id), rest);
    return { ...row, body_json: portableBody(row.body_json, fromLocal) } as SyncPortableRow;
  });
  const edits = syncList(data.brief_edits).map(entry => {
    const { fields: row, rest } = splitObject(entry, SYNC_CHILDREN.brief_edits);
    requireBriefSync(isId(row.id) && isId(row.claim_id) && isId(row.actor_id) && isStamp(row.at) && isVersion(row.base_version)
      && (row.text === null || isText(row.text)));
    recordExtra("brief_edits", String(row.id), rest);
    return row as SyncPortableRow;
  });
  const proposals = syncList(data.brief_proposals, 1).map(entry => {
    const { fields: row, rest } = splitObject(entry, SYNC_CHILDREN.brief_proposals);
    requireBriefSync(isId(row.id) && isVersion(row.base_version) && isStamp(row.created_at));
    checkProducer(parseSyncJson(row.produced_by_json));
    for (const conflict of syncList(parseSyncJson(row.conflicts_json))) {
      const { claim_id, mine, theirs } = syncObject(conflict, ["claim_id", "mine", "theirs"]);
      requireBriefSync(isId(claim_id) && (mine === null || isText(mine)) && (theirs === null || isText(theirs)));
    }
    recordExtra("brief_proposals", String(row.id), rest);
    return { ...row, body_json: portableBody(row.body_json, fromLocal) } as SyncPortableRow;
  });
  const marks = syncList(data.brief_next_marks).map(entry => {
    const { fields: row, rest } = splitObject(entry, SYNC_CHILDREN.brief_next_marks);
    requireBriefSync(isId(row.option_id) && isId(row.actor_id) && isStamp(row.at) && typeof row.state === "string" && ["later", "handed", "done", "failed", "stale"].includes(row.state));
    recordExtra("brief_next_marks", String(row.option_id), rest);
    return row as SyncPortableRow;
  });
  return {
    rows: { brief_versions: versions, brief_edits: edits, brief_proposals: proposals, brief_next_marks: marks },
    tableExtras: dataSplit.rest,
    rowExtras,
  };
}

function portableBrief(value: unknown, key: BriefKey, spaceId: string, fromLocal = false) {
  const wireSplit = splitObject(value, ["spaceId", "brief", "children"]);
  const wire = wireSplit.fields;
  requireBriefSync(wire.spaceId === spaceId);
  const { row: record, rest: briefRest } = portableRoot(wire.brief, key);
  const { rows, tableExtras, rowExtras } = portableChildren(wire.children, fromLocal);
  const kept = new Set(rows.brief_versions.map(row => row.version));
  requireBriefSync(new Set(rows.brief_versions.map(row => row.edition_id)).size === rows.brief_versions.length);
  requireBriefSync(kept.size === rows.brief_versions.length && (record.current_version === 0 ? !kept.size : kept.has(record.current_version!)));
  const extras: BriefExtras = {};
  if (Object.keys(wireSplit.rest).length) extras.envelope = wireSplit.rest;
  if (Object.keys(briefRest).length) extras.brief = briefRest;
  if (Object.keys(tableExtras).length) extras.children = tableExtras;
  if (Object.keys(rowExtras).length) extras.rows = rowExtras;
  return { record, rows, extras: Object.keys(extras).length ? extras : undefined };
}

/** The briefs of one partition's library: a key naming another partition is refused before anything is read or written. */
export const briefCollection = (partition: string): PluginSyncCollectionDefinition => ({ statusScope: "library", tracking: SYNC_TRACKING, create(db, context) {
  const decode = (key: string): BriefKey => {
    const value = parseSyncJson(key);
    requireBriefSync(Array.isArray(value) && value.length === 3 && isId(value[0]) && value[1] === "brief" && isId(value[2]) && value[0] === partition);
    return { projectId: value[0], briefId: value[2] };
  };
  // The overview row is written beside the brief, as the store writes it, so a synced brief shows on the partition's overview too.
  const overview = { get: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).get(...parameters),
    run: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).run(...parameters) };
  const owner = (key: BriefKey) => {
    const row = db.prepare(`SELECT ${SYNC_ROOT.join(", ")}, version FROM briefs WHERE sync_id = ?`).get(key.briefId);
    const high = db.prepare("SELECT version FROM brief_editor_versions WHERE id = ?").get(row?.id ?? key.briefId);
    requireBriefSync(!row || inScope(row));
    return { row, high };
  };
  return {
    authorizeKey(key) {
      const selected = decode(key);
      context.project(selected.projectId);
      owner(selected);
    },
    canUpload: key => context.canUploadProject(decode(key).projectId),
    belongsToProject: (key, projectId) => decode(key).projectId === projectId,
    read(key) {
      const selected = decode(key), { row } = owner(selected);
      if (!row) return null;
      const brief = Object.fromEntries(SYNC_ROOT.map(column => [column, row[column]]));
      const data = Object.fromEntries(CHILD_TABLES.map(table => {
        const columns = SYNC_CHILDREN[table];
        const filter = table === "brief_next_marks" ? " AND state <> 'running'" : "";
        return [table, db.prepare(`SELECT ${columns.join(", ")} FROM ${table} WHERE brief_id = ?${filter} ORDER BY ${columns[0]}`).all(row.id)];
      }));
      const value = portableBrief({ spaceId: context.spaceId, brief, children: data }, selected, context.spaceId, true);
      return { spaceId: context.spaceId, brief: value.record, children: value.rows };
    },
    readReceived(key, value) {
      const { record, rows, extras } = portableBrief(value, decode(key), context.spaceId);
      return withExtras({ spaceId: context.spaceId, brief: record, children: rows }, extras);
    },
    extractExtras: (key, value) => portableBrief(value, decode(key), context.spaceId).extras as Record<string, unknown> | undefined,
    mergeExtras: (_key, value, extras) => withExtras(value as { spaceId: string; brief: Record<string, unknown>; children: Record<keyof typeof SYNC_CHILDREN, Record<string, unknown>[]> }, extras as BriefExtras),
    apply(key, value) {
      const selected = decode(key), { row, high } = owner(selected);
      if (row && db.prepare("SELECT 1 FROM brief_next_marks WHERE brief_id = ? AND state = 'running'").get(row.id))
        throw workBriefErrors.conflict("A local brief step is still pending", { key: "work-brief.error.sync-pending" });
      const incoming = value === null ? null : portableBrief(value, selected, context.spaceId);
      if (row && row.id !== incoming?.record.id) {
        for (const table of CHILD_TABLES) db.prepare(`DELETE FROM ${table} WHERE brief_id = ?`).run(row.id);
        db.prepare("DELETE FROM briefs WHERE id = ?").run(row.id);
        overviewRows(overview).remove("brief", String(row.id));
      }
      if (!incoming) return;
      const { record, rows } = incoming, briefId = String(record.id);
      requireBriefSync(!db.prepare("SELECT 1 FROM briefs WHERE id = ? AND scope <> ?").get(briefId, record.scope));
      const revision = Math.max(Number(row?.version ?? 0), Number(high?.version ?? 0)) + 1;
      db.prepare(`INSERT INTO briefs (${SYNC_ROOT.join(", ")}, version, sync_id) VALUES (${sqlPlaceholders(SYNC_ROOT.length + 2)})
        ON CONFLICT(id) DO UPDATE SET ${SYNC_ROOT.slice(2).map(column => `${column} = excluded.${column}`).join(", ")}, version = excluded.version`)
        .run(...SYNC_ROOT.map(column => record[column] ?? null), revision, selected.briefId);
      for (const table of CHILD_TABLES) {
        const columns = SYNC_CHILDREN[table];
        db.prepare(`DELETE FROM ${table} WHERE brief_id = ?`).run(briefId);
        const insert = db.prepare(`INSERT INTO ${table} (brief_id, ${columns.join(", ")}) VALUES (${sqlPlaceholders(columns.length + 1)})`);
        for (const child of rows[table]) insert.run(briefId, ...columns.map(column => child[column] ?? null));
      }
      const current = rows.brief_versions.find(entry => entry.version === record.current_version);
      if (record.scope === "home") writeBriefOverview(overview, { brief_id: briefId, title: String(record.title), updated_at: String(record.updated_at) },
        { claims: current ? (syncObject(parseSyncJson(current.body_json)).claims as { text: string }[]) : [] });
    },
  };
} });
