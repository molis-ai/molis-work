import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { readFileSync, renameSync, statSync, type BigIntStats } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { VersionedFile, VersionedFileStep } from "@molis-ai/molis-work-storage";
import { recordGrantChanges, type GrantChange, type GrantChangedBy } from "./observation-grants.js";

export interface McpActionGrant {
  readonly client_id: string;
  readonly project_id: string | null;
  readonly capability_id: string;
  readonly version: number;
  readonly provider_id: string;
  readonly permissions: readonly string[];
  readonly enabled: boolean;
}

export type McpActionGrantExpected = { readonly expected_generation: string } | { readonly expected_absent: true };
export type McpGrantIdentity = Pick<McpActionGrant, "client_id" | "project_id" | "capability_id" | "version" | "provider_id">;
type WriteControl = { beforeEffect(): void | Promise<void>; assertCurrent(): void };

const MCP_TOOL_PREFERENCE_VERSION = 1;
const MCP_TOOL_PREFERENCE_UPGRADES: readonly VersionedFileStep[] = [];
const MCP_TOOL_PREFERENCE_RELATIVE_PATH = "config/mcp-tools.json";

/** Which actions each MCP client may use; nothing else switches an MCP tool on or off. */
export interface McpToolPreference {
  readonly version: typeof MCP_TOOL_PREFERENCE_VERSION;
  readonly action_grants: readonly (McpActionGrant & { readonly generation: string })[];
}

const EMPTY: McpToolPreference = { version: MCP_TOOL_PREFERENCE_VERSION, action_grants: [] };

export function mcpToolPreferencePath(homeDirectory: string): string {
  return path.join(homeDirectory, MCP_TOOL_PREFERENCE_RELATIVE_PATH);
}

export function parseMcpToolPreference(value: unknown): McpToolPreference {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidPreference();
  const record = value as { version?: unknown; action_grants?: unknown };
  if (Object.keys(record).length !== 2 || Object.keys(record).some(key => key !== "version" && key !== "action_grants")
    || record.version !== MCP_TOOL_PREFERENCE_VERSION || !Array.isArray(record.action_grants) || !record.action_grants.every(isStoredMcpActionGrant)) throw invalidPreference();
  // Keep every valid record: duplicates are existing facts, never absence that reopens a public default.
  return { version: MCP_TOOL_PREFERENCE_VERSION, action_grants: record.action_grants };
}

function isMcpActionGrant(value: unknown, stored = false): value is McpActionGrant {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const fields = ["client_id", "project_id", "capability_id", "version", "provider_id", "permissions", "enabled", ...(stored ? ["generation"] : [])];
  if (Object.keys(row).length !== fields.length || Object.keys(row).some(key => !fields.includes(key))) return false;
  const id = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  return id(row.client_id) && (row.project_id === null || id(row.project_id)) && id(row.capability_id)
    && Number.isSafeInteger(row.version) && Number(row.version) > 0 && id(row.provider_id)
    && Array.isArray(row.permissions) && row.permissions.every(id) && typeof row.enabled === "boolean"
    && (!stored || id(row.generation));
}

function isStoredMcpActionGrant(value: unknown): value is McpToolPreference["action_grants"][number] { return isMcpActionGrant(value, true); }

export function actionGrantKey(grant: McpGrantIdentity): string {
  return JSON.stringify([grant.client_id, grant.project_id, grant.capability_id, grant.version, grant.provider_id]);
}

/**
 * The file as last read, by path, while it stays the same file (B-03): every check still looks at the file itself (`stat`), and reads and
 * parses it again only when it changed. Each write publishes a new file by rename, here or in any other MCP process, so a grant taken
 * away is seen by the very next check (C-09). A file that does not parse is never kept.
 */
