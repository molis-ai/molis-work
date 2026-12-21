import type { DatabaseSync } from "node:sqlite";
import type { ProjectSelection } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import {
  capability,
  permissionScopeKey,
  subjectKeyOf,
  type PermissionCaller,
  type PermissionGrantRecord,
  type PermissionRevokedEvent,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  type ExternalSessionDirectoryScope,
  type ExternalSessionReadScope,
  type ExternalSessionSuggestion,
} from "@molis-ai/molis-work-contracts/services/sessions";
import type { StoredAttributionDecision } from "./attribution.js";
import type { SessionPermissionsPort, SessionPermissionWriteOp } from "./ports.js";

export const SESSIONS_SCOPE_CAPABILITY_PREFIX = "sessions:scope:";
const SESSIONS_SCOPE_SUBJECT = subjectKeyOf({ kind: "human" });
const ASSISTANT_SUBJECT = subjectKeyOf({ kind: "assistant" });
const HOST_PERSON_CALLER: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };

export function sessionScopeCapability(entryId: ExternalToolId, locationKey: string): string {
  return `${SESSIONS_SCOPE_CAPABILITY_PREFIX}${entryId}:${locationKey}`;
}

export function parseSessionScopeCapability(cap: string): { entry_id: ExternalToolId; location_key: string } | null {
  if (!cap.startsWith(SESSIONS_SCOPE_CAPABILITY_PREFIX)) return null;
  const rest = cap.slice(SESSIONS_SCOPE_CAPABILITY_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep === rest.length - 1) return null;
  return { entry_id: rest.slice(0, sep) as ExternalToolId, location_key: rest.slice(sep + 1) };
}

export interface StoredProjectAiReadRow {
  project_id: string;
  allowed: boolean;
  revision: number;
  decided_by: string;
  decided_at: string;
}

export interface StoredSuggestionRow {
  session_key: string;
  status: ExternalSessionSuggestion["status"];
  reason_code?: ExternalSessionSuggestion["reason_code"];
  project_id: string | null;
  alternatives: string[];
  reason: string;
  evidence: Array<{ kind: "directory" | "title" | "message"; text: string }>;
  input_digest: string;
  prompt_fingerprint: string;
  created_at: string;
}

export interface AggregatedProjectSessionGroup {
  entry_id: ExternalToolId;
  location_key: string;
  directory_key: string | null;
  decision: string | null;
  decision_project_id: string | null;
  derived_state: string | null;
  derived_project_id: string | null;
  reported_project_id: string | null;
  count: number;
}

function parseScopeGrant(row: PermissionGrantRecord): ExternalSessionReadScope | null {
  const parsedCap = parseSessionScopeCapability(row.capability);
  if (!parsedCap) return null;
  const cov = row.coverage;
  let directories: ExternalSessionDirectoryScope = { mode: "linked_projects" };
  const rawDirs = cov?.directories as { mode?: unknown } | undefined;
  if (rawDirs?.mode === "all" || rawDirs?.mode === "linked_projects") {
    directories = { mode: rawDirs.mode };
  }
  const connectionId = typeof cov?.connection_id === "string" ? cov.connection_id : null;
  const revision = typeof cov?.revision === "number" && Number.isFinite(cov.revision) ? cov.revision : 1;
  const decidedAt = typeof cov?.decided_at === "string" ? cov.decided_at : row.createdAt;
  return {
    entry_id: parsedCap.entry_id,
    location_key: parsedCap.location_key,
    allowed: row.effect === "allow",
    directories,
    connection_id: connectionId,
    revision,
    decided_at: decidedAt,
  };
}

function parseProjectAiReadGrant(row: PermissionGrantRecord): StoredProjectAiReadRow | null {
  if (row.scope.kind !== "partition" || row.capability !== capability.sessionsRead) return null;
  const cov = row.coverage;
  return {
    project_id: row.scope.partitionId,
    allowed: row.effect === "allow",
    revision: typeof cov?.revision === "number" && Number.isFinite(cov.revision) ? cov.revision : 1,
    decided_by: typeof cov?.decided_by === "string" ? cov.decided_by : "person",
    decided_at: typeof cov?.decided_at === "string" ? cov.decided_at : row.createdAt,
  };
}

