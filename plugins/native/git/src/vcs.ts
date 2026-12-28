import { createHash } from "node:crypto";
import { ActionError, type ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { directoryReadOnly, projectDirectoryActions, type ProjectDirectory } from "@molis-ai/molis-work-contracts/modules/projects";
import { parseFilePath, workspaceReadActions, type WorkspaceFileQuery, type WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginReviewsClient } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsClient, PluginVcsDirectory, PluginVcsPreset, PluginVcsRunInput, PluginVcsScratchIndex } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { GitFileMode, WorkspaceGitCommits, WorkspaceGitQuery, WorkspaceGitResult } from "./action-definitions.js";
import { gitErrors, gitFailureText, gitRefusal, gitSays, type GitReadText } from "./errors.js";
import { parsePorcelainStatus } from "./porcelain.js";

/**
 * Git runs only through the platform's restricted executor (`services.vcs`, batch 109-2): an argv that starts with the subcommand, in a
 * directory form the platform resolves and checks itself. The platform adds the fixed prefix, the environment and the configuration;
 * Git asks for presets by name and never builds configuration of its own. Nothing here imports `node:child_process` or `node:fs`.
 */

/** What a run that answered with a non-zero exit said, kept for the caller to read (merge-file counts conflicts this way). */
export interface GitRunFailure {
  readonly exit_code: number;
  readonly stdout: string;
  readonly stderr: string;
}

// Held beside the error, not in its details: details reach whoever called the action, and a program's output stays with Git.
const runFailures = new WeakMap<object, GitRunFailure>();

/** A non-zero exit. Repository contents and credentials in program output stay in the private run record; what a hook said last of a commit it refused is told to the person (`commit-push`). */
export function gitRunFailed(failure: GitRunFailure): Error {
  const error = gitErrors.run_failed(`Git command exited with status ${failure.exit_code}`, { key: "git.error.command-failed" });
  runFailures.set(error, failure);
  return error;
}

/** What the program said, when `error` is a run that answered with a non-zero exit. */
export function runFailure(error: unknown): GitRunFailure | undefined {
  return error !== null && typeof error === "object" ? runFailures.get(error) : undefined;
}

export interface GitRunOptions {
  readonly stdin?: string;
  readonly presets?: readonly PluginVcsPreset[];
  readonly scratch_index?: PluginVcsScratchIndex;
  readonly stdout_to?: PluginVcsRunInput["stdout_to"];
  readonly program?: PluginVcsRunInput["program"];
  readonly timeout_ms?: number;
}

/** One run's standard output; a non-zero exit throws `git.run_failed` (`gitRunFailed`), a platform refusal its own `ActionError`. */
export async function runGit(vcs: PluginVcsClient, directory: PluginVcsDirectory, args: readonly string[], options: GitRunOptions = {}): Promise<string> {
  const result = await vcs.run({
    program: options.program ?? "git", args, directory,
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    ...(options.presets ? { presets: options.presets } : {}),
    ...(options.scratch_index ? { scratch_index: options.scratch_index } : {}),
    ...(options.stdout_to ? { stdout_to: options.stdout_to } : {}),
    ...(options.timeout_ms ? { timeout_ms: options.timeout_ms } : {}),
  });
  if (result.exit_code !== 0) throw gitRunFailed(result);
  return result.stdout;
}

/** A run's output, or null when the program answered "no" (a missing config key, an unborn HEAD) with this exit code. */
export async function optionalGit(vcs: PluginVcsClient, directory: PluginVcsDirectory, args: readonly string[], noCode: number, options: GitRunOptions = {}): Promise<string | null> {
  try { return await runGit(vcs, directory, args, options); }
  catch (error) {
    if (runFailure(error)?.exit_code === noCode) return null;
    throw error;
  }
}

/** The same, when it ended by itself and so did what it was doing: one that something killed left no exit code, and may have stopped half way. */
export const endedByItself = (error: unknown): GitRunFailure | undefined => { const run = runFailure(error); return run && run.exit_code >= 0 ? run : undefined; };

