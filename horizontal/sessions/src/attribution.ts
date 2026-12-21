import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ProjectSelection } from "@molis-ai/molis-work-contracts/modules/projects";
import type { RuntimeContextBindingRecord } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import type { ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import {
  EXTERNAL_SESSION_DEFAULT_LOCATION,
  type ExternalSessionAttribution,
  type ExternalSessionDirectoryScope,
  type ExternalSessionFiledAttribution,
  type ExternalSessionIdentity,
  type ExternalSessionRow,
  type ExternalSessionRowSummary,
  type ExternalSessionSuggestion,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { canonicalJsonText, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import type { SessionProjectSnapshot } from "./ports.js";

const GIT_FILE_MAX_BYTES = 4096;

export interface SessionDirectoryIdentity {
  real_path: string;
  repository_key: string | null;
  worktree_relative: string | null;
}

export interface IdentifySessionDirectoryOptions {
  /** Override user home boundary for isolated tests. Defaults to `os.homedir()`. */
  homeDir?: string;
  /** Diagnostic hook for S-sessions-git-files-only tests to assert which files were read. */
  onFileRead?: (filePath: string) => void;
}

interface GitFs {
  realpath(filePath: string): string;
  isDirectory(filePath: string): boolean;
  entry(filePath: string): { symlink: boolean; directory: boolean; file: boolean; size: number } | undefined;
  pointer(filePath: string): string | null;
}
type Step = { [Op in keyof GitFs]: { op: Op; args: Parameters<GitFs[Op]> } }[keyof GitFs];
type Steps<T> = Generator<Step, T, unknown>;
type AsyncGitFs = { [Op in keyof GitFs]: (...args: Parameters<GitFs[Op]>) => Promise<ReturnType<GitFs[Op]>> };

function* fsStep<Op extends keyof GitFs>(op: Op, ...args: Parameters<GitFs[Op]>): Generator<Step, ReturnType<GitFs[Op]>, unknown> {
  return (yield { op, args } as Step) as ReturnType<GitFs[Op]>;
}

const isReadablePointer = (st: { isFile(): boolean; isSymbolicLink(): boolean; size: number }) =>
  st.isFile() && !st.isSymbolicLink() && st.size <= GIT_FILE_MAX_BYTES;
const pointerText = (buffer: Buffer) => (buffer.includes(0) ? null : buffer.toString("utf8"));
const toFsEntry = (st: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean; size: number }) => ({
  symlink: st.isSymbolicLink(),
  directory: st.isDirectory(),
  file: st.isFile(),
  size: st.size,
});

function syncFs(onFileRead?: (filePath: string) => void): GitFs {
  return {
    realpath: filePath => realpathSync.native(filePath),
    isDirectory: filePath => statSync(filePath).isDirectory(),
    entry: filePath => {
      const found = lstatSync(filePath, { throwIfNoEntry: false });
      return found && toFsEntry(found);
    },
    pointer: filePath => {
      let fd: number | undefined;
      try {
        const found = lstatSync(filePath, { throwIfNoEntry: false });
        if (!found || !isReadablePointer(found)) return null;
        fd = openSync(filePath, "r");
        const opened = fstatSync(fd);
        if (!opened.isFile() || opened.size > GIT_FILE_MAX_BYTES) return null;
        onFileRead?.(filePath);
        const buffer = Buffer.alloc(opened.size);
        return pointerText(buffer.subarray(0, readSync(fd, buffer, 0, opened.size, 0)));
      } catch {
        return null;
      } finally {
        if (fd !== undefined) {
          try { closeSync(fd); } catch { /* already closed: nothing was left open */ }
        }
      }
    },
  };
}

function asyncFs(onFileRead?: (filePath: string) => void): AsyncGitFs {
  return {
    realpath: filePath => realpath(filePath),
    isDirectory: async filePath => (await stat(filePath)).isDirectory(),
    entry: async filePath => {
      const found = await lstat(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
        throw error;
      });
      return found && toFsEntry(found);
    },
    pointer: async filePath => {
      try {
        const found = await lstat(filePath);
        if (!isReadablePointer(found)) return null;
        const handle = await open(filePath, "r");
        try {
          const opened = await handle.stat();
          if (!opened.isFile() || opened.size > GIT_FILE_MAX_BYTES) return null;
          onFileRead?.(filePath);
          const buffer = Buffer.alloc(opened.size);
          const { bytesRead } = await handle.read(buffer, 0, opened.size, 0);
          return pointerText(buffer.subarray(0, bytesRead));
        } finally {
          await handle.close().catch(() => undefined);
        }
      } catch {
        return null;
      }
    },
  };
}

function runSync<T>(steps: Steps<T>, fs: GitFs): T {
  let next = steps.next();
  while (!next.done) {
    try {
      next = steps.next((fs[next.value.op] as (...values: unknown[]) => unknown)(...next.value.args));
    } catch (error) {
      next = steps.throw(error);
    }
  }
  return next.value;
}

async function runAsync<T>(steps: Steps<T>, fs: AsyncGitFs): Promise<T> {
  let next = steps.next();
  while (!next.done) {
    try {
      next = steps.next(await (fs[next.value.op] as (...values: unknown[]) => Promise<unknown>)(...next.value.args));
    } catch (error) {
      next = steps.throw(error);
    }
  }
  return next.value;
}

function sha256Prefix(value: string, length: number): string {
  return createHash("sha256").update(value).digest("hex").slice(0, length);
}

function singleNonEmptyLine(text: string | null): string | null {
  if (text === null) return null;
  const lines = text.split(/\r?\n/u).filter(line => line.length > 0);
  return lines.length === 1 ? lines[0]!.trim() : null;
}

function normalizeWorktreeRelative(rel: string): string {
  return !rel || rel === "." ? "" : rel.split(path.sep).filter(Boolean).join("/");
}

/**
 * Identifies a session or workspace directory's real path and git repository / worktree position strictly by reading at most
 * `.git`, `commondir`, and `gitdir` (each <= 4 KB), never executing `git` or reading `.git/config` or hooks (S-sessions-git-files-only).
 * Stops walking upward before inspecting the user's home directory or filesystem root.
 */
export function identifySessionDirectory(
  inputPath: string,
  options: IdentifySessionDirectoryOptions = {},
): SessionDirectoryIdentity | null {
  return runSync(identify(inputPath, options.homeDir ?? os.homedir()), syncFs(options.onFileRead));
}

/** `identifySessionDirectory` without blocking the event loop: the same steps, read with `node:fs/promises`. */
export function identifySessionDirectoryAsync(
  inputPath: string,
  options: IdentifySessionDirectoryOptions = {},
): Promise<SessionDirectoryIdentity | null> {
  return runAsync(identify(inputPath, options.homeDir ?? os.homedir()), asyncFs(options.onFileRead));
}

function* resolveCommonGitDir(dotGit: string, current: string, dotGitStat: { directory: boolean; file: boolean }): Steps<string | null> {
  if (dotGitStat.directory) {
    return yield* fsStep("realpath", dotGit);
  }
  if (!dotGitStat.file) return null;
  const dotGitLine = singleNonEmptyLine(yield* fsStep("pointer", dotGit));
  const match = dotGitLine ? /^gitdir:\s*(.+?)\s*$/u.exec(dotGitLine) : null;
  if (!match?.[1]) return null;
  const realDotGitFile = yield* fsStep("realpath", dotGit);
  const worktreeGitDir = yield* fsStep("realpath", path.resolve(current, match[1]));
  if (!(yield* fsStep("isDirectory", worktreeGitDir))) return null;
  const worktreesParent = path.dirname(worktreeGitDir);
  if (path.basename(worktreesParent) !== "worktrees" || !path.basename(worktreeGitDir)) return null;
  const expectedCommonDir = yield* fsStep("realpath", path.dirname(worktreesParent));
  const commondirLine = singleNonEmptyLine(yield* fsStep("pointer", path.join(worktreeGitDir, "commondir")));
  const gitdirLine = singleNonEmptyLine(yield* fsStep("pointer", path.join(worktreeGitDir, "gitdir")));
  if (!commondirLine || !gitdirLine) return null;
  const resolvedCommonDir = yield* fsStep("realpath", path.resolve(worktreeGitDir, commondirLine));
  const resolvedBackTarget = yield* fsStep("realpath", path.resolve(worktreeGitDir, gitdirLine));
  if (!(yield* fsStep("isDirectory", resolvedCommonDir)) || resolvedCommonDir !== expectedCommonDir || resolvedBackTarget !== realDotGitFile) {
    return null;
  }
  return resolvedCommonDir;
}

function* identify(inputPath: string, rawHome: string): Steps<SessionDirectoryIdentity | null> {
  let realPath: string;
  try {
    realPath = yield* fsStep("realpath", inputPath);
    if (!(yield* fsStep("isDirectory", realPath))) return null;
  } catch {
    return null;
  }
  const plain: SessionDirectoryIdentity = { real_path: realPath, repository_key: null, worktree_relative: null };

  let realHome: string;
  try {
    realHome = yield* fsStep("realpath", rawHome);
  } catch {
    realHome = path.resolve(rawHome);
  }

  let current = realPath;
  while (true) {
    const parsed = path.parse(current);
    if (current === parsed.root || current === rawHome || current === realHome) return plain;
    const dotGit = path.join(current, ".git");
    const dotGitStat = yield* fsStep("entry", dotGit);
    if (dotGitStat) {
      if (dotGitStat.symlink) return plain;
      try {
        const commonDir = yield* resolveCommonGitDir(dotGit, current, dotGitStat);
        if (!commonDir || !isSameOrSubpath(realPath, current)) return plain;
        return {
          real_path: realPath,
          repository_key: sha256Prefix(commonDir, 24),
          worktree_relative: normalizeWorktreeRelative(path.relative(current, realPath)),
        };
      } catch {
        return plain;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return plain;
    current = parent;
  }
}

export function localLocationKey(expandedRoot: string | null): string {
  return expandedRoot === null ? EXTERNAL_SESSION_DEFAULT_LOCATION : `local:${sha256Prefix(expandedRoot, 24)}`;
}

export function sessionKeyForIdentity(identity: ExternalSessionIdentity): string {
  const canonical: ExternalSessionIdentity = {
    entry_id: identity.entry_id,
    location_key: identity.location_key,
    native_id: identity.native_id,
  };
  return `xs_${sha256Prefix(canonicalJsonText(canonical, "null"), 32)}`;
}

export function directoryKeyForPath(directoryPath: string): string {
  return `dir_${sha256Prefix(directoryPath, 24)}`;
}

/** Disjoint key namespace for `kind: "workspace"` cache rows so root-exact session `dir_*` rows are never overwritten. */
export function workspaceDirectoryKeyForPath(canonicalPath: string): string {
  return `ws_${sha256Prefix(canonicalPath, 24)}`;
}

export function normalizeHomeRelativePath(filePath: string, homeDirectory?: string): string {
  if (!homeDirectory) return filePath;
  const normHome = path.resolve(homeDirectory);
  if (filePath === normHome || filePath.startsWith(`${normHome}${path.sep}`)) {
    return `$MOLIS_HOME/${path.relative(normHome, filePath).split(path.sep).join("/")}`;
  }
  return filePath;
}

export function expandHomeRelativePath(storedPath: string, homeDirectory: string): string {
  const normHome = path.resolve(homeDirectory);
  if (storedPath === "$MOLIS_HOME") return normHome;
  if (storedPath.startsWith("$MOLIS_HOME/")) {
    const rel = storedPath.slice("$MOLIS_HOME/".length);
    return rel ? path.join(normHome, ...rel.split("/")) : normHome;
  }
  return storedPath;
}

export function computeDirectorySnapshotDigest(snapshot: SessionProjectSnapshot, homeDirectory?: string): string {
  const projects = [...snapshot.projects]
    .map(item => ({ project_id: item.project_id, display_name: item.display_name }))
    .sort((a, b) => compareCodeUnits(a.project_id, b.project_id));
  const directories = [...snapshot.directories]
    .map(item => ({
      workspace_id: item.workspace_id,
      canonical_path: normalizeHomeRelativePath(item.canonical_path, homeDirectory),
      realpath_verified: item.realpath_verified,
      project_ids: [...item.project_ids].sort(),
      person_project_ids: [...item.person_project_ids].sort(),
    }))
    .sort((a, b) => compareCodeUnits(a.workspace_id, b.workspace_id));
  return sha256Prefix(canonicalJsonText({ projects, directories }, "null"), 32);
}

export function computeBindingSnapshotDigest(snapshot: SessionProjectSnapshot): string {
  const bindings = [...snapshot.bindings]
    .map(item => ({
      binding_id: item.binding_id,
      runtime_id: item.runtime_id,
      stable_work_context_id: item.stable_work_context_id,
      project_id: item.project_id,
      updated_at: item.updated_at,
    }))
    .sort((a, b) => compareCodeUnits(a.binding_id, b.binding_id));
  const projects = [...snapshot.projects].map(item => item.project_id).sort();
  return sha256Prefix(canonicalJsonText({ projects, bindings }, "null"), 32);
}

export function isSameOrSubpath(childRealPath: string, parentRealPath: string): boolean {
  const rel = path.relative(parentRealPath, childRealPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isSameOrSubpathRelative(childWorktreeRel: string, parentWorktreeRel: string): boolean {
  return parentWorktreeRel === "" || childWorktreeRel === parentWorktreeRel || childWorktreeRel.startsWith(`${parentWorktreeRel}/`);
}

export interface PreparedLinkedWorkspace {
  workspace_id: string;
  canonical_path: string;
  real_path: string;
  repository_key: string | null;
  worktree_relative: string | null;
  person_project_ids: string[];
  tool_only_project_ids: string[];
}

export type DerivedDirectoryStateKind = "automatic" | "ambiguous" | "tool_linked" | "relation_gone" | "no_relation";

export interface DerivedDirectoryEvaluation {
  derived_state: DerivedDirectoryStateKind;
  derived_project_id: string | null;
  evidence_kind: "directory" | "repository" | null;
  evidence_path: string | null;
  candidates: string[];
}

export function prepareLinkedWorkspaces(
  snapshot: SessionProjectSnapshot,
  identifyDir: (dirPath: string) => SessionDirectoryIdentity | null,
): { projectMap: Map<string, ProjectSelection>; workspaces: PreparedLinkedWorkspace[] } {
  const projectMap = new Map<string, ProjectSelection>();
  for (const project of snapshot.projects) {
    projectMap.set(project.project_id, { project_id: project.project_id, display_name: project.display_name });
  }
  const workspaces: PreparedLinkedWorkspace[] = [];
  for (const record of snapshot.directories) {
    if (!record.realpath_verified) continue;
    const personIds = record.person_project_ids.filter(id => projectMap.has(id));
    const personSet = new Set(personIds);
    const toolOnlyIds = record.project_ids.filter(id => projectMap.has(id) && !personSet.has(id));
    if (personIds.length === 0 && toolOnlyIds.length === 0) continue;
    const identity = identifyDir(record.canonical_path);
    if (!identity) continue;
    workspaces.push({
      workspace_id: record.workspace_id,
      canonical_path: record.canonical_path,
      real_path: identity.real_path,
      repository_key: identity.repository_key,
      worktree_relative: identity.worktree_relative,
      person_project_ids: personIds,
      tool_only_project_ids: toolOnlyIds,
    });
  }
  return { projectMap, workspaces };
}

function matchWorkspaceRelation(
  sessionIdentity: SessionDirectoryIdentity,
  workspace: PreparedLinkedWorkspace,
): "directory" | "repository" | null {
  if (isSameOrSubpath(sessionIdentity.real_path, workspace.real_path)) return "directory";
  if (
    sessionIdentity.repository_key !== null
    && sessionIdentity.repository_key === workspace.repository_key
    && sessionIdentity.worktree_relative !== null
    && workspace.worktree_relative !== null
    && isSameOrSubpathRelative(sessionIdentity.worktree_relative, workspace.worktree_relative)
  ) {
    return "repository";
  }
  return null;
}

/**
 * Whether a session's directory falls inside the `linked_projects` read scope (contract-design §7.1):
 * strictly follows verified directory relations created by the person (including subdirectories and valid git worktrees).
 */
export function isDirectoryInLinkedProjectsScope(
  sessionIdentity: SessionDirectoryIdentity | null,
  workspaces: readonly PreparedLinkedWorkspace[],
): boolean {
  if (!sessionIdentity) return false;
  return workspaces.some(ws => ws.person_project_ids.length > 0 && matchWorkspaceRelation(sessionIdentity, ws) !== null);
}

export function isSessionDirectoryAllowedByScope(
  scope: ExternalSessionDirectoryScope,
  sessionIdentity: SessionDirectoryIdentity | null,
  workspaces: readonly PreparedLinkedWorkspace[],
): boolean {
  return scope.mode === "all" || isDirectoryInLinkedProjectsScope(sessionIdentity, workspaces);
}

const PREVIOUSLY_MATCHED = new Set<string>(["automatic", "ambiguous", "tool_linked", "relation_gone"]);

export function evaluateDerivedDirectory(
  sessionIdentity: SessionDirectoryIdentity | null,
  workspaces: readonly PreparedLinkedWorkspace[],
  previousState?: string | null,
): DerivedDirectoryEvaluation {
  const empty = (derived_state: DerivedDirectoryStateKind, candidates: string[] = []): DerivedDirectoryEvaluation => ({
    derived_state,
    derived_project_id: null,
    evidence_kind: null,
    evidence_path: null,
    candidates,
  });
  const unmatchedState: DerivedDirectoryStateKind = previousState && PREVIOUSLY_MATCHED.has(previousState) ? "relation_gone" : "no_relation";
  if (!sessionIdentity) return empty(unmatchedState);

  const matchedPerson = new Map<string, { kind: "directory" | "repository"; path: string }>();
  for (const workspace of workspaces) {
    if (workspace.person_project_ids.length === 0) continue;
    const matchKind = matchWorkspaceRelation(sessionIdentity, workspace);
    if (!matchKind) continue;
    for (const projectId of workspace.person_project_ids) {
      const existing = matchedPerson.get(projectId);
      if (!existing || (existing.kind === "repository" && matchKind === "directory")) {
        matchedPerson.set(projectId, { kind: matchKind, path: workspace.canonical_path });
      }
    }
  }

  if (matchedPerson.size > 0) {
    const candidateIds = new Set<string>(matchedPerson.keys());
    if (sessionIdentity.repository_key !== null) {
      for (const workspace of workspaces) {
        if (workspace.repository_key === sessionIdentity.repository_key) {
          for (const projectId of workspace.person_project_ids) candidateIds.add(projectId);
        }
      }
    }
    if (candidateIds.size === 1) {
      const [projectId, evidence] = [...matchedPerson.entries()][0]!;
      return {
        derived_state: "automatic",
        derived_project_id: projectId,
        evidence_kind: evidence.kind,
        evidence_path: evidence.path,
        candidates: [projectId],
      };
    }
    return empty("ambiguous", [...candidateIds]);
  }

  const toolProjectIds = new Set<string>();
  for (const workspace of workspaces) {
    if (workspace.tool_only_project_ids.length === 0) continue;
    if (matchWorkspaceRelation(sessionIdentity, workspace) !== null) {
      for (const projectId of workspace.tool_only_project_ids) toolProjectIds.add(projectId);
    }
  }
  return toolProjectIds.size > 0 ? empty("tool_linked", [...toolProjectIds]) : empty(unmatchedState);
}

export interface StoredAttributionDecision {
  decision: "project" | "leave_unfiled" | "clear";
  project_id: string | null;
  basis: "user_chose" | "suggestion_accepted" | null;
  revision: number;
  decided_at: string;
}

export function matchRuntimeBindingForSession(
  session: { entry_id: ExternalToolId; location_key: string; native_id: string; seen_via: readonly ExternalToolId[] },
  bindings: readonly RuntimeContextBindingRecord[],
  projectMap: ReadonlyMap<string, ProjectSelection>,
  duplicateLocalKeys: ReadonlySet<string>,
): RuntimeContextBindingRecord | null {
  if (!session.location_key.startsWith("local:") || duplicateLocalKeys.has(`${session.entry_id}\0${session.native_id}`)) {
    return null;
  }
  let latest: RuntimeContextBindingRecord | null = null;
  for (const binding of bindings) {
    if (binding.stable_work_context_id !== session.native_id) continue;
    if (binding.runtime_id !== session.entry_id && !session.seen_via.includes(binding.runtime_id as ExternalToolId)) continue;
    if (!projectMap.has(binding.project_id)) continue;
    if (!latest || binding.updated_at > latest.updated_at) latest = binding;
  }
  return latest;
}

export interface ResolvedAttribution {
  attribution: ExternalSessionAttribution;
  /** Project ID when filed as `confirmed` or `automatic` (eligible for project AI read when permitted). */
  effective_project_id: string | null;
  /** Project ID when and only when at level 6 (`reported`). */
  reported_project_id: string | null;
}

function unfiled(
  reason: Extract<ExternalSessionAttribution, { state: "unfiled" }>["reason"],
  candidates: ProjectSelection[],
  suggestion: ExternalSessionSuggestion | null,
): ResolvedAttribution {
  return { attribution: { state: "unfiled", reason, candidates, suggestion }, effective_project_id: null, reported_project_id: null };
}

export function resolveSessionAttribution(input: {
  decision: StoredAttributionDecision | null;
  derived: DerivedDirectoryEvaluation;
  binding: RuntimeContextBindingRecord | null;
  suggestion: ExternalSessionSuggestion | null;
  projectMap: ReadonlyMap<string, ProjectSelection>;
}): ResolvedAttribution {
  const { decision, derived, binding, suggestion, projectMap } = input;
  const derivedCandidates = derived.candidates
    .map(id => projectMap.get(id))
    .filter((item): item is ProjectSelection => item !== undefined);

  if (decision && decision.decision !== "clear") {
    if (decision.decision === "leave_unfiled") return unfiled("left_unfiled", [], null);
    if (decision.decision === "project") {
      const chosen = decision.project_id ? projectMap.get(decision.project_id) : undefined;
      if (!chosen) return unfiled("project_gone", derivedCandidates, suggestion);
      const later = suggestion && suggestion.created_at > decision.decided_at ? suggestion : undefined;
      return {
        attribution: {
          state: "confirmed",
          project: chosen,
          basis: decision.basis ?? "user_chose",
          decided_at: decision.decided_at,
          ...(later ? { later_suggestion: later } : {}),
        },
        effective_project_id: chosen.project_id,
        reported_project_id: null,
      };
    }
  }

  if (derived.derived_state === "automatic" && derived.derived_project_id) {
    const automaticProject = projectMap.get(derived.derived_project_id);
    if (automaticProject) {
      const otherProject = binding && binding.project_id !== automaticProject.project_id ? projectMap.get(binding.project_id) : undefined;
      return {
        attribution: {
          state: "automatic",
          project: automaticProject,
          evidence: { kind: derived.evidence_kind ?? "directory", path: derived.evidence_path ?? "" },
          ...(otherProject && binding ? { tool_reported_other: { project: otherProject, runtime_id: binding.runtime_id } } : {}),
        },
        effective_project_id: automaticProject.project_id,
        reported_project_id: null,
      };
    }
  }

  if (derived.derived_state === "ambiguous") return unfiled("ambiguous", derivedCandidates, suggestion);
  if (binding) {
    const reportedProject = projectMap.get(binding.project_id);
    if (reportedProject) {
      return {
        attribution: {
          state: "reported",
          project: reportedProject,
          source: { kind: "runtime_binding", runtime_id: binding.runtime_id },
          reported_at: binding.updated_at,
        },
        effective_project_id: null,
        reported_project_id: reportedProject.project_id,
      };
    }
  }
  if (derived.derived_state === "tool_linked" && derivedCandidates.length > 0) return unfiled("tool_linked", derivedCandidates, suggestion);
  return unfiled(derived.derived_state === "relation_gone" ? "relation_gone" : "no_relation", [], suggestion);
}

export function toRowSummary(row: ExternalSessionRow): ExternalSessionRowSummary {
  let filedAttribution: ExternalSessionFiledAttribution;
  if (row.attribution.state === "confirmed") {
    const { later_suggestion: _later, ...rest } = row.attribution;
    filedAttribution = rest;
  } else if (row.attribution.state === "automatic") {
    const { tool_reported_other: _other, ...rest } = row.attribution;
    filedAttribution = rest;
  } else {
    throw new Error(`Non-filed session ${row.session_key} cannot be projected to ExternalSessionRowSummary`);
  }
  const { identity: _id, return_target: _rt, attribution: _attr, attribution_revision: _rev, ...rest } = row;
  return {
    ...rest,
    title: row.title === null ? null : redactSecrets(row.title),
    return_target: null,
    attribution: filedAttribution,
  };
}