function parseSuggestionRow(raw: Record<string, unknown>): StoredSuggestionRow {
  let alternatives: string[] = [];
  let evidence: Array<{ kind: "directory" | "title" | "message"; text: string }> = [];
  try {
    const parsed = JSON.parse(String(raw.alternatives ?? "[]")) as unknown;
    if (Array.isArray(parsed)) alternatives = parsed.filter((v): v is string => typeof v === "string");
  } catch { /* ignore */ }
  try {
    const parsed = JSON.parse(String(raw.evidence ?? "[]")) as unknown;
    if (Array.isArray(parsed)) {
      evidence = parsed.filter((item): item is { kind: "directory" | "title" | "message"; text: string } =>
        Boolean(
          item
          && typeof item === "object"
          && ("kind" in item)
          && (item.kind === "directory" || item.kind === "title" || item.kind === "message")
          && typeof (item as { text?: unknown }).text === "string",
        ),
      );
    }
  } catch { /* ignore */ }
  const status = raw.status === "ready" || raw.status === "no_match" ? raw.status : "failed";
  return {
    session_key: String(raw.session_key),
    status,
    project_id: typeof raw.project_id === "string" ? raw.project_id : null,
    alternatives,
    reason: String(raw.reason ?? ""),
    ...(raw.reason_code === "material_too_large" || raw.reason_code === "material_capacity_full" ? { reason_code: raw.reason_code } : {}),
    evidence,
    input_digest: String(raw.input_digest ?? ""),
    prompt_fingerprint: String(raw.prompt_fingerprint ?? ""),
    created_at: String(raw.created_at),
  };
}

export function materializeSuggestion(
  row: StoredSuggestionRow | undefined,
  projectMap: ReadonlyMap<string, ProjectSelection>,
): ExternalSessionSuggestion | null {
  if (!row) return null;
  const project = row.project_id ? projectMap.get(row.project_id) ?? null : null;
  const alternatives = row.alternatives
    .map(id => projectMap.get(id))
    .filter((item): item is ProjectSelection => item !== undefined);
  const status = row.status === "ready" && !project ? "no_match" : row.status;
  return {
    status,
    project: status === "ready" ? project : null,
    alternatives,
    reason: row.reason,
    ...(row.reason_code ? { reason_code: row.reason_code } : {}),
    evidence: row.evidence,
    created_at: row.created_at,
  };
}

/**
 * Owns person-controlled scope permits and project AI read switches (persisted solely in `UnifiedPermissionService`, `P1-05`),
 * plus attribution decisions and suggestion cache rows in `home.db`.
 */
export class SessionsDecisionStore {
  private readonly permissions: SessionPermissionsPort;
  private readonly revocations = new Map<string, number>();
  private writingPermitScope?: string;

  constructor(private readonly db: DatabaseSync, permissions: SessionPermissionsPort) {
    if (!permissions) throw new ActionError("actions.unavailable", "Session decision store requires the permissions service", { kind: "unavailable", text_key: "common.error.unavailable" });
    this.permissions = permissions;
  }

  noteRevocation(scopeKey: string, cap: string): void {
    const key = `${scopeKey}\0${cap}`;
    this.revocations.set(key, (this.revocations.get(key) ?? 0) + 1);
  }

  revocationCount(scopeKey: string, cap: string): number {
    return this.revocations.get(`${scopeKey}\0${cap}`) ?? 0;
  }

  readScopes(): ExternalSessionReadScope[] {
    const rows = this.permissions.listGrantsSync({
      scopeKey: "home",
      subjectKey: SESSIONS_SCOPE_SUBJECT,
      capabilityPrefix: SESSIONS_SCOPE_CAPABILITY_PREFIX,
    });
    // If both allow and deny ever coexist for one scope, deny wins (`C-09`).
    const byKey = new Map<string, ExternalSessionReadScope>();
    for (const row of rows) {
      const parsed = parseScopeGrant(row);
      if (!parsed) continue;
      const key = `${parsed.entry_id}\0${parsed.location_key}`;
      const existing = byKey.get(key);
      if (!existing || !parsed.allowed) byKey.set(key, parsed);
    }
    return [...byKey.values()].sort((a, b) => a.entry_id.localeCompare(b.entry_id) || a.location_key.localeCompare(b.location_key));
  }