const readPreferences = new Map<string, { readonly identity: string; readonly preference: McpToolPreference }>();
const fileIdentity = (stats: BigIntStats) => [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(":");

function rememberedPreference(filePath: string, stats: BigIntStats): McpToolPreference | undefined {
  const known = readPreferences.get(filePath);
  return known?.identity === fileIdentity(stats) ? known.preference : undefined;
}

function rememberPreference(filePath: string, stats: BigIntStats, text: string): McpToolPreference {
  readPreferences.delete(filePath);
  const preference = deepFreeze(parsePreferenceText(text));
  readPreferences.set(filePath, { identity: fileIdentity(stats), preference });
  return preference;
}

export async function readMcpToolPreference(homeDirectory: string): Promise<McpToolPreference> {
  const filePath = mcpToolPreferencePath(homeDirectory);
  try {
    const stats = await stat(filePath, { bigint: true });
    return rememberedPreference(filePath, stats) ?? rememberPreference(filePath, stats, await readFile(filePath, "utf8"));
  } catch (error) { readPreferences.delete(filePath); return unreadablePreference(error); }
}

/** The final effect check reads the same atomic file and current-version parser without yielding. */
export function readMcpToolPreferenceSync(homeDirectory: string): McpToolPreference {
  const filePath = mcpToolPreferencePath(homeDirectory);
  try {
    const stats = statSync(filePath, { bigint: true });
    return rememberedPreference(filePath, stats) ?? rememberPreference(filePath, stats, readFileSync(filePath, "utf8"));
  } catch (error) { readPreferences.delete(filePath); return unreadablePreference(error); }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** `config/mcp-tools.json` for the upgrade process. An upgraded file has to pass the same strict reading as any other. */
export const MCP_TOOL_PREFERENCE_FILE: VersionedFile<McpToolPreference> = { version: MCP_TOOL_PREFERENCE_VERSION, field: "version", upgrades: MCP_TOOL_PREFERENCE_UPGRADES, parse: parseMcpToolPreference };

function invalidPreference(cause?: unknown): ActionError {
  return new ActionError("actions.configuration_unavailable", "MCP 授权配置无效，已保留原文件；请修复为完整 version 1 配置后重试", { cause });
}

function parsePreferenceText(text: string): McpToolPreference {
  let value: unknown;
  try { value = JSON.parse(text); } catch (error) { throw invalidPreference(error); }
  return parseMcpToolPreference(value);
}

function unreadablePreference(error: unknown): McpToolPreference {
  if (error instanceof ActionError) throw error;
  if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return EMPTY;
  throw new ActionError("actions.configuration_unavailable", "MCP 授权配置无法读取，已保留原文件；请检查文件权限或路径后重试", { cause: error });
}

function assertUniqueGrants(preference: McpToolPreference): void {
  if (new Set(preference.action_grants.map(actionGrantKey)).size !== preference.action_grants.length) {
    throw new ActionError("actions.configuration_unavailable", "MCP 配置包含重复授权记录，已保留原文件；请明确修复配置后重试");
  }
}

const writes = new Map<string, Promise<unknown>>();

/** Management is the writer; all MCP processes re-read the same atomic file. */
type StoredGrant = McpToolPreference["action_grants"][number];
const grantChange = (row: StoredGrant, change: GrantChange["change"]): GrantChange => ({ fact: "grants.mcp", change, project_id: row.project_id,
  subjects: [{ kind: "action_client", id: row.client_id }, { kind: "action", id: row.capability_id, version: row.version }],
  detail: { provider_id: row.provider_id, enabled: row.enabled, permissions: [...row.permissions].sort().join(",") } });

/**
 * What one write changed, grant by grant (design §4「授权与撤权」): the file keeps only the current switch, so each grant turned on or
 * off, given other permissions, or taken away is a work record. A grant written again unchanged keeps its generation and is no change.
 */
function grantChanges(before: McpToolPreference, after: McpToolPreference): GrantChange[] {
  const earlier = new Map(before.action_grants.map(row => [actionGrantKey(row), row])), later = new Set(after.action_grants.map(actionGrantKey));
  const changed = after.action_grants.flatMap(row => {
    const previous = earlier.get(actionGrantKey(row));
    if (previous?.generation === row.generation) return [];
    return [grantChange(row, !row.enabled ? "revoked" : previous?.enabled ? "changed" : "granted")];
  });
  return [...changed, ...before.action_grants.filter(row => !later.has(actionGrantKey(row))).map(row => grantChange({ ...row, enabled: false }, "revoked"))];
}

async function updateMcpToolPreference(homeDirectory: string, by: GrantChangedBy, change: (current: McpToolPreference) => McpToolPreference, control?: WriteControl): Promise<McpToolPreference> {
  const filePath = mcpToolPreferencePath(homeDirectory);
  // Only the order is chained: the previous write's failure was already answered to its own caller.
  const pending = (writes.get(filePath) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const current = await readMcpToolPreference(homeDirectory);
    assertUniqueGrants(current);
    const preference = parseMcpToolPreference(change(current));
    assertUniqueGrants(preference);
    await mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    let published = false;
    try {
      await writeFile(temporary, `${JSON.stringify(preference, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      await control?.beforeEffect(); requireSynchronous(control?.assertCurrent());
      renameSync(temporary, filePath);
      published = true;
      recordGrantChanges(homeDirectory, by, grantChanges(current, preference));
      return preference;
    } finally {
      if (!published) await rm(temporary, { force: true }).catch(() => undefined);
    }
  });
  writes.set(filePath, pending);
  try { return await pending; } finally { if (writes.get(filePath) === pending) writes.delete(filePath); }
}

/** `by`: whose call changed it (the person in Settings), recorded with each grant it changed. */
export async function writeMcpActionGrant(homeDirectory: string, grant: McpActionGrant, by: GrantChangedBy): Promise<McpToolPreference> {
  return writeMcpActionGrants(homeDirectory, [grant], { by });
}

/** Several grants in one atomic write: an action and the actions it depends on are saved together or not at all. */
export async function writeMcpActionGrants(homeDirectory: string, grants: readonly McpActionGrant[], choice: {
  readonly by: GrantChangedBy;
  readonly expected?: ReadonlyMap<string, McpActionGrantExpected>;
  readonly read?: ReadonlyMap<string, McpActionGrantExpected>;
  readonly control?: WriteControl;
}): Promise<McpToolPreference> {
  const snapshots = validGrants(grants);
  const keys = new Set(snapshots.map(actionGrantKey));
  const expected = choice.expected && structuredClone(new Map(choice.expected));
  const read = choice?.read && structuredClone(new Map(choice.read));
  if (expected && (expected.size !== keys.size || [...keys].some(key => !expected.has(key)))) {
    throw new ActionError("actions.input_invalid", "每项授权都需要自己的当前版本");
  }
  return updateMcpToolPreference(homeDirectory, choice.by, current => {
    const previous = new Map(current.action_grants.map(row => [actionGrantKey(row), row]));
    for (const [key, token] of new Map([...read ?? [], ...expected ?? []])) {
      const row = previous.get(key);
      if ("expected_generation" in token ? row?.generation !== token.expected_generation : row !== undefined) {
        throw new ActionError("actions.conflict", "授权已在别处变化，请刷新后再决定", { details: {
          expected: row ? { expected_generation: row.generation } : { expected_absent: true },
        } });
      }
    }
    return { ...current, action_grants: [...current.action_grants.filter(row => !keys.has(actionGrantKey(row))), ...withGenerations(previous, snapshots)] };
  }, choice?.control);
}

/**
 * Replaces every grant of one client with exactly these, in one atomic write (a task's categories, set as a whole). `check` sees the
 * file as it is inside that write, before anything changes, and refuses by throwing: a stale revision changes nothing.
 */
export async function replaceMcpClientGrants(homeDirectory: string, clientId: string, grants: readonly McpActionGrant[],
  check: (current: McpToolPreference) => void, by: GrantChangedBy, control?: WriteControl): Promise<McpToolPreference> {
  const snapshots = validGrants(grants);
  if (snapshots.some(grant => grant.client_id !== clientId)) throw new Error("动作授权无效");
  return updateMcpToolPreference(homeDirectory, by, current => {
    check(current);
    const previous = new Map(current.action_grants.map(row => [actionGrantKey(row), row]));
    return { ...current, action_grants: [...current.action_grants.filter(row => row.client_id !== clientId), ...withGenerations(previous, snapshots)] };
  }, control);
}

/** Takes the grants `remove` picks, in one atomic write; answers how many went. A Home without such a grant (or without the file) is not written. */
export async function removeMcpActionGrants(homeDirectory: string, remove: (grant: McpActionGrant) => boolean, by: GrantChangedBy, control?: WriteControl): Promise<number> {
  if (!(await readMcpToolPreference(homeDirectory)).action_grants.some(remove)) return 0;
  let removed = 0;
  await updateMcpToolPreference(homeDirectory, by, current => {
    const kept = current.action_grants.filter(row => !remove(row));
    removed = current.action_grants.length - kept.length;
    return { ...current, action_grants: kept };
  }, control);
  return removed;
}

function validGrants(grants: readonly McpActionGrant[]): McpActionGrant[] {
  if (!grants.every(grant => isMcpActionGrant(grant))) throw new Error("动作授权无效");
  return grants.map(grant => structuredClone(grant));
}

/** A grant written again unchanged (same switch, same permissions) keeps its generation; any other gets a new one. */
function withGenerations(current: ReadonlyMap<string, McpToolPreference["action_grants"][number]>, grants: readonly McpActionGrant[]): McpToolPreference["action_grants"] {
  return grants.map(grant => {
    const previous = current.get(actionGrantKey(grant));
    const samePermissions = previous && new Set(previous.permissions).size === new Set(grant.permissions).size
      && previous.permissions.every(permission => grant.permissions.includes(permission));
    return { ...grant, generation: previous && previous.enabled === grant.enabled && samePermissions ? previous.generation : randomUUID() };
  });
}
