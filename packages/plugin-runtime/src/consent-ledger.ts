import { randomUUID } from "node:crypto";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import {
  type PermissionCaller, type PermissionGrantInput, type PermissionGrantQuery, type PermissionGrantRecord,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginErrors, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PluginConsentGrant,
  PluginConsentGranter,
  PluginConsentKind,
  PluginConsentRecord,
  PluginDeclarationNeedingConsent,
} from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

// Plugin declaration consents (default_wiring, default_group, local_directory) converge onto UnifiedPermissionService
// (`permission_grants` in home.db under `scope: home`, `subjectKey: plugin:<uuid>`, `capability: plugin:consent:<kind>:<subject>`),
// with zero parallel `plugin_consents` SQLite table (batch 113 P3b, Decision 70).

export const PLUGIN_CONSENT_CAPABILITY_PREFIX = "plugin:consent:";
export const pluginConsentCapability = (kind: PluginConsentKind, subject: string): string =>
  `${PLUGIN_CONSENT_CAPABILITY_PREFIX}${kind}:${subject}`;

/** What one install gives the ledger: the consents for the Manifest it installed. */
export interface PluginConsentEntry {
  readonly plugin_id: string;
  readonly manifest_digest: string;
  readonly granted_by: PluginConsentGranter;
  readonly grants: readonly PluginConsentGrant[];
  readonly at: string;
}

export interface PluginConsentLedger {
  /**
   * Writes the consents the entry gives, and answers the rows it wrote. A consent a person already holds (not revoked) for the same
   * plugin UUID, kind and subject is not written again. A `host_build` consent is not written when any row for it exists, revoked
   * or not: the Host agreeing again at the next start must not undo a person's revocation. A person's own consent after a
   * revocation is a new row.
   */
  record(entry: PluginConsentEntry): PluginConsentRecord[];
  /** Every row of a plugin, revoked ones included, oldest first. */
  consents(pluginId: string): PluginConsentRecord[];
  consent(consentId: string): PluginConsentRecord | null;
  /**
   * Takes one agreement back: writes `revoked_at` on the row and answers it, or answers null when no row has that id. Revoking a row that
   * is already revoked changes nothing (the first time stays). Only this call writes `revoked_at`; a revoked row is never deleted, and a
   * host build's agreement is not written again after it (`record`).
   */
  revoke(consentId: string, at: string): PluginConsentRecord | null;
}

/** Narrow synchronous backend satisfied by `LocalPermissionService` (`horizontal/permissions`). */
export interface PermissionConsentBackend {
  listGrantsSync(query: PermissionGrantQuery): readonly PermissionGrantRecord[];
  applySync(
    caller: PermissionCaller,
    ops: readonly {
      readonly kind: "store";
      readonly input: PermissionGrantInput;
      readonly effect?: "allow" | "deny";
      readonly grantId?: string;
      readonly liftsDeny?: boolean;
    }[],
  ): void;
}

const CONSENT_PERSON_CALLER: PermissionCaller = {
  principal: { kind: "human", entry: "workbench" },
  project_id: null,
};

const VALID_KINDS: ReadonlySet<string> = new Set(["default_wiring", "default_group", "local_directory"]);
const key = (row: { plugin_id: string; kind: string; subject: string }) =>
  JSON.stringify([row.plugin_id, row.kind, row.subject]);

const copyConsent = (row: PluginConsentRecord): PluginConsentRecord => ({ ...row });

/** Whether a default wiring's subject (`<port><-<source>:<port>@<signature>`) names one of the platform's own producers as its source. */
function defaultWiringReadsSystemSource(subject: string): boolean {
  const from = subject.indexOf("<-");
  return from >= 0 && systemOutputSource(subject.slice(from + 2).split(":", 1)[0] ?? "") !== undefined;
}

