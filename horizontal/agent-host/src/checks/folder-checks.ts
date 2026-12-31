import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { capability, permissionScopeKey, subjectKeyOf, type PermissionCaller, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AGENT_CHECK_LIMITS, AGENT_CHECK_MOMENTS, AGENT_CHECK_REASONS, AGENT_CHECK_STATES, MOLIS_HOOKS_FILE, checkName, type AgentCheck, type AgentCheckInput, type AgentCheckLast, type AgentCheckProblem, type AgentCheckRow } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isPrologueError, type Runtime } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import { projectScope, type ReviewPermission } from "../review-decisions.js";
import { checkId, readHooks, type HookPlace, type ReadHook } from "./hooks-file.js";
import { foldersKeptWhole, looseScripts, namedScripts } from "./command-line.js";

/**
 * One folder's checks (115-3, S-42): the person's own, kept on this computer, and those its repository brings, read from `.molis/hooks.json`
 * each time. Whether one runs is a lasting allow in the Unified Permission Service and nothing else, so turning it off here or taking the allow
 * back under 「权限与授权」 is the same act, and a changed command has no allow.
 */

/** A check of the repository as the person last saw it: what a later change is compared with. */
export interface SeenCheck extends AgentCheckInput { readonly check_id: string; readonly place: HookPlace }

export interface KeptChecks {
  readonly own: readonly AgentCheck[];
  readonly seen: readonly SeenCheck[];
  /** The Claude Code hooks the person did not take over, or already did, by the digest of what they were. */
  readonly imported?: string;
}

export interface FolderChecksStore {
  read(projectId: string, workspaceId: string): Promise<KeptChecks>;
  /** Every folder's in every project: what the person turned on for one, an AI working anywhere may not change. */
  all(): Promise<readonly { readonly project: string; readonly workspace: string; readonly kept: KeptChecks }[]>;
  change(projectId: string, workspaceId: string, change: (kept: KeptChecks) => KeptChecks): Promise<KeptChecks>;
  last(projectId: string, workspaceId: string): Promise<Readonly<Record<string, AgentCheckLast>>>;
  ran(projectId: string, workspaceId: string, checkId: string, last: AgentCheckLast): Promise<void>;
}

const EMPTY: KeptChecks = { own: [], seen: [] };
const KEPT = "molis-folder-checks", LAST = "molis-folder-check-runs";
/** How many checks' last runs are kept for a folder: one that is gone stops counting once this many others have run since. */
const LAST_KEPT = 200;

const isStringList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(item => typeof item === "string");
const isOptionalString = (value: unknown): value is string | undefined => value === undefined || typeof value === "string";
const isOptionalNumber = (value: unknown): value is number | undefined => value === undefined || typeof value === "number" && Number.isFinite(value);

const isCheckInput = (value: unknown): value is AgentCheckInput =>
  isRecord(value)
  && typeof value.display_name === "string"
  && typeof value.when === "string" && (AGENT_CHECK_MOMENTS as readonly string[]).includes(value.when)
  && typeof value.command === "string"
  && (value.pace === undefined || value.pace === "batch" || value.pace === "file")
  && (value.files === undefined || isStringList(value.files))
  && (value.steps === undefined || value.steps === "edit" || value.steps === "command" || value.steps === "all")
  && (value.edge === undefined || value.edge === "start" || value.edge === "end")
  && isOptionalString(value.matcher)
  && isOptionalNumber(value.timeout_ms);

const isAgentCheck = (value: unknown): value is AgentCheck =>
  isRecord(value)
  && typeof value.check_id === "string"
  && (value.origin === "own" || value.origin === "repository")
  && isCheckInput(value);

const isHookPlace = (value: unknown): value is HookPlace =>
  isRecord(value)
  && typeof value.event === "string"
  && typeof value.group === "number" && Number.isInteger(value.group) && value.group >= 0
  && typeof value.hook === "number" && Number.isInteger(value.hook) && value.hook >= 0;

