import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedOutRuleMatch, FeedOutRuleWrite } from "./action-schema.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { cursorPair, pageOf, pageSize } from "./pagination.js";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { createHash, randomUUID } from "node:crypto";
import { feedErrors } from "./contract/feed.js";
import type { ArtifactJsonValue } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginArtifactWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FeedItemRecord, FeedOutRuleRecord } from "./projection.js";
import type { FeedSql } from "./store/sql.js";

import { FEED_CAPTURE_ARTIFACT_TYPE_ID, FEED_CAPTURE_SCHEMA_VERSION } from "./identity.js";
export { FEED_CAPTURE_ARTIFACT_TYPE_ID, FEED_CAPTURE_SCHEMA_VERSION } from "./identity.js";

/**
 * Where Feed pins what its out rules capture: `capture` runs `write` with the 成果库 inside Feed's current write transaction
 * (`services.artifacts.join`), so a capture is committed with its item or rolled back with it. The platform stamps the producer
 * (Feed's Manifest) and the author (the original caller); Feed names neither.
 */
export interface FeedArtifactProducer {
  capture<T>(projectId: string, write: (writer: PluginArtifactWriter) => T): T;
}

export type FeedOutRulePatch = Partial<Omit<FeedOutRuleWrite, "judgment"> & Pick<FeedOutRuleRecord, "judgment">>;

type Row = Record<string, unknown>;

/** The out rules table, as one current schema; Feed declares it in its partition database (`FEED_DATABASE`). */
export const FEED_OUT_RULES_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS feed_out_rules (
      rule_id TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      match_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      admission TEXT NOT NULL,
      judgment_json TEXT,
      revision TEXT NOT NULL,
      PRIMARY KEY (rule_id)
    );
    CREATE INDEX IF NOT EXISTS feed_out_rules_project_enabled_idx
      ON feed_out_rules(enabled, created_at, rule_id);
`;

export function feedCaptureArtifactId(itemId: string, ruleId: string): string {
  return `feed-capture:${itemId}:${ruleId}`;
}

export class FeedOutRuleStore {
  /** The table is already there: the platform made it when the project's library opened with Feed. */
  constructor(private readonly db: FeedSql) {}

  list(projectId: string): FeedOutRuleRecord[] {
    return (this.db.all("SELECT * FROM feed_out_rules ORDER BY created_at, rule_id") as Row[]).map(row => mapOutRule(row, projectId));
  }

  page(projectId: string, request: PageRequest) {
    const size = pageSize(request), key = request.cursor == null ? null : cursorPair(request.cursor);
    const rows = this.db.all<Row>(`SELECT * FROM feed_out_rules${key ? " WHERE (created_at, rule_id) > (?, ?)" : ""} ORDER BY created_at, rule_id LIMIT ?`, ...(key ?? []), size + 1);
    return pageOf(rows.map(row => mapOutRule(row, projectId)), size, rule => JSON.stringify([rule.created_at, rule.rule_id]));
  }

  forSource(projectId: string, sourceId: string) {
    return this.db.all<Row>("SELECT * FROM feed_out_rules WHERE json_extract(match_json, '$.source_id') = ? ORDER BY created_at, rule_id", sourceId).map(row => mapOutRule(row, projectId));
  }

  private changed(rule: FeedOutRuleRecord) {
    this.db.changed?.("feed_rule", rule.rule_id, ["self"]);
    if (rule.match.source_id) this.db.changed?.("source", rule.match.source_id, ["self"]);
  }

  get(projectId: string, ruleId: string): FeedOutRuleRecord {
    const row = this.db.get("SELECT * FROM feed_out_rules WHERE rule_id = ?", ruleId) as Row | undefined;
    if (!row) throw feedErrors.out_rule_not_found("Capture rule not found", { key: "feed.factory.original-capture-rule-doesn-t-exist-may-have" });
    return mapOutRule(row, projectId);
  }

  prepareCreate(projectId: string, input: FeedOutRuleWrite, copyId?: string): FeedOutRuleRecord {
    const at = new Date().toISOString();
    const record: FeedOutRuleRecord = {
      project_id: projectId,
      rule_id: copyId ?? `feedoutrule-${randomUUID()}`,
      name: normalizeName(input.name),
      // A copy can lose its only filter (a personal source). Require a project filter before it runs.
      enabled: !copyId && input.enabled !== false,
      match: copyId ? input.match : normalizeMatch(input.match),
      judgment: input.judgment ?? null,
      revision: randomUUID(),
      admission: input.admission ?? "suggest",
      created_at: at,
      updated_at: at,
    };
    return record;
  }

  saveCreate(record: FeedOutRuleRecord): FeedOutRuleRecord {
    this.db.run(`
      INSERT INTO feed_out_rules (
        rule_id, name, enabled, match_json, created_at, updated_at, admission, judgment_json, revision
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    record.rule_id, record.name, record.enabled ? 1 : 0, JSON.stringify(record.match), record.created_at, record.updated_at,
    record.admission, record.judgment ? JSON.stringify(record.judgment) : null, record.revision);
    this.changed(record);
    return record;
  }

  create(projectId: string, input: FeedOutRuleWrite): FeedOutRuleRecord {
    return this.saveCreate(this.prepareCreate(projectId, input));
  }

  prepareUpdate(projectId: string, ruleId: string, patch: FeedOutRulePatch): FeedOutRuleRecord {
    const current = this.get(projectId, ruleId);
    const next: FeedOutRuleRecord = {
      ...current,
      name: patch.name != null ? normalizeName(patch.name) : current.name,
      enabled: patch.enabled != null ? patch.enabled : current.enabled,
      match: patch.match != null || patch.enabled ? normalizeMatch({ ...current.match, ...patch.match }) : current.match,
      admission: patch.admission ?? current.admission,
      judgment: patch.judgment !== undefined ? patch.judgment : current.judgment,
      revision: randomUUID(),
      updated_at: new Date().toISOString(),
    };
    return next;
  }

  saveUpdate(next: FeedOutRuleRecord, expectedRevision?: string): FeedOutRuleRecord {
    const formerSource = this.db.changed && this.db.get<{ id: string | null }>("SELECT json_extract(match_json, '$.source_id') AS id FROM feed_out_rules WHERE rule_id = ?", next.rule_id)?.id;
    const result = this.db.run(`
      UPDATE feed_out_rules
      SET name = ?, enabled = ?, match_json = ?, updated_at = ?, admission = ?, judgment_json = ?, revision = ?
      WHERE rule_id = ? AND (? IS NULL OR revision = ?)
    `,
    next.name, next.enabled ? 1 : 0, JSON.stringify(next.match), next.updated_at, next.admission, next.judgment ? JSON.stringify(next.judgment) : null, next.revision,
    next.rule_id, expectedRevision ?? null, expectedRevision ?? null);
    if (!result.changes) throw feedErrors.revision_conflict("Capture rule changed before save", { key: "feed.error.rule-changed" });
    if (formerSource && formerSource !== next.match.source_id) this.db.changed?.("source", formerSource, ["self"]);
    this.changed(next);
    return next;
  }

  delete(projectId: string, ruleId: string): FeedOutRuleRecord {
    const current = this.get(projectId, ruleId);
    this.db.run("DELETE FROM feed_out_rules WHERE rule_id = ?", ruleId);
    this.changed(current);
    return current;
  }
}

