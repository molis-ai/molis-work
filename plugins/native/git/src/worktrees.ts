import { createHash } from "node:crypto";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginVcsClient, PluginVcsDirectory, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { gitFailureText, gitWorktreeErrors } from "./errors.js";
import { gitSays } from "./review-text.js";
import { uncertainGitResult } from "./operations.js";
import type { WriterFileTarget, WriterWorktree } from "./types.js";
import { folder, optionalGit, runFailure, runGit } from "./vcs.js";

const SAFE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const BRANCH_PREFIX = "molis-work/writer/";
/** The folder the platform keeps derived directories under, beside the output (`<output parent>/.molis-work-writers/…`). */
const WRITERS_FOLDER = "/.molis-work-writers/";

/** The id of the worktree a writer's preparation makes: the same operation names the same worktree. */
export function writerId(operationId: string): string {
  return "writer-" + createHash("sha256").update(operationId).digest("hex").slice(0, 24);
}

/** A derived directory of this installation under the output, the form the platform resolves (`allocate`, `{ workspace_id, derived }`). */
export const derived = (workspaceId: string, name: string): PluginVcsDirectory => ({ workspace_id: workspaceId, derived: name });
/**
 * The argument naming an allocated derived directory to `git worktree add` / `remove`: its name. The plugin never knows the real path; the
 * executor puts the directory it allocated in this installation's namespace at that position (`plugin-vcs-arguments.ts`).
 */
export const derivedArgument = (name: string) => name;