  getReadScope(entryId: ExternalToolId, locationKey: string): ExternalSessionReadScope | null {
    const cap = sessionScopeCapability(entryId, locationKey);
    const rows = this.permissions.listGrantsSync({
      scopeKey: "home",
      subjectKey: SESSIONS_SCOPE_SUBJECT,
      capabilityPrefix: cap,
    }).filter(row => row.capability === cap);
    if (rows.length === 0) return null;
    const deny = rows.find(row => row.effect === "deny");
    return parseScopeGrant(deny ?? rows[0]!);
  }

  upsertReadScopes(
    writes: ReadonlyArray<{
      entry_id: ExternalToolId;
      location_key: string;
      allowed: boolean;
      directories: ExternalSessionDirectoryScope;
      connection_id: string | null;
      decided_at: string;
    }>,
    caller: PermissionCaller = HOST_PERSON_CALLER,
  ): ExternalSessionReadScope[] {
    if (writes.length === 0) return [];
    const results: ExternalSessionReadScope[] = [];
    const ops: SessionPermissionWriteOp[] = [];
    for (const row of writes) {
      const existing = this.getReadScope(row.entry_id, row.location_key);
      const revision = (existing?.revision ?? 0) + 1;
      ops.push({
        kind: "store",
        input: {
          scope: { kind: "home" },
          subjectKey: SESSIONS_SCOPE_SUBJECT,
          capability: sessionScopeCapability(row.entry_id, row.location_key),
          origin: "explicit_grant",
          source: "ui_toggle",
          coverage: {
            entry_id: row.entry_id,
            location_key: row.location_key,
            directories: row.directories,
            connection_id: row.connection_id,
            revision,
            decided_at: row.decided_at,
          },
        },
        effect: row.allowed ? "allow" : "deny",
        liftsDeny: true,
      });
      results.push({ ...row, revision });
    }
    this.permissions.applySync(caller, ops);
    return results;
  }

  upsertReadScope(
    row: {
      entry_id: ExternalToolId;
      location_key: string;
      allowed: boolean;
      directories: ExternalSessionDirectoryScope;
      connection_id: string | null;
      decided_at: string;
    },
    caller: PermissionCaller = HOST_PERSON_CALLER,
  ): ExternalSessionReadScope {
    return this.upsertReadScopes([row], caller)[0]!;
  }

  projectAiReads(): Map<string, StoredProjectAiReadRow> {
    const rows = this.permissions.listGrantsSync({
      subjectKey: ASSISTANT_SUBJECT,
      capabilityPrefix: capability.sessionsRead,
    });
    const map = new Map<string, StoredProjectAiReadRow>();
    for (const row of rows) {
      const parsed = parseProjectAiReadGrant(row);
      if (!parsed) continue;
      const existing = map.get(parsed.project_id);
      if (!existing || !parsed.allowed) map.set(parsed.project_id, parsed);
    }
    return map;
  }

  getProjectAiRead(projectId: string): StoredProjectAiReadRow | null {
    const rows = this.permissions.listGrantsSync({
      scopeKey: permissionScopeKey({ kind: "partition", partitionId: projectId }),
      subjectKey: ASSISTANT_SUBJECT,
      capabilityPrefix: capability.sessionsRead,
    }).filter(row => row.capability === capability.sessionsRead);
    if (rows.length === 0) return null;
    const deny = rows.find(row => row.effect === "deny");
    return parseProjectAiReadGrant(deny ?? rows[0]!);
  }

  isPermitWrite(event: PermissionRevokedEvent): boolean {
    return event.scopeKey === this.writingPermitScope && event.subjectKey === ASSISTANT_SUBJECT;
  }