/** Whether a failure says the folder is no repository (or the executor does not run here): the calm "not a repository" answer. */
export function notRepository(error: unknown): boolean {
  const run = runFailure(error);
  // Git shares the same exit code across fatal errors. Its stderr identifies the non-repository case.
  if (run) return /not a git repository/i.test(run.stderr);
  const code = (error as { code?: unknown } | null)?.code;
  // `vcs.parent_repository`: the folder sits inside another repository; for this folder that is still no repository of its own.
  return code === "vcs.unavailable" || code === "vcs.not_a_repository" || code === "vcs.parent_repository";
}

/** A refusal of the executor itself (the directory, an argument, the call's standing), as opposed to what the program answered. */
export function deniedByPlatform(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("vcs.");
}

/**
 * The review protocol's reconciliation signal with Git's words, as a refusal: in process it is the same `ActionError` the extension host
 * rebuilds it into, so every reader keeps Git's key and arguments. The outcome is unknown, never retried; the cause stays private.
 */
export function uncertainGitResult(message: string, text: ActionErrorText, cause: unknown): ActionError {
  return new ActionError("EFFECT_RECONCILE_REQUIRED", message, {
    kind: "internal", recovery: "check_result", text_key: text.key,
    ...(text.args ? { text_args: text.args } : {}), cause,
  });
}

/**
 * A refusal before any process started or any file was written (the platform's own checks; a partial write it names `vcs.uncertain`):
 * nothing happened, so nothing is uncertain.
 */
export const wasNotDispatched = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("vcs.") && code !== "vcs.uncertain" && code !== "vcs.timeout";
};

export const wasUncertainRun = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "vcs.uncertain" || code === "vcs.timeout";
};

/** A write that was stopped on its way, by the platform or by something that killed it, said as what it is: only the review protocol's own signal keeps an outcome open. */
export const orUncertain = async <T>(write: Promise<T>, message: string, text: ActionErrorText): Promise<T> => {
  try { return await write; } catch (error) { throw wasUncertainRun(error) || runFailure(error) && !endedByItself(error) ? uncertainGitResult(message, text, error) : error; }
};

/** The project folder a run happens in, as the platform resolves it. */
export const folder = (workspace_id: string): PluginVcsDirectory => ({ workspace_id });

/** What every repository read needs: the executor and the project's folder reads. */
export interface GitReadContext {
  readonly vcs: PluginVcsClient;
  /** `projects.workspace.files.read@1`, as the calling installation. */
  files(query: WorkspaceFileQuery): Promise<WorkspaceFileResult>;
}

/**
 * The argument naming a file of this call's scratch area to a program that takes file paths (`merge-file`). The plugin never knows the
 * real path; the executor puts the file's path at that position for `<scratch_id>/<name>` (`plugin-vcs-arguments.ts`).
 */
export const scratchArgument = (scratch: { readonly scratch_id: string }, name: string) => `${scratch.scratch_id}/${name}`;

/** Text that is a commit or object name: refs Git passes on carry `--end-of-options` before them (S-git-plugin-command-scope). */
export const ref = (name: string): readonly string[] => ["--end-of-options", name];

/** Paths per run: they go after `--`, and a command line has a length. */
export const PATHS_PER_RUN = 200;

/** Split a path list into command-line batches. */
export function inBatches<T>(items: readonly T[], size = PATHS_PER_RUN): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

/** Read `core.autocrlf` for a directory, defaulting to "false" when unset. */
export const coreAutocrlf = async (vcs: PluginVcsClient, directory: PluginVcsDirectory): Promise<string> =>
  (await optionalGit(vcs, directory, ["config", "--get", "core.autocrlf"], 1))?.trim() ?? "false";

/** The repository's real top level; the platform has already checked it is this folder. */
export const repoTopLevel = async (vcs: PluginVcsClient, directory: PluginVcsDirectory, options: GitRunOptions = {}): Promise<string> =>
  (await runGit(vcs, directory, ["rev-parse", "--show-toplevel"], options)).trimEnd();

// --- Platform bindings & review operation metadata ---

/**
 * What a review's `proposal_fingerprint` carries: a digest of everything the proposal was prepared from. The platform takes at most 512
 * characters, and the proposal itself (the input, the files, the fields) is longer than that for any real change.
 */
export const proposalFingerprint = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The private storage keys Git keeps its operations' own words under (moved out of the Home's `git-operation-details.json`, 109-2). */
export const GIT_OPERATION_META_KEY = "git-operation-meta";
export const operationMetaKey = (kind: string, operationId: string): string => JSON.stringify([kind, operationId]);
export interface OperationMeta { worktree_id?: string; tool: string; action_text?: OwnedTextRef; caller_install_id?: string }