const isSeenCheck = (value: unknown): value is SeenCheck =>
  isRecord(value)
  && typeof value.check_id === "string"
  && isHookPlace(value.place)
  && isCheckInput(value);

const isKeptChecks = (value: unknown): value is KeptChecks =>
  isRecord(value)
  && Array.isArray(value.own) && value.own.every(isAgentCheck)
  && Array.isArray(value.seen) && value.seen.every(isSeenCheck)
  && isOptionalString(value.imported);

const isCheckLast = (value: unknown): value is AgentCheckLast =>
  isRecord(value)
  && typeof value.state === "string" && (AGENT_CHECK_STATES as readonly string[]).includes(value.state)
  && (value.reason === undefined || typeof value.reason === "string" && (AGENT_CHECK_REASONS as readonly string[]).includes(value.reason))
  && isOptionalNumber(value.exit_code)
  && isOptionalString(value.output)
  && (value.changed === undefined || isStringList(value.changed))
  && typeof value.at === "string"
  && isOptionalNumber(value.ms)
  && typeof value.files === "number" && Number.isInteger(value.files) && value.files >= 0;

const isLastRuns = (value: unknown): value is Record<string, AgentCheckLast> =>
  isRecord(value) && Object.values(value).every(isCheckLast);

export function createFolderChecksStore(runtime: Pick<Runtime, "collections">): FolderChecksStore {
  const collection = (id: string) => {
    if (!runtime.collections.list().some(one => one.id === id)) runtime.collections.register({ id, sensitivity: "header-only" });
    return runtime.collections.open(id);
  };
  const recordId = (projectId: string, workspaceId: string) => sha256Json([projectId, workspaceId]);
  const get = async <T>(kind: string, projectId: string, workspaceId: string, none: T, valid: (value: unknown) => value is T): Promise<{ version: number; value: T }> => {
    const record = await collection(kind).get(recordId(projectId, workspaceId));
    if (!record) return { version: 0, value: none };
    if (record.header.project_id !== projectId || record.header.workspace_id !== workspaceId || !valid(record.header.value)) {
      throw agentErrors.check_unreadable("Unsupported stored check record", { key: "common.error.internal" });
    }
    return { version: record.version, value: structuredClone(record.header.value) };
  };
  const put = async <T>(kind: string, projectId: string, workspaceId: string, none: T, valid: (value: unknown) => value is T, change: (value: T) => T): Promise<T> => {
    const id = recordId(projectId, workspaceId);
    for (let attempt = 0; ; attempt += 1) {
      const held = await get(kind, projectId, workspaceId, none, valid), value = change(held.value);
      const header = { project_id: projectId, workspace_id: workspaceId, value: structuredClone(value) as never };
      try {
        if (held.version === 0) await collection(kind).create({ id, header });
        else await collection(kind).update({ id, expectedVersion: held.version, header });
        return value;
      } catch (error) {
        // Two windows, or two rounds that ended together: the later one is made on top of the earlier.
        if (!isPrologueError(error) || error.code !== "APPDATA_COLLECTION_CONFLICT" || attempt >= 8) throw error;
      }
    }
  };
  return {
    read: async (project, workspace) => (await get(KEPT, project, workspace, EMPTY, isKeptChecks)).value,
    async all() {
      const found: { project: string; workspace: string; kept: KeptChecks }[] = [];
      for (let cursor: string | undefined, more = true; more;) {
        const page = await collection(KEPT).list({ limit: 200, ...(cursor ? { cursor } : {}) });
        // Isolate malformed stored records here so one damaged project cannot break read-only guards for healthy projects (BL221-REFUSAL-03).
        for (const { header } of page.rows) {
          if (typeof header.workspace_id === "string" && typeof header.project_id === "string" && isKeptChecks(header.value)) {
            found.push({ project: header.project_id, workspace: header.workspace_id, kept: structuredClone(header.value) });
          }
        }
        cursor = page.cursor; more = cursor !== undefined;
      }
      return found;
    },
    change: (project, workspace, change) => put(KEPT, project, workspace, EMPTY, isKeptChecks, change),
    last: async (project, workspace) => (await get<Record<string, AgentCheckLast>>(LAST, project, workspace, {}, isLastRuns)).value,
    ran: async (project, workspace, id, last) => {
      await put<Record<string, AgentCheckLast>>(LAST, project, workspace, {}, isLastRuns, held => {
        const { [id]: _before, ...others } = held;
        return Object.fromEntries([...Object.entries(others).slice(-(LAST_KEPT - 1)), [id, last]]);
      });
    },
  };
}

