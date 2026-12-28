import { createHmac, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import type { ObservationEvidence, ObservationSubject } from "@molis-ai/molis-work-contracts/services/observation";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import {
  createLocalPayloadProtection,
  homeSqlitePath,
  sqlPlaceholders,
  withHomeTransaction,
  type HomeTables,
  type SecretStore,
} from "@molis-ai/molis-work-storage";
import type { PendingEvidence } from "./records.js";

/** The Home secrets the evidence is sealed and digested with (contract-design §6). Both live in the Home's secret store, never in the library. */
export const OBSERVATION_EVIDENCE_KEY_REF = "system:observation:evidence:v1";
export const OBSERVATION_DIGEST_KEY_REF = "system:observation:digest:v1";

/**
 * What the write batch needs to keep a snapshot: a keyed digest (so a copy of the library cannot confirm a guessed text) and the seal.
 * Either may throw when the key cannot be had; the batch then keeps that evidence as `missing: not_obtained`.
 */
export interface ObservationKeys {
  digest(text: string): string;
  seal(body: Uint8Array, digest: string): Uint8Array;
  open(sealed: Uint8Array, digest: string): Uint8Array;
}

/**
 * The keys from the Home's secret store. `hasEvidence`: whether the library already holds sealed bodies, so a key that went missing is
 * reported as unavailable instead of being made anew over data it can no longer open.
 */
export function observationKeys(secrets: Pick<SecretStore, "get" | "createIfAbsent">, hasEvidence: () => boolean): ObservationKeys {
  const protection = createLocalPayloadProtection({ secrets, keyRef: OBSERVATION_EVIDENCE_KEY_REF, scope: "observation-evidence", authorize: () => {}, hasProtectedData: hasEvidence });
  let digestKey: Buffer | undefined;
  const key = (): Buffer => {
    if (digestKey) return digestKey;
    let raw = secrets.get(OBSERVATION_DIGEST_KEY_REF);
    if (raw === null) {
      if (hasEvidence()) throw new Error("observation digest key missing");
      secrets.createIfAbsent(OBSERVATION_DIGEST_KEY_REF, randomBytes(32).toString("base64"));
      raw = secrets.get(OBSERVATION_DIGEST_KEY_REF);
    }
    const value = raw === null ? undefined : Buffer.from(raw, "base64");
    if (!value || value.length !== 32) throw new Error("observation digest key unreadable");
    return digestKey = value;
  };
  return {
    digest: text => createHmac("sha256", key()).update(text, "utf8").digest("hex"),
    seal: (body, digest) => protection.seal(body, digest),
    open: (sealed, digest) => protection.open(sealed, digest),
  };
}

/** What resolving one record's evidence did, for the coverage register (§8) and the read-coalescing key (§7). */
interface ResolvedEvidence {
  readonly evidence: readonly ObservationEvidence[];
  readonly kept: readonly string[];
  readonly digests: readonly string[];
  readonly truncated: number;
  readonly redacted: number;
  readonly by_rule: number;
  readonly unavailable: number;
  readonly stored_blob_bytes: number;
}

/**
 * Turn a record's queued evidence into what is stored (contract-design §6), inside the write batch: redact credential shapes, take the
 * keyed digest, and keep the body once per digest, compressed and sealed. A body the rule keeps out (a page
 * read's result), keeps only its digest and length. Missing references a writer gave are counted under their reason.
 */
export function resolveEvidence(db: DatabaseSync, keys: ObservationKeys, pending: readonly PendingEvidence[], storedAt: string): ResolvedEvidence {
  const evidence: ObservationEvidence[] = [], kept: string[] = [], digests: string[] = [];
  let truncated = 0, redacted = 0, byRule = 0, unavailable = 0, storedBlobBytes = 0;
  const exists = db.prepare("SELECT 1 FROM evidence_blobs WHERE digest = ?");
  const insert = db.prepare("INSERT OR IGNORE INTO evidence_blobs (digest, bytes, media_type, body, stored_at) VALUES (?, ?, ?, ?, ?)");
  for (const item of pending) {
    if ("ref" in item) {
      evidence.push({ role: item.role, ref: item.ref });
      if (item.ref.kind === "missing") {
        if (item.ref.reason === "truncated") truncated++;
        else if (item.ref.reason === "redacted") redacted++;
        else if (item.ref.reason === "by_rule") byRule++;
      }
      continue;
    }
    const text = redactSecrets(item.content.text), wasRedacted = text !== item.content.text, bytes = Buffer.byteLength(text, "utf8");
    if (wasRedacted) redacted++;
    let digest: string;
    try { digest = keys.digest(text); }
    catch { unavailable++; evidence.push({ role: item.role, ref: { kind: "missing", reason: "not_obtained" } }); continue; }
    digests.push(digest);
    if (item.digest_only) {
      byRule++;
      evidence.push({ role: item.role, ref: { kind: "missing", reason: "by_rule", digest, bytes } });
      continue;
    }
    if (!exists.get(digest)) {
      let body: Uint8Array;
      try { body = keys.seal(gzipSync(Buffer.from(text, "utf8")), digest); }
      catch { unavailable++; evidence.push({ role: item.role, ref: { kind: "missing", reason: "not_obtained" } }); continue; }
      insert.run(digest, bytes, item.content.media_type, body, storedAt);
      storedBlobBytes += 32 + Buffer.byteLength(digest, "utf8") + body.byteLength;
    }
    kept.push(digest);
    evidence.push({ role: item.role, ref: { kind: "snapshot", digest, bytes, media_type: item.content.media_type, ...(wasRedacted ? { redacted: true as const } : {}) } });
  }
  return { evidence, kept, digests, truncated, redacted, by_rule: byRule, unavailable, stored_blob_bytes: storedBlobBytes };
}

/** A kept snapshot's text, opened with the Home's key; undefined when there is none under this digest. */
export function snapshotText(db: DatabaseSync, keys: ObservationKeys, digest: string): string | undefined {
  const row = db.prepare("SELECT body FROM evidence_blobs WHERE digest = ?").get(digest) as { body: Uint8Array } | undefined;
  return row ? gunzipSync(keys.open(row.body, digest)).toString("utf8") : undefined;
}

/** Drop the bodies no record refers to any more (contract-design §6, D1 question 1): a snapshot lives exactly as long as its references. */
export function collectUnreferenced(db: DatabaseSync): void {
  db.exec("DELETE FROM evidence_blobs WHERE NOT EXISTS (SELECT 1 FROM record_evidence WHERE record_evidence.digest = evidence_blobs.digest)");
}

/**
 * Records, their evidence snapshots, and the coverage register (contract-design §3, §6, §8), in the Home's `observation` block
 * (`<Home>/observation/observation.db`, 113-4 ②). Only this package reads or writes these tables.
 */
const OBSERVATION_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS records (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    record_id TEXT NOT NULL UNIQUE,
    owner_kind TEXT NOT NULL,
    owner_id TEXT,
    fact TEXT NOT NULL,
    provider_id TEXT,
    stage TEXT,
    outcome TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    principal_kind TEXT,
    audience TEXT NOT NULL,
    delegated_by TEXT,
    entry TEXT NOT NULL,
    project_id TEXT,
    install_id TEXT,
    occurred_at TEXT NOT NULL,
    received_at TEXT NOT NULL,
    clock_adjusted INTEGER NOT NULL DEFAULT 0,
    call_id TEXT,
    invocation_id TEXT,
    parent_invocation_id TEXT,
    runtime_session_id TEXT,
    run_id TEXT,
    work_ref TEXT,
    source_class TEXT NOT NULL,
    subjects TEXT NOT NULL,
    conditions TEXT NOT NULL,
    detail TEXT NOT NULL,
    evidence TEXT NOT NULL,
    coalesced_count INTEGER,
    coalesced_last_at TEXT
  );
  CREATE INDEX IF NOT EXISTS records_project_time ON records (project_id, occurred_at);
  CREATE INDEX IF NOT EXISTS records_call ON records (call_id);
  CREATE INDEX IF NOT EXISTS records_invocation ON records (invocation_id);
  CREATE INDEX IF NOT EXISTS records_run ON records (run_id);
  CREATE INDEX IF NOT EXISTS records_fact_time ON records (fact, occurred_at);
  CREATE INDEX IF NOT EXISTS records_provider ON records (provider_id);
  CREATE TABLE IF NOT EXISTS evidence_blobs (
    digest TEXT PRIMARY KEY,
    bytes INTEGER NOT NULL,
    media_type TEXT NOT NULL,
    body BLOB NOT NULL,
    stored_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS record_evidence (
    seq INTEGER NOT NULL,
    digest TEXT NOT NULL,
    PRIMARY KEY (seq, digest)
  );
  CREATE INDEX IF NOT EXISTS record_evidence_digest ON record_evidence (digest);
  CREATE TABLE IF NOT EXISTS coverage (
    owner TEXT NOT NULL,
    fact TEXT NOT NULL,
    entry TEXT NOT NULL,
    project_id TEXT NOT NULL,
    state TEXT NOT NULL,
    since TEXT NOT NULL,
    since_version TEXT NOT NULL,
    reason TEXT,
    truncated INTEGER NOT NULL DEFAULT 0,
    redacted INTEGER NOT NULL DEFAULT 0,
    by_rule INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (owner, fact, entry, project_id)
  );
  CREATE TABLE IF NOT EXISTS coverage_gaps (
    gap_id INTEGER PRIMARY KEY,
    owner TEXT NOT NULL,
    fact TEXT NOT NULL,
    entry TEXT NOT NULL,
    project_id TEXT NOT NULL,
    state TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    count INTEGER NOT NULL,
    reason TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS coverage_gaps_project ON coverage_gaps (project_id, started_at);
  CREATE TABLE IF NOT EXISTS writer_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

const HOLDS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS evaluation_holds (
    hold_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    sample_id TEXT NOT NULL,
    project_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT,
    note TEXT
  );
  CREATE INDEX IF NOT EXISTS evaluation_holds_sample ON evaluation_holds (sample_id);
  CREATE INDEX IF NOT EXISTS evaluation_holds_project ON evaluation_holds (project_id);
  CREATE TABLE IF NOT EXISTS evaluation_hold_records (
    hold_id TEXT NOT NULL,
    record_id TEXT NOT NULL,
    seq INTEGER,
    PRIMARY KEY (hold_id, record_id)
  );
  CREATE INDEX IF NOT EXISTS evaluation_hold_records_seq ON evaluation_hold_records (seq);
  CREATE INDEX IF NOT EXISTS evaluation_hold_records_record ON evaluation_hold_records (record_id);
`;

/**
 * Which records an evaluation sample keeps from clean-up. Only a Home that uses the evaluation has these tables (decision 78, BLIND-26): the
 * first hold makes them, and every other read or clean-up asks `holdsKept` first.
 */
export const OBSERVATION_HOLDS_HOME_TABLES: HomeTables = {
  block: "observation",
  owner: "horizontal/observation",
  on_demand: true,
  schema: HOLDS_SCHEMA_SQL,
  // Before the records go (its place in the Host's list): a hold with no project of its own is found through the records it keeps.
  forgetProject: { id: "observation-holds", label: null, forget: (db, projectId) => {
    db.prepare("DELETE FROM evaluation_hold_records WHERE seq IN (SELECT seq FROM records WHERE project_id = ?)").run(projectId);
    db.prepare("DELETE FROM evaluation_hold_records WHERE hold_id IN (SELECT hold_id FROM evaluation_holds WHERE project_id = ?)").run(projectId);
    db.prepare("DELETE FROM evaluation_holds WHERE project_id = ?").run(projectId);
  } },
};

export function holdsKept(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'evaluation_hold_records'").get() !== undefined;
}

/** Whether an active hold covers the `records` row, for a `WHERE` or a column; its one parameter is now. */
export function activeHoldSql(db: DatabaseSync): string {
  return holdsKept(db) ? `EXISTS (SELECT 1 FROM evaluation_hold_records hr JOIN evaluation_holds h ON h.hold_id = hr.hold_id
  WHERE hr.seq = records.seq AND hr.record_id = records.record_id AND (h.expires_at IS NULL OR h.expires_at > ?))` : "(? IS NULL)";
}

/**
 * The observation layer's tables in the Home's `observation` block (113-4 ②): registered by the Host's list, opened only through
 * `withHomeDatabase`. A deleted project's records go in one transaction of the block; a running Host's layer takes the step over by its id.
 */
export const OBSERVATION_HOME_TABLES: HomeTables = {
  block: "observation",
  owner: "horizontal/observation",
  schema: OBSERVATION_SCHEMA_SQL,
  forgetProject: { id: "observation", label: { key: "workbench.project-deletion.observation" }, forget: (db, projectId) => {
    db.prepare("DELETE FROM record_evidence WHERE seq IN (SELECT seq FROM records WHERE project_id = ?)").run(projectId);
    db.prepare("DELETE FROM records WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM coverage WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM coverage_gaps WHERE project_id = ?").run(projectId);
    collectUnreferenced(db);
  } },
};

/** Which plugin's data the person cleared, and the ids its calls carry: its installations, and the provider ids its actions answer under. */
export interface PluginPurge {
  readonly plugin_id: string;
  readonly install_ids: readonly string[];
  readonly provider_ids: readonly string[];
  /** A project-level installation: only that project's records. Absent: a Home-level installation, every project. */
  readonly project_id?: string;
}

/**
 * Clear a plugin's data (contract-design §6; OCL-12: plugin purge overrides evaluation holds): the records it owns go; the action-call
 * records of calls it answered (`provider_id`) or made (`install_id`) stay as who called what and how it ended, without the objects they
 * changed and with every piece of evidence turned into `missing: purged`. Inside the caller's transaction (`homeTransaction`).
 */
export function purgePluginRows(db: DatabaseSync, purge: PluginPurge, now: string): void {
  const owner = `plugin:${purge.plugin_id}`;
  const marks = (values: readonly string[]) => sqlPlaceholders(values.length) || "NULL";
  const scope = purge.project_id === undefined ? "" : " AND project_id = ?", scoped = purge.project_id === undefined ? [] : [purge.project_id];
  if (holdsKept(db)) db.prepare(`UPDATE evaluation_hold_records SET seq = NULL WHERE seq IN (SELECT seq FROM records WHERE owner_kind = 'plugin' AND owner_id = ?${scope})`).run(purge.plugin_id, ...scoped);
  db.prepare(`DELETE FROM record_evidence WHERE seq IN (SELECT seq FROM records WHERE owner_kind = 'plugin' AND owner_id = ?${scope})`).run(purge.plugin_id, ...scoped);
  const owned = db.prepare(`DELETE FROM records WHERE owner_kind = 'plugin' AND owner_id = ?${scope}`).run(purge.plugin_id, ...scoped).changes;
  const calls = db.prepare(`SELECT seq, fact, subjects, evidence FROM records WHERE (provider_id IN (${marks(purge.provider_ids)}) OR install_id IN (${marks(purge.install_ids)}))${scope}`)
    .all(...purge.provider_ids, ...purge.install_ids, ...scoped) as { seq: number; fact: string; subjects: string; evidence: string }[];
  const update = db.prepare("UPDATE records SET subjects = ?, evidence = ? WHERE seq = ?"), unlink = db.prepare("DELETE FROM record_evidence WHERE seq = ?");
  for (const call of calls) {
    const evidence = (JSON.parse(call.evidence) as ObservationEvidence[]).map(item => ({ role: item.role, ref: { kind: "missing", reason: "purged" } }));
    // Which objects a call changed goes with what it said of them.
    const subjects = call.fact === "action.call" ? JSON.stringify((JSON.parse(call.subjects) as ObservationSubject[]).filter(({ kind }) => kind === "action" || kind === "plugin")) : call.subjects;
    update.run(subjects, JSON.stringify(evidence), call.seq);
    unlink.run(call.seq);
  }
  db.prepare(`DELETE FROM coverage WHERE owner = ?${scope}`).run(owner, ...scoped);
  db.prepare("INSERT INTO coverage_gaps (owner, fact, entry, project_id, state, started_at, ended_at, count, reason) VALUES (?, '*', 'plugin', ?, 'purged', ?, ?, ?, 'plugin_data_cleared')")
    .run(owner, purge.project_id ?? "", now, now, Number(owned) + calls.length);
}

/** A plugin's clean-up for a process that runs no observation layer (the command line, the uninstaller), when the block is there. */
export function purgeObservationPluginFile(home: string, purge: PluginPurge, now: string): void {
  if (!existsSync(homeSqlitePath(home, OBSERVATION_HOME_TABLES.block))) return;
  withHomeTransaction(home, OBSERVATION_HOME_TABLES, db => {
    purgePluginRows(db, purge, now);
    collectUnreferenced(db);
  });
}