export function feedOutRuleMatches(rule: FeedOutRuleRecord, item: FeedItemRecord): boolean {
  if (!rule.enabled) return false;
  const { contains, source_id, source_kind } = rule.match;
  if (source_id && item.source_id !== source_id) return false;
  if (source_kind && item.source_kind !== source_kind) return false;
  if (!contains) return true;
  const haystack = [item.title, item.summary, item.body ?? "", ...item.tags]
    .join("\n")
    .toLocaleLowerCase();
  return haystack.includes(contains.toLocaleLowerCase());
}

function feedCapturePayload(item: FeedItemRecord): ArtifactJsonValue {
  return {
    title: item.title,
    summary: item.summary,
    source: {
      source_id: item.source_id,
      source_kind: item.source_kind,
      source_label: item.source_label,
    },
    url: item.url,
    occurred_at: item.source_created_at,
    tags: item.tags,
    materials: item.materials.map((material) => ({
      material_id: material.material_id,
      canonical_url: material.canonical_url,
      title: material.title,
    })),
  };
}

function registerFeedCaptureVersion(
  artifacts: PluginArtifactWriter,
  item: FeedItemRecord,
  rule: FeedOutRuleRecord,
): void {
  const artifactId = feedCaptureArtifactId(item.item_id, rule.rule_id);
  const payload = feedCapturePayload(item);
  const revision = createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
  const latest = artifacts.head(artifactId);
  // The pinned revision describes the captured content across producer upgrades.
  if (latest?.origin_revision === revision) return;

  artifacts.publish({
    artifact_id: artifactId,
    version: (latest?.version ?? 0) + 1,
    artifact_type_id: FEED_CAPTURE_ARTIFACT_TYPE_ID,
    schema_version: FEED_CAPTURE_SCHEMA_VERSION,
    content: { kind: "inline", payload },
    metadata: {
      feed_item_id: item.item_id,
      rule_id: rule.rule_id,
    },
    origin: { kind: "pinned", subject: { kind: "feed_item", id: item.item_id }, revision },
    title: item.title || artifactId, media_type: "application/json",
    supersedes_version: latest?.version ?? null,
  });
}

/**
 * A refusal of the call itself that its kind does not already say: cancelled, stopped, expired, its grant gone, the provider replaced,
 * or the transaction over (RAC-510). A refusal whose kind is forbidden (`actions.forbidden`, `actions.plugin_permission`, a revoked MCP
 * grant or assistant action) is not listed: the kind rule in `throwIfCallRefused` covers it.
 */
const CALL_REFUSALS: ReadonlySet<string> = new Set([
  "actions.cancelled", "actions.plugin_unavailable", "actions.expired", "plugin.grant_denied", "actions.provider_changed",
]);

