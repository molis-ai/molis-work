import { constants as bufferLimits } from "node:buffer";
import { createHash } from "node:crypto";
import type { ActionErrorText, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginFileChangesReviewDocument } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsClient, PluginVcsDirectory, PluginVcsScratch, PluginVcsSourceRun, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import type { GitFileMode, IntegrationPrepareInput, PreparedWriterDirectory, WriterFileTarget, WriterIntegrationFile, WriterIntegrationResult, WriterIntegrationSource, WriterIntegrationView, WriterPrepareInput, WriterRemoveInput, WriterWorktree } from "./action-definitions.js";
import { hasConflictBlock } from "./conflict-blocks.js";
import { gitChanged, gitErrors, gitFailureText, gitRefusal, gitSays, gitText, gitWorktreeErrors, gitWriterErrors, vcsUnavailable, writerSourceRefusal } from "./errors.js";
import { coreAutocrlf, currentBranch, folder, GIT_OPERATION_META_KEY, gitRunFailed, inBatches, operationMetaKey, optionalGit, orUncertain, proposalFingerprint, repoTopLevel, runFailure, runGit, scratchArgument, uncertainGitResult, wasNotDispatched, type GitPlatform, type GitReadContext, type OperationMeta } from "./vcs.js";

/**
 * Parallel writers: isolated worktrees (`git-worktree`, `git-worktree-remove`), three-way integration preview/execution (`git-integration`),
 * and the plugin-only writer actions called by round orchestrators (Coding).
 */

// --- Worktree management ---

const SAFE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const BRANCH_PREFIX = "molis-work/writer/";
/** The folder the platform keeps derived directories under, beside the output (`<output parent>/.molis-work-writers/…`). */
const WRITERS_FOLDER = "/.molis-work-writers/";

/** The id of the worktree a writer's preparation makes: the same operation names the same worktree. */
export function writerId(operationId: string): string {
  return "writer-" + createHash("sha256").update(operationId).digest("hex").slice(0, 24);
}

const derived = (workspaceId: string, name: string): PluginVcsDirectory => ({ workspace_id: workspaceId, derived: name });

/** A run in a worktree context; creating or reading a worktree runs no checkout hook (the executor's `no-hooks`). */
async function gitNoHooks(vcs: PluginVcsClient, directory: PluginVcsDirectory, args: readonly string[]): Promise<string> {
  try { return await runGit(vcs, directory, args, { presets: ["no-hooks"] }); }
  catch (error) {
    const failed = runFailure(error);
    if (failed) throw gitWorktreeErrors.failed(`Git worktree command exited with status ${failed.exit_code}`, { key: "git.error.command-failed" });
    throw error;
  }
}

interface RegisteredWorktree { directory: string; branch?: string }
function registeredWorktrees(output: string): RegisteredWorktree[] {
  const rows: RegisteredWorktree[] = [];
  let row: RegisteredWorktree | undefined;
  for (const field of output.split("\0")) {
    if (field.startsWith("worktree ")) { row = { directory: field.slice(9) }; rows.push(row); }
    else if (field.startsWith("branch refs/heads/") && row) row.branch = field.slice(18);
  }
  return rows;
}

export interface GitWorktreePort {
  supported(): Promise<boolean>;
  preview(slotId: string): Promise<Omit<WriterWorktree, "directory">>;
  /** Inside an approved review's execution only: allocates the derived directory and makes the worktree there. */
  create(writer: PluginVcsWriteClient, slotId: string, expectedBase?: string): Promise<WriterWorktree>;
  list(): Promise<WriterWorktree[]>;
  /** The owned writers, and directories in the writers' folder that no longer qualify, each with the reason. */
  inspect(): Promise<{ owned: WriterWorktree[]; unavailable: Array<{ directory: string; branch: string | null; reason: string }> }>;
  changes(worktree: WriterWorktree, directory?: PluginVcsDirectory): Promise<Array<{ path: string[]; target: WriterFileTarget }>>;
  /** The worktree a run's frozen place is, read through the platform's `source_run` directory form. */
  ofSource(source: PluginVcsDirectory): Promise<WriterWorktree>;
  /** Exact Git status shown at removal preparation; ignored files count as uncommitted data too. */
  removalStatus(worktree: WriterWorktree): Promise<string>;
  /** Only after review approval; force is permitted only for the dirty state the review named. Branch and origin stay. */
  remove(writer: PluginVcsWriteClient, worktree: WriterWorktree, force?: boolean): Promise<void>;
}

