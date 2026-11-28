import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginVcsDirectory, PluginVcsFile, PluginVcsProgram, PluginVcsRunInput, PluginVcsRunResult, PluginVcsScratch, PluginVcsScratchIndex,
  PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { WorkspaceFileQuery, WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { createGitWorktreePort, type GitReadContext, type WriterWorktree } from "@molis-ai/molis-work-plugin-git";

/**
 * A stand-in for the platform's restricted executor (`services.vcs`) over real `git`, for tests that drive the Git plugin's repository
 * reads and reviewed operations (batch 109-2). It is not the executor: it checks no allow-list and enforces no review binding. It resolves
 * the directory forms the way the executor does (a project folder by workspace id, a derived directory under
 * `<output parent>/.molis-work-writers/<hash(root)>/<install-key>/<name>`), runs with the executor's fixed prefix, puts the derived
 * directory's path for its name in `worktree add` / `remove` and a scratch file's path for `<scratch_id>/<name>` in `merge-file`, and keeps
 * scratch indexes in a temporary area.
 */
export interface TestVcsOptions {
  /** The project folders by workspace id. */
  folders: Record<string, string>;
  /** The installation's namespace under the writers' folder. */
  install_key?: string;
  /** What `available()` answers; a test of the calm "not a repository" turns it off. */
  available?: boolean;
  /**
   * The frozen places of runs, as the Agent Host would answer `{ source_run }`: `<session_id>/<run_id>/<subagent_id or "">` to the derived
   * directory the run worked in. Unlisted runs read as unavailable, like the executor before the port is wired.
   */
  source_runs?: Record<string, { workspace_id: string; derived?: string }>;
}

/**
 * Git's writer worktrees of one output folder (`out`) over the stand-in, with the shape tests used before 109-2: creating and removing run
 * with the writing client a review's execution gets, which defaults to the same stand-in. `install_key` names the Git installation the
 * derived directories are under, so a Host test can make a worktree where the Host finds that installation's (plugin-vcs-derived.ts).
 */
export function testWorktreePort(directory: string, options: { install_key?: string } = {}) {
  const vcs = testVcs({ folders: { out: directory }, ...options }), port = createGitWorktreePort(vcs, "out");
  return { ...port, vcs, create: (slot: string, base?: string, writer: PluginVcsWriteClient = vcs) => port.create(writer, slot, base),
    remove: (tree: WriterWorktree) => port.remove(vcs, tree) };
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
 * stand-in executor per folder, reused for every call on it.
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

/** Git's read context over the stand-in: the executor plus `projects.workspace.files.read@1` over the same folders (text and directories). */
export function testReadContext(vcs: TestVcs, folders: Record<string, string>): GitReadContext {
  return { vcs, async files(query: WorkspaceFileQuery): Promise<WorkspaceFileResult> {
    const root = folders[query.workspace_id];
    if (!root) return { outcome: "denied" };
    const target = path.join(realpathSync(root), ...query.path);
    if (!existsSync(target)) return { outcome: "missing" };
    const info = lstatSync(target);
    if (query.kind === "directory") {
      if (!info.isDirectory()) return { outcome: "unsupported" };
      return { outcome: "directory", truncated: false, entries: readdirSync(target, { withFileTypes: true }).map(entry => ({ name: entry.name, path: [...query.path, entry.name],
        kind: entry.isDirectory() ? "directory" as const : entry.isFile() ? "file" as const : "other" as const })) };
    }
    if (!info.isFile()) return { outcome: "unsupported" };
    const bytes = readFileSync(target);
    return { outcome: "text", text: bytes.toString("utf8"), fingerprint: sha256(bytes), mode: info.mode & 0o100 ? "100755" : "100644" };
  } };
}

export interface TestVcs extends PluginVcsWriteClient {
  /** Every run, in order, as the plugin asked for it. */
  readonly runs: PluginVcsRunInput[];
  /** The real path a derived directory of this output resolves to. */
  derivedPath(workspaceId: string, name: string): string;
  /** Removes the temporary scratch area. */
  close(): void;
}

const PREFIX = ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"];
const SCRATCH_REF = /^([a-z0-9]{8,64})\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/u;
const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const refused = (code: string, message: string) => Object.assign(new Error(message), { code });

export function testVcs(options: TestVcsOptions): TestVcs {
  const area = mkdtempSync(path.join(tmpdir(), "molis-test-vcs-"));
  const scratches = new Map<string, string>();
  const runs: PluginVcsRunInput[] = [];
  const installKey = options.install_key ?? "test-install";
  const folder = (workspaceId: string) => {
    const found = options.folders[workspaceId];
    if (!found) throw refused("vcs.directory_denied", "这个文件夹不属于当前项目");
    return realpathSync(found);
  };
  const derivedPath = (workspaceId: string, name: string) => {
    const root = folder(workspaceId);
    return path.join(path.dirname(root), ".molis-work-writers", sha256(root).slice(0, 16), installKey, name);
  };
  const cwdOf = (directory: PluginVcsDirectory) => {
    if (directory.source_run) {
      const place = options.source_runs?.[sourceRunKey(directory.source_run)];
      if (!place) throw refused("vcs.unavailable", "这一轮的运行目录在测试替身里读不到");
      return place.derived ? derivedPath(place.workspace_id, place.derived) : folder(place.workspace_id);
    }
    return directory.derived ? derivedPath(directory.workspace_id!, directory.derived) : folder(directory.workspace_id!);
  };
  const scratchPath = (scratchId: string, name: string) => {
    const dir = scratches.get(scratchId);
    if (!dir) throw refused("vcs.scratch_invalid", "没有这个 scratch 区");
    return path.join(dir, name);
  };
  const git = (cwd: string, args: readonly string[], extra: { stdin?: string; env?: NodeJS.ProcessEnv } = {}): PluginVcsRunResult => {
    const out = spawnSync("git", [...PREFIX, ...args], { cwd, input: extra.stdin ?? "", encoding: "utf8", env: { ...process.env, ...extra.env }, maxBuffer: 64 * 1024 * 1024 });
    if (out.error) throw out.error;
    return { exit_code: out.status ?? 1, stdout: out.stdout, stderr: out.stderr };
  };
  const liveIndex = (directory: PluginVcsDirectory) => {
    const cwd = cwdOf(directory), out = git(cwd, ["rev-parse", "--git-path", "index"]);
    if (out.exit_code !== 0) throw refused("vcs.not_a_repository", out.stderr.trim() || "不是 Git 仓库");
    return path.resolve(cwd, out.stdout.trim());
  };
  const client: TestVcs = {
    runs,
    derivedPath,
    close: () => rmSync(area, { recursive: true, force: true }),
    async available(_program: PluginVcsProgram) { return options.available ?? true; },
    async run(input) {
      runs.push(input);
      const cwd = cwdOf(input.directory);
      const args = [...input.args];
      if (input.program === "git" && args[0] === "worktree" && (args[1] === "add" || args[1] === "remove") && input.directory.workspace_id) {
        const at = args[1] === "add" ? 4 : 3, name = args[at];
        if (name) { args[at] = derivedPath(input.directory.workspace_id, name); mkdirSync(path.dirname(args[at]!), { recursive: true }); }
      }
      if (input.program === "git" && args[0] === "merge-file") {
        for (let at = 1; at < args.length; at++) {
          const match = SCRATCH_REF.exec(args[at]!);
          if (match && args[at - 1] !== "-L") args[at] = scratchPath(match[1]!, match[2]!);
        }
      }
      const hooks = input.presets?.includes("no-hooks") ? ["-c", `core.hooksPath=${path.join(area, "no-hooks")}`] : [];
      const env = input.scratch_index ? { GIT_INDEX_FILE: scratchPath(input.scratch_index.scratch_id, input.scratch_index.name) } : {};
      if (input.program === "gh") {
        const out = spawnSync("gh", args, { cwd, input: input.stdin ?? "", encoding: "utf8" });
        return { exit_code: out.status ?? 1, stdout: out.stdout ?? "", stderr: out.stderr ?? String(out.error ?? "") };
      }
      return git(cwd, [...hooks, ...args], { ...(input.stdin === undefined ? {} : { stdin: input.stdin }), env });
    },
    async scratch(): Promise<PluginVcsScratch> {
      const scratch_id = randomBytes(8).toString("hex"), dir = path.join(area, scratch_id);
      mkdirSync(dir);
      scratches.set(scratch_id, dir);
      return {
        scratch_id,
        async write(name, text) { writeFileSync(scratchPath(scratch_id, name), text); },
        async read(name) { return readFileSync(scratchPath(scratch_id, name), "utf8"); },
        async index({ directory, from, name }): Promise<PluginVcsScratchIndex> {
          const target = scratchPath(scratch_id, name), live = liveIndex(directory);
          if (from === "live" && existsSync(live)) copyFileSync(live, target);
          return { scratch_id, name };
        },
      };
    },
    async readFile({ directory, path: file }): Promise<PluginVcsFile> {
      const target = path.join(cwdOf(directory), ...file.split("/"));
      const bytes = readFileSync(target);
      return { text: bytes.toString("utf8"), fingerprint: sha256(bytes), mode: statSync(target).mode & 0o100 ? "100755" : "100644" };
    },
    async indexState({ directory }) {
      const live = liveIndex(directory);
      return { checksum: existsSync(live) ? sha256(readFileSync(live)) : null };
    },
    async publishIndex({ directory, scratch_index, expected }) {
      const live = liveIndex(directory), now = existsSync(live) ? sha256(readFileSync(live)) : null;
      if (now !== expected) throw refused("vcs.index_changed", "暂存区在审查后变了");
      copyFileSync(scratchPath(scratch_index.scratch_id, scratch_index.name), live);
    },
    async writeReviewedFiles({ directory, files }) {
      const root = cwdOf(directory);
      for (const file of files) {
        const target = path.join(root, ...file.path.split("/"));
        const now = existsSync(target) ? sha256(readFileSync(target)) : null;
        if (now !== file.before_fingerprint) throw refused("vcs.fingerprint_mismatch", "文件在审查后变了");
      }
      for (const file of files) {
        const target = path.join(root, ...file.path.split("/"));
        if (file.after_text === null) { rmSync(target, { force: true }); continue; }
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, file.after_text);
        chmodSync(target, file.after_mode === "100755" ? 0o755 : 0o644);
      }
    },
    async allocate({ workspace_id, name }) {
      // As the executor does: no link anywhere between the output's parent and the derived directory.
      const target = derivedPath(workspace_id, name), base = path.dirname(folder(workspace_id));
      for (let at = path.dirname(target); at.startsWith(base + path.sep); at = path.dirname(at)) {
        if (existsSync(at) && lstatSync(at).isSymbolicLink()) throw refused("vcs.link_refused", "派生目录的路径上有符号链接");
      }
      mkdirSync(path.dirname(target), { recursive: true });
      return { workspace_id, derived: name };
    },
  };
  return client;
}
