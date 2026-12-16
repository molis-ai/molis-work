import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginDatabaseReader, PluginDatabaseTransaction, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pageSize as validatePageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { searchRevisionOf } from "@molis-ai/molis-work-contracts/platform/actions";
import { finishCursorPage, overviewRows, type OverviewRowsWriter } from "@molis-ai/molis-work-plugin-sdk";
import { workBriefErrors } from "./error.js";
import { BRIEF_KIND } from "./identity.js";
import { briefFixed, type BriefBody, type BriefEdit, type BriefFixed, type BriefProposal, type BriefRecord, type BriefScope, type BriefVersion, type BriefVersionHead,
  type NextMark, type NextMarkState, type ProducedBy, type ProposalConflict } from "./model.js";

const text = (value: unknown) => String(value ?? "");
const parse = <T>(value: unknown, fallback: T): T => typeof value === "string" && value ? JSON.parse(value) as T : fallback;

const pageSize = (request: PageRequest) => Math.min(validatePageSize(request.page_size, 20), Number.MAX_SAFE_INTEGER - 1);
function fromWindow<T>(rows: T[], size: number, cursor: (row: T) => string): Page<T> {
  return finishCursorPage(rows, size, cursor);
}

function briefPosition(cursor: string): [BriefScope, string, string] {
  let value: unknown;
  try { value = JSON.parse(cursor); } catch { /* Invalid cursors use the same action error. */ }
  if (Array.isArray(value) && value.length === 3 && (value[0] === "home" || value[0] === "topic")
    && typeof value[1] === "string" && typeof value[2] === "string") return [value[0], value[1], value[2]];
  throw workBriefErrors.invalid("Invalid brief list cursor", { key: "common.error.invalid" });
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
  return { version: Number(row.version), base_version: row.base_version === null ? null : Number(row.base_version), as_of: text(row.as_of), created_at: text(row.created_at),
    produced_by: parse<ProducedBy>(row.produced_by_json, { kind: "person" }), fixed: fixed[String(row.version)] ?? null };
}

/**
 * Work Brief's rows in one partition's library, read through whichever connection the caller holds (the library for a read, a transaction
 * for a write). The library is the partition's own, so every row is this partition's; `partitionId` is the trusted partition the instance
 * was started for, stamped on the records it hands out.
 */
export class BriefStore {
  constructor(private readonly db: PluginDatabaseReader | PluginDatabaseTransaction, private readonly partitionId: string, private readonly fixed?: PluginFixedVersionsClient) {}

  private get tx(): PluginDatabaseTransaction {
    if (!("run" in this.db)) throw workBriefErrors.unavailable("Cannot write through a brief reader", { key: "common.error.conflict" });
    return this.db;
  }

  private briefOf(row: PluginSqlRow): BriefRecord {
    const id = text(row.id), fixed: Record<string, BriefFixed> = {};
    const pins = this.fixed?.list(BRIEF_KIND, id) ?? [];
    // Two offline edits can have the same display number. Only the edition kept by sync gets its pin.
    if (pins.length) {
      const editions = new Map(this.db.all("SELECT edition_id, version FROM brief_versions WHERE brief_id = ?", [id])
        .map(edition => [text(edition.edition_id), text(edition.version)]));
      for (const pin of pins) {
        const number = pin.source_revision && editions.get(pin.source_revision);
        if (number && !pin.withdrawn_at) fixed[number] ??= briefFixed(pin);
      }
    }
    return { brief_id: id, project_id: this.partitionId, scope: text(row.scope) as BriefScope, title: text(row.title), current_version: Number(row.current_version),
      revision: Number(row.version), created_at: text(row.created_at), updated_at: text(row.updated_at), fixed };
  }