  setProjectAiRead(
    projectId: string,
    allowed: boolean,
    actorId: string,
    now: string,
    caller: PermissionCaller = HOST_PERSON_CALLER,
  ): StoredProjectAiReadRow {
    const existing = this.getProjectAiRead(projectId);
    const revision = (existing?.revision ?? 0) + 1;
    const scope = { kind: "partition", partitionId: projectId } as const;
    // applySync emits revocations before returning. Only this write persists a new permit revision.
    const previous = this.writingPermitScope;
    this.writingPermitScope = permissionScopeKey(scope);
    try {
      this.permissions.applySync(caller, [{
        kind: "store",
        input: {
          scope,
          subjectKey: ASSISTANT_SUBJECT,
          capability: capability.sessionsRead,
          origin: "explicit_grant",
          source: "ui_toggle",
          coverage: { revision, decided_by: actorId, decided_at: now },
        },
        effect: allowed ? "allow" : "deny",
        liftsDeny: true,
      }]);
    } finally {
      this.writingPermitScope = previous;
    }
    return { project_id: projectId, allowed, revision, decided_by: actorId, decided_at: now };
  }

  clearProjectAiRead(projectId: string): void {
    const rows = this.permissions.listGrantsSync({
      scopeKey: permissionScopeKey({ kind: "partition", partitionId: projectId }),
      subjectKey: ASSISTANT_SUBJECT,
      capabilityPrefix: capability.sessionsRead,
    }).filter(row => row.capability === capability.sessionsRead);
    if (rows.length === 0) return;
    this.permissions.applySync(HOST_PERSON_CALLER, rows.map(row => ({ kind: "revoke" as const, grantId: row.grantId })));
  }

  getAttributionDecision(sessionKey: string): StoredAttributionDecision | null {
    const raw = this.db.prepare("SELECT * FROM session_attributions WHERE session_key = ?").get(sessionKey) as Record<string, unknown> | undefined;
    if (!raw) return null;
    return {
      decision: raw.decision === "project" || raw.decision === "leave_unfiled" ? raw.decision : "clear",
      project_id: typeof raw.project_id === "string" ? raw.project_id : null,
      basis: raw.basis === "suggestion_accepted" ? "suggestion_accepted" : raw.basis === "user_chose" ? "user_chose" : null,
      revision: Number(raw.revision),
      decided_at: String(raw.decided_at),
    };
  }

  previousAttribution(sessionKey: string): Pick<StoredAttributionDecision, "decision" | "project_id" | "basis"> | null {
    const row = this.db.prepare(`
      SELECT previous_decision AS decision, previous_project_id AS project_id, previous_basis AS basis
      FROM session_attributions WHERE session_key = ?
    `).get(sessionKey);
    return row as Pick<StoredAttributionDecision, "decision" | "project_id" | "basis"> | undefined ?? null;
  }

  allAttributionDecisions(): Map<string, StoredAttributionDecision> {
    const rows = this.db.prepare("SELECT * FROM session_attributions").all() as Record<string, unknown>[];
    const map = new Map<string, StoredAttributionDecision>();
    for (const raw of rows) {
      map.set(String(raw.session_key), {
        decision: raw.decision === "project" || raw.decision === "leave_unfiled" ? raw.decision : "clear",
        project_id: typeof raw.project_id === "string" ? raw.project_id : null,
        basis: raw.basis === "suggestion_accepted" ? "suggestion_accepted" : raw.basis === "user_chose" ? "user_chose" : null,
        revision: Number(raw.revision),
        decided_at: String(raw.decided_at),
      });
    }
    return map;
  }

