import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginVcsClient, PluginVcsRunInput, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { PluginReviewDocument } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { WorkspaceFileQuery, WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { directoryInputOnly } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createVcsInstall, createVcsReadClient, createVcsWriteClient, readWorkspaceFile, vcsDerivedNamespace, type VcsReadCall } from "@molis-ai/molis-work-app-local-host";
import { createGitWorktreePort, type GitReadContext, type WriterWorktree } from "@molis-ai/molis-work-plugin-git";

/**
 * The platform's restricted executor (`services.vcs`, S-git-plugin-command-scope) as a test drives the Git plugin's repository reads and
 * reviewed operations without a Home (batch 109-2): the real executor (`createVcsInstall`), with its allow-list, presets, environment,
 * directory and parent-repository checks and write primitives, over a stand-in for the directory library (`folders`, all outputs unless named
 * in `inputs`) and for the Agent Host's frozen run places (`source_runs`). Reading goes through the read client; a review's execution writes
 * through `writer(review)`, bound to that review's folder, paths and card as the reviews service binds it.
 */
export interface TestVcsOptions {
  /** The project folders by workspace id. */
  folders: Record<string, string>;
  /** Folders that are only inputs: written in, they are refused as the library refuses them (S-directory-output-only). */
  inputs?: readonly string[];
  /** The installation the derived directories belong to (the executor's own naming, `vcsDerivedNamespace`). */
  install_key?: string;
  /** What `available()` answers; a test of the calm "not a repository" turns it off. */
  available?: boolean;
  /**
   * The frozen places of runs, as the Agent Host would answer `{ source_run }`: `<session_id>/<run_id>/<subagent_id or "">` to the derived
   * directory the run worked in. Unlisted runs are refused, like a run that is not the caller's.
   */
  source_runs?: Record<string, { workspace_id: string; derived?: string }>;
}

/** One execution's binding (`VcsReviewBinding`): the review's folder, the paths it may write and its card. */
export interface TestReview {
  workspace_id?: string;
  document?: PluginReviewDocument;
  paths?: readonly string[];
}

export interface TestVcs extends PluginVcsClient {
  /** Every run, in order, as the plugin asked for it (reads and an execution's writes). */
  readonly runs: PluginVcsRunInput[];
  /** The real path a derived directory of this output resolves to. */
  derivedPath(workspaceId: string, name: string): string;
  /** The writing client one execution of an approved review gets; `check` runs before every step, as the execution's own fence. */
  writer(review?: TestReview, options?: { check?: () => void; signal?: AbortSignal }): PluginVcsWriteClient;
  /** Stops the installation's executor and removes its scratch area. */
  close(): void;
}

/**
 * Git's writer worktrees of one output folder (`out`) over the executor: creating and removing run with the writing client a worktree
 * review's execution gets (an operation card on the output) unless a test hands its own.
 */
export function testWorktreePort(directory: string, options: { install_key?: string } = {}) {
  const vcs = testVcs({ folders: { out: directory }, ...options }), port = createGitWorktreePort(vcs, "out");
  return { ...port, vcs, create: (slot: string, base?: string, writer: PluginVcsWriteClient = vcs.writer({ workspace_id: "out" })) => port.create(writer, slot, base),
    remove: (tree: WriterWorktree, writer: PluginVcsWriteClient = vcs.writer({ workspace_id: "out" })) => port.remove(writer, tree) };
}

/**
 * The writing client as an execution holds it, asking `check` before every call that could write: the platform's recheck of the original
 * review before the execution writes (APR-08), for tests that revoke it mid-way.
 */
export function gatedWriter(vcs: PluginVcsWriteClient, check: () => void): PluginVcsWriteClient {
  const gate = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A) => { check(); return call(...args); };
  return { ...vcs, run: gate(input => vcs.run(input)), publishIndex: gate(input => vcs.publishIndex(input)),
    writeReviewedFiles: gate(input => vcs.writeReviewedFiles(input)), allocate: gate(input => vcs.allocate(input)) };
}

/**
 * The repository functions' read context for a workspace as the tests before 109-2 named one (`{ workspace_id, canonical_path }`): one
 * executor per folder, reused for every call on it.
 */
const contexts = new Map<string, GitReadContext & { vcs: TestVcs }>();
export function workspaceContext(workspace: { workspace_id: string; canonical_path: string }): GitReadContext & { vcs: TestVcs } {
  const key = `${workspace.workspace_id}\0${workspace.canonical_path}`;
  let found = contexts.get(key);
  if (!found) {
    const folders = { [workspace.workspace_id]: workspace.canonical_path }, vcs = testVcs({ folders });
    found = { ...testReadContext(vcs, folders), vcs };
    contexts.set(key, found);
  }
  return found;
}

/**
 * The project folders as a test's grant list reads now: a test that revokes a folder (`grants = []`) is answered as the platform answers
 * a folder no longer the project's, on the next call.
 */