/**
 * What every Git action reaches the platform through: the project's folders, the restricted executor, the folder reads and the review
 * queue, all as this installation. Git keeps no path of its own: a folder is named by its id and the platform resolves it.
 */
export function gitPlatform(context: PluginStartContext) {
  const services = context.services!;
  const directories = () => services.actions!.invoke(projectDirectoryActions.get, {});
  const folderOf = async (workspaceId: string): Promise<ProjectDirectory | undefined> => (await directories()).directories.find(item => item.workspace_id === workspaceId);
  const vcs = (): PluginVcsClient | undefined => services.vcs;
  const readContext = (client: PluginVcsClient): GitReadContext => ({ vcs: client, files: query => services.actions!.invoke(workspaceReadActions.file, query) });
  const reviews = (): PluginReviewsClient => {
    if (!services.reviews) throw new ActionError("actions.unavailable", "Git review service is unavailable",
      { text_key: "common.error.unavailable", details: { text: "git.error.reviews-unconnected" } });
    return services.reviews;
  };
  /**
   * Git writes only in a read-write folder: a read-only one is read, never staged, committed, branched or pushed in (SSC-15). `given` is the
   * executor of an approved review's execution (`PluginReviewExecution.vcs`), which a check after the approval reads through, since no action
   * call of Git is running then; otherwise reads bind to the running call (`services.vcs`).
   */
  const writableFolder = async (workspaceId: string, given?: PluginVcsClient) => {
    const row = await folderOf(workspaceId);
    if (!row) throw gitRefusal("Workspace is no longer in the project", { key: "git.error.workspace-revoked" }, gitErrors.workspace_unavailable);
    if (row.access !== "read_write") throw directoryReadOnly(workspaceId);
    // A default location not made yet holds no repository: answered before git runs, and nothing makes it (§3 「碰磁盘的调用方」).
    if (row.state !== "ok") throw gitRefusal("Workspace directory does not exist yet", { key: "git.error.not-made" }, gitErrors.not_a_repository);
    const client = given ?? vcs();
    if (!client || !await client.available("git")) throw gitRefusal("Git is unavailable for this workspace", { key: "git.error.not-repository" }, gitErrors.not_a_repository);
    return { row, client };
  };
  const storage = () => services.storage!;
  const readJson = <T>(key: string): Record<string, T> => {
    const saved = services.storage?.get(key);
    return typeof saved === "string" ? JSON.parse(saved) as Record<string, T> : {};
  };
  const remember = (key: string, id: string, value: unknown) => storage().set(key, JSON.stringify({ ...readJson(key), [id]: value }));
  const rememberOnce = (key: string, id: string, value: unknown) => {
    const current = readJson(key);
    if (Object.hasOwn(current, id)) return;
    storage().set(key, JSON.stringify({ ...current, [id]: value }));
  };
  const forget = (key: string, id: string) => { const { [id]: _gone, ...rest } = readJson(key); storage().set(key, JSON.stringify(rest)); };
  return { services, directories, folderOf, vcs, readContext, reviews, writableFolder, readJson, remember, rememberOnce, forget };
}
export type GitPlatform = ReturnType<typeof gitPlatform>;

// --- Repository status and diff reads ---

const TEXT_LIMIT = 256 * 1024;
type ReadOutcome = Exclude<WorkspaceGitResult["outcome"], "status" | "diff" | "summary" | "conflict-file" | "commits">;

