import { constants, promises as fs } from "node:fs";
import path from "node:path";
import type { McpLauncherValidationContext } from "@molis-ai/molis-work-app-mcp";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { SUPPORTED_RUNTIME_IDS, type RuntimeConnectionState, type RuntimeIntegrationDetection, type SupportedRuntimeId } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { createLazyFileSecretStore, readExistingSecret, type VersionedFile } from "@molis-ai/molis-work-storage";
import { installerErrors, writeAtomic } from "./errors.js";

export { SUPPORTED_RUNTIME_IDS, type SupportedRuntimeId, type RuntimeConnectionState, type RuntimeIntegrationDetection };

export const INTEGRATION_OWNER = "molis-work-runtime-integration-v1";

export function isOwnedIntegrationOwner(owner: unknown): boolean {
  return owner === INTEGRATION_OWNER;
}

export function isSupportedRuntimeId(value: string): value is SupportedRuntimeId {
  return (SUPPORTED_RUNTIME_IDS as readonly string[]).includes(value);
}

export type RuntimeIntegrationAction = "connect" | "remove";

export interface RuntimeIntegrationChange {
  kind: "runtime_config" | "ownership_receipt" | "client_credential";
  target_path: string;
  operation: "add" | "replace" | "remove";
  before: string;
  after: string;
}

export interface RuntimeIntegrationPlan {
  schema_version: 1;
  plan_id: string;
  plan_hash: string;
  runtime_id: SupportedRuntimeId;
  display_name: string;
  action: RuntimeIntegrationAction;
  status: "ready" | "no_change" | "conflict" | "unavailable";
  changes: RuntimeIntegrationChange[];
  backup_path: string | null;
  confirmation: string;
  alternative: string;
  restart_instructions: string[];
  message: string;
}

export interface RuntimeIntegrationConfirmation {
  runtime_id: SupportedRuntimeId;
  plan_id: string;
  decision: "confirmed" | "declined";
}

export type RuntimeIntegrationResultStatus =
  | "declined" | "confirmation_mismatch" | "plan_not_found" | "unavailable"
  | "conflict" | "stale" | "connected" | "already_connected" | "removed" | "already_removed" | "rolled_back";

export interface RuntimeIntegrationResult {
  status: RuntimeIntegrationResultStatus;
  runtime_id: SupportedRuntimeId;
  plan_id: string;
  backup_path: string | null;
  receipt_path: string | null;
  message: string;
}

export function integrationResult(status: RuntimeIntegrationResultStatus, runtimeId: SupportedRuntimeId, planId: string,
  backupPath: string | null, receiptPath: string | null, message: string): RuntimeIntegrationResult {
  return { status, runtime_id: runtimeId, plan_id: planId, backup_path: backupPath, receipt_path: receiptPath, message };
}

export interface RuntimeIntegrationValidationContext extends McpLauncherValidationContext {
  runtime_id: SupportedRuntimeId;
}

export interface RuntimeIntegrationServiceOptions {
  homeDirectory?: string;
  userHomeDirectory?: string;
  configEnvironment?: NodeJS.ProcessEnv;
  pathEnvironment?: string;
  runtimeExecutables?: Partial<Record<SupportedRuntimeId, string | null>>;
  validateConnection?: (context: RuntimeIntegrationValidationContext) => boolean | Promise<boolean>;
}

export interface InstalledArtifacts { launcherPath: string }
export interface DesiredConnection { runtimeId: SupportedRuntimeId; launcherPath: string; molisWorkHome: string }
export interface ConfigInspection { state: "absent" | "current" | "outdated" | "conflict"; summary: string; entryFingerprint: string | null }

export interface RuntimeSnapshot {
  adapter: RuntimeAdapter;
  executablePath: string | null;
  runtimeDetected: boolean;
  artifacts: InstalledArtifacts | null;
  configText: string | null;
  configHash: string | null;
  configInspection: ConfigInspection;
  credentialPresent: boolean;
}

export interface RuntimeAdapter {
  id: SupportedRuntimeId;
  displayName: string;
  executableNames: readonly string[];
  readonly detectionPaths: readonly string[];
  readonly configPath: string;
  desiredConnection(artifacts: InstalledArtifacts, molisWorkHome: string): DesiredConnection;
  inspectConfig(contents: string | null, desired: DesiredConnection): ConfigInspection;
  connectConfig(contents: string | null, desired: DesiredConnection): string;
  removeConfig(contents: string | null): string | null;
  restartInstructions: readonly string[];
}

/** What Molis Work wrote into a Runtime's configuration, kept in the Home (`runtime-integrations/<runtime>.json`). */
export interface IntegrationReceipt {
  schema_version: 1;
  owner: string;
  runtime_id: SupportedRuntimeId;
  config_path: string;
  config_entry_fingerprint: string;
  connected_at: string;
}