const subject = (workspaceId: string): PermissionSubject => ({ kind: "folder_checks", workspaceId });
/** Under `exec:cmd:`, so it stands with the person's other lasting commands. */
const allowOf = (id: string) => capability.exec(`cmd:check:${id}`);
const HOST: PermissionCaller["principal"] = { kind: "system" };

/** What the person allowed by turning a check on. Only that allow answers it: neither the efficient workspace nor another rule does. */
export function checkPermission(projectId: string, workspaceId: string, folder: string, check: Pick<AgentCheck, "check_id" | "command" | "display_name">): ReviewPermission {
  return { scope: projectScope(projectId), subject: subject(workspaceId), capability: allowOf(check.check_id), effect: "exec", standing_only: true,
    lasting: { label: check.display_name, coverage: { kind: "command", command: check.command, args: [], cwd: folder, check: check.display_name } } };
}

export function checkIsOn(permissions: Pick<UnifiedPermissionService, "check">, projectId: string, workspaceId: string, id: string): boolean {
  const decision = permissions.check({ scope: projectScope(projectId), subject: subject(workspaceId), capability: allowOf(id), effect: "exec", caller: { principal: HOST, project_id: projectId } });
  return decision.verdict === "allow" && decision.via === "persistent_grant";
}

/** The person turns checks of one folder on or off: the only way either happens. */
export async function turnChecks(permissions: UnifiedPermissionService, caller: Parameters<UnifiedPermissionService["listGrants"]>[0], at: { readonly projectId: string; readonly workspaceId: string; readonly folder: string },
  checks: readonly AgentCheck[], on: boolean): Promise<void> {
  const subjectKey = subjectKeyOf(subject(at.workspaceId));
  for (const check of checks) {
    const { scope, capability: key, lasting } = checkPermission(at.projectId, at.workspaceId, at.folder, check);
    const held = checkIsOn(permissions, at.projectId, at.workspaceId, check.check_id)
      // This project's allow and no other: the same folder may be another project's too, where the person has it on for itself.
      ? (await permissions.listGrants(caller, { scopeKey: permissionScopeKey(scope), subjectKey, capabilityPrefix: key, effect: "allow" })).items.filter(grant => grant.capability === key) : [];
    if (on) {
      // One that is on already is said again only under a new name: its allow stands under the name it has now.
      if (held.some(grant => grant.coverage?.check === check.display_name)) continue;
      await permissions.recordGrant(caller, { scope, subjectKey, capability: key, origin: "explicit_grant", source: "ui_toggle", subjectLabel: { literal: lasting!.label }, coverage: lasting!.coverage });
      continue;
    }
    for (const grant of held) await permissions.revoke(caller, grant.grantId);
  }
}

/** Which check of which folder an allow that was taken back was for, and whether it was this project's. */
export const checkOfRevoked = (event: { readonly scopeKey: string; readonly subjectKey: string; readonly capability: string }): { readonly workspaceId: string; readonly check_id: string; of(projectId: string): boolean } | undefined => {
  const prefix = subjectKeyOf(subject("")), allow = allowOf("");
  return event.subjectKey.startsWith(prefix) && event.capability.startsWith(allow)
    ? { workspaceId: event.subjectKey.slice(prefix.length), check_id: event.capability.slice(allow.length), of: projectId => permissionScopeKey(projectScope(projectId)) === event.scopeKey } : undefined;
};