/** A read that cannot be shown, in Git's words: `details.text` keeps the sentence's key, `details.outcome` what kind of read it was. */
function failure(outcome: ReadOutcome, message: string, text: ActionErrorText): never {
  throw gitErrors.read_failed(message, text, { outcome, text: text.key, ...(text.args ? { args: text.args } : {}) });
}
/** The outcome a read that cannot be shown answers (`git.read_failed`), or undefined for any other failure. */
function readOutcome(error: unknown): ReadOutcome | undefined {
  const failed = error as { code?: unknown; details?: { outcome?: ReadOutcome } } | null;
  return failed?.code === "git.read_failed" ? failed.details?.outcome : undefined;
}
/** Whether a byte string is text a review can show. The executor answers text; a NUL in it is binary content. */
function plainText(text: string): string {
  if (text.includes("\0")) failure("binary", "Git blob contains binary data", { key: "git.error.diff.binary" });
  return text;
}
/** HEAD's commit, or null on an unborn branch. */
export async function headCommit(vcs: PluginVcsClient, workspaceId: string): Promise<string | null> {
  return (await optionalGit(vcs, folder(workspaceId), ["rev-parse", "--verify", "-q", ...ref("HEAD")], 1))?.trim() || null;
}
/** How many commits are looked through for one that lies behind another. */
export const COMMITS_BACK = 50;
/** Whether one commit is another or lies behind it, by any of its parents: a pull puts what the remote had second. Looked for among the nearest. */
export async function reaches(vcs: PluginVcsClient, workspaceId: string, from: string, earlier: string): Promise<boolean> {
  const near = new Set([from]);
  for (const id of near) {
    if (id === earlier) return true;
    if (near.size > COMMITS_BACK) continue;
    for (const parent of (await runGit(vcs, folder(workspaceId), ["log", "-1", "--format=%P", "--end-of-options", id])).trim().split(" ")) if (parent) near.add(parent);
  }
  return false;
}
/** How many commits what a local branch is at and another commit each have that the other does not; `null` where Git cannot count that (before 2.41). */
export async function apartFrom(vcs: PluginVcsClient, workspaceId: string, head: string, other: string): Promise<{ readonly ahead: number; readonly behind: number } | null> {
  if (head === other) return { ahead: 0, behind: 0 };
  let listed: string;
  try { listed = await runGit(vcs, folder(workspaceId), ["for-each-ref", `--format=%(objectname) %(ahead-behind:${other})`, "refs/heads"]); }
  catch (error) { if (runFailure(error)) return null; throw error; }
  const [, ahead, behind] = listed.split("\n").map(line => line.split(" ")).find(([at]) => at === head) ?? [];
  return ahead && behind ? { ahead: Number(ahead), behind: Number(behind) } : null;
}
/** The last commit of a line made before a moment, by first parents, so what a merge brought came with it. None where that lies further back than is looked. */
async function standingAt(vcs: PluginVcsClient, workspaceId: string, tip: string, before: number): Promise<string | null> {
  let commit: string = tip;
  for (let back = 0; commit && back < COMMITS_BACK; back++) {
    const [made, parents = ""] = (await runGit(vcs, folder(workspaceId), ["log", "-1", "--format=%ct%x00%P", ...ref(commit)])).trim().split("\0");
    if (Number(made) * 1_000 < before) return commit;
    commit = parents.split(" ")[0]!;
  }
  return null;
}
/** How many of the newest commits a caller is told by name; the rest are counted. */
const COMMITS_TOLD = 20;
/** What the branch the folder is on, or a named local one (a worktree's), is at, and what it gained since an earlier commit of the same line. */
export async function readCommits({ vcs }: GitReadContext, { workspace_id: id, branch, since, as_of }: Extract<WorkspaceGitQuery, { kind: "commits" }>): Promise<WorkspaceGitCommits> {
  const at = branch === undefined ? await currentBranch(vcs, id) : `refs/heads/${branch}`, on = at.startsWith("refs/heads/") ? at.slice("refs/heads/".length) : null;
  const tip = on === null ? await headCommit(vcs, id) : (await optionalGit(vcs, folder(id), ["rev-parse", "--verify", "-q", ...ref(at)], 1))?.trim() || null;
  const head = tip && as_of ? await standingAt(vcs, id, tip, Date.parse(as_of)) : tip, stands = { outcome: "commits" as const, branch: on, head_commit: head };
  let apart = tip && head && since ? await apartFrom(vcs, id, tip, since) : null;
  // Git counts from where a branch is now: of what it has beyond the earlier commit, what it was given after that moment is taken off.
  if (apart && head !== tip) {
    const later = await reaches(vcs, id, head!, since!) ? await apartFrom(vcs, id, tip!, head!) : null;
    apart = later && { ahead: apart.ahead - later.ahead, behind: 0 };
  }
  if (!apart || apart.behind) return stands;
  const commits: { commit: string; subject: string }[] = [];
  for (let next: string = head!; next && commits.length < Math.min(apart.ahead, COMMITS_TOLD);) {
    const [commit, parents = "", subject = ""] = (await runGit(vcs, folder(id), ["log", "-1", "--format=%H%x00%P%x00%s", ...ref(next)])).trimEnd().split("\0");
    commits.push({ commit: commit!, subject });
    // Past a merge the record does not tell which side is new, unless the other one is where it began: then the rest is only counted.
    const news = parents.split(" ").filter(one => one && one !== since);
    next = news.length === 1 ? news[0]! : "";
  }
  return { ...stands, gained: { count: apart.ahead, commits } };
}
/** What a branch on a remote is at, as this folder noted it when it last pushed or fetched; `null` when it noted nothing. */
export async function remoteBranch(vcs: PluginVcsClient, workspaceId: string, remote: string, branch: string): Promise<string | null> {
  return (await optionalGit(vcs, folder(workspaceId), ["rev-parse", "-q", "--verify", "--end-of-options", `refs/remotes/${remote}/${branch}`], 1))?.trim() || null;
}
/** The person waits for the answer, and one that does not come must not keep them from the rest of the card. */
const REMOTE_ANSWERS = 15_000;
/**
 * What a branch on a remote is at now, asked of the remote itself at the address a push goes to: its commit, `null` where there is no such branch,
 * `undefined` when the remote did not answer or the platform does not ask it. Only in the check of an uncertain operation (S-git-plugin-command-scope 7).
 */