export interface PreparedPlan {
  publicPlan: RuntimeIntegrationPlan;
  adapter: RuntimeAdapter;
  beforeConfigText: string | null;
  beforeConfigHash: string | null;
  nextConfigText: string | null;
  artifacts: InstalledArtifacts | null;
  receipt: IntegrationReceipt | null;
}

// ── Integration receipt versioned schema ─────────────────────────────────────

const RECEIPT_KEYS = ["schema_version", "owner", "runtime_id", "config_path", "config_entry_fingerprint", "connected_at"] as const;
const RECEIPT_VERSION = 1;
const nonEmptyText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function parseReceipt(value: unknown): IntegrationReceipt {
  if (!isRecord(value) || Object.keys(value).length !== RECEIPT_KEYS.length || !RECEIPT_KEYS.every(key => key in value)
    || !nonEmptyText(value.owner) || !isOwnedIntegrationOwner(value.owner) || !nonEmptyText(value.runtime_id) || !isSupportedRuntimeId(value.runtime_id)
    || !nonEmptyText(value.config_path) || !nonEmptyText(value.config_entry_fingerprint) || !nonEmptyText(value.connected_at)
    || value.schema_version !== RECEIPT_VERSION) throw installerErrors["installer.receipt_invalid"]("Invalid runtime integration receipt", { key: "common.error.invalid" });
  return { schema_version: RECEIPT_VERSION, owner: value.owner, runtime_id: value.runtime_id, config_path: value.config_path,
    config_entry_fingerprint: value.config_entry_fingerprint, connected_at: value.connected_at };
}

/** `runtime-integrations/<runtime>.json` (upgrade-chain-design §2.6). */
export const RUNTIME_INTEGRATION_RECEIPT_FILE: VersionedFile<IntegrationReceipt> = {
  version: 1,
  field: "schema_version",
  parse: parseReceipt,
};

// ── Sealed runtime configuration backups (S-12) ──────────────────────────────

export const RUNTIME_CONFIG_BACKUP_OWNER = "molis-work-runtime-config-backup-v1";
const backupErrors = defineErrorCodes("installer.runtime_backup", {
  invalid: "invalid", missing: "not_found", key_unavailable: "unavailable", conflict: "conflict",
});
const absentError = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT";

export interface RuntimeConfigBackupReference {
  schema_version: 1;
  owner: typeof RUNTIME_CONFIG_BACKUP_OWNER;
  runtime_id: SupportedRuntimeId;
  plan_id: string;
  auth_ref: string;
  mode: number;
}

export function runtimeConfigBackupPath(homeDirectory: string, runtimeId: SupportedRuntimeId, planId: string): string {
  if (typeof homeDirectory !== "string" || !path.isAbsolute(homeDirectory) || !SUPPORTED_RUNTIME_IDS.includes(runtimeId)
    || typeof planId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(planId)) {
    throw backupErrors.invalid("Invalid configuration backup location or plan", { key: "common.error.invalid" });
  }
  return path.join(homeDirectory, "runtime-config-backups", runtimeId, planId + ".bak");
}

async function backupDirectory(home: string, runtimeId: SupportedRuntimeId, create: boolean, assertCurrent: () => void = () => {}): Promise<string | null> {
  let root: string;
  try { root = await fs.realpath(home); } catch (error) { if (absentError(error) && !create) return null; throw error; }
  for (const name of ["runtime-config-backups", runtimeId]) {
    root = path.join(root, name);
    let stat;
    try { stat = await fs.lstat(root); }
    catch (error) {
      if (!absentError(error)) throw error;
      if (!create) return null;
      try { assertCurrent(); await fs.mkdir(root, { mode: 0o700 }); assertCurrent(); }
      catch (failure) { if (!(failure instanceof Error && "code" in failure && failure.code === "EEXIST")) throw failure; }
      stat = await fs.lstat(root);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw backupErrors.invalid("Configuration backup location is not a regular directory", { key: "workbench.installer.error.backup-directory" });
  }
  return root;
}

function backupReference(runtimeId: SupportedRuntimeId, planId: string, mode: number): RuntimeConfigBackupReference {
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) throw backupErrors.invalid("Invalid configuration backup mode", { key: "common.error.invalid" });
  return { schema_version: 1, owner: RUNTIME_CONFIG_BACKUP_OWNER, runtime_id: runtimeId, plan_id: planId,
    auth_ref: "runtime-config-backup:" + runtimeId + ":" + planId, mode };
}