/** Fails when a repository file relies on a content filter: a worktree would check out raw filter pointers as working source files. */
async function noFilters(vcs: PluginVcsClient, directory: PluginVcsDirectory) {
  const keys = await optionalGit(vcs, directory, ["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|smudge|process)$"], 1) ?? "";
  if (!keys.trim()) return;
  const drivers = new Set(keys.split("\0").map(key => /^filter\.(.+)\.(?:clean|smudge|process)$/i.exec(key)?.[1]).filter(Boolean));
  const files = (await gitNoHooks(vcs, directory, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean);
  for (const source of [[], ["--cached"]]) for (const batch of inBatches(files)) {
    const attrs = (await gitNoHooks(vcs, directory, ["check-attr", ...source, "-z", "filter", "--", ...batch])).split("\0");
    if (attrs.some((value, index) => index % 3 === 2 && drivers.has(value))) throw gitWorktreeErrors.failed("Worktree requires a Git content filter", { key: "git.error.worktree-filtered" });
  }
}

/** Git owns the worktree registry; branch metadata holds only immutable creation provenance. The output folder is named by its id. */
export function createGitWorktreePort(vcs: PluginVcsClient, workspaceId: string): GitWorktreePort {
  const output = folder(workspaceId);
  async function context(client: PluginVcsClient = vcs) {
    const root = (await gitNoHooks(client, output, ["rev-parse", "--show-toplevel"])).trimEnd();
    const head = (await gitNoHooks(client, output, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"])).trim();
    return { root, head };
  }
  const metadataKey = (branch: string) => `branch.${branch}.molisWorkOrigin`;

  async function preview(slotId: string, client: PluginVcsClient = vcs) {
    if (!SAFE_NAME.test(slotId)) throw gitWorktreeErrors.failed("Invalid writer slot ID", { key: "common.error.invalid" });
    const ctx = await context(client);
    await noFilters(client, output);
    if (await gitNoHooks(client, output, ["status", "--ignore-submodules=dirty", "--porcelain=v1", "-z", "--untracked-files=all"])) {
      throw gitWorktreeErrors.dirty("Main worktree has uncommitted changes", { key: "git.error.worktree-main-dirty" });
    }
    return { worktree_id: slotId, branch: BRANCH_PREFIX + slotId, base_commit: ctx.head };
  }

  /** A registered worktree of the output is a writer when its branch, its recorded origin and this installation's derived directory agree. */
  async function readOwned(ctx: Awaited<ReturnType<typeof context>>, row: RegisteredWorktree): Promise<WriterWorktree> {
    const id = row.branch?.slice(BRANCH_PREFIX.length) ?? "";
    if (!row.branch?.startsWith(BRANCH_PREFIX) || !SAFE_NAME.test(id)) throw gitWorktreeErrors.not_owned("Worktree branch does not identify a writer", { key: "git.error.worktree-branch-mismatch" });
    let origin: { version: number; owner: string; base: string };
    try { origin = JSON.parse(await gitNoHooks(vcs, output, ["config", "--get", metadataKey(row.branch)])); }
    catch { throw gitWorktreeErrors.not_owned("Worktree origin is missing or unreadable", { key: "git.error.worktree-origin-missing" }); }
    if (origin?.version !== 1 || origin.owner !== ctx.root || !/^[0-9a-f]{40,64}$/u.test(origin.base)) {
      throw gitWorktreeErrors.not_owned("Invalid worktree origin for this repository", { key: "git.error.worktree-origin-mismatch" });
    }
    let top: string;
    try { top = await repoTopLevel(vcs, derived(workspaceId, id), { presets: ["no-hooks"] }); }
    catch { throw gitWorktreeErrors.not_owned("Derived worktree directory is unavailable", { key: "git.error.worktree-gone" }); }
    if (top !== row.directory) throw gitWorktreeErrors.not_owned("Worktree root differs from its registered directory", { key: "git.error.worktree-moved" });
    await gitNoHooks(vcs, derived(workspaceId, id), ["cat-file", "-e", "--end-of-options", `${origin.base}^{commit}`]);
    return { worktree_id: id, branch: row.branch, base_commit: origin.base, directory: row.directory };
  }

  async function owned(worktree: WriterWorktree): Promise<WriterWorktree> {
    if (!SAFE_NAME.test(worktree.worktree_id)) throw gitWorktreeErrors.not_owned("Invalid worktree ID for this writer", { key: "common.error.invalid" });
    const ctx = await context();
    const row = registeredWorktrees(await gitNoHooks(vcs, output, ["worktree", "list", "--porcelain", "-z"])).find(entry => entry.branch === BRANCH_PREFIX + worktree.worktree_id);
    if (!row) throw gitWorktreeErrors.not_owned("Worktree is no longer registered", { key: "git.error.worktree-gone" });
    const actual = await readOwned(ctx, row);
    if (actual.branch !== worktree.branch || actual.base_commit !== worktree.base_commit || actual.directory !== worktree.directory) {
      throw gitWorktreeErrors.not_owned("Requested worktree differs from its registered branch, base or directory", { key: "git.error.worktree-changed" });
    }
    return actual;
  }

  async function inspect() {
    const ctx = await context();
    const rows = registeredWorktrees(await gitNoHooks(vcs, output, ["worktree", "list", "--porcelain", "-z"]));
    const owned: WriterWorktree[] = [], unavailable: Array<{ directory: string; branch: string | null; reason: string }> = [];
    for (const row of rows) {
      if (!row.directory.includes(WRITERS_FOLDER)) continue;
      try { owned.push(await readOwned(ctx, row)); }
      catch (error) {
        if ((error as { code?: unknown }).code !== "git.worktree.not_owned") throw error;
        const text = gitFailureText(error, "git.error.worktree-gone");
        unavailable.push({ directory: row.directory, branch: row.branch ?? null, reason: gitSays(text.text_key, text.text_args) });
      }
    }
    return { owned, unavailable };
  }

  return {
    preview: slotId => preview(slotId),
    async supported() {
      try { return await vcs.available("git") && Boolean(await context()); } catch { return false; }
    },
    async create(writer, slotId, expectedBase) {
      const proposed = await preview(slotId, writer);
      if (expectedBase && expectedBase !== proposed.base_commit) throw gitWorktreeErrors.failed("Worktree base changed after review", { key: "git.error.worktree-changed" });
      const ctx = await context(writer), branch = BRANCH_PREFIX + slotId;
      if (ctx.head !== proposed.base_commit) throw gitWorktreeErrors.failed("Worktree base changed during preparation", { key: "git.error.worktree-changed" });
      const place = await writer.allocate({ workspace_id: workspaceId, name: slotId });
      await orUncertain(gitNoHooks(writer, output, ["worktree", "add", "-b", branch, slotId, ctx.head]), "Worktree creation outcome is unknown", { key: "git.error.uncertain-worktree-add", args: { branch } });
      let directory = slotId;
      try {
        directory = (await gitNoHooks(writer, place, ["rev-parse", "--show-toplevel"])).trimEnd();
        await gitNoHooks(writer, output, ["config", "--local", metadataKey(branch), JSON.stringify({ version: 1, owner: ctx.root, base: ctx.head })]);
      } catch (error) {
        throw uncertainGitResult(`Worktree ${slotId} created on ${branch} but origin was not recorded`,
          { key: "git.error.uncertain-worktree", args: { directory, branch } }, error);
      }
      return { worktree_id: slotId, branch, base_commit: ctx.head, directory };
    },
    async list() { return (await inspect()).owned; },
    inspect,
    async changes(worktree, place) {
      const directory = place ?? derived(workspaceId, (await owned(worktree)).worktree_id);
      await noFilters(vcs, directory);
      const fields = (await gitNoHooks(vcs, directory, ["diff", "--ignore-submodules=dirty", "--name-status", "-z", "--no-renames", "--end-of-options", worktree.base_commit, "--"])).split("\0");
      const changes = new Map<string, WriterFileTarget>();
      for (let i = 0; i + 1 < fields.length; i += 2) {
        const status = fields[i]!, file = fields[i + 1]!;
        if (!status || !file) continue;
        changes.set(file, status.startsWith("A") ? "added" : status.startsWith("D") ? "deleted" : "modified");
      }
      for (const file of (await gitNoHooks(vcs, directory, ["ls-files", "--others", "--exclude-standard", "-z"])).split("\0")) {
        if (file) changes.set(file, "added");
      }
      return [...changes].sort(([left], [right]) => compareCodeUnits(left, right)).map(([file, target]) => ({ path: file.split("/"), target }));
    },
    async ofSource(source) {
      const top = (await gitNoHooks(vcs, source, ["rev-parse", "--show-toplevel"])).trimEnd();
      const ctx = await context();
      const head = (await optionalGit(vcs, source, ["symbolic-ref", "-q", "HEAD"], 1))?.trim() ?? "";
      const row = registeredWorktrees(await gitNoHooks(vcs, output, ["worktree", "list", "--porcelain", "-z"])).find(entry => entry.directory === top);
      if (!row || `refs/heads/${row.branch ?? ""}` !== head) throw gitWorktreeErrors.not_owned("Source directory is no longer the registered worktree", { key: "git.error.writer.worktree-unavailable" });
      return readOwned(ctx, row);
    },
    async removalStatus(worktree) {
      const tree = await owned(worktree), directory = derived(workspaceId, tree.worktree_id);
      await noFilters(vcs, directory);
      return gitNoHooks(vcs, directory, ["status", "--ignore-submodules=dirty", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"]);
    },
    async remove(writer, worktree, force = false) {
      const tree = await owned(worktree), place = derived(workspaceId, tree.worktree_id);
      await noFilters(writer, place);
      if (!force && await gitNoHooks(writer, place, ["status", "--ignore-submodules=dirty", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"])) {
        throw gitWorktreeErrors.dirty("Cannot remove a dirty worktree", { key: "git.error.worktree-dirty" });
      }
      await orUncertain(gitNoHooks(writer, output, ["worktree", "remove", ...force ? ["--force"] : [], "--", tree.worktree_id]), "Worktree removal outcome is unknown", { key: "git.error.uncertain-worktree-remove", args: { branch: tree.branch } });
    },
  };
}

// --- Writer result integration ---

interface Side { text: string | null; mode: GitFileMode | null; fingerprint?: string | null }
export interface WriterIntegrationSelection { workspace_id: string; source_run: PluginVcsSourceRun }
const same = (a: Side, b: Side) => a.text === b.text && a.mode === b.mode;

async function rawTextAllowed(vcs: PluginVcsClient, directory: PluginVcsDirectory, name: string): Promise<void> {
  // A raw write must neither run filters nor silently change reviewed bytes. Paths go after `--`.
  for (const source of [[], ["--cached"]]) {
    const fields = (await runGit(vcs, directory, ["check-attr", ...source, "-z", "filter", "text", "eol", "working-tree-encoding", "--", name])).split("\0");
    for (let i = 2; i < fields.length; i += 3) if (!["unspecified", "unset"].includes(fields[i]!)) throw gitRefusal("Git attributes may transform integrated content", { key: "git.error.integration-filtered" });
  }
  if (!["false", ""].includes(await coreAutocrlf(vcs, directory))) throw gitRefusal("Line ending conversion prevents raw integration", { key: "git.error.integration-eol" });
}
async function treeSide(vcs: PluginVcsClient, directory: PluginVcsDirectory, base: string, name: string, scratch: PluginVcsScratch, blob: string): Promise<Side> {
  const records = (await runGit(vcs, directory, ["ls-tree", "-z", "--end-of-options", base, "--", name])).split("\0").filter(Boolean);
  if (!records.length) return { text: null, mode: null };
  const match = /^(100644|100755) blob ([a-f0-9]+)\t/.exec(records[0]!);
  if (records.length !== 1 || !match) throw gitRefusal("Integration base is not a regular file", { key: "git.error.integration-base-not-file" });
  await runGit(vcs, directory, ["cat-file", "blob", "--end-of-options", match[2]!], { stdout_to: { scratch_id: scratch.scratch_id, name: blob } });
  const text = await scratch.read(blob);
  if (text.includes("\0")) throw gitRefusal("Integration base contains binary data", { key: "git.error.integration-binary" });
  return { text, mode: match[1] as GitFileMode };
}
async function outputSide(context: GitReadContext, workspaceId: string, segments: string[]): Promise<Side> {
  const file = await context.files({ workspace_id: workspaceId, path: segments, kind: "text" });
  if (file.outcome === "missing") return { text: null, mode: null, fingerprint: null };
  if (file.outcome === "too-large") throw gitRefusal("Integration file exceeds the text read limit", { key: "git.error.integration-too-large", args: { limit: file.limit } });
  if (file.outcome !== "text" || !file.mode) throw gitRefusal("Integration target cannot be read as text", { key: file.outcome === "binary" ? "git.error.integration-binary" : "git.error.integration-unreadable" });
  return { text: file.text, mode: file.mode, fingerprint: file.fingerprint };
}
async function sourceSide(vcs: PluginVcsClient, source: PluginVcsDirectory, segments: string[], deleted: boolean): Promise<Side> {
  if (deleted) return { text: null, mode: null };
  // L5-11 (CODE-QUALITY-AND-ANTICORRUPTION.md): full-file 3-way conflict merges request up to one V8 string's UTF-8 capacity.
  const file = await vcs.readFile({ directory: source, path: segments.join("/"), max_bytes: bufferLimits.MAX_STRING_LENGTH * 3 });
  return { text: file.text, mode: file.mode };
}

/** Three-way merge of plain text using diff3 style in scratch space; conflicts come back marked for a person to resolve. */
async function mergeThreeWay(vcs: PluginVcsClient, workspaceId: string, current: string, base: string, other: string,
  scratch: PluginVcsScratch, output: string): Promise<{ text: string; clean: boolean; conflicts: number }> {
  await Promise.all([scratch.write("current", current), scratch.write("base", base), scratch.write("other", other)]);
  const result = await vcs.run({
    program: "git", directory: folder(workspaceId),
    args: ["merge-file", "-p", "--diff3", "-L", "workspace", "-L", "base", "-L", "subtask",
      scratchArgument(scratch, "current"), scratchArgument(scratch, "base"), scratchArgument(scratch, "other")],
    stdout_to: { scratch_id: scratch.scratch_id, name: output },
  });
  if (result.exit_code < 0 || result.exit_code >= 128) throw gitRunFailed(result);
  const text = await scratch.read(output);
  if (!text && result.exit_code !== 0) throw gitRunFailed(result);
  return { text, clean: result.exit_code === 0, conflicts: result.exit_code };
}

/** A live read, not a historical child-run artifact. No write occurs here. */
export async function readWriterIntegration(context: GitReadContext, selection: WriterIntegrationSelection): Promise<WriterIntegrationView> {
  return (await inspectIntegration(context, selection)).view;
}

async function inspectIntegration(context: GitReadContext, selection: WriterIntegrationSelection) {
  const { vcs } = context, parentId = selection.workspace_id, parent = folder(parentId), source: PluginVcsDirectory = { source_run: selection.source_run };
  const port = createGitWorktreePort(vcs, parentId);
  const tree = await port.ofSource(source);
  const targetPath = await repoTopLevel(vcs, parent);
  const head = (await runGit(vcs, parent, ["rev-parse", "--verify", "--end-of-options", "HEAD"])).trim(), parentBranch = await currentBranch(vcs, parentId);
  const changes = await port.changes(tree, source);
  const files: WriterIntegrationFile[] = [];
  const reasons = new Map<WriterIntegrationFile, ActionErrorText>();
  let scratch: PluginVcsScratch | undefined;
  for (const change of changes) {
    const file: WriterIntegrationFile = { path: change.path, target: change.target, selectable: false };
    try {
      const segments = parseFilePath(change.path), name = segments.join("/");
      if (segments.some(s => s.toLowerCase() === ".git")) throw gitRefusal("Cannot integrate repository metadata", { key: "git.error.integration-git-metadata" });
      if (await vcs.isCredentialFile({ directory: parent, path: name })) throw gitRefusal("Credential file cannot be integrated", { key: "common.error.forbidden" });
      await rawTextAllowed(vcs, parent, name);
      await rawTextAllowed(vcs, source, name);
      const area = scratch ??= await vcs.scratch();
      const base = await treeSide(vcs, source, tree.base_commit, name, area, `blob-${files.length}`);
      const before = await outputSide(context, parentId, segments), after = await sourceSide(vcs, source, segments, change.target === "deleted");
      file.before_text = before.text; file.after_text = after.text; file.before_mode = before.mode; file.after_mode = after.mode;
      file.before_fingerprint = before.fingerprint ?? null;
      const index = await runGit(vcs, parent, ["ls-files", "--stage", "-z", "--", name]);
      const baseEntry = (await runGit(vcs, parent, ["ls-tree", "-z", "--end-of-options", tree.base_commit, "--", name])).replace(/ blob ([a-f0-9]+)\t/, " $1 0\t");
      if (same(before, after)) throw gitRefusal("Workspace already matches the proposed file", { key: "git.error.integration-same" });
      if (index !== baseEntry) throw gitRefusal("Staged entry differs from the integration base", { key: "git.error.integration-staged-conflict" });
      if (!same(before, base)) {
        if (before.text !== null && after.text !== null && before.mode === after.mode) {
          const merged = await mergeThreeWay(vcs, parentId, before.text, base.text ?? "", after.text, area, `merge-${files.length}`);
          file.conflict = { base_text: base.text, merged_text: merged.text, clean: merged.clean, markers: merged.conflicts };
          file.revision = proposalFingerprint([tree, head, parentBranch, targetPath, segments, base, before, after, index, "three-way"]);
          throw merged.clean ? gitRefusal("Three-way merge needs confirmation", { key: "git.error.integration-merge-clean" }) : gitRefusal("Three-way merge has unresolved conflicts", { key: "git.error.integration-merge-conflicts", args: { count: merged.conflicts } });
        }
        throw gitRefusal("Workspace and source cannot be merged as text", { key: "git.error.integration-diverged" });
      }
      file.revision = proposalFingerprint([tree, head, parentBranch, targetPath, segments, base, before, after, index]);
      file.selectable = true;
    } catch (error) {
      const text = gitFailureText(error, "git.error.integration-unavailable");
      reasons.set(file, { key: text.text_key, args: text.text_args });
      file.reason = gitSays(text.text_key, text.text_args);
    }
    files.push(file);
  }
  if (head !== (await runGit(vcs, parent, ["rev-parse", "--verify", "--end-of-options", "HEAD"])).trim() || parentBranch !== await currentBranch(vcs, parentId)) {
    throw gitChanged("Workspace HEAD changed during integration preview", { key: "git.error.integration-head-moved" });
  }
  return { reasons, view: { workspace_id: parentId, worktree_id: tree.worktree_id, source_path: tree.directory, target_path: targetPath, branch: tree.branch, base_commit: tree.base_commit, files } };
}

function integrationDocument(view: WriterIntegrationView, files: readonly WriterIntegrationFile[]): PluginFileChangesReviewDocument {
  return {
    shape: "file-changes", action_text: gitText("git.review.integrate.action"), boundary_text: gitText("git.review.integrate-boundary"),
    before_label_text: gitText("git.review.workspace-before"), after_label_text: gitText("git.review.integrated-content"),
    fields: [{ label_text: gitText("git.review.source-directory"), value: view.source_path }, { label_text: gitText("git.review.destination-directory"), value: view.target_path },
      { label_text: gitText("git.review.source-base"), value: `${view.branch} · ${view.base_commit}` }],
    files: files.map(file => ({ path: file.path.join("/"), before_text: file.before_text ?? null, after_text: file.after_text ?? null, before_mode: file.before_mode ?? null, after_mode: file.after_mode ?? null })),
  };
}

/**
 * Only the original reviewed execution may run this prepared operation: the reviewed files are written through the platform
 * (`writeReviewedFiles`, every path on the card, every before-fingerprint checked first), then read back.
 */
export async function prepareWriterIntegration(context: GitReadContext, selection: WriterIntegrationSelection & Pick<IntegrationPrepareInput, "files">) {
  selection = structuredClone(selection);
  if (!selection.files.length) throw gitRefusal("No files selected for integration", { key: "git.error.integration-select" });
  const names = selection.files.map(f => parseFilePath(f.path).join("/"));
  if (new Set(names).size !== names.length) throw gitRefusal("Duplicate integration path", { key: "git.error.integration-duplicate" });
  const read = async (client: PluginVcsClient = context.vcs) => {
    const { view, reasons } = await inspectIntegration({ ...context, vcs: client }, selection);
    const files = selection.files.map((selected, i) => {
      const file = view.files.find(f => f.path.join("/") === names[i]);
      if (selected.resolution !== undefined) {
        if (!file?.conflict || file.revision !== selected.revision) throw gitChanged("Merge inputs changed after preview", { key: "git.error.integration-merge-stale" });
        if (hasConflictBlock(selected.resolution)) throw gitRefusal("Merged text still contains conflict markers", { key: "git.error.integration-merge-markers" });
        if (selected.resolution === file.before_text) throw gitRefusal("Merged text matches the current file", { key: "git.error.integration-merge-same" });
        return { ...file, after_text: selected.resolution, after_mode: file.before_mode ?? file.after_mode };
      }
      if (!file?.selectable || file.revision !== selected.revision) throw gitErrors.changed("Integration selection is unavailable or stale",
        (file && reasons.get(file)) ?? { key: "git.error.integration-changed" });
      return file;
    });
    return { view, files };
  };
  const prepared = await read();
  const check = async (client?: PluginVcsClient) => { await read(client); };
  return {
    view: prepared.view, files: prepared.files, document: integrationDocument(prepared.view, prepared.files), check,
    async execute(writer: PluginVcsWriteClient) {
      await check(writer);
      const unconfirmed = (error: unknown) => uncertainGitResult("Integration outcome is unknown", { key: "git.error.uncertain-integration" }, error);
      try {
        await writer.writeReviewedFiles({
          directory: folder(selection.workspace_id),
          files: prepared.files.map(file => ({
            path: file.path.join("/"), before_fingerprint: file.before_fingerprint ?? null,
            after_text: file.after_text ?? null, after_mode: file.after_text === null ? null : file.after_mode ?? null,
          })),
        });
      } catch (error) {
        if (wasNotDispatched(error)) throw error;
        throw unconfirmed(error);
      }
      try {
        for (const file of prepared.files) {
          const actual = await outputSide({ ...context, vcs: writer }, selection.workspace_id, [...file.path]);
          if (!same(actual, { text: file.after_text ?? null, mode: file.after_text === null ? null : file.after_mode ?? null })) {
            throw gitRefusal("Written file differs from the reviewed integration", { key: "git.error.integration-after-mismatch" });
          }
        }
      } catch (error) { throw unconfirmed(error); }
    },
  };
}

// --- Plugin-only writer actions ---

async function outputFolder(platform: GitPlatform) {
  const chosen = (await platform.directories()).directories.find(item => item.default);
  if (!chosen) throw gitRefusal("Project has no default folder", { key: "git.error.no-default-folder" }, gitWriterErrors.workspace_unavailable);
  return chosen;
}

const sourceRun = (source: WriterIntegrationSource): PluginVcsSourceRun => ({
  session_id: source.session_id, run_id: source.run_id, ...(source.subagent_id === undefined ? {} : { subagent_id: source.subagent_id }),
});

async function fromSource<T>(source: WriterIntegrationSource, step: () => Promise<T>): Promise<T> {
  try { return await step(); } catch (error) { throw writerSourceRefusal(error, source); }
}

export async function listWriters(platform: GitPlatform, workspaceId: string): Promise<PreparedWriterDirectory[]> {
  const row = await platform.folderOf(workspaceId);
  if (!row) throw gitRefusal("Writer output folder is no longer authorized", { key: "git.error.writer.output-revoked" }, gitWriterErrors.workspace_unavailable);
  const vcs = platform.vcs();
  if (row.state !== "ok" || !vcs || !await vcs.available("git")) return [];
  const port = createGitWorktreePort(vcs, workspaceId);
  if (!await port.supported()) return [];
  const { owned, unavailable } = await port.inspect();
  return [...owned.map(tree => ({ worktree_id: tree.worktree_id, branch: tree.branch, base_commit: tree.base_commit, canonical_path: tree.directory })),
    ...unavailable.map(entry => ({ worktree_id: entry.directory.split("/").filter(Boolean).at(-1) ?? entry.directory, branch: entry.branch ?? "", base_commit: "", canonical_path: entry.directory, problem: entry.reason }))];
}

export async function prepareWriter(platform: GitPlatform, input: WriterPrepareInput, beforeWrite: () => Promise<void>) {
  const { row, client } = await platform.writableFolder(input.workspace_id);
  const port = createGitWorktreePort(client, input.workspace_id), id = writerId(input.operation_id);
  const preview = await port.preview(id);
  const check = async (given?: PluginVcsClient) => {
    const current = await platform.writableFolder(input.workspace_id, given);
    if (JSON.stringify(await createGitWorktreePort(current.client, input.workspace_id).preview(id)) !== JSON.stringify(preview)) throw gitRefusal("Worktree preview changed after review", { key: "git.error.worktree-changed" }, gitWriterErrors.changed);
  };
  await beforeWrite();
  const ticket = await platform.reviews().prepare({
    kind: "git-worktree", operation_id: input.operation_id, workspace_id: input.workspace_id,
    proposal_fingerprint: proposalFingerprint([input, preview]),
    document: {
      shape: "operation", action_text: gitText("git.review.worktree.action"), boundary_text: gitText("git.review.worktree-boundary"),
      fields: [{ label_text: gitText("git.review.field.output"), value: row.display_name }, { label_text: gitText("git.review.field.new-branch"), value: preview.branch },
        { label_text: gitText("git.review.field.base-commit"), value: preview.base_commit }],
    },
  }, {
    check: ({ vcs }) => check(vcs),
    async execute({ vcs }) {
      if (!vcs) throw vcsUnavailable();
      await check(vcs);
      await createGitWorktreePort(vcs, input.workspace_id).create(vcs, id, preview.base_commit);
    },
  });
  return { review_id: ticket.review_id, directory: preview };
}

export async function prepareWriterRemoval(platform: GitPlatform, input: WriterRemoveInput, beforeWrite: () => Promise<void>, caller: ActionExecutionContext) {
  const { client } = await platform.writableFolder(input.workspace_id);
  const port = createGitWorktreePort(client, input.workspace_id);
  const tree = (await port.list()).find(row => row.worktree_id === input.worktree_id);
  if (!tree) throw gitRefusal("No owned worktree matches the removal request", { key: "git.error.worktree-gone" }, gitWriterErrors.workspace_unavailable);
  const status = await port.removalStatus(tree);
  const check = async (given?: PluginVcsClient) => {
    const current = await platform.writableFolder(input.workspace_id, given);
    if (await createGitWorktreePort(current.client, input.workspace_id).removalStatus(tree) !== status) throw gitRefusal("Worktree contents changed after removal review", { key: "git.error.worktree-remove-changed" }, gitWriterErrors.changed);
  };
  await beforeWrite();
  const ticket = await platform.reviews().prepare({
    kind: "git-worktree-remove", operation_id: input.operation_id, workspace_id: input.workspace_id,
    quiet_derived: [tree.worktree_id], remove_derived: { name: tree.worktree_id, discard_changes: Boolean(status) },
    proposal_fingerprint: proposalFingerprint([input, caller.calling_install_id ?? null, tree, status]),
    document: {
      shape: "operation", action_text: gitText("git.review.remove-worktree.action"),
      boundary_text: gitText(status ? "git.review.remove-worktree.dirty" : "git.review.remove-worktree.clean"),
      fields: [{ label_text: gitText("git.review.field.branch"), value: tree.branch },
        ...(status ? [{ label_text: gitText("git.review.field.uncommitted"), value: status.replaceAll("\0", "\n") }] : [])],
    },
  }, {
    check: ({ vcs }) => check(vcs),
    async execute({ vcs }) {
      if (!vcs) throw vcsUnavailable();
      await check(vcs);
      await createGitWorktreePort(vcs, input.workspace_id).remove(vcs, tree, Boolean(status));
    },
  });
  platform.rememberOnce(GIT_OPERATION_META_KEY, operationMetaKey("git-worktree-remove", input.operation_id), {
    tool: "git-worktree-remove", worktree_id: tree.worktree_id,
    ...(caller.calling_install_id ? { caller_install_id: caller.calling_install_id } : {}),
  } satisfies OperationMeta);
  return { review_id: ticket.review_id };
}

export async function readIntegration(platform: GitPlatform, source: WriterIntegrationSource) {
  const output = await outputFolder(platform), vcs = platform.vcs();
  if (!vcs) throw vcsUnavailable();
  return fromSource(source, () => readWriterIntegration(platform.readContext(vcs), { workspace_id: output.workspace_id, source_run: sourceRun(source) }));
}

export async function prepareIntegration(platform: GitPlatform, input: IntegrationPrepareInput, beforeWrite: () => Promise<void>, caller: ActionExecutionContext) {
  const output = await outputFolder(platform);
  const { client } = await platform.writableFolder(output.workspace_id);
  const prepared = await fromSource(input, () => prepareWriterIntegration(platform.readContext(client), { workspace_id: output.workspace_id, source_run: sourceRun(input), files: input.files }));
  await beforeWrite();
  const source = sourceRun(input);
  const ticket = await fromSource(input, () => platform.reviews().prepare({
    kind: "git-integration", operation_id: input.operation_id, workspace_id: output.workspace_id, document: prepared.document,
    proposal_fingerprint: proposalFingerprint([input, caller.calling_install_id ?? null, prepared.view.target_path, prepared.view.source_path, prepared.view.branch, prepared.view.base_commit, prepared.files]),
    source_run: source,
  }, {
    async check({ vcs }) {
      const { client } = await platform.writableFolder(output.workspace_id, vcs);
      await prepared.check(client);
    },
    async execute({ vcs }) {
      if (!vcs) throw vcsUnavailable();
      await platform.writableFolder(output.workspace_id);
      await prepared.execute(vcs);
    },
  }));
  // Write metadata only after `reviews().prepare` accepts the proposal (S-50): a colliding `operation_id` from another plugin cannot hijack ownership.
  platform.rememberOnce(GIT_OPERATION_META_KEY, operationMetaKey("git-integration", input.operation_id), {
    tool: "git-integration", ...(caller.calling_install_id ? { caller_install_id: caller.calling_install_id } : {}), source,
  } satisfies OperationMeta);
  return ticket;
}

export async function readIntegrationResults(platform: GitPlatform, workspaceId: string | undefined, caller: ActionExecutionContext): Promise<WriterIntegrationResult[]> {
  if (!caller.calling_install_id) return [];
  const meta = platform.readJson<OperationMeta>(GIT_OPERATION_META_KEY);
  const records = await platform.reviews().list({ kind: "git-integration", ...(workspaceId ? { workspace_id: workspaceId } : {}) });
  return records.filter(record => meta[operationMetaKey("git-integration", record.operation_id)]?.caller_install_id === caller.calling_install_id).map(record => {
    const detail = meta[operationMetaKey("git-integration", record.operation_id)];
    return {
      operation_id: record.operation_id, review_id: record.review_id, source: detail?.source ?? null, outcome: record.outcome,
      files: record.document.shape === "file-changes" ? record.document.files.map(file => ({ path: file.path, before_text: file.before_text, after_text: file.after_text })) : [],
      ...(record.failure ? { failure: record.failure } : {}), requested_at: record.requested_at, decided_by: record.decided_by, decided_at: record.decided_at,
    };
  });
}

export async function removedWriters(platform: GitPlatform, workspaceId: string, caller: ActionExecutionContext): Promise<string[]> {
  if (!caller.calling_install_id) return [];
  const meta = platform.readJson<OperationMeta>(GIT_OPERATION_META_KEY);
  const records = await platform.reviews().list({ kind: "git-worktree-remove", workspace_id: workspaceId });
  return records.flatMap(record => {
    const detail = meta[operationMetaKey("git-worktree-remove", record.operation_id)];
    return record.outcome === "succeeded" && detail?.caller_install_id === caller.calling_install_id && detail.worktree_id ? [detail.worktree_id] : [];
  });
}