export async function askRemoteBranch(vcs: PluginVcsClient, workspaceId: string, remote: string, branch: string): Promise<string | null | undefined> {
  const name = `refs/heads/${branch}`;
  try {
    const listed = await runGit(vcs, folder(workspaceId), ["ls-remote", "--refs", "--end-of-options", remote, name], { presets: [{ pinned_push_remote: remote }], timeout_ms: REMOTE_ANSWERS });
    // Asked for by its last part, so `x/refs/heads/<branch>` would be told too.
    return listed.split("\n").map(line => line.split("\t")).find(([, ref]) => ref === name)?.[0] ?? null;
  } catch (error) {
    if (runFailure(error) || ["vcs.remote_refused", "vcs.timeout"].includes(String((error as { code?: unknown } | null)?.code))) return undefined;
    throw error;
  }
}
/** The ref HEAD points at, or "detached": a write that read it compares again before committing, so a switched branch refuses. */
export async function currentBranch(vcs: PluginVcsClient, workspaceId: string): Promise<string> {
  return (await optionalGit(vcs, folder(workspaceId), ["symbolic-ref", "-q", "HEAD"], 1))?.trim() ?? "detached";
}
async function tracksFileMode(vcs: PluginVcsClient, workspaceId: string): Promise<boolean> {
  return (await optionalGit(vcs, folder(workspaceId), ["config", "--bool", "--get", "core.filemode"], 1))?.trim() !== "false";
}
/** A submodule's commit without inspecting its work tree; reading always runs without hooks and content filters (the platform's presets). */
export function statusWithoutHelpers(vcs: PluginVcsClient, workspaceId: string, args: readonly string[]): Promise<string> {
  return runGit(vcs, folder(workspaceId), ["status", "--ignore-submodules=dirty", ...args]);
}
const statusText = (vcs: PluginVcsClient, workspaceId: string) => statusWithoutHelpers(vcs, workspaceId, ["--porcelain=v1", "-z", "--branch", "--untracked-files=all"]);

interface Entry { mode: string; oid: string }
/** The index records of exactly this path: once a folder took a file's place, Git also answers every file below it, which nobody asked for or checked. */
export async function indexRecords(vcs: PluginVcsClient, workspaceId: string, name: string): Promise<string[]> {
  return (await runGit(vcs, folder(workspaceId), ["ls-files", "--stage", "-z", "--", name])).split("\0").filter(record => record.slice(record.indexOf("\t") + 1) === name);
}
interface IndexEntry { raw: string; entry: Entry | null; conflicted: boolean }