  /** The partition's briefs, newest change first; its own (home) brief leads. */
  list(request: PageRequest): Page<BriefRecord> {
    const size = pageSize(request);
    const after = request.cursor == null ? null : briefPosition(request.cursor);
    const where = after ? "WHERE scope > ? OR (scope = ? AND (updated_at < ? OR (updated_at = ? AND id > ?)))" : "";
    const parameters = after ? [after[0], after[0], after[1], after[1], after[2]] : [];
    const rows = this.db.all(`SELECT * FROM briefs ${where} ORDER BY scope, updated_at DESC, id LIMIT ?`, [...parameters, size + 1]);
    return fromWindow(rows.map(row => this.briefOf(row)), size, brief => JSON.stringify([brief.scope, brief.updated_at, brief.brief_id]));
  }
  /** Counts cover every brief; every topic is listed, and the overview's caller pages through them. */
  overviewSummary() {
    const counts = this.db.get(`SELECT COUNT(*) AS briefs, SUM(json_array_length(v.body_json, '$.attention')) AS waiting
      FROM briefs b LEFT JOIN brief_versions v ON v.brief_id = b.id AND v.version = b.current_version`);
    const topics = this.db.all("SELECT id FROM briefs WHERE scope = 'topic' ORDER BY updated_at DESC, id");
    return { count: Number(counts?.briefs ?? 0), waiting: Number(counts?.waiting ?? 0), topics: topics.map(row => text(row.id)) };
  }
  searchable(request: PageRequest): Page<BriefRecord> {
    const size = pageSize(request);
    const rows = this.db.all("SELECT * FROM briefs WHERE current_version > 0 AND id > ? ORDER BY id LIMIT ?", [request.cursor ?? "", size + 1]);
    return fromWindow(rows.map(row => this.briefOf(row)), size, brief => brief.brief_id);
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

  create(input: { brief_id: string; scope: BriefScope; title: string }, at: string): BriefRecord {
    this.tx.run("INSERT INTO briefs (id, sync_id, scope, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      [input.brief_id, briefSyncId(input.scope, input.brief_id), input.scope, input.title, at, at]);
    return this.get(input.brief_id);
  }

  versions(brief: BriefRecord, request: PageRequest): Page<BriefVersionHead> {
    const size = pageSize(request), before = request.cursor == null ? null : Number(request.cursor);
    if (before !== null && (!Number.isSafeInteger(before) || before < 1)) throw workBriefErrors.invalid("Invalid brief version cursor", { key: "common.error.invalid" });
    const rows = this.db.all(`SELECT version, base_version, as_of, created_at, produced_by_json FROM brief_versions
      WHERE brief_id = ? ${before === null ? "" : "AND version < ?"} ORDER BY version DESC LIMIT ?`,
      before === null ? [brief.brief_id, size + 1] : [brief.brief_id, before, size + 1]);
    return fromWindow(rows.map(row => headOf(row, brief.fixed)), size, head => String(head.version));
  }
  version(brief: BriefRecord, version = brief.current_version): BriefVersion | null {
    const row = this.db.get("SELECT * FROM brief_versions WHERE brief_id = ? AND version = ?", [brief.brief_id, version]);
    return row ? { brief_id: brief.brief_id, edition_id: text(row.edition_id), ...headOf(row, brief.fixed), ...parse<BriefBody>(row.body_json, { sources: [], claims: [], attention: [], next: [] }) } : null;
  }

  /**
   * Appends a version and makes it current, when the brief is still at `expectedRevision`; every earlier version stays.
   * Returns the brief as it is now.
   */
  append(brief: BriefRecord, expectedRevision: number, body: BriefBody, producedBy: ProducedBy, at: string, title?: string): BriefRecord {
    const version = Number(this.db.get("SELECT COALESCE(MAX(version), 0) AS top FROM brief_versions WHERE brief_id = ?", [brief.brief_id])?.top ?? 0) + 1;
    const moved = this.tx.run("UPDATE briefs SET current_version = ?, version = version + 1, updated_at = ?, title = ? WHERE id = ? AND version = ?",
      [version, at, title ?? brief.title, brief.brief_id, expectedRevision]);
    if (Number(moved.changes) !== 1) throw workBriefErrors.conflict("Brief revision changed before append", { key: "work-brief.error.changed" }, { brief_id: brief.brief_id });
    this.tx.run("INSERT INTO brief_versions (brief_id, version, edition_id, base_version, as_of, created_at, produced_by_json, body_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [brief.brief_id, version, crypto.randomUUID(), brief.current_version || null, at, at, JSON.stringify(producedBy), JSON.stringify(body)]);
    const now = this.get(brief.brief_id);
    if (now.scope === "home") this.overview(now, body);
    return now;
  }

  private overview(brief: BriefRecord, body: BriefBody): void {
    writeBriefOverview(this.tx, brief, body);
  }

  edits(briefId: string): BriefEdit[] {
    return this.db.all("SELECT * FROM brief_edits WHERE brief_id = ? ORDER BY at, id", [briefId]).map(row => ({ edit_id: text(row.id), claim_id: text(row.claim_id),
      text: row.text === null ? null : text(row.text), base_version: Number(row.base_version), actor_id: text(row.actor_id), at: text(row.at) }));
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
    return row ? { proposal_id: text(row.id), base_version: Number(row.base_version), created_at: text(row.created_at), produced_by: parse<ProducedBy>(row.produced_by_json, { kind: "assistant" }),
      body: parse<BriefBody>(row.body_json, { sources: [], claims: [], attention: [], next: [] }), conflicts: parse<ProposalConflict[]>(row.conflicts_json, []) } : null;
  }
  putProposal(briefId: string, proposal: BriefProposal): void {
    this.tx.run("INSERT INTO brief_proposals (id, brief_id, base_version, created_at, produced_by_json, body_json, conflicts_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [proposal.proposal_id, briefId, proposal.base_version, proposal.created_at, JSON.stringify(proposal.produced_by), JSON.stringify(proposal.body), JSON.stringify(proposal.conflicts)]);
  }
  dropProposal(briefId: string): void { this.tx.run("DELETE FROM brief_proposals WHERE brief_id = ?", [briefId]); }

  marks(briefId: string): NextMark[] {
    return this.db.all("SELECT * FROM brief_next_marks WHERE brief_id = ? ORDER BY at, option_id", [briefId]).map(row => ({ option_id: text(row.option_id),
      state: text(row.state) as NextMarkState, ...(row.card_json ? { card: parse<NextMark["card"]>(row.card_json, undefined) } : {}), actor_id: text(row.actor_id), at: text(row.at) }));
  }
  mark(briefId: string, mark: NextMark | { option_id: string; state: null }): void {
    this.tx.run("DELETE FROM brief_next_marks WHERE brief_id = ? AND option_id = ?", [briefId, mark.option_id]);
    if (mark.state === null) return;
    this.tx.run("INSERT INTO brief_next_marks (brief_id, option_id, state, card_json, actor_id, at) VALUES (?, ?, ?, ?, ?, ?)",
      [briefId, mark.option_id, mark.state, mark.card ? JSON.stringify(mark.card) : null, mark.actor_id, mark.at]);
  }

  /** A request already answered returns its answer; the same id with another body is refused, so a retry never lands a second version. */
  answered<T>(actorId: string, requestId: string, hash: string): T | null {
    const row = this.db.get("SELECT request_hash, result_json FROM brief_requests WHERE actor_id = ? AND request_id = ?", [actorId, requestId]);
    if (!row) return null;
    if (text(row.request_hash) !== hash) throw workBriefErrors.conflict("Request ID already used for another draft", { key: "common.error.conflict" }, { request_id: requestId });
    return parse<T | null>(row.result_json, null);
  }
  answer(actorId: string, requestId: string, hash: string, result: unknown, at: string): void {
    this.tx.run("INSERT INTO brief_requests (actor_id, request_id, request_hash, result_json, at) VALUES (?, ?, ?, ?, ?)",
      [actorId, requestId, hash, JSON.stringify(result), at]);
  }
}