function newRows(entry: PluginConsentEntry, existing: readonly PluginConsentRecord[]): PluginConsentRecord[] {
  const rows: PluginConsentRecord[] = [];
  for (const grant of entry.grants) {
    if (!VALID_KINDS.has(grant.kind)) {
      throw pluginErrors.state_invalid("Unknown plugin consent kind", { key: "common.error.invalid" });
    }
    const same = existing.filter(row => key(row) === key({ ...entry, ...grant }));
    if (same.some(row => row.revoked_at === null) || (entry.granted_by === "host_build" && same.length > 0)) continue;
    // The Host agrees for its own build to read a platform source by default only when this Home has never recorded anything for the
    // target (its true first install here). After an upgrade, a restart, or a revocation anywhere in the Home the person agrees
    // through the protected settings entry (specs/batch-06-shared-tools §3, 默认同意的切换与恢复); a renamed source never inherits.
    if (entry.granted_by === "host_build" && grant.kind === "default_wiring" && defaultWiringReadsSystemSource(grant.subject) && existing.length > 0) continue;
    if (rows.some(row => key(row) === key({ ...entry, ...grant }))) continue;
    rows.push({ consent_id: randomUUID(), plugin_id: entry.plugin_id, kind: grant.kind, subject: grant.subject,
      manifest_digest: entry.manifest_digest, granted_at: entry.at, granted_by: entry.granted_by, revoked_at: null });
  }
  return rows;
}

interface StoredConsentCoverage {
  readonly kind: PluginConsentKind;
  readonly subject: string;
  readonly manifest_digest: string;
  readonly granted_by: PluginConsentGranter;
  readonly granted_at: string;
  readonly revoked_at: string | null;
  readonly seq?: number;
  readonly prior?: readonly (PluginConsentRecord & { readonly seq?: number })[];
}

function parseCoverage(grant: PermissionGrantRecord): StoredConsentCoverage | undefined {
  if (!grant.capability.startsWith(PLUGIN_CONSENT_CAPABILITY_PREFIX) || !grant.subjectKey.startsWith("plugin:")) return undefined;
  const raw = grant.coverage as Partial<StoredConsentCoverage> | undefined;
  if (!raw || typeof raw.kind !== "string" || !VALID_KINDS.has(raw.kind) || typeof raw.subject !== "string"
    || typeof raw.manifest_digest !== "string" || (raw.granted_by !== "user" && raw.granted_by !== "host_build")
    || typeof raw.granted_at !== "string") {
    return undefined;
  }
  return {
    kind: raw.kind as PluginConsentKind,
    subject: raw.subject,
    manifest_digest: raw.manifest_digest,
    granted_by: raw.granted_by,
    granted_at: raw.granted_at,
    revoked_at: grant.effect === "deny" ? (typeof raw.revoked_at === "string" ? raw.revoked_at : grant.createdAt) : null,
    ...(typeof raw.seq === "number" ? { seq: raw.seq } : {}),
    ...(Array.isArray(raw.prior) ? { prior: raw.prior } : {}),
  };
}

/** Projects one `permission_grants` row (`plugin:consent:*`) into its historical + current `PluginConsentRecord`s. */
export function pluginConsentsFromGrant(grant: PermissionGrantRecord): Array<PluginConsentRecord & { readonly seq?: number }> {
  const cov = parseCoverage(grant);
  if (!cov) return [];
  const plugin_id = grant.subjectKey.slice("plugin:".length);
  const prior = (cov.prior ?? []).map(item => ({
    consent_id: item.consent_id,
    plugin_id: item.plugin_id,
    kind: item.kind,
    subject: item.subject,
    manifest_digest: item.manifest_digest,
    granted_at: item.granted_at,
    granted_by: item.granted_by,
    revoked_at: item.revoked_at,
    ...(typeof item.seq === "number" ? { seq: item.seq } : {}),
  }));
  const current: PluginConsentRecord & { readonly seq?: number } = {
    consent_id: grant.grantId,
    plugin_id,
    kind: cov.kind,
    subject: cov.subject,
    manifest_digest: cov.manifest_digest,
    granted_at: cov.granted_at,
    granted_by: cov.granted_by,
    revoked_at: cov.revoked_at,
    ...(cov.seq !== undefined ? { seq: cov.seq } : {}),
  };
  return [...prior, current];
}