export type RepositoryChecks = { readonly source?: string; readonly hooks: readonly ReadHook[]; readonly broken?: { readonly line?: number } };

const readRepository = (source: string | undefined): RepositoryChecks => {
  if (source === undefined) return { hooks: [] };
  const read = readHooks(source, "repository");
  return "broken" in read ? { source, hooks: [], broken: read.broken } : { source, hooks: read.hooks };
};

export const unreadableHooks = () => agentErrors.check_invalid("The hooks file cannot be read", { key: "workbench.checks.refusal.broken" });
const missing = (error: unknown) => (error as { code?: unknown }).code === "ENOENT";
/**
 * The file itself and only it: one that is a link, or stands behind one, is not the repository's own and is not read. What is there and cannot be
 * read is said to be so: it is not the same as a repository without checks.
 */
export async function repositoryChecks(folder: string, forSharedSave = false): Promise<RepositoryChecks> {
  const file = join(folder, MOLIS_HOOKS_FILE), linked = async (path: string) => (await lstat(path)).isSymbolicLink();
  try {
    return await linked(dirname(file)) || await linked(file) ? { hooks: [], broken: {} } : readRepository(await readFile(file, "utf8"));
  } catch (error) {
    if (missing(error)) return { hooks: [] };
    // Sharing can create a file. Only absence can be treated as an empty starting point.
    if (forSharedSave) throw unreadableHooks();
    return { hooks: [], broken: {} };
  }
}
export function repositoryChecksNow(folder: string): RepositoryChecks {
  let source: string | undefined;
  const file = join(folder, MOLIS_HOOKS_FILE);
  try { if (![dirname(file), file].some(path => lstatSync(path).isSymbolicLink())) source = readFileSync(file, "utf8"); } catch { /* none */ }
  return readRepository(source);
}

/** What of a check's command an AI may change though the check runs it, and what it may not touch for the sake of one script. */
const keptOf = (command: string, folder: string): Pick<AgentCheckRow, "loose" | "whole"> => { const loose = looseScripts(command, folder), whole = foldersKeptWhole(command, folder); return { ...(loose.length ? { loose } : {}), ...(whole.length ? { whole } : {}) }; };

/** The repository's hooks nobody has decided about: one that is on, or that the person saw and left off, is decided. */
export function unseenHooks(repository: RepositoryChecks, kept: KeptChecks, isOn: (id: string) => boolean): readonly ReadHook[] {
  const seen = new Set(kept.seen.map(one => one.check_id));
  return repository.hooks.filter(({ check, problem }) => !problem && !seen.has(check.check_id) && !isOn(check.check_id));
}

const samePlace = (a: HookPlace, b: HookPlace) => a.event === b.event && a.group === b.group && a.hook === b.hook;

/** What stood where this one stands now, or under its name, and is no longer in the file: the one the person decided about last. */
function before(hook: ReadHook, repository: RepositoryChecks, kept: KeptChecks): SeenCheck | undefined {
  const present = new Set(repository.hooks.map(one => one.check.check_id)), gone = kept.seen.filter(one => !present.has(one.check_id));
  return gone.filter(one => one.display_name === hook.check.display_name && one.display_name !== checkName(one.command)).at(-1) ?? gone.filter(one => samePlace(one.place, hook.place)).at(-1);
}

