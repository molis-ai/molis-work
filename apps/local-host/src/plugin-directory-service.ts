import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageCaller } from "@molis-ai/molis-work-plugin-sdk";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { lstat, realpath } from "node:fs/promises";
import { basename, isAbsolute, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  capability, permissionScopeKey, type PermissionCaller, type PermissionGrantRecord, type PermissionScope,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { DirectoryReadOrigin, PluginDirectoryGrant, PluginDirectoryReadResult, PluginDirectoryService } from "@molis-ai/molis-work-contracts/platform/plugin-directory";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, inPluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { pickLocalDirectory } from "./directory-picker.js";
import { readGrantedDirectory } from "./plugin-directory-read.js";
import { tellDirectoryRead } from "./plugin-directory-notices.js";
import { projectDeletedRegistrar } from "./project-deleted-hooks.js";
import { recordGrantChanges, type GrantChangedBy } from "./observation-grants.js";
import { hasHomePermissionStore, homePermissionServiceFor } from "./permission-host.js";
import { homeSlot, homeTable } from "./home-tables.js";

const PLUGIN_DIR_CAPABILITY_PREFIX = capability.pluginDir("");
/** The most recent reads kept for one grant; the count and the last time cover the rest. */
const KEPT_READS = 200;

export interface DirectoryReadRecord {
  readonly at: string;
  readonly origin: DirectoryReadOrigin;
  readonly caller: string;
  readonly outcome: string;
}

export interface StoredDirectoryGrant {
  readonly grant_id: string;
  readonly plugin_id: string;
  readonly plugin_name: string;
  /** null for a Home-level or per-partition person-level activation. */
  readonly project_id: string | null;
  readonly actor_id: string;
  readonly root: string;
  readonly granted_at: string;
  readonly last_read_at: string | null;
  readonly read_count: number;
}

type RemovedDirectoryGrant = Pick<StoredDirectoryGrant, "grant_id" | "plugin_id" | "project_id">;

interface DirectoryGrantCoverage {
  readonly plugin_id?: unknown;
  readonly plugin_name?: unknown;
  readonly project_id?: unknown;
  readonly actor_id?: unknown;
  readonly root?: unknown;
  readonly last_read_at?: unknown;
  readonly read_count?: unknown;
  readonly reads?: unknown;
}

type Selection = { plugin_id: string; project_id: string | null; actor_id: string };
/**
 * `person_level`: a plugin that runs once in each partition (`databases.partition`, batch 108). Its grants are the person's, like its person
 * settings (specs/unified-partition-plugins §4.2 第 4 条): kept at the Home with no project, read by its instance in every partition it is
 * added to, never synced (§5.1).
 */
type Binding = Selection & { install_id: string; installation_generation: string; name: string; person_level?: boolean; assertCurrent(): void };
export type DirectorySelection = typeof pickLocalDirectory;
export type DirectoryGrantListing = (StoredDirectoryGrant & { reads: DirectoryReadRecord[]; directory_status: "current" | "changed" })[];

export interface DirectoryGrantService {
  /** Host executor only: each activation gets a separate identity and revocable client. */
  connect(owner: Binding): { client: PluginDirectoryService; dispose(): void };
  /** A trusted system picker supplies the path; a page can only name the plugin requesting it. */
  select(owner: Selection, picker?: DirectorySelection, signal?: AbortSignal): Promise<PluginDirectoryGrant | null>;
  /** Settings › 本机目录: every grant with its recent reads. */
  list(): Promise<DirectoryGrantListing>;
  /** The person takes back one grant, or all of one plugin's; a read under way fails at its next check and delivers nothing. `by` is their call. */
  revoke(target: { grant_id: string } | { plugin_id: string }, by: ActionCallContext): number;
}

// It outlives a Host: a catalog opened without one (the CLI, an MCP call) grants and revokes through the same owner (user decision 2026-12-21).
const byHome = homeSlot("directory-grants", openDirectoryGrants, { lifetime: "process" });
/** A kept background job is one call for as long as it runs: its reads are told again in each such window, so the person sees it still reads. */
const JOB_NOTICE_WINDOW_MS = 60 * 60_000;
const denied = () => new ActionError("actions.forbidden", "Directory grant is no longer valid for this plugin call", { text_key: "workbench.plugin-directory.error.access-lost" });
const hostHumanCaller = (projectId: string | null): PermissionCaller => ({ principal: { kind: "human", entry: "workbench" }, project_id: projectId });

function scopeFor(projectId: string | null): PermissionScope {
  return projectId === null ? { kind: "home" } : { kind: "partition", partitionId: projectId };
}

function parseReads(raw: unknown): DirectoryReadRecord[] {
  if (!Array.isArray(raw)) return [];
  const reads: DirectoryReadRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.at === "string" && typeof row.origin === "string" && typeof row.caller === "string" && typeof row.outcome === "string") {
      reads.push({ at: row.at, origin: row.origin as DirectoryReadOrigin, caller: row.caller, outcome: row.outcome });
    }
  }
  return reads;
}