/** A run in a worktree context; creating or reading a worktree runs no checkout hook (the executor's `no-hooks`). */
async function git(vcs: PluginVcsClient, directory: PluginVcsDirectory, args: readonly string[]): Promise<string> {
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
    if (field.startsWith("worktree ")) {
      row = { directory: field.slice(9) };
      rows.push(row);
    } else if (field.startsWith("branch refs/heads/") && row) row.branch = field.slice(18);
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
  const files = (await git(vcs, directory, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean);
  // Paths go after `--` in batches; the executor refuses `check-attr --stdin` (S-git-plugin-command-scope 6).
  for (const source of [[], ["--cached"]]) for (let at = 0; at < files.length; at += 200) {
    const attrs = (await git(vcs, directory, ["check-attr", ...source, "-z", "filter", "--", ...files.slice(at, at + 200)])).split("\0");
    if (attrs.some((value, index) => index % 3 === 2 && drivers.has(value))) throw gitWorktreeErrors.failed("Worktree requires a Git content filter", { key: "git.error.worktree-filtered" });
  }
}

/** Git owns the worktree registry; branch metadata holds only immutable creation provenance. The output folder is named by its id. */
export function createGitWorktreePort(vcs: PluginVcsClient, workspaceId: string): GitWorktreePort {
  const output = folder(workspaceId);
  async function context(client: PluginVcsClient = vcs) {
    const root = (await git(client, output, ["rev-parse", "--show-toplevel"])).trimEnd();
    const head = (await git(client, output, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"])).trim();
    return { root, head };
  }
  const metadataKey = (branch: string) => `branch.${branch}.molisWorkOrigin`;

  async function preview(slotId: string, client: PluginVcsClient = vcs) {
    if (!SAFE_NAME.test(slotId)) throw gitWorktreeErrors.failed("Invalid writer slot ID", { key: "common.error.invalid" });
    const ctx = await context(client);
    await noFilters(client, output);
    if (await git(client, output, ["status", "--ignore-submodules=dirty", "--porcelain=v1", "-z", "--untracked-files=all"])) {
      throw gitWorktreeErrors.dirty("Main worktree has uncommitted changes", { key: "git.error.worktree-main-dirty" });
    }
    return { worktree_id: slotId, branch: BRANCH_PREFIX + slotId, base_commit: ctx.head };
  }

  /** A registered worktree of the output is a writer when its branch, its recorded origin and this installation's derived directory agree. */
  async function readOwned(ctx: Awaited<ReturnType<typeof context>>, row: RegisteredWorktree): Promise<WriterWorktree> {
    const id = row.branch?.slice(BRANCH_PREFIX.length) ?? "";
    if (!row.branch?.startsWith(BRANCH_PREFIX) || !SAFE_NAME.test(id)) throw gitWorktreeErrors.not_owned("Worktree branch does not identify a writer", { key: "git.error.worktree-branch-mismatch" });
    let origin: { version: number; owner: string; base: string };
    try { origin = JSON.parse(await git(vcs, output, ["config", "--get", metadataKey(row.branch)])); }
    catch { throw gitWorktreeErrors.not_owned("Worktree origin is missing or unreadable", { key: "git.error.worktree-origin-missing" }); }
    if (origin?.version !== 1 || origin.owner !== ctx.root || !/^[0-9a-f]{40,64}$/u.test(origin.base)) {
      throw gitWorktreeErrors.not_owned("Invalid worktree origin for this repository", { key: "git.error.worktree-origin-mismatch" });
    }
    // The derived directory of this installation must be this very worktree: a directory another installation (or the Host before 109)
    // made is not ours.
    let top: string;
    try { top = (await runGit(vcs, derived(workspaceId, id), ["rev-parse", "--show-toplevel"], { presets: ["no-hooks"] })).trimEnd(); }
    catch { throw gitWorktreeErrors.not_owned("Derived worktree directory is unavailable", { key: "git.error.worktree-gone" }); }
    if (top !== row.directory) throw gitWorktreeErrors.not_owned("Worktree root differs from its registered directory", { key: "git.error.worktree-moved" });
    await git(vcs, derived(workspaceId, id), ["cat-file", "-e", "--end-of-options", `${origin.base}^{commit}`]);
    return { worktree_id: id, branch: row.branch, base_commit: origin.base, directory: row.directory };
  }

  /** The writer a caller names, as Git records it now: the same id, branch, origin and directory, or a refusal saying which differs. */
  async function owned(worktree: WriterWorktree): Promise<WriterWorktree> {
    if (!SAFE_NAME.test(worktree.worktree_id)) throw gitWorktreeErrors.not_owned("Invalid worktree ID for this writer", { key: "common.error.invalid" });
    const ctx = await context();
    const row = registeredWorktrees(await git(vcs, output, ["worktree", "list", "--porcelain", "-z"])).find(entry => entry.branch === BRANCH_PREFIX + worktree.worktree_id);
    if (!row) throw gitWorktreeErrors.not_owned("Worktree is no longer registered", { key: "git.error.worktree-gone" });
    const actual = await readOwned(ctx, row);
    if (actual.branch !== worktree.branch || actual.base_commit !== worktree.base_commit || actual.directory !== worktree.directory) {
      throw gitWorktreeErrors.not_owned("Requested worktree differs from its registered branch, base or directory", { key: "git.error.worktree-changed" });
    }
    return actual;
  }

  async function inspect() {
    const ctx = await context();
    const rows = registeredWorktrees(await git(vcs, output, ["worktree", "list", "--porcelain", "-z"]));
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
      // The question is whether worktrees work here: a context that cannot be read is the answer "no", shown as such.
      try { return await vcs.available("git") && Boolean(await context()); } catch { return false; }
    },
    async create(writer, slotId, expectedBase) {
      const proposed = await preview(slotId, writer);
      if (expectedBase && expectedBase !== proposed.base_commit) throw gitWorktreeErrors.failed("Worktree base changed after review", { key: "git.error.worktree-changed" });
      const ctx = await context(writer), branch = BRANCH_PREFIX + slotId;
      if (ctx.head !== proposed.base_commit) throw gitWorktreeErrors.failed("Worktree base changed during preparation", { key: "git.error.worktree-changed" });
      // The platform makes the directory in this installation's own namespace, with its lstat and real-path checks.
      const place = await writer.allocate({ workspace_id: workspaceId, name: slotId });
      await git(writer, output, ["worktree", "add", "-b", branch, derivedArgument(slotId), ctx.head]);
      // Once Git made the worktree, whatever stops the rest (a failure, or the review's authority ending) leaves it intact for
      // reconciliation, never force-deletes it. Its real path is known only once read, so the record names it by its id until then.
      let directory = slotId;
      try {
        directory = (await git(writer, place, ["rev-parse", "--show-toplevel"])).trimEnd();
        await git(writer, output, ["config", "--local", metadataKey(branch), JSON.stringify({ version: 1, owner: ctx.root, base: ctx.head })]);
      } catch (error) {
        throw uncertainGitResult(`Worktree ${slotId} created on ${branch} but origin was not recorded`,
          { key: "git.error.uncertain-worktree", args: { directory, branch } }, error);
      }
      return { worktree_id: slotId, branch, base_commit: ctx.head, directory };
    },
    async list() { return (await inspect()).owned; },
    // One directory whose branch was switched by hand must not hide every other writer: it is reported, not used.
    inspect,
    async changes(worktree, place) {
      // A run's frozen place (`source_run`) was matched by `ofSource`; a named writer is checked against Git's record first.
      const directory = place ?? derived(workspaceId, (await owned(worktree)).worktree_id);
      await noFilters(vcs, directory);
      const fields = (await git(vcs, directory, ["diff", "--ignore-submodules=dirty", "--name-status", "-z", "--no-renames", "--end-of-options", worktree.base_commit, "--"])).split("\0");
      const changes = new Map<string, WriterFileTarget>();
      for (let i = 0; i + 1 < fields.length; i += 2) {
        const status = fields[i]!, file = fields[i + 1]!;
        if (!status || !file) continue;
        changes.set(file, status.startsWith("A") ? "added" : status.startsWith("D") ? "deleted" : "modified");
      }
      for (const file of (await git(vcs, directory, ["ls-files", "--others", "--exclude-standard", "-z"])).split("\0")) {
        if (file) changes.set(file, "added");
      }
      return [...changes].sort(([left], [right]) => compareCodeUnits(left, right)).map(([file, target]) => ({ path: file.split("/"), target }));
    },
    async ofSource(source) {
      // The run's place first: the platform's `source_run` checks (its session, that it came back to this output) refuse before the output is read.
      const top = (await git(vcs, source, ["rev-parse", "--show-toplevel"])).trimEnd();
      const ctx = await context();
      const head = (await optionalGit(vcs, source, ["symbolic-ref", "-q", "HEAD"], 1))?.trim() ?? "";
      const row = registeredWorktrees(await git(vcs, output, ["worktree", "list", "--porcelain", "-z"])).find(entry => entry.directory === top);
      if (!row || `refs/heads/${row.branch ?? ""}` !== head) throw gitWorktreeErrors.not_owned("Source directory is no longer the registered worktree", { key: "git.error.writer.worktree-unavailable" });
      return readOwned(ctx, row);
    },
    async removalStatus(worktree) {
      const tree = await owned(worktree);
      const directory = derived(workspaceId, tree.worktree_id);
      await noFilters(vcs, directory);
      return git(vcs, directory, ["status", "--ignore-submodules=dirty", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"]);
    },
    async remove(writer, worktree, force = false) {
      const tree = await owned(worktree);
      const place = derived(workspaceId, tree.worktree_id);
      await noFilters(writer, place);
      if (!force && await git(writer, place, ["status", "--ignore-submodules=dirty", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"])) {
        throw gitWorktreeErrors.dirty("Cannot remove a dirty worktree", { key: "git.error.worktree-dirty" });
      }
      await git(writer, output, ["worktree", "remove", ...force ? ["--force"] : [], "--", derivedArgument(tree.worktree_id)]);
      // The branch and its origin stay: clean commits may not have been integrated yet.
    },
  };
}