/** What the index holds for these paths, each with its own records as Git printed them. */
async function indexEntries(vcs: PluginVcsClient, workspaceId: string, names: readonly string[]): Promise<Map<string, IndexEntry>> {
  const found = new Map<string, IndexEntry>(names.map(name => [name, { raw: "", entry: null, conflicted: false }]));
  for (const batch of inBatches(names)) {
    const raw = await runGit(vcs, folder(workspaceId), ["ls-files", "--stage", "-z", "--", ...batch]);
    for (const record of raw.split("\0").filter(Boolean)) {
      const match = /^(\d+) ([a-f0-9]+) (\d)\t([\s\S]+)$/.exec(record), own = match && found.get(match[4]!);
      if (!match || !own) continue;
      own.raw += record + "\0";
      if (match[3] === "0") own.entry = { mode: match[1]!, oid: match[2]! }; else own.conflicted = true;
    }
  }
  return found;
}
async function treeEntries(vcs: PluginVcsClient, workspaceId: string, commit: string | null, names: readonly string[]): Promise<Map<string, Entry>> {
  const found = new Map<string, Entry>();
  if (commit) for (const batch of inBatches(names)) {
    const raw = await runGit(vcs, folder(workspaceId), ["ls-tree", "-z", "--end-of-options", commit, "--", ...batch]);
    for (const record of raw.split("\0").filter(Boolean)) {
      const match = /^(\d+) (?:blob|commit) ([a-f0-9]+)\t([\s\S]+)$/.exec(record);
      if (match) found.set(match[3]!, { mode: match[1]!, oid: match[2]! });
    }
  }
  return found;
}
/** A blob as text, at most 256 KiB; links and submodules are not opened as plain files. */
async function blobText(vcs: PluginVcsClient, directory: PluginVcsDirectory, entry: Entry | null): Promise<string> {
  if (!entry) return "";
  if (!["100644", "100755"].includes(entry.mode)) failure("unsupported", "Git entry is not a regular file", { key: "git.error.diff.not-file" });
  const size = Number(await runGit(vcs, directory, ["cat-file", "-s", "--end-of-options", entry.oid]));
  if (!Number.isSafeInteger(size) || size > TEXT_LIMIT) failure("too-large", "Git blob exceeds the text preview limit", { key: "git.error.diff.too-large" });
  const result = await vcs.run({ program: "git", directory, args: ["cat-file", "blob", "--end-of-options", entry.oid] });
  if (result.exit_code !== 0) throw gitRunFailed(result);
  if (result.stdout_utf8_invalid) failure("unsupported", "Git blob is not valid UTF-8", { key: "git.error.diff.not-utf8" });
  return plainText(result.stdout);
}

/**
 * Read-only repository read (`git.inspect@1` status and diff). No external diff, filter or hook runs: reading always carries the
 * platform's `no-hooks` and `no-content-filters`; the platform keeps the run inside the folder (no parent repository above the grant).
 */
export async function readStatusOrDiff(context: GitReadContext, query: Extract<WorkspaceGitQuery, { kind: "status" | "diff" }>): Promise<WorkspaceGitResult> {
  const result = await readRepository(context, query);
  return "text_key" in result ? { outcome: result.outcome, message: gitSays(result.text_key, result.text_args) } : result;
}

export type GitDiffRead = Extract<WorkspaceGitResult, { outcome: "diff" }>;
/** A read that could not be shown, as a key: an index review needs the same refusal before it becomes a display string. */
export type GitReadFailure = GitReadText & { outcome: ReadOutcome };
function readFailure(error: unknown): GitReadFailure {
  const outcome = readOutcome(error);
  if (outcome) return { outcome, ...gitFailureText(error, "git.error.diff.read-failed") };
  if (notRepository(error)) return { outcome: "not-a-repository", text_key: "git.error.not-repository" };
  if (runFailure(error)) return { outcome: "error", text_key: "git.error.diff.read-failed" };
  // The platform refused the folder (not the project's, moved, a parent repository above it): the person picks another.
  if (deniedByPlatform(error)) return { outcome: "denied", text_key: "git.error.diff.workspace-denied" };
  throw error;
}