function grantFromRecord(row: PermissionGrantRecord, readsLimit = 20): (StoredDirectoryGrant & { reads: DirectoryReadRecord[] }) | null {
  if (!row.capability.startsWith(PLUGIN_DIR_CAPABILITY_PREFIX) || !row.subjectKey.startsWith("plugin:")) return null;
  const coverage = (row.coverage ?? {}) as DirectoryGrantCoverage;
  const plugin_id = typeof coverage.plugin_id === "string" ? coverage.plugin_id : row.subjectKey.slice("plugin:".length);
  const root = typeof coverage.root === "string" ? coverage.root : row.capability.slice(PLUGIN_DIR_CAPABILITY_PREFIX.length);
  const plugin_name = typeof coverage.plugin_name === "string"
    ? coverage.plugin_name
    : row.subjectLabel && "literal" in row.subjectLabel ? row.subjectLabel.literal : plugin_id;
  const project_id = row.scope.kind === "partition" ? row.scope.partitionId : null;
  const actor_id = typeof coverage.actor_id === "string" ? coverage.actor_id : "";
  const last_read_at = typeof coverage.last_read_at === "string" ? coverage.last_read_at : null;
  const read_count = typeof coverage.read_count === "number" && Number.isFinite(coverage.read_count) ? coverage.read_count : 0;
  return {
    grant_id: row.grantId,
    plugin_id,
    plugin_name,
    project_id,
    actor_id,
    root,
    granted_at: row.createdAt,
    last_read_at,
    read_count,
    reads: parseReads(coverage.reads).slice(0, readsLimit),
  };
}

/**
 * Who started the call, from the trusted invocation (never the plugin's input): a background job, else the call's audience. Only the
 * sources the person allowed read (user 2026-10-25): the person, an Agent, a scheduled or background job, a workflow, an MCP client.
 * A plugin-audience call is this installation's own (its scheduled wake-up, a job's call, its own action) when the Host stamped it with
 * this installation; another plugin calling this one's action directly is none of the allowed sources (null, refused). A workflow step
 * reads as its workflow or its job.
 */
function originOf(invocation: NonNullable<ReturnType<typeof currentPluginInvocation>>, binding: Binding): DirectoryReadOrigin | null {
  if ("job" in invocation) return "background";
  if (invocation.caller.audience === "plugin") return invocation.caller.plugin_install_id === binding.install_id ? "background" : null;
  return ({ user: "person", agent: "agent", workflow: "workflow", mcp: "mcp" } as const)[invocation.caller.audience];
}

/**
 * The grant serves its plugin UUID in its scope (permanent across restarts, upgrades and same-UUID reinstalls, Decision 70); a
 * per-partition plugin's serves it in every partition. Background callers acting for the person (an Agent, a workflow, an MCP client,
 * a scheduled job) may read with it; another person may not.
 */
function holds(grant: StoredDirectoryGrant, binding: Binding, caller: ActionCallContext): boolean {
  const place = binding.person_level ? grant.project_id === null
    : grant.project_id === caller.project_id && (binding.project_id === null || binding.project_id === grant.project_id);
  return grant.plugin_id === binding.plugin_id && place && (caller.actor_id === grant.actor_id || caller.audience !== "user");
}

/** The folder still exists at its canonical path and is a real directory, not a symlink (C-03; no device/inode invalidation per Decision 70). */
async function sameDirectory(grant: StoredDirectoryGrant): Promise<boolean> {
  try {
    const info = await lstat(grant.root);
    return info.isDirectory() && !info.isSymbolicLink() && await realpath(grant.root) === grant.root;
  } catch { return false; }
}

/**
 * One grant owner per Home, backed solely by `UnifiedPermissionService` (`permission_grants` in `home.db`, keyed by
 * `plugin:<uuid>` + scope + canonical path — no separate store, no `install_id`, no `dev+ino`, never cleared on uninstall).
 */
export const directoryForHome = (homeDirectory: string): DirectoryGrantService => homeTable(homeDirectory, byHome);

