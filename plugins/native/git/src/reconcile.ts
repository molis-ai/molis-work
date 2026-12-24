import { createHash } from "node:crypto";
import type { PluginReviewField, PluginReviewReconcileAnswer } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { GitOperation } from "./action-definitions.js";
import { gitText } from "./errors.js";
import { type GitStanding, readStanding, textEntry } from "./operations.js";
import type { PushAttempt } from "./push-notices.js";
import { askRemoteBranch, folder, type GitReadContext, optionalGit, reaches, remoteBranch, runGit } from "./vcs.js";

/**
 * What became of an operation whose outcome nobody knows (its kind's `reconcile_action`): how the folder stands now, and where the branch is on
 * the remote it was pushed to, put beside how both stood when the operation began. It reads and never runs anything again. What it finds is for
 * the person to look at, never proof of what happened.
 */

/** Kept when an approved operation begins, until it is known how it ended: a check after a restart still has something to compare with. */
export interface OperationStart {
  readonly head: string | null;
  readonly digest: string;
  readonly target: OperationTarget;
  /** Where it pushes, how many addresses that is, and what this folder knew to be there. */
  readonly push?: { readonly remote: string; readonly branch: string; readonly addresses: number; readonly tip: string | null };
}
/** What of an operation says what the folder should look like after it. */
type OperationTarget =
  | { readonly action: "commit" | "commit-push" | "push" | "merge-abort" }
  | { readonly action: "branch-create" | "branch-switch"; readonly branch: string }
  | { readonly action: "merge" | "pull"; readonly source: string | null }
  | { readonly action: "resolve"; readonly path: string; readonly text: string };

const tipOf = async (context: GitReadContext, workspaceId: string, name: string) =>
  (await optionalGit(context.vcs, folder(workspaceId), ["rev-parse", "-q", "--verify", "--end-of-options", name], 1))?.trim() || null;

async function targetOf(context: GitReadContext, workspaceId: string, now: GitStanding, operation: GitOperation): Promise<OperationTarget> {
  switch (operation.action) {
    case "branch-create": return { action: operation.action, branch: operation.checkout ? `refs/heads/${operation.name.trim()}` : now.branch };
    case "branch-switch": return { action: operation.action, branch: `refs/heads/${operation.name.trim()}` };
    case "merge": return { action: operation.action, source: await tipOf(context, workspaceId, `refs/heads/${operation.branch.trim()}`) };
    // Where the upstream is, is what a pull finds out.
    case "pull": return { action: operation.action, source: null };
    case "resolve": return { action: operation.action, path: operation.path, text: createHash("sha256").update(operation.content).digest("hex") };
    default: return { action: operation.action };
  }
}

/** Read as the approved operation is about to run. */
export async function operationStart(context: GitReadContext, workspaceId: string, operation: GitOperation, push?: Pick<PushAttempt, "remote" | "branch" | "addresses">): Promise<OperationStart> {
  const now = await readStanding(context, workspaceId);
  return {
    head: now.head, digest: now.digest, target: await targetOf(context, workspaceId, now, operation),
    ...(push ? { push: { remote: push.remote, branch: push.branch, addresses: push.addresses, tip: await remoteBranch(context.vcs, workspaceId, push.remote, push.branch) } } : {}),
  };
}

/** The first parent of what HEAD is at: `null` for a first commit. */
const parentOf = async (context: GitReadContext, workspaceId: string, commit: string) =>
  (await runGit(context.vcs, folder(workspaceId), ["log", "-1", "--format=%P", "--end-of-options", commit])).trim().split(" ")[0] || null;

/** Whether the folder looks as the operation would have left it. */
async function asIntended(context: GitReadContext, workspaceId: string, start: OperationStart, now: GitStanding, pushed: boolean): Promise<boolean> {
  const { target } = start, committed = async () => now.head !== null && now.head !== start.head && await parentOf(context, workspaceId, now.head) === start.head;
  switch (target.action) {
    case "commit": return committed();
    case "commit-push": return pushed && await committed();
    case "push": return pushed;
    case "branch-create": case "branch-switch": return now.branch === target.branch && (target.action === "branch-switch" || now.digest !== start.digest);
    case "merge-abort": return !now.merging && now.head === start.head;
    case "merge": return !now.merging && now.head !== null && target.source !== null && await reaches(context.vcs, workspaceId, now.head, target.source);
    case "pull": return !now.merging && now.head !== null && now.head !== start.head;
    case "resolve": {
      if (now.conflicted.includes(target.path)) return false;
      const { text } = await textEntry(context.vcs, workspaceId, target.path, false);
      return text !== null && createHash("sha256").update(text).digest("hex") === target.text;
    }
  }
}