/** Throws a refusal of the call itself, a cancellation included, again: it stops the call here, not at the commit's last check.
 * A call refused by an owner (an MCP grant revoked, an assistant action revoked) is the call's own refusal too: its kind is forbidden, so
 * it does not have to be listed here code by code. The kind is the SDK's public reading (`actionErrorKind`): the error's own, else the platform table's. */
export function throwIfCallRefused(error: unknown): void {
  if (!error || typeof error !== "object") return;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  const aborted = "name" in error && error.name === "AbortError";
  if (aborted || CALL_REFUSALS.has(code) || actionErrorKind(error) === "forbidden") throw error;
}

/**
 * The code Feed records as the item's `artifact_out_failed` for a capture that failed, as on main: the error's own code, or
 * `feed_artifact_register_failed` for one without (a TypeError of the content, a SQLite error), so an item that cannot be captured does not
 * hold back its batch on every retry. A refusal of the call itself is not a failed capture: it is thrown again (`throwIfCallRefused`),
 * and the whole commit is rolled back with the item.
 */
export function feedCaptureFailure(error: unknown): string {
  throwIfCallRefused(error);
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
  return code || "feed_artifact_register_failed";
}

/** Pins each matched rule's capture in `writer`; a rule whose capture failed is listed with its code (`feedCaptureFailure`). */
export function captureFeedRules(writer: PluginArtifactWriter, item: FeedItemRecord, rules: readonly FeedOutRuleRecord[]): { failedRuleIds: string[]; errorCodes: string[] } {
  const failedRuleIds: string[] = [];
  const errorCodes: string[] = [];
  for (const rule of rules) {
    try {
      registerFeedCaptureVersion(writer, item, rule);
    } catch (error) {
      errorCodes.push(feedCaptureFailure(error));
      failedRuleIds.push(rule.rule_id);
    }
  }
  return { failedRuleIds, errorCodes };
}

const requestMatch = (body: Readonly<Record<string, unknown>>): FeedOutRuleMatch => ({
  ...(typeof body.contains === "string" ? { contains: body.contains } : {}),
  ...(typeof body.source_id === "string" ? { source_id: body.source_id } : {}),
  ...(typeof body.source_kind === "string" ? { source_kind: body.source_kind } : {}),
});
type RuleRequest = Omit<FeedOutRuleWrite, "judgment"> & { judgment?: unknown };

export function parseFeedOutRuleWrite(body: Readonly<Record<string, unknown>>): RuleRequest {
  return {
    ...(typeof body.name === "string" ? { name: body.name } : { name: "" }),
    enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
    ...("judgment" in body ? { judgment: body.judgment } : {}),
    admission: normalizeAdmission(body.admission),
    match: requestMatch(body),
  };
}

export function parseFeedOutRulePatch(body: Readonly<Record<string, unknown>>): Partial<RuleRequest> {
  const match = requestMatch(body);
  return {
    ...("judgment" in body ? { judgment: body.judgment } : {}),
    ...("admission" in body ? { admission: normalizeAdmission(body.admission) } : {}),
    ...(typeof body.name === "string" ? { name: body.name } : {}),
    ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
    ...(Object.keys(match).length ? { match } : {}),
  };
}

function normalizeAdmission(value: unknown): "suggest" | "inbox" {
  if (value === undefined || value === "suggest") return "suggest";
  if (value === "inbox") return "inbox";
  throw feedErrors.out_rule_invalid("Invalid capture rule admission mode", { key: "feed.error.rule-admission" });
}

function normalizeName(value: string): string {
  const name = value.trim();
  if (!name) {
    throw feedErrors.out_rule_invalid("Capture rule needs a name", { key: "feed.error.rule-name-required" });
  }
  return name;
}

function normalizeMatch(match: FeedOutRuleMatch): FeedOutRuleMatch {
  const contains = match.contains?.trim() ?? "";
  const sourceId = match.source_id?.trim() ?? "";
  const sourceKind = match.source_kind?.trim() ?? "";
  if (!contains && !sourceId && !sourceKind) {
    throw feedErrors.out_rule_invalid("Capture rule needs a keyword or source filter", { key: "feed.error.rule-filter-required" });
  }
  return {
    ...(contains ? { contains } : {}),
    ...(sourceId ? { source_id: sourceId } : {}),
    ...(sourceKind ? { source_kind: sourceKind } : {}),
  };
}

function mapOutRule(row: Row, projectId: string): FeedOutRuleRecord {
  return {
    project_id: projectId,
    rule_id: String(row.rule_id ?? ""),
    name: String(row.name ?? ""),
    enabled: Number(row.enabled) === 1,
    match: parseMatch(row.match_json),
    judgment: row.judgment_json == null ? null : JSON.parse(String(row.judgment_json)) as ActionReference,
    revision: String(row.revision),
    admission: row.admission === "inbox" ? "inbox" : "suggest",
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

function parseMatch(value: unknown): FeedOutRuleMatch {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed = JSON.parse(value) as FeedOutRuleMatch;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