function openDirectoryGrants(homeDirectory: string): DirectoryGrantService {
  // What is asked of other owners names the Home by its own path; the table's key is the container's only.
  const home = resolveHomeDirectory(homeDirectory);
  const bindings = new Set<Binding>(), deleted = new Map<string, number>(), told = new WeakMap<object, Set<string>>();
  // Every way a grant goes away in this process (including direct UPS revocations) moves this on; a read under way rechecks immediately (C-09).
  let revision = 0;
  let subscribedTo: LocalPermissionService | undefined;
  let unsubscribe: (() => void) | undefined;

  const permissions = (): LocalPermissionService => {
    const current = homePermissionServiceFor(home);
    if (subscribedTo !== current) {
      unsubscribe?.();
      subscribedTo = current;
      unsubscribe = current.onRevoked(event => {
        if (event.capability.startsWith(PLUGIN_DIR_CAPABILITY_PREFIX)) revision++;
      });
    }
    return current;
  };

  const listAll = (readsLimit = 20): (StoredDirectoryGrant & { reads: DirectoryReadRecord[] })[] => {
    if (!hasHomePermissionStore(home)) return [];
    const rows = permissions().listGrantsSync({ capabilityPrefix: PLUGIN_DIR_CAPABILITY_PREFIX, effect: "allow" });
    return rows
      .map(row => grantFromRecord(row, readsLimit))
      .filter((item): item is StoredDirectoryGrant & { reads: DirectoryReadRecord[] } => item !== null)
      .sort((a, b) => a.plugin_name.localeCompare(b.plugin_name) || b.granted_at.localeCompare(a.granted_at));
  };

  const findGrant = (grantId: string): StoredDirectoryGrant | null => {
    if (!hasHomePermissionStore(home)) return null;
    const row = permissions().listGrantsSync({ capabilityPrefix: PLUGIN_DIR_CAPABILITY_PREFIX, effect: "allow" })
      .find(item => item.grantId === grantId);
    return row ? grantFromRecord(row, 0) : null;
  };

  const matchingGrant = (match: { plugin_id: string; project_id: string | null; actor_id: string; root: string }): StoredDirectoryGrant | null => {
    if (!hasHomePermissionStore(home)) return null;
    const scopeKey = permissionScopeKey(scopeFor(match.project_id));
    const subjectKey = pluginSubjectKey(match.plugin_id);
    const cap = capability.pluginDir(match.root);
    const row = permissions().listGrantsSync({ scopeKey, subjectKey, capabilityPrefix: cap, effect: "allow" })
      .find(item => item.capability === cap);
    if (!row) return null;
    const parsed = grantFromRecord(row, 0);
    return parsed && parsed.actor_id === match.actor_id ? parsed : null;
  };

  const revokeRows = (rows: readonly PermissionGrantRecord[], caller: PermissionCaller): RemovedDirectoryGrant[] => {
    if (!rows.length) return [];
    const gone: RemovedDirectoryGrant[] = rows
      .map(row => grantFromRecord(row, 0))
      .filter((item): item is StoredDirectoryGrant & { reads: DirectoryReadRecord[] } => item !== null)
      .map(({ grant_id, plugin_id, project_id }) => ({ grant_id, plugin_id, project_id }));
    permissions().applySync(caller, rows.map(row => ({ kind: "revoke" as const, grantId: row.grantId })));
    return gone;
  };

  // Each grant that went is a work record: its row is deleted, so when it was taken back and whose it was are kept nowhere else.
  const removed = (gone: readonly RemovedDirectoryGrant[], by: GrantChangedBy) => {
    if (!gone.length) return 0;
    revision++;
    recordGrantChanges(home, by, gone.map(grant => ({ fact: "grants.directory", change: "revoked", project_id: grant.project_id,
      subjects: [{ kind: "directory_grant", id: grant.grant_id }, { kind: "plugin", id: grant.plugin_id }], detail: {} })));
    return gone.length;
  };

  // A deleted project's project-scoped grants go unrecorded: its work records go with it (person-level Home grants stay).
  projectDeletedRegistrar(home).register({ id: "directory-grants", label: null, survivesRebuild: true, clear: projectId => {
    deleted.set(projectId, (deleted.get(projectId) ?? 0) + 1);
    if (projectId && hasHomePermissionStore(home)) {
      const scopeKey = permissionScopeKey({ kind: "partition", partitionId: projectId });
      const rows = permissions().listGrantsSync({ scopeKey, capabilityPrefix: PLUGIN_DIR_CAPABILITY_PREFIX, effect: "allow" });
      if (rows.length) revokeRows(rows, hostHumanCaller(projectId));
    }
    revision++;
  } });

  const service: DirectoryGrantService = {
    connect(identity) {
      const binding = { ...identity }; bindings.add(binding);
      const assertCurrent = () => { if (!bindings.has(binding)) throw denied(); binding.assertCurrent(); };
      // Stopping an activation (a restart, an upgrade, a disable) ends what it can read; the person's grants stay for the next one.
      return { dispose: () => { bindings.delete(binding); }, client: { read: async (request, signal) => {
        const invocation = currentPluginInvocation();
        if (!invocation || !inPluginInstance(invocation, binding) || typeof request?.grant_id !== "string") return { outcome: "denied" };
        const origin = originOf(invocation, binding), grant = origin ? findGrant(request.grant_id) : null;
        if (!origin || !grant || !holds(grant, binding, invocation.caller)) return { outcome: "denied" };
        const checkUps = (resourcePath?: string): boolean => permissions().check({
          scope: scopeFor(invocation.caller.project_id ?? grant.project_id),
          subject: { kind: "plugin", pluginUuid: binding.plugin_id },
          caller: {
            principal: { kind: "plugin", plugin_uuid: binding.plugin_id },
            project_id: invocation.caller.project_id,
            ...(invocation.caller.call_id ? { call_id: invocation.caller.call_id } : {}),
          },
          capability: capability.pluginDir(grant.root),
          effect: "read",
          ...(resourcePath !== undefined ? { resourcePath } : {}),
        }).verdict === "allow";
        // Respect explicit UPS `deny` and disabled plugins (`C-09`, `P2-02`) before touching the filesystem.
        if (!checkUps()) return { outcome: "denied" };
        let seen = revision;
        const check = () => {
          signal?.throwIfAborted(); assertCurrent();
          assertCapturedPluginActionCurrent(invocation, binding);
          if (seen !== revision) { if (!findGrant(grant.grant_id) || !checkUps()) throw denied(); seen = revision; }
        };
        check();
        if (!(await sameDirectory(grant))) {
          check();
          // Transient ENOENT or symlink substitution refuses this read as `changed` (`C-03`) without forging a human caller or deleting the person's permanent grant (Decision 70, `P2-02`).
          return { outcome: "changed" };
        }
        const segments = Array.isArray(request.path) ? request.path : [];
        if (segments.some(seg => typeof seg !== "string")) return { outcome: "denied" };
        const candidatePath = segments.length === 0 ? grant.root : resolve(grant.root, ...segments);
        // Enforce `C-03` `pathFloor` (`isPlainRealPath`, credential paths, `isPathWithin(grant.root, candidatePath)`) through UPS (`P0-01`).
        // A path refused by `pathFloor` performs zero filesystem I/O while still recording the denied attempt and notifying the person (`S-83 RAC-663`).
        const pathAllowed = checkUps(candidatePath);
        check();
        const result: PluginDirectoryReadResult = pathAllowed
          ? await readGrantedDirectory(grant.root, request, check, JSON.stringify([grant.grant_id, pageCaller(invocation.caller)]))
          : { outcome: "denied" };
        check();
        // What is delivered is recorded and told first: a read that cannot be recorded is not delivered.
        const now = Date.now(), at = new Date(now).toISOString();
        const readEntry: DirectoryReadRecord = { at, origin, caller: invocation.caller.actor_id, outcome: result.outcome };
        const recorded = permissions().updateGrantCoverageSync(grant.grant_id, current => {
          const prev = (current ?? {}) as DirectoryGrantCoverage;
          const prevCount = typeof prev.read_count === "number" && Number.isFinite(prev.read_count) ? prev.read_count : 0;
          const nextReads = [readEntry, ...parseReads(prev.reads)].slice(0, KEPT_READS);
          return {
            ...prev,
            plugin_id: grant.plugin_id,
            plugin_name: grant.plugin_name,
            project_id: grant.project_id,
            actor_id: grant.actor_id,
            root: grant.root,
            last_read_at: at,
            read_count: prevCount + 1,
            reads: nextReads,
          };
        });
        if (!recorded) throw denied();
        // One notice for each call that read; a kept job, one for each window it reads in.
        const shown = told.get(invocation) ?? new Set<string>(), notice = "job" in invocation ? `${grant.grant_id}:${Math.floor(now / JOB_NOTICE_WINDOW_MS)}` : grant.grant_id;
        if (!shown.has(notice)) {
          tellDirectoryRead(home, grant.actor_id, { plugin_name: grant.plugin_name, folder: basename(grant.root) || grant.root, origin, outcome: result.outcome });
          shown.add(notice); told.set(invocation, shown);
        }
        check(); return result;
      } } };
    },
    async select(owner, picker = pickLocalDirectory, signal) {
      const candidates = [...bindings].filter(binding => binding.plugin_id === owner.plugin_id && binding.actor_id === owner.actor_id
        && (binding.project_id === owner.project_id || binding.project_id === null));
      const binding = candidates.find(binding => binding.project_id === owner.project_id) ?? candidates[0];
      if (!binding) throw denied();
      const deletions = owner.project_id ? deleted.get(owner.project_id) : undefined;
      const check = () => {
        signal?.throwIfAborted();
        if (!bindings.has(binding) || (owner.project_id && deleted.get(owner.project_id) !== deletions)) throw denied();
        binding.assertCurrent();
      };
      check();
      const picked = await picker(readWorkbenchText("workbench.plugin-directory.picker-prompt", undefined, textArgs({ plugin: binding.name })), signal); check();
      if (picked.status === "cancelled") return null;
      if (picked.status === "busy") throw new ActionError("actions.unavailable", "Directory picker is already open", { text_key: "workbench.plugin-directory.error.picker-busy" });
      if (picked.status !== "picked") throw new ActionError("actions.unavailable", "Directory picker unavailable", { text_key: "workbench.settings-skills.directory-unavailable" });
      if (!isAbsolute(picked.path)) throw new ActionError("actions.input_invalid", "Directory picker returned a relative path", { text_key: "common.error.invalid" });
      const info = await lstat(picked.path); check();
      if (!info.isDirectory() || info.isSymbolicLink()) throw new ActionError("actions.input_invalid", "Chosen directory is a file or symbolic link", { text_key: "workbench.plugin-directory.error.folder-only" });
      const root = await realpath(picked.path); check();
      const project_id = binding.person_level ? null : owner.project_id;
      const earlier = matchingGrant({ plugin_id: binding.plugin_id, project_id, actor_id: owner.actor_id, root });
      if (earlier) return { grant_id: earlier.grant_id, root, granted_at: earlier.granted_at };
      const person: ActionCallContext = { actor_id: owner.actor_id, project_id: owner.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
      const grantId = randomUUID();
      const cap = capability.pluginDir(root);
      permissions().applySync(person, [{
        kind: "store",
        grantId,
        effect: "allow",
        liftsDeny: true,
        input: {
          scope: scopeFor(project_id),
          subjectKey: pluginSubjectKey(binding.plugin_id),
          capability: cap,
          origin: "action_as_grant",
          source: "os_picker",
          subjectLabel: { literal: binding.name },
          coverage: {
            plugin_id: binding.plugin_id,
            plugin_name: binding.name,
            project_id,
            actor_id: owner.actor_id,
            root,
            last_read_at: null,
            read_count: 0,
            reads: [],
          },
        },
      }]);
      const stored = findGrant(grantId);
      const grantedAt = stored?.granted_at ?? new Date().toISOString();
      recordGrantChanges(home, person, [{ fact: "grants.directory", change: "granted", project_id,
        subjects: [{ kind: "directory_grant", id: grantId }, { kind: "plugin", id: binding.plugin_id }], detail: {},
        evidence: [{ role: "folder", ref: { kind: "content", media_type: "text/plain", text: root } }] }]);
      return { grant_id: grantId, root, granted_at: grantedAt };
    },
    // Settings observes the same C-03 path/symlink check as a read, without reading contents or changing the grant/history.
    list: async () => Promise.all(listAll().map(async (grant): Promise<DirectoryGrantListing[number]> => ({
      ...grant, directory_status: await sameDirectory(grant) ? "current" : "changed",
    }))),
    revoke: (target, by) => {
      if (!hasHomePermissionStore(home)) return 0;
      const rows = "grant_id" in target
        ? permissions().listGrantsSync({ capabilityPrefix: PLUGIN_DIR_CAPABILITY_PREFIX, effect: "allow" }).filter(row => row.grantId === target.grant_id)
        : permissions().listGrantsSync({ subjectKey: pluginSubjectKey(target.plugin_id), capabilityPrefix: PLUGIN_DIR_CAPABILITY_PREFIX, effect: "allow" });
      return removed(revokeRows(rows, by), by);
    },
  };
  return service;
}