export function grantFolders(grants: () => readonly { workspace_id: string; canonical_path: string }[]): Record<string, string> {
  const find = (key: string | symbol) => grants().find(grant => grant.workspace_id === key);
  return new Proxy({} as Record<string, string>, {
    get: (_, key) => find(key)?.canonical_path,
    has: (_, key) => find(key) !== undefined,
    ownKeys: () => grants().map(grant => grant.workspace_id),
    getOwnPropertyDescriptor: (_, key) => { const grant = find(key); return grant ? { value: grant.canonical_path, enumerable: true, configurable: true } : undefined; },
  });
}

/** The key `source_runs` is read by. */
export const sourceRunKey = (run: { session_id: string; run_id: string; subagent_id?: string }) => `${run.session_id}/${run.run_id}/${run.subagent_id ?? ""}`;

/**
 * Git's read context over the executor: the executor plus `projects.workspace.files.read@1` over the same folders, answered by the Host's own
 * reader (`readWorkspaceFile`: no link anywhere on the path, the file's identity held while it is read).
 */
export function testReadContext(vcs: PluginVcsClient, folders: Record<string, string>): GitReadContext {
  return { vcs, async files(query: WorkspaceFileQuery): Promise<WorkspaceFileResult> {
    const root = folders[query.workspace_id];
    if (!root) return { outcome: "denied" };
    return readWorkspaceFile(query, [{ workspace_id: query.workspace_id, canonical_path: realpathSync(root), display_name: query.workspace_id, realpath_verified: true }]);
  } };
}

const PROJECT = "test-project";

export function testVcs(options: TestVcsOptions): TestVcs {
  const area = realpathSync(mkdtempSync(path.join(tmpdir(), "molis-test-vcs-")));
  const runs: PluginVcsRunInput[] = [];
  const installId = options.install_key ?? "test-install";
  const inputs = new Set(options.inputs ?? []);
  const folder = (workspaceId: string) => {
    const found = options.folders[workspaceId];
    if (!found) throw new ActionError("vcs.directory_denied", "不是本项目已关联且核实过的目录");
    return realpathSync(found);
  };
  const derivedPath = (workspaceId: string, name: string) => path.join(vcsDerivedNamespace(folder(workspaceId), installId), name);
  const install = createVcsInstall({
    plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: installId, project_id: PROJECT, programs: ["git", "gh"], assertInstall: () => {}, tempRoot: area,
    directories: { async workspace(_projectId, workspaceId, mode) {
      const where = folder(workspaceId), output = !inputs.has(workspaceId);
      if (mode === "write" && !output) throw directoryInputOnly(workspaceId);
      return { path: where, output };
    } },
    sourceRuns: { async resolveSourceRun(_caller, run) {
      const place = options.source_runs?.[sourceRunKey(run)];
      if (!place) throw new ActionError("actions.missing", "这一轮不在来源会话里");
      return { directory: place.derived ? derivedPath(place.workspace_id, place.derived) : folder(place.workspace_id) };
    } },
  });
  const origin = { kind: "background", entry: "background", actor_id: "plugin:920e5488-c8d1-41dc-a336-5bcfd3581a69", project_id: PROJECT, install_id: installId } as const;
  // The plugin whose action calls Git, as the Host issued its caller: a `{source_run}` names one of its finished runs (design §2(b) B3).
  const calling = { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test-calling-install" };
  const call: VcsReadCall = { project_id: PROJECT, origin, calling, check: () => {}, beforeEffect: async () => {}, open: () => true };
  const read = createVcsReadClient(install, () => call);
  const available = (program: Parameters<PluginVcsClient["available"]>[0]) => options.available === false ? Promise.resolve(false) : read.available(program);
  const firstFolder = () => Object.keys(options.folders)[0] ?? "out";
  const operationCard: PluginReviewDocument = { shape: "operation", action_text: { owner: "920e5488-c8d1-41dc-a336-5bcfd3581a69", key: "git.review.operation.action" }, fields: [] };
  return {
    runs,
    derivedPath,
    close: () => { void install.dispose(); rmSync(area, { recursive: true, force: true }); },
    available,
    run: input => { runs.push(input); return read.run(input); },
    scratch: () => read.scratch(),
    readFile: input => read.readFile(input),
    indexState: input => read.indexState(input),
    writer(review = {}, writerOptions = {}) {
      const writing = createVcsWriteClient({ install, signal: writerOptions.signal ?? new AbortController().signal, beforeEffect: async () => {}, calling,
        ...(writerOptions.check ? { check: writerOptions.check } : {}),
        review: { workspace_id: review.workspace_id ?? firstFolder(), paths: [...(review.paths ?? [])], document: review.document ?? operationCard } });
      return { ...writing, available, run: input => { runs.push(input); return writing.run(input); } };
    },
  };
}