  setAttributionDecision(input: {
    session_key: string;
    decision: "project" | "leave_unfiled" | "clear";
    project_id: string | null;
    basis: "user_chose" | "suggestion_accepted" | null;
    actor_id: string;
    decided_at: string;
  }): StoredAttributionDecision {
    const existing = this.getAttributionDecision(input.session_key);
    const revision = (existing?.revision ?? 0) + 1;
    this.db.prepare(`
      INSERT INTO session_attributions (session_key, decision, project_id, basis, revision, decided_by, decided_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET
        previous_decision = session_attributions.decision,
        previous_project_id = session_attributions.project_id,
        previous_basis = session_attributions.basis,
        decision = excluded.decision,
        project_id = excluded.project_id,
        basis = excluded.basis,
        revision = excluded.revision,
        decided_by = excluded.decided_by,
        decided_at = excluded.decided_at
    `).run(
      input.session_key,
      input.decision,
      input.project_id,
      input.basis,
      revision,
      input.actor_id,
      input.decided_at,
    );
    return {
      decision: input.decision,
      project_id: input.project_id,
      basis: input.basis,
      revision,
      decided_at: input.decided_at,
    };
  }

  getSuggestion(sessionKey: string): StoredSuggestionRow | undefined {
    const raw = this.db.prepare("SELECT * FROM session_suggestions WHERE session_key = ?").get(sessionKey) as Record<string, unknown> | undefined;
    return raw ? parseSuggestionRow(raw) : undefined;
  }

  allSuggestions(): Map<string, StoredSuggestionRow> {
    const rows = this.db.prepare("SELECT * FROM session_suggestions").all() as Record<string, unknown>[];
    const map = new Map<string, StoredSuggestionRow>();
    for (const raw of rows) {
      const parsed = parseSuggestionRow(raw);
      map.set(parsed.session_key, parsed);
    }
    return map;
  }

  upsertSuggestion(row: StoredSuggestionRow): void {
    this.db.prepare(`
      INSERT INTO session_suggestions (
        session_key, status, project_id, alternatives, reason, reason_code, evidence, input_digest, prompt_fingerprint, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET
        status = excluded.status,
        project_id = excluded.project_id,
        alternatives = excluded.alternatives,
        reason = excluded.reason,
        reason_code = excluded.reason_code,
        evidence = excluded.evidence,
        input_digest = excluded.input_digest,
        prompt_fingerprint = excluded.prompt_fingerprint,
        created_at = excluded.created_at
    `).run(
      row.session_key,
      row.status,
      row.project_id,
      JSON.stringify(row.alternatives),
      row.reason,
      row.reason_code ?? null,
      JSON.stringify(row.evidence),
      row.input_digest,
      row.prompt_fingerprint,
      row.created_at,
    );
  }

  aggregateProjectSessionGroups(): AggregatedProjectSessionGroup[] {
    const rows = this.db.prepare(`
      SELECT
        s.entry_id AS entry_id,
        s.location_key AS location_key,
        s.directory_key AS directory_key,
        a.decision AS decision,
        a.project_id AS decision_project_id,
        d.derived_state AS derived_state,
        d.derived_project_id AS derived_project_id,
        s.reported_project_id AS reported_project_id,
        COUNT(*) AS count
      FROM external_sessions AS s
      LEFT JOIN session_attributions AS a ON a.session_key = s.session_key
      LEFT JOIN session_directories AS d ON d.directory_key = s.directory_key
      WHERE s.gone_at IS NULL AND s.subagent = 0
      GROUP BY
        s.entry_id,
        s.location_key,
        s.directory_key,
        a.decision,
        a.project_id,
        d.derived_state,
        d.derived_project_id,
        s.reported_project_id
    `).all() as Record<string, unknown>[];
    return rows.map(raw => ({
      entry_id: String(raw.entry_id) as ExternalToolId,
      location_key: String(raw.location_key),
      directory_key: typeof raw.directory_key === "string" ? raw.directory_key : null,
      decision: typeof raw.decision === "string" ? raw.decision : null,
      decision_project_id: typeof raw.decision_project_id === "string" ? raw.decision_project_id : null,
      derived_state: typeof raw.derived_state === "string" ? raw.derived_state : null,
      derived_project_id: typeof raw.derived_project_id === "string" ? raw.derived_project_id : null,
      reported_project_id: typeof raw.reported_project_id === "string" ? raw.reported_project_id : null,
      count: Number(raw.count),
    }));
  }
}
