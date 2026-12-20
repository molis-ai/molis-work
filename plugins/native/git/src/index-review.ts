import { createHash } from "node:crypto";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import type { PluginVcsClient, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { PluginFileChangesReviewDocument } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { parsePorcelainStatus } from "./porcelain.js";
import { currentBranch, readDiffs, readRepository, type GitDiffRead, type GitReadFailure } from "./repository.js";
import { gitChanged, gitErrors, gitRefusal } from "./errors.js";
import { gitText } from "./review-text.js";
import type { GitIndexInput } from "./action-schema.js";
import type { GitFileMode } from "./types.js";
import { folder, gitRunFailed, optionalGit, runGit, type GitReadContext } from "./vcs.js";

export type GitIndexIntent = Omit<GitIndexInput, "operation_id">;
export interface GitIndexFile {
  path: string;
  before_text: string | null;
  after_text: string | null;
  before_mode: GitFileMode | null;
  after_mode: GitFileMode | null;
}
/** Why a file asked for is not in the review: what a card can say about it, never a guess at what it holds. */
type LeftOutReason = "not-text" | "too-large" | "protected" | "converted" | "name" | "later";
const LEFT_OUT_READ: Readonly<Record<string, LeftOutReason>> = { binary: "not-text", unsupported: "not-text", "too-large": "too-large", denied: "protected" };
const LEFT_OUT_TEXT: Readonly<Record<Exclude<LeftOutReason, "later">, string>> = {
  "not-text": "git.review.value.left-out-not-text", "too-large": "git.review.value.left-out-too-large",
  protected: "git.review.value.left-out-protected", converted: "git.review.value.left-out-converted",
  name: "git.review.value.left-out-name",
};
export interface PreparedGitIndex {
  files: GitIndexFile[];
  /** The changes asked for that are in it: a rename is one, and two of `files` when it is unstaged. */
  paths: string[];
  /** Files asked for that this review does not touch, by reason. */
  left_out: { why: LeftOutReason; paths: string[] }[];
  /** The live index's checksum as reviewed: publication refuses an index that moved since. */
  index: string | null;
  /** Whether the proposal still holds; after the approval with the execution-bound executor (`PluginReviewExecution.vcs`). */
  check(client?: PluginVcsClient): Promise<void>;
  /** No write happens until the approved review's execution hands over its writing executor. */
  execute(vcs: PluginVcsWriteClient): Promise<void>;
}

/** An index entry or HEAD's version of a plain text file, at most 256 KiB; null when there is none. */
async function textEntry(vcs: PluginVcsClient, workspaceId: string, name: string, fromHead: boolean): Promise<{ text: string | null; mode: GitFileMode | null }> {
  const where = folder(workspaceId);
  let raw: string;
  if (fromHead) {
    if (await optionalGit(vcs, where, ["rev-parse", "--verify", "-q", "--end-of-options", "HEAD"], 1) === null) return { text: null, mode: null };
    raw = await runGit(vcs, where, ["ls-tree", "-z", "--end-of-options", "HEAD", "--", name]);
  } else raw = await runGit(vcs, where, ["ls-files", "--stage", "-z", "--", name]);
  if (!raw) return { text: null, mode: null };
  const match = (fromHead ? /^(100644|100755) blob ([a-f0-9]+)\t/ : /^(100644|100755) ([a-f0-9]+) 0\t/).exec(raw);
  if (!match || raw.split("\0").filter(Boolean).length !== 1) throw gitRefusal("Index review requires a single regular file without conflicts", { key: "git.error.index.not-text" });
  const size = Number(await runGit(vcs, where, ["cat-file", "-s", "--end-of-options", match[2]!]));
  if (size > 256 * 1024) throw gitRefusal("Index entry exceeds the review size limit", { key: "git.error.index.too-large" });
  const blob = await vcs.run({ program: "git", directory: where, args: ["cat-file", "blob", "--end-of-options", match[2]!] });
  if (blob.exit_code !== 0) throw gitRunFailed(blob);
  if (blob.stdout_utf8_invalid) throw gitRefusal("Index entry is not valid UTF-8", { key: "git.error.diff.not-utf8" });
  const text = blob.stdout;
  if (text.includes("\0")) throw gitRefusal("Index review cannot display binary content", { key: "git.error.index.binary" });
  return { text, mode: match[1] as GitFileMode };
}

/** Why a file's bytes would not stage as they are: a content filter, or a line-ending conversion between the reviewed text and the index. */
async function convertedStaging(vcs: PluginVcsClient, workspaceId: string, names: readonly string[]): Promise<Map<string, ReturnType<typeof gitRefusal>>> {
  const refused = new Map<string, ReturnType<typeof gitRefusal>>();
  if (!names.length) return refused;
  const where = folder(workspaceId);
  // Read once for every batch (B-07), overlapping with the first attribute check.
  const autocrlfRead = optionalGit(vcs, where, ["config", "--get", "core.autocrlf"], 1);
  autocrlfRead.catch(() => undefined);
  // Paths go after `--`, in batches; the platform refuses `--stdin` (S-git-plugin-command-scope).
  for (let at = 0; at < names.length; at += 200) {
    const attrs = (await runGit(vcs, where, ["check-attr", "-z", "filter", "text", "eol", "working-tree-encoding", "--", ...names.slice(at, at + 200)])).split("\0");
    const converts = !["", "false"].includes((await autocrlfRead)?.trim() ?? "false");
    // Git prints `path, attribute, value` for each of the four, path by path.
    const raw = new Set<string>();
    for (let i = 0; i + 2 < attrs.length; i += 3) {
      const [name, attribute, value] = [attrs[i]!, attrs[i + 1]!, attrs[i + 2]!];
      if (!["unspecified", "unset"].includes(value)) refused.set(name, gitRefusal("Git attributes may transform the staged content", { key: "git.error.index.filtered" }));
      if (attribute === "text" && value === "unset") raw.add(name);
    }
    if (converts) for (const name of names.slice(at, at + 200)) {
      if (!raw.has(name) && !refused.has(name)) refused.set(name, gitRefusal("Git line ending conversion prevents raw staging", { key: "git.error.index.eol" }));
    }
  }
  return refused;
}

/** The file-changes card a staging review shows, in Git's words: the files it changes, then which asked ones it leaves alone and why. */
export function indexDocument(action: "stage" | "unstage", workspaceName: string, prepared: Pick<PreparedGitIndex, "files" | "left_out">): PluginFileChangesReviewDocument {
  return { shape: "file-changes", action_text: gitText(action === "stage" ? "git.review.stage.action" : "git.review.unstage.action"),
    boundary_text: gitText("git.review.index-boundary"), before_label_text: gitText("git.review.index-before"), after_label_text: gitText("git.review.index-after"),
    fields: [{ label_text: gitText("git.review.repository"), value: workspaceName }, ...prepared.left_out.map(({ why, paths }) => ({ label_text: gitText("git.review.field.left-out"),
      value_text: why === "later" ? gitText("git.review.value.left-out-later", { count: paths.length })
        : gitText(LEFT_OUT_TEXT[why], { count: paths.length, files: listArg(paths.slice(0, NAMED_FILES)) }) }))],
    files: prepared.files.map(file => ({ ...file })) };
}

/**
 * Current index contents are evidence to inspect, never proof of who wrote them: what the uncertain outcome of a staging review is now
 * (the kind's `reconcile_action`).
 */
export async function inspectGitIndex(context: GitReadContext, workspaceId: string, document: { files: readonly GitIndexFile[] }) {
  const { vcs } = context;
  const state = await readRepository(context, { kind: "status", workspace_id: workspaceId });
  if (state.outcome !== "status") throw "text_key" in state
    ? gitErrors.read_failed("Cannot read status for index reconciliation", { key: state.text_key, args: state.text_args }, { outcome: state.outcome })
    : gitRefusal("Expected repository status for index reconciliation", { key: "git.error.status-unreadable" }, gitErrors.read_failed);
  // An index another Git writer is writing is no evidence of what it holds: the person waits and checks again.
  const index = async () => {
    const live = await vcs.indexState({ directory: folder(workspaceId) });
    if (live.locked) throw gitChanged("Index is locked during reconciliation", { key: "git.error.index.locked" });
    return live.checksum;
  };
  const original = await index(), originalBranch = await currentBranch(vcs, workspaceId);
  const files: Array<{ path: string; text: string | null; mode: GitFileMode | null }> = [];
  for (const file of document.files) {
    const name = parseFilePath(file.path.split("/")).join("/");
    if (isCredentialPath(name)) throw gitRefusal("Credential file cannot be read", { key: "common.error.forbidden" });
    files.push({ path: name, ...await textEntry(vcs, workspaceId, name, false) });
  }
  const after = await readRepository(context, { kind: "status", workspace_id: workspaceId });
  if (after.outcome !== "status" || after.head_commit !== state.head_commit || await currentBranch(vcs, workspaceId) !== originalBranch
    || await index() !== original) throw gitChanged("Repository changed during index reconciliation", { key: "git.error.index.reconcile-changed" });
  const matches = (side: "before" | "after") => files.every((file, i) => file.text === document.files[i]![`${side}_text`] && file.mode === document.files[i]![`${side}_mode`]);
  return { revision: createHash("sha256").update(JSON.stringify([workspaceId, original, originalBranch, state.head_commit, files])).digest("hex"),
    observed_at: new Date().toISOString(), files, matches_before: matches("before"), matches_after: matches("after") };
}

/** What one card can hold: more files than a person reads in one sitting, and text a page can still draw. The rest waits for the next review. */
const REVIEW_FILES = 200, REVIEW_TEXT = 4 * 1024 * 1024;
/** How many left-out files a card names; the sentence says how many there are. */
const NAMED_FILES = 8;

/** Every change on one side of a folder, as its status lists them. */
async function changedPaths(context: GitReadContext, workspaceId: string, side: "index" | "worktree"): Promise<(readonly string[])[]> {
  const state = await readRepository(context, { kind: "status", workspace_id: workspaceId });
  if (state.outcome !== "status") throw readRefusal(state);
  const status = parsePorcelainStatus({ stdout: state.porcelain });
  return (side === "index" ? status.staged : [...status.unstaged, ...status.untracked]).map(change => change.path);
}
const readRefusal = (read: GitReadFailure | { outcome: string }) => "text_key" in read
  ? gitErrors.read_failed("Cannot read diff for index review", { key: read.text_key, args: read.text_args }, { outcome: read.outcome })
  : gitRefusal("Expected a diff for index review", { key: "git.error.index.diff-unreadable" }, gitErrors.read_failed);

/**
 * Frozen bytes go into a scratch index, then replace the live index through the platform's `publishIndex`.
 *
 * A file the person opened comes with the revision they saw and is refused once it moved. The others are reviewed as they are read here,
 * and the card shows all of them. One that cannot be reviewed as text (or would not stage as its own bytes) is left out and named on the
 * card, so one picture does not stop the rest; asked for alone, it is refused with its own reason.
 */
export async function prepareGitIndex(context: GitReadContext, intent: GitIndexIntent): Promise<PreparedGitIndex> {
  intent = structuredClone(intent);
  const { vcs } = context, where = folder(intent.workspace_id), staging = intent.action === "stage";
  const [{ checksum: original }, originalBranch] = await Promise.all([
    vcs.indexState({ directory: where }),
    currentBranch(vcs, intent.workspace_id),
  ]);
  const side = staging ? "worktree" : "index";
  const leftOut = new Map<LeftOutReason, string[]>();
  let firstRefusal: unknown;
  const leave = (name: string, why: LeftOutReason, refusal?: unknown) => { leftOut.set(why, [...leftOut.get(why) ?? [], name]); firstRefusal ??= refusal; };
  const asked = new Map<string, { path: readonly string[]; revision?: string }>();
  for (const item of intent.files ?? (await changedPaths(context, intent.workspace_id, side)).map(path => ({ path }))) {
    const name = item.path.join("/");
    try {
      const path = parseFilePath([...item.path]);
      // The platform takes no path that reads as an option or a drive: one such name would refuse the run the others share.
      if (/^(?:-|[A-Za-z]:)/u.test(name)) throw gitRefusal("File name cannot be passed to Git", { key: "git.error.index.name" });
      // Named twice, the revision the caller saw still holds it.
      const seen = asked.get(name)?.revision, revision = "revision" in item ? item.revision : undefined;
      if (seen !== undefined && revision !== undefined && seen !== revision) throw gitChanged("Diff revision changed after preview", { key: "git.error.index.revision-changed" });
      asked.set(name, { path, ...(revision ?? seen) !== undefined ? { revision: revision ?? seen } : {} });
    } catch (error) {
      if (intent.files) throw error;
      leave(name, "name", error);
    }
  }
  if (!asked.size && !leftOut.size) throw gitRefusal("No changes on this side", { key: staging ? "git.error.index.nothing-to-stage" : "git.error.nothing-staged" });
  const wanted = [...asked].slice(0, REVIEW_FILES);
  for (const [name] of [...asked].slice(REVIEW_FILES)) leave(name, "later");
  const reads = await readDiffs(context, intent.workspace_id, side, wanted.map(([, item]) => item.path));
  if (!Array.isArray(reads)) throw readRefusal(reads);
  const converted = staging ? await convertedStaging(vcs, intent.workspace_id, wanted.map(([name]) => name)) : new Map<string, never>();
  const taken: GitDiffRead[] = [];
  let text = 0;
  for (const [index, [name, item]] of wanted.entries()) {
    const read = reads[index]!;
    if (read.outcome !== "diff") {
      const why = item.revision === undefined ? LEFT_OUT_READ[read.outcome] : undefined;
      if (!why) throw readRefusal(read);
      leave(name, why, readRefusal(read));
      continue;
    }
    if (item.revision !== undefined && read.revision !== item.revision) throw gitChanged("Diff revision changed after preview", { key: "git.error.index.revision-changed" });
    const refusal = converted.get(name);
    if (refusal && item.revision !== undefined) throw refusal;
    if (refusal) { leave(name, "converted", refusal); continue; }
    const size = read.before.length + read.after.length;
    if (taken.length && text + size > REVIEW_TEXT) { leave(name, "later"); continue; }
    text += size;
    taken.push(read);
  }
  if (!taken.length) throw firstRefusal;
  const entries = new Map<string, GitIndexFile>();
  for (const read of taken) {
    const name = read.path.join("/"), before = { text: read.before_exists ? read.before : null, mode: read.before_mode }, after = { text: read.after_exists ? read.after : null, mode: read.after_mode };
    // Staging puts the worktree's file over the index entry; unstaging puts HEAD's back. `readDiffs` already read and checked both.
    const [from, to] = staging || read.previous_path ? [before, after] : [after, before];
    if (!read.previous_path) entries.set(name, { path: name, before_text: from.text, after_text: to.text, before_mode: from.mode, after_mode: to.mode });
    // Unstaging a rename takes the new name out of the index and puts the old one back.
    else for (const file of new Set([name, read.previous_path.join("/")])) {
      const [live, head] = await Promise.all([textEntry(vcs, intent.workspace_id, file, false), textEntry(vcs, intent.workspace_id, file, true)]);
      entries.set(file, { path: file, before_text: live.text, after_text: head.text, before_mode: live.mode, after_mode: head.mode });
    }
  }
  const files = [...entries.values()], names = taken.map(read => read.path.join("/"));
  const held = async (client: PluginVcsClient) => {
    const [liveIndex, liveBranch] = await Promise.all([client.indexState({ directory: where }), currentBranch(client, intent.workspace_id)]);
    if (liveIndex.checksum !== original || liveBranch !== originalBranch) throw gitChanged("Index or branch changed since preview", { key: "git.error.index.index-or-branch-changed" });
  };
  const unchanged = async (client: PluginVcsClient = vcs) => {
    await held(client);
    const next = await readDiffs({ ...context, vcs: client }, intent.workspace_id, side, taken.map(read => read.path));
    if (!Array.isArray(next) || next.some((read, index) => read.outcome !== "diff" || read.revision !== taken[index]!.revision)) {
      throw gitChanged("File or repository changed during index review", { key: "git.error.index.changed-during-review" });
    }
    if (staging) for (const refusal of (await convertedStaging(client, intent.workspace_id, names)).values()) throw refusal;
  };
  // `readDiffs` already compared HEAD, the index entries and the files again; a rename read more of the index after it.
  await (taken.some(read => read.previous_path) ? unchanged() : held(vcs));
  return { files: structuredClone(files), paths: [...names], left_out: [...leftOut].map(([why, paths]) => ({ why, paths })), index: original, check: client => unchanged(client), async execute(writer) {
    await unchanged(writer);
    const scratch = await writer.scratch();
    const index = await scratch.index({ directory: where, from: original === null ? "empty" : "live", name: "index" });
    const oidLength = (await runGit(writer, where, ["rev-parse", "--show-object-format"])).trim() === "sha256" ? 64 : 40;
    let records = "";
    for (const file of files) {
      const oid = file.after_text === null ? "0".repeat(oidLength)
        : (await runGit(writer, where, ["hash-object", "-w", "--stdin"], { stdin: file.after_text, scratch_index: index })).trim();
      records += `${file.after_mode ?? "0"} ${oid}\t${file.path}\0`;
    }
    await runGit(writer, where, ["update-index", "-z", "--index-info"], { stdin: records, scratch_index: index, presets: ["no-hooks", "no-content-filters"] });
    // The platform takes the index lock, compares the live index with the reviewed checksum and the reviewed paths, and records an
    // uncertain outcome itself when the rename happened but its confirmation did not.
    await writer.publishIndex({ directory: where, scratch_index: index, expected: original });
  } };
}