function stripSeq(row: PluginConsentRecord & { readonly seq?: number }): PluginConsentRecord {
  return {
    consent_id: row.consent_id, plugin_id: row.plugin_id, kind: row.kind, subject: row.subject,
    manifest_digest: row.manifest_digest, granted_at: row.granted_at, granted_by: row.granted_by, revoked_at: row.revoked_at,
  };
}

/** A ledger kept in memory, for a Runtime or a test that has no Home. */
export class MemoryPluginConsentLedger implements PluginConsentLedger {
  private readonly rows: PluginConsentRecord[] = [];
  record(entry: PluginConsentEntry): PluginConsentRecord[] {
    const written = newRows(entry, this.rows.filter(row => row.plugin_id === entry.plugin_id));
    this.rows.push(...written);
    return written.map(copyConsent);
  }
  consents(pluginId: string): PluginConsentRecord[] { return this.rows.filter(row => row.plugin_id === pluginId).map(copyConsent); }
  consent(consentId: string): PluginConsentRecord | null {
    const row = this.rows.find(item => item.consent_id === consentId);
    return row ? copyConsent(row) : null;
  }
  revoke(consentId: string, at: string): PluginConsentRecord | null {
    const index = this.rows.findIndex(row => row.consent_id === consentId);
    if (index < 0) return null;
    this.rows[index] = { ...this.rows[index]!, revoked_at: this.rows[index]!.revoked_at ?? at };
    return copyConsent(this.rows[index]!);
  }
}

/**
 * Consent ledger converged onto `UnifiedPermissionService` (`permission_grants` in `home.db`, batch 113 P3b).
 * Zero parallel `plugin_consents` SQLite table; revocations immediately emit `onRevoked` (`C-09`) and store a lasting
 * explicit `deny` row preserving the original `consent_id` and first `revoked_at` timestamp (S-77).
 */
export class PermissionConsentLedger implements PluginConsentLedger {
  constructor(private readonly resolveBackend: () => PermissionConsentBackend) {}

  private listWithSeq(backend: PermissionConsentBackend, pluginId: string): Array<PluginConsentRecord & { readonly seq?: number }> {
    const grants = backend.listGrantsSync({
      scopeKey: "home",
      subjectKey: `plugin:${pluginId}`,
      capabilityPrefix: PLUGIN_CONSENT_CAPABILITY_PREFIX,
    });
    const rows = grants.flatMap(pluginConsentsFromGrant);
    rows.sort((left, right) => {
      if (left.seq !== undefined && right.seq !== undefined && left.seq !== right.seq) return left.seq - right.seq;
      if (left.granted_at !== right.granted_at) return left.granted_at < right.granted_at ? -1 : 1;
      return compareCodeUnits(left.consent_id, right.consent_id);
    });
    return rows;
  }

  record(entry: PluginConsentEntry): PluginConsentRecord[] {
    const backend = this.resolveBackend();
    const existingWithSeq = this.listWithSeq(backend, entry.plugin_id);
    const existing = existingWithSeq.map(stripSeq);
    const written = newRows(entry, existing);
    if (written.length === 0) return [];
    let nextSeq = existingWithSeq.reduce((max, row) => Math.max(max, row.seq ?? 0), 0);
    const ops = written.map(row => {
      nextSeq += 1;
      const prior = existingWithSeq.filter(prev => key(prev) === key(row) && prev.revoked_at !== null);
      const coverage: StoredConsentCoverage = {
        kind: row.kind,
        subject: row.subject,
        manifest_digest: row.manifest_digest,
        granted_by: row.granted_by,
        granted_at: row.granted_at,
        revoked_at: null,
        seq: nextSeq,
        ...(prior.length ? { prior } : {}),
      };
      return {
        kind: "store" as const,
        grantId: row.consent_id,
        effect: "allow" as const,
        liftsDeny: entry.granted_by === "user",
        input: {
          scope: { kind: "home" as const },
          subjectKey: `plugin:${row.plugin_id}`,
          capability: pluginConsentCapability(row.kind, row.subject),
          origin: "action_as_grant" as const,
          source: entry.granted_by === "user" ? ("ui_toggle" as const) : ("install_consent" as const),
          coverage: coverage as unknown as Readonly<Record<string, unknown>>,
        },
      };
    });
    backend.applySync(CONSENT_PERSON_CALLER, ops);
    return written.map(copyConsent);
  }