export async function readRepository(context: GitReadContext, query: Extract<WorkspaceGitQuery, { kind: "status" | "diff" }>)
  : Promise<Extract<WorkspaceGitResult, { outcome: "status" }> | GitDiffRead | GitReadFailure> {
  const { vcs } = context, id = query.workspace_id;
  if (query.kind === "diff") {
    const read = await readDiffs(context, id, query.side, [query.path]);
    return Array.isArray(read) ? read[0]! : read;
  }
  try {
    if (!await vcs.available("git")) return { outcome: "not-a-repository", text_key: "git.error.not-repository" };
    const [beforeHead, porcelain] = await Promise.all([headCommit(vcs, id), statusText(vcs, id)]);
    if (beforeHead !== await headCommit(vcs, id)) failure("changed", "HEAD changed during status read", { key: "git.error.diff.branch-changed" });
    return { outcome: "status", porcelain, head_commit: beforeHead };
  } catch (error) { return readFailure(error); }
}

/** Files of one review read at the same time: each is several runs, and a review can hold many. */
const FILES_AT_ONCE = 8;
async function eachFile<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(FILES_AT_ONCE, items.length) }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

interface ReadingDiff {
  name: string;
  segments: readonly string[];
  previous?: readonly string[];
  failed?: GitReadFailure;
  index: IndexEntry;
  beforeEntry: Entry | null;
  before: string;
  after: string;
  afterExists: boolean;
  afterMode: GitFileMode | null;
  fingerprint?: string;
  diskMode?: GitFileMode;
}

/**
 * Changes on one side, in the order asked. What every file shares (HEAD, the status, the index, whether modes count) is read once for all
 * of them, and compared again after the last one. A file that cannot be shown answers its own reason beside the others; a folder that
 * cannot be read answers one for all.
 */