const field = (label: string, value_text: OwnedTextRef): PluginReviewField => ({ label_text: gitText(label), value_text });
const short = (commit: string) => commit.slice(0, 8);

/** How the folder stands, in Git's words. */
export async function standingFields(context: GitReadContext, workspaceId: string, now: GitStanding, locked: boolean, before?: string | null): Promise<PluginReviewField[]> {
  const branch = now.branch === "detached" ? null : now.branch.slice("refs/heads/".length), label_text = gitText("git.review.field.branch");
  return [
    branch === null ? { label_text, value_text: gitText("git.branch.detached", { commit: now.head ? short(now.head) : "" }) } : { label_text, value: branch },
    now.head === null ? field("git.standing.head", gitText("git.review.value.no-commits"))
      : { label_text: gitText("git.standing.head"), value: (await runGit(context.vcs, folder(workspaceId), ["log", "-1", "--format=%h %s"])).trim() },
    ...(before === undefined ? [] : before !== null && before !== now.head ? [{ label_text: gitText("git.standing.before"), value: short(before) }]
      : [field("git.standing.before", gitText(before === now.head ? "git.standing.same" : "git.review.value.no-commits"))]),
    field("git.standing.changes", now.merging ? gitText("git.standing.merging", { count: now.conflicted.length }) : now.staged + now.unstaged ? gitText("git.standing.counts", { staged: now.staged, unstaged: now.unstaged }) : gitText("git.review.value.none")),
    ...(locked ? [field("git.review.field.note", gitText("git.standing.locked"))] : []),
  ];
}

function remoteField({ remote, branch, addresses, tip }: NonNullable<OperationStart["push"]>, there: string | null | undefined, wanted: string | null): PluginReviewField[] {
  const args = { name: remote, branch };
  const value_text = there === undefined ? gitText("git.standing.remote.unread", args) : there === null ? gitText("git.standing.remote.none", args)
    : there === wanted ? gitText("git.standing.remote.landed", { commit: short(there) }) : there === tip ? gitText("git.standing.remote.before", { commit: short(there) }) : gitText("git.standing.remote.other", { commit: short(there) });
  return [{ label_text: gitText("git.standing.remote", args), value_text }, ...(addresses > 1 ? [field("git.review.field.note", gitText("git.standing.remote.several", { name: remote, count: addresses }))] : [])];
}

/** `start` is missing for an operation of another kind (a worktree, an integration), or one that stopped before it was kept: then only how things stand is said. */
export async function inspectOperation(context: GitReadContext, workspaceId: string, start: OperationStart | undefined): Promise<Required<PluginReviewReconcileAnswer>> {
  const [now, { locked }] = await Promise.all([readStanding(context, workspaceId), context.vcs.indexState({ directory: folder(workspaceId) })]);
  const push = start?.push, there = push ? await askRemoteBranch(context.vcs, workspaceId, push.remote, push.branch) : undefined;
  // What was to be pushed: the branch as it was, or the commit made on it for that.
  const wanted = !start ? null : start.target.action === "push" ? start.head : now.head !== start.head ? now.head : null;
  // Of several addresses one is asked, which says nothing sure of the others.
  const pushed = push !== undefined && push.addresses === 1 && wanted !== null && there === wanted;
  const fields = [...await standingFields(context, workspaceId, now, locked, start?.head), ...(push ? remoteField(push, there, wanted) : [])];
  return {
    revision: createHash("sha256").update(JSON.stringify([workspaceId, now.digest, locked, there === undefined ? "unread" : there])).digest("hex"),
    matches_before: start !== undefined && !locked && now.digest === start.digest && (push === undefined || push.addresses === 1 && there === push.tip),
    matches_after: start !== undefined && !locked && await asIntended(context, workspaceId, start, now, pushed),
    fields,
  };
}