  consents(pluginId: string): PluginConsentRecord[] {
    return this.listWithSeq(this.resolveBackend(), pluginId).map(stripSeq);
  }

  consent(consentId: string): PluginConsentRecord | null {
    const grants = this.resolveBackend().listGrantsSync({
      scopeKey: "home",
      capabilityPrefix: PLUGIN_CONSENT_CAPABILITY_PREFIX,
    });
    for (const grant of grants) {
      for (const row of pluginConsentsFromGrant(grant)) {
        if (row.consent_id === consentId) return stripSeq(row);
      }
    }
    return null;
  }

  revoke(consentId: string, at: string): PluginConsentRecord | null {
    const backend = this.resolveBackend();
    const grants = backend.listGrantsSync({
      scopeKey: "home",
      capabilityPrefix: PLUGIN_CONSENT_CAPABILITY_PREFIX,
    });
    for (const grant of grants) {
      const cov = parseCoverage(grant);
      if (!cov) continue;
      // Historical already-revoked row: keep original timestamp unchanged (S-77).
      const priorMatch = cov.prior?.find(item => item.consent_id === consentId);
      if (priorMatch) return stripSeq(priorMatch);
      if (grant.grantId !== consentId) continue;
      const plugin_id = grant.subjectKey.slice("plugin:".length);
      if (grant.effect === "deny") {
        return {
          consent_id: grant.grantId, plugin_id, kind: cov.kind, subject: cov.subject,
          manifest_digest: cov.manifest_digest, granted_at: cov.granted_at, granted_by: cov.granted_by, revoked_at: cov.revoked_at,
        };
      }
      const nextCoverage: StoredConsentCoverage = {
        kind: cov.kind,
        subject: cov.subject,
        manifest_digest: cov.manifest_digest,
        granted_by: cov.granted_by,
        granted_at: cov.granted_at,
        revoked_at: at,
        ...(cov.seq !== undefined ? { seq: cov.seq } : {}),
        ...(cov.prior ? { prior: cov.prior } : {}),
      };
      // Atomic allow→deny transition preserving consent_id, emitting `onRevoked` after COMMIT (C-09, S-77).
      backend.applySync(CONSENT_PERSON_CALLER, [{
        kind: "store",
        grantId: grant.grantId,
        effect: "deny",
        input: {
          scope: { kind: "home" },
          subjectKey: grant.subjectKey,
          capability: grant.capability,
          origin: "explicit_grant",
          source: "ui_toggle",
          coverage: nextCoverage as unknown as Readonly<Record<string, unknown>>,
        },
      }]);
      return {
        consent_id: grant.grantId, plugin_id, kind: cov.kind, subject: cov.subject,
        manifest_digest: cov.manifest_digest, granted_at: cov.granted_at, granted_by: cov.granted_by, revoked_at: at,
      };
    }
    return null;
  }
}

/**
 * The installation record and grants are already saved when this runs. Project installs and the Home consent ledger can be in
 * different databases, so they share no atomic transaction: a ledger failure propagates unchanged and leaves the installation
 * saved without the missing consents. An ordinary install retries on supervisor replay. A preinstallation marks the outstanding
 * defaults on its own row before writing. The next reconciliation retries only those defaults through the same ledger rules.
 * A Runtime intentionally composed without a ledger records none.
 */
export function recordInstallConsents(ledger: PluginConsentLedger | undefined, record: PluginInstanceRecord, grantedBy: PluginConsentGranter, grants: readonly PluginConsentGrant[], at: string): void {
  if (!ledger || grants.length === 0) return;
  ledger.record({ plugin_id: record.plugin_id, manifest_digest: record.manifest_digest, granted_by: grantedBy, grants, at });
}

// ── Consent declaration rules (formerly consent-rules.ts) ──────────────────