async function readBackupReference(home: string, runtimeId: SupportedRuntimeId, planId: string): Promise<RuntimeConfigBackupReference | null> {
  runtimeConfigBackupPath(home, runtimeId, planId);
  const parent = await backupDirectory(home, runtimeId, false); if (!parent) return null;
  let handle;
  try { handle = await fs.open(path.join(parent, planId + ".bak"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (absentError(error)) return null; throw backupErrors.invalid("Cannot open configuration backup without following links", { key: "workbench.installer.error.backup-file" }); }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw backupErrors.invalid("Configuration backup is not a single-link regular file", { key: "workbench.installer.error.backup-file" });
    let parsed: unknown;
    try { parsed = JSON.parse(await handle.readFile("utf8")); } catch { throw backupErrors.invalid("Configuration backup has no readable sealed reference", { key: "workbench.installer.error.backup-unreadable" }); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw backupErrors.invalid("Invalid configuration backup reference", { key: "common.error.invalid" });
    const item = parsed as Record<string, unknown>;
    if (Object.keys(item).sort().join(",") !== "auth_ref,mode,owner,plan_id,runtime_id,schema_version" || item.schema_version !== 1
      || item.owner !== RUNTIME_CONFIG_BACKUP_OWNER || item.runtime_id !== runtimeId || item.plan_id !== planId || typeof item.mode !== "number"
      || !Number.isInteger(item.mode) || item.mode < 0 || item.mode > 0o777 || item.auth_ref !== backupReference(runtimeId, planId, item.mode).auth_ref) {
      throw backupErrors.invalid("Configuration backup reference or owner mismatch", { key: "common.error.invalid" });
    }
    return parsed as RuntimeConfigBackupReference;
  } finally { await handle.close(); }
}

async function readOriginalBackup(home: string, authRef: string): Promise<string | null> {
  try { return readExistingSecret(home, authRef); }
  catch { throw backupErrors.key_unavailable("Encrypted configuration or original key unavailable", { key: "workbench.installer.error.backup-key-unavailable" }); }
}

/** The owner seals the current backup descriptor; no master material is returned. */
export async function sealRuntimeConfigBackup(home: string, runtimeId: SupportedRuntimeId, planId: string, contents: string, mode: number, assertCurrent: () => void = () => {}): Promise<RuntimeConfigBackupReference> {
  runtimeConfigBackupPath(home, runtimeId, planId);
  if (typeof contents !== "string") throw backupErrors.invalid("Expected configuration text", { key: "common.error.invalid" });
  const item = backupReference(runtimeId, planId, mode), before = await readOriginalBackup(home, item.auth_ref);
  if (before !== null && before !== contents) throw backupErrors.conflict("Configuration backup references different content", { key: "workbench.installer.error.backup-conflict" });
  assertCurrent();
  if (before === null) {
    const store = createLazyFileSecretStore(home);
    if (!store.createIfAbsent(item.auth_ref, contents) && await readOriginalBackup(home, item.auth_ref) !== contents) throw backupErrors.conflict("Concurrent configuration backup conflict", { key: "workbench.installer.error.backup-conflict" });
  }
  return item;
}

export async function captureRuntimeConfigBackup(home: string, runtimeId: SupportedRuntimeId, planId: string, contents: string, mode = 0o600, assertCurrent: () => void = () => {}): Promise<void> {
  runtimeConfigBackupPath(home, runtimeId, planId);
  assertCurrent();
  const prior = await readBackupReference(home, runtimeId, planId); assertCurrent();
  if (prior) {
    if (prior.mode !== mode || await readOriginalBackup(home, prior.auth_ref) !== contents) throw backupErrors.conflict("Configuration backup contents or mode differ", { key: "workbench.installer.error.backup-conflict" });
    return;
  }
  const item = await sealRuntimeConfigBackup(home, runtimeId, planId, contents, mode, assertCurrent); assertCurrent();
  const parent = await backupDirectory(home, runtimeId, true, assertCurrent); assertCurrent();
  await writeAtomic(path.join(parent!, planId + ".bak"), JSON.stringify(item) + "\n", 0o600, assertCurrent);
}

/** Explicit recovery through the owner; listing/detection and ordinary integration results contain no original text. */
export async function readRuntimeConfigBackup(home: string, runtimeId: SupportedRuntimeId, planId: string): Promise<{ contents: string; mode: number }> {
  runtimeConfigBackupPath(home, runtimeId, planId);
  const item = await readBackupReference(home, runtimeId, planId);
  if (!item) throw backupErrors.missing("Configuration backup not found", { key: "workbench.installer.error.backup-missing" });
  const contents = await readOriginalBackup(home, item.auth_ref);
  if (contents === null) throw backupErrors.key_unavailable("Sealed configuration not found", { key: "workbench.installer.error.backup-key-unavailable" });
  return { contents, mode: item.mode };
}