export async function readDiffs(context: GitReadContext, id: string, side: "index" | "worktree", paths: readonly (readonly string[])[]): Promise<(GitDiffRead | GitReadFailure)[] | GitReadFailure> {
  const { vcs } = context, worktree = side === "worktree";
  try {
    if (!await vcs.available("git")) return { outcome: "not-a-repository", text_key: "git.error.not-repository" };
    const files: ReadingDiff[] = paths.map(path => {
      const segments = parseFilePath(path);
      return { name: segments.join("/"), segments, index: { raw: "", entry: null, conflicted: false }, beforeEntry: null, before: "", after: "", afterExists: false, afterMode: null };
    });
    const own = async (file: ReadingDiff, work: () => Promise<void> | void) => {
      if (file.failed) return;
      try { await work(); } catch (error) {
        if (!readOutcome(error)) throw error;
        file.failed = readFailure(error);
      }
    };
    const [head, porcelain, tracks] = await Promise.all([headCommit(vcs, id), statusText(vcs, id), worktree ? tracksFileMode(vcs, id) : true]);
    const status = parsePorcelainStatus({ stdout: porcelain });
    const byName = (changes: typeof status.staged) => new Map(changes.map(change => [change.path.join("/"), change]));
    const conflicted = byName(status.conflicted), changed = byName(worktree ? [...status.unstaged, ...status.untracked] : status.staged);
    await eachFile(files, file => own(file, async () => {
      if (conflicted.has(file.name)) failure("conflict", "Diff path has unresolved conflicts", { key: "git.error.diff.conflicted" });
      const selected = changed.get(file.name);
      if (!selected) failure("missing", "Selected change no longer appears in Git status", { key: "git.error.diff.selection-gone" });
      // A worktree rename (e.g. git add -N at the destination) compares against the old index entry.
      // A copy leaves the source alone, so unstaging it must never reset edits on the source.
      const origin = selected.orig_path && parseFilePath([...selected.orig_path]);
      if (origin && selected.code[worktree ? 1 : 0] === "R") file.previous = origin;
      // Both sides can contain the source bytes, even when only the destination would be written.
      for (const path of origin ? [file.name, origin.join("/")] : [file.name]) if (await vcs.isCredentialFile({ directory: folder(id), path })) {
        failure("denied", "Credential file cannot be read", { key: "common.error.forbidden" });
      }
    }));
    const indexNames = () => files.filter(file => !file.failed).flatMap(file => worktree && file.previous ? [file.name, file.previous.join("/")] : [file.name]);
    const [indexed, committed] = await Promise.all([
      indexEntries(vcs, id, indexNames()),
      worktree ? new Map<string, Entry>() : treeEntries(vcs, id, head, files.filter(file => !file.failed).map(file => file.previous?.join("/") ?? file.name)),
    ]);
    await eachFile(files, file => own(file, async () => {
      const index = file.index = indexed.get(file.name)!;
      if (index.conflicted) failure("conflict", "Diff path has unresolved conflicts", { key: "git.error.diff.conflicted" });
      if (!worktree) {
        file.beforeEntry = committed.get(file.previous?.join("/") ?? file.name) ?? null;
        [file.before, file.after] = await Promise.all([blobText(vcs, folder(id), file.beforeEntry), blobText(vcs, folder(id), index.entry)]);
        file.afterExists = index.entry !== null;
        file.afterMode = index.entry?.mode as GitFileMode ?? null;
        return;
      }
      file.beforeEntry = file.previous ? indexed.get(file.previous.join("/"))!.entry : index.entry;
      if (file.previous && !file.beforeEntry) failure("changed", "Rename source changed during diff read", { key: "git.error.diff.index-changed" });
      const [before, read] = await Promise.all([blobText(vcs, folder(id), file.beforeEntry), context.files({ workspace_id: id, path: [...file.segments], kind: "text" })]);
      file.before = before;
      if (read.outcome === "text") {
        file.after = read.text;
        file.afterExists = true;
        file.fingerprint = read.fingerprint;
        file.diskMode = read.mode;
        if (!read.mode) failure("unsupported", "Worktree file mode is missing", { key: "git.error.diff.mode-unread" });
        file.afterMode = tracks ? read.mode : (file.beforeEntry?.mode as GitFileMode ?? "100644");
      } else if (read.outcome !== "missing") {
        const outcome = read.outcome === "directory" || read.outcome === "bytes" ? "unsupported" : read.outcome;
        const key = read.outcome === "binary" ? "git.error.diff.binary" : read.outcome === "changed" ? "git.error.diff.file-changed" : "git.host.read-unsupported";
        throw gitErrors.read_failed(`Worktree text read returned ${read.outcome}`, { key }, { outcome, text: "git.host.read-unsupported", args: { reason: read.outcome } });
      }
    }));
    const [indexNow, headNow, tracksNow] = await Promise.all([
      indexEntries(vcs, id, indexNames()), headCommit(vcs, id), worktree ? tracksFileMode(vcs, id) : true,
      worktree ? eachFile(files, file => own(file, async () => {
        if (file.previous && (await context.files({ workspace_id: id, path: [...file.previous], kind: "text" })).outcome !== "missing") {
          failure("changed", "Rename source reappeared during diff read", { key: "git.error.diff.file-changed" });
        }
        const verify = await context.files({ workspace_id: id, path: [...file.segments], kind: "text" });
        if (file.afterExists ? verify.outcome !== "text" || verify.fingerprint !== file.fingerprint || verify.mode !== file.diskMode : verify.outcome !== "missing") {
          failure("changed", "Worktree file changed during diff read", { key: "git.error.diff.file-changed" });
        }
      })) : undefined,
    ]);
    const answers: (GitDiffRead | GitReadFailure)[] = [];
    for (const file of files) {
      await own(file, () => {
        if (worktree && file.previous) {
          const old = file.previous.join("/");
          if (!file.afterExists || indexNow.get(old)?.raw !== indexed.get(old)?.raw) failure("changed", "Rename changed during diff read", { key: "git.error.diff.index-changed" });
        }
        if (indexNow.get(file.name)?.raw !== file.index.raw || head !== headNow) failure("changed", "Index entry or HEAD changed during diff read", { key: "git.error.diff.index-changed" });
        if (tracks !== tracksNow) failure("changed", "File mode setting changed during diff read", { key: "git.error.diff.mode-config-changed" });
        if (!file.beforeEntry && !file.afterExists) failure("missing", "Neither side of the selected diff exists", { key: "git.error.diff.file-gone" });
      });
      if (file.failed) { answers.push(file.failed); continue; }
      const snapshot = {
        path: file.segments, ...(file.previous ? { previous_path: file.previous } : {}), side,
        before_exists: file.beforeEntry !== null, after_exists: file.afterExists, before: file.before, after: file.after,
        before_mode: file.beforeEntry?.mode as GitFileMode ?? null, after_mode: file.afterMode,
      };
      const revision = createHash("sha256").update(JSON.stringify({ ...snapshot, head, index: file.index.raw, before_mode: file.beforeEntry?.mode })).digest("hex");
      answers.push({ outcome: "diff", ...snapshot, revision });
    }
    return answers;
  } catch (error) { return readFailure(error); }
}