// The declarations of a Manifest that need consent (ac-trust T1, specs/archive/repository-anti-corruption/slices/ac-trust-install.md §2–§3).
// Pure rules: the install, the supervisor, the install preview and the tests read the same ones.

/** Whether one of a plugin's ledger rows is a standing agreement to this declaration of the plugin: an active row records consent. */
export const consentStands = (rows: readonly PluginConsentRecord[], kind: PluginConsentKind, subject: string): boolean =>
  rows.some(row => row.kind === kind && row.subject === subject && row.revoked_at === null);

/** A consent's subject, written the one way: a declaration that changes is another subject and asks again. */
export const consentSubject = {
  defaultGroup: (groupId: string): string => groupId,
  /** The target port reads the source plugin's output by default, as identified by its UUID and port. */
  defaultWiring: (targetPort: string, source: { plugin_id: string; port: string }): string =>
    `${targetPort}<-${source.plugin_id}:${source.port}`,
};

/** A declaration of a Manifest that asks for consent. The subject identifies the complete declaration. */
interface DeclaredConsent { readonly kind: PluginConsentGrant["kind"]; readonly subject: string; readonly source?: string; readonly summary: string }

function declaredConsents(manifest: PluginManifest, resolvePluginName?: (pluginId: string) => string | undefined): DeclaredConsent[] {
  const declared: DeclaredConsent[] = [];
  for (const input of manifest.ports?.inputs ?? []) {
    const source = input.default_source;
    if (source) {
      const system = systemOutputSource(source.plugin_id);
      const sourceLabel = system
        ? tryUiText("workbench.provider.materials") ?? system.name
        : resolvePluginName?.(source.plugin_id) ?? source.plugin_id;
      declared.push({
        kind: "default_wiring",
        subject: consentSubject.defaultWiring(input.port, source),
        source: source.plugin_id,
        summary: tryUiText("workbench.plugin-runtime.consent.default-wiring", { port: input.port, source: sourceLabel, source_port: source.port })
          ?? `Port "${input.port}" reads "${source.port}" from ${sourceLabel} by default`,
      });
    }
  }
  for (const group of manifest.ports?.input_groups ?? []) {
    if (group.default === true) {
      declared.push({
        kind: "default_group",
        subject: consentSubject.defaultGroup(group.group_id),
        summary: tryUiText("workbench.plugin-runtime.consent.default-group", { title: group.title })
          ?? `Use input group "${group.title}" by default`,
      });
    }
  }
  return declared;
}

/**
 * The exact effects the install preview offers.
 */
export function declarationsNeedingConsent(manifest: PluginManifest, resolvePluginName?: (pluginId: string) => string | undefined): PluginDeclarationNeedingConsent[] {
  return declaredConsents(manifest, resolvePluginName).map(({ kind, subject, summary }) => ({ kind, subject, summary }));
}

/**
 * What installing the application agrees to for a package it preinstalls (129-6 ②, recorded as `host_build`): every declaration of its
 * Manifest whose default source is the platform's own producer or another package the release preinstalls (`isListed`), so it works
 * without being asked. A default wiring to anything else waits for the person, as an installed package's does.
 */
export const preinstallConsents = (manifest: PluginManifest, isListed: (pluginId: string) => boolean): PluginConsentGrant[] =>
  declaredConsents(manifest).filter(row => !row.source || systemOutputSource(row.source) !== undefined || isListed(row.source))
    .map(({ kind, subject }) => ({ kind, subject }));

/** A consent must be to something the Manifest declares: a grant for another plugin's declaration, or a made-up one, is refused. */
export function assertConsentsDeclared(manifest: PluginManifest, grants: readonly PluginConsentGrant[]): void {
  const declared = declaredConsents(manifest);
  for (const grant of grants) {
    const known = declared.some(declaration => declaration.kind === grant.kind
      && grant.subject === declaration.subject);
    if (!known) throw pluginErrors.declaration_invalid(`Consent does not match a declared ${grant.kind} grant`, { key: "common.error.invalid" });
  }
}