export async function checkRows(input: { readonly folder: string; readonly kept: KeptChecks; readonly repository: RepositoryChecks; readonly last: Readonly<Record<string, AgentCheckLast>>; isOn(id: string): boolean }): Promise<AgentCheckRow[]> {
  const { folder, kept, repository, last, isOn } = input;
  const unseen = new Set(unseenHooks(repository, kept, isOn));
  const row = async (check: AgentCheck, hook?: ReadHook): Promise<AgentCheckRow> => {
    const scripts = await namedScripts(check.command, folder, AGENT_CHECK_LIMITS.script), was = hook && unseen.has(hook) ? before(hook, repository, kept) : undefined;
    return { ...check, on: !hook?.problem && isOn(check.check_id), ...(last[check.check_id] ? { last: last[check.check_id]! } : {}), ...(scripts.length ? { scripts } : {}), ...(hook?.problem ? {} : keptOf(check.command, folder)),
      ...(hook && unseen.has(hook) ? { unseen: true as const } : {}), ...(was && isOn(was.check_id) ? { was: writtenOf(was) } : {}), ...(hook?.problem ? { problem: hook.problem } : {}) };
  };
  // While the file cannot be read, what the person saw of it and has on is still theirs to see and to turn off: one before a step is holding steps.
  const unread = repository.broken ? kept.seen.filter(one => isOn(one.check_id)) : [];
  // The same hook written twice is one check: there is one switch for it.
  const once = new Map(repository.hooks.map(hook => [hook.check.check_id, hook]));
  return Promise.all([...kept.own.map(check => row(check)), ...[...once.values()].map(hook => row(hook.check, hook)),
    ...unread.map(async ({ place: _place, ...seen }) => ({ ...await row({ ...seen, origin: "repository" }), unread: true as const }))]);
}

/** What a check says, without what only this computer knows of it. */
const writtenOf = ({ display_name, when, command, pace, files, steps, edge, matcher, timeout_ms }: AgentCheckInput): AgentCheckInput => ({ display_name, when, command, ...(pace ? { pace } : {}), ...(files?.length ? { files } : {}),
  ...(steps ? { steps } : {}), ...(edge ? { edge } : {}), ...(matcher ? { matcher } : {}), ...(timeout_ms === undefined ? {} : { timeout_ms }) });

/** The person's words for a hook that was seen: kept so that a later change to it is shown as a change. */
export const seenOf = ({ check, place }: ReadHook): SeenCheck => ({ ...writtenOf(check), check_id: check.check_id, place });

/** The repository's checks of one event that the person has on, by what they saw: what is known of them while the file cannot be read. */
export const seenAndOn = (kept: KeptChecks, event: string, isOn: (id: string) => boolean): readonly SeenCheck[] => kept.seen.filter(one => one.place.event === event && isOn(one.check_id));

/** How many hooks of a folder are remembered as seen. More than one branch's worth, so going back to a branch asks nothing again. */
const SEEN_KEPT = 200;

/** After the person decided about some of them. What another branch's file says stays known too. */
export function rememberSeen(kept: KeptChecks, decided: readonly ReadHook[]): KeptChecks {
  const now = new Map(decided.map(hook => [hook.check.check_id, seenOf(hook)]));
  return { ...kept, seen: [...kept.seen.filter(one => !now.has(one.check_id)), ...now.values()].slice(-SEEN_KEPT) };
}

/** The hooks of Claude Code's own settings files in this repository, as checks of the person's own if they take them over. */
export async function claudeHooks(folder: string): Promise<{ readonly digest: string; readonly rows: readonly AgentCheckRow[] } | undefined> {
  const rows: AgentCheckRow[] = [], sources: string[] = [];
  for (const file of [".claude/settings.json", ".claude/settings.local.json"]) {
    const source = await readFile(join(folder, file), "utf8").catch(() => undefined), read = source === undefined ? undefined : readHooks(source, "own");
    if (!read || "broken" in read || !read.hooks.length) continue;
    for (const { check, problem } of read.hooks) {
      sources.push(checkId("own", check));
      if (rows.some(one => one.check_id === check.check_id)) continue;
      const scripts = await namedScripts(check.command, folder, AGENT_CHECK_LIMITS.script);
      rows.push({ ...check, on: false, ...(scripts.length ? { scripts } : {}), ...(problem ? { problem: problem satisfies AgentCheckProblem } : keptOf(check.command, folder)) });
    }
  }
  return rows.length ? { digest: createHash("sha256").update(sources.sort().join("\n")).digest("hex"), rows } : undefined;
}
