import { createActionDefinition, defineDirectoryListAction, objectSchema, nullableSchema, type InferActionInput, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { PLUGIN_VCS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { tellsOf, type ActionAudience, type ActionDefinition, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PluginReviewField, PluginReviewOutcome, PluginReviewReconcileAnswer, ReviewNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import type { GitFileMode } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { object, id, text, integer, path, workspace, reference, nullable, boolean, fileMode } from "@molis-ai/molis-work-contracts/modules/workspace-action-schemas";
import type { GitListItem, GitStateView } from "./porcelain.js";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import {
  type KeyKnown, keyKnownInput, keyKnownOutput, notesCheckOutput, notesCloseOutput, notesFindOutput, type NotesFound, notesLookOutput, notesOpenInput, notesOpenOutput, notesOutput, type NotesView,
  type PullCheck, pullCheckInput, type PullDetail, type PullFile, pullFileInput, type PullFix, type PullFixes, pullFixesInput, pullFixesOutput, pullFixInput, pullFixOutput, pullFixStopInput, pullFixStopOutput, pullHandleInput, pullHandleOutput, type PullHere, pullHereOutput, pullInput, pullOutputs, type PullsAnswer, type PullSend, pullsInput, type PullTalk, sendAskInput, sendCheckInput, sendInput, sendOutput, sendsInput, sendsOutput, signingOutput, signingReadInput, signingSetInput, type SigningView, withdrawInput,
} from "./schemas.js";

export type { GitFileMode };

// --- Input schemas (literal definitions so InferActionInput derives exact handler input types) ---

const sId = { type: "string", minLength: 1 } as const;
/** The caller's own name for one reviewed operation, which makes asking twice the same review. */
const sOperationId = { type: "string", pattern: "^[a-zA-Z0-9-]{8,80}$" } as const;
const sPath = { type: "array", minItems: 1, maxItems: 64, items: { type: "string", minLength: 1, maxLength: 255 } } as const;
const sText = { type: "string" } as const, sBool = { type: "boolean" } as const;
const limited = <const N extends number>(max: N) => ({ type: "string", maxLength: max } as const);

const none = objectSchema({});
/** The project folder the page shows (page state); none names the project's output. */
const named = objectSchema({ workspace_id: sId }, []);
const paging = { workspace_id: sId, cursor: nullableSchema(sText), page_size: { type: "integer", minimum: 1 } } as const;
const stateInput = objectSchema(paging, []);
const resultsInput = objectSchema({ ...paging, review_id: sId }, []);
export type GitResultsInput = InferActionInput<typeof resultsInput>;
const operationsInput = objectSchema({ ...paging, operation_id: sId }, []);
export type GitOperationsInput = InferActionInput<typeof operationsInput>;
const selectDiffInput = objectSchema({ workspace_id: sId, path: sPath, side: { enum: ["index", "worktree"] } });
/**
 * Files to stage or unstage under one review, or every change on that side when none is named. A file the caller inspected carries that
 * revision and is refused once it moved; the card shows every file either way.
 */
const indexInput = objectSchema({ workspace_id: sId, action: { enum: ["stage", "unstage"] }, operation_id: sId,
  files: { type: "array", minItems: 1, items: objectSchema({ path: sPath, revision: sId }, ["path"]) } }, ["workspace_id", "action", "operation_id"]);
export type GitIndexInput = InferActionInput<typeof indexInput>;
const conflictInput = objectSchema({ path: { ...limited(1000), minLength: 1 }, workspace_id: sId }, ["path"]);
const saveResultInput = objectSchema({ workspace_id: sId, review_id: sId });

/** Local Git operations a person asks for; each stays on this computer and runs after review, or by the person's own press (`LOCAL_PRESS`, `changes.ts`). */
const localOperationSchema = { oneOf: [
  objectSchema({ action: { const: "commit" }, message: sText }),
  // Take back the last commit while it is only on this computer: its changes are staged again, no file is touched.
  objectSchema({ action: { const: "commit-undo" }, commit: sId }),
  objectSchema({ action: { const: "branch-create" }, name: limited(200), checkout: sBool }),
  objectSchema({ action: { const: "branch-switch" }, name: limited(200) }),
  // Merge a local branch into the current one; conflicts stop it for resolving, file by file.
  objectSchema({ action: { const: "merge" }, branch: limited(200) }),
  // Write one conflicted file as resolved (no markers left) and stage it.
  objectSchema({ action: { const: "resolve" }, path: limited(1000), content: sText }),
  objectSchema({ action: { const: "merge-abort" } }),
] } as const;

/** Remote Git operations that talk to a remote over the network; declared `external: true` so offline AI rounds cannot raise reviews for them (`S-agent-network`). */
const remoteOperationSchema = { oneOf: [
  objectSchema({ action: { const: "push" }, remote: limited(200), set_upstream: sBool }),
  // Fetch and merge the current branch's upstream (never rebase); conflicts stop it the same way.
  objectSchema({ action: { const: "pull" } }),
  // Commit these files as they are now, whatever else is staged, and push the branch to `remote`: one review for both.
  objectSchema({ action: { const: "commit-push" }, paths: { type: "array", minItems: 1, maxItems: 200, items: { ...limited(1000), minLength: 1 } }, message: sText, remote: limited(200) }),
] } as const;

export type GitLocalOperation = InferActionInput<typeof localOperationSchema>;
export type GitRemoteOperation = InferActionInput<typeof remoteOperationSchema>;
export type GitOperation = GitLocalOperation | GitRemoteOperation;

const REMOTE_GIT_OPERATION_ACTIONS: ReadonlySet<string> = new Set(["push", "pull", "commit-push"]);
export const isRemoteGitOperationAction = (action: unknown): action is GitRemoteOperation["action"] =>
  typeof action === "string" && REMOTE_GIT_OPERATION_ACTIONS.has(action);

const localOperationInput = objectSchema({ workspace_id: sId, revision: sId, operation_id: sOperationId, operation: localOperationSchema });
const remoteOperationInput = objectSchema({ workspace_id: sId, revision: sId, operation_id: sOperationId, operation: remoteOperationSchema });
export type GitOperationInput = {
  readonly workspace_id: string;
  readonly revision: string;
  readonly operation_id: string;
  readonly operation: GitOperation;
};

const pushesFollowInput = objectSchema({ operation: objectSchema({ kind: sId, operation_id: sId }) }, []);

const sObj = { type: "object" } as const;
/**
 * A repository read, scoped by a folder of the project the call names, never by a path. `summary` is branch, upstream, remotes and what is
 * staged; `conflict` the current text of a file a merge or pull left conflicted, with its markers; `commits` which branch the folder is on, or a
 * local `branch` named, what it is at, or was `as_of` a moment, by when its commits were made, and with `since` what it gained after that commit.
 */
const gitQueryInput = { type: "object", oneOf: [
  { ...sObj, properties: { workspace_id: sId, kind: { enum: ["status", "summary"] } }, required: ["workspace_id", "kind"] },
  { ...sObj, properties: { workspace_id: sId, kind: { const: "diff" }, path: sPath, side: { enum: ["index", "worktree"] } }, required: ["workspace_id", "kind", "path", "side"] },
  { ...sObj, properties: { workspace_id: sId, kind: { const: "conflict" }, path: { type: "string", minLength: 1, maxLength: 1000 } }, required: ["workspace_id", "kind", "path"] },
  { ...sObj, properties: { workspace_id: sId, kind: { const: "commits" }, branch: { type: "string", minLength: 1, maxLength: 1000 }, since: { type: "string", pattern: "^[0-9a-f]{40,64}$" }, as_of: { type: "string", format: "date-time" } }, required: ["workspace_id", "kind"] },
] } as const;
const reconcileInput = { ...sObj, properties: { review_id: sId, operation_id: sId, workspace_id: sId }, required: ["review_id", "operation_id", "workspace_id"] } as const;
const writersListInput = { ...sObj, properties: { workspace_id: sId }, required: ["workspace_id"] } as const;
const writersRemoveInput = { ...sObj, properties: { workspace_id: sId, worktree_id: sId, operation_id: sOperationId }, required: ["workspace_id", "worktree_id", "operation_id"] } as const;
const writersPrepareInput = { ...sObj, properties: { workspace_id: sId, operation_id: sOperationId }, required: ["workspace_id", "operation_id"] } as const;
/** Which run of which session worked in the worktree (`WriterIntegrationSource`). */
const sourceProperties = { session_id: sId, run_id: sId } as const;
const integrationReadInput = { ...sObj, properties: sourceProperties, required: ["session_id", "run_id"] } as const;
/** The files a person chose, each at the revision they saw; `resolution` is their finished three-way merge. */
const integrationChoiceInput = { ...sObj, properties: { path: sPath, revision: sId, resolution: { type: "string" } }, required: ["path", "revision"] } as const;
const integrationPrepareInput = { ...sObj, properties: { ...sourceProperties, operation_id: sOperationId, files: { type: "array", minItems: 1, items: integrationChoiceInput } },
  required: ["session_id", "run_id", "operation_id", "files"] } as const;

type Query = InferActionInput<typeof gitQueryInput>;
export type WorkspaceGitQuery = { [K in Query["kind"]]: Query & { kind: K } }[Query["kind"]];
export type WriterPrepareInput = InferActionInput<typeof writersPrepareInput>;
export type WriterRemoveInput = InferActionInput<typeof writersRemoveInput>;
/**
 * Where the changes to bring back are: a round that ran in one of the output's separate worktrees. The platform resolves the run's frozen place and checks it belongs to the calling installation; the
 * caller never names a directory, and Coding never names a worktree.
 */
export type WriterIntegrationSource = InferActionInput<typeof integrationReadInput>;
export type IntegrationPrepareInput = InferActionInput<typeof integrationPrepareInput>;

// --- Git domain types (moved from contracts with the workspace Git service, batch 109-2) ---

export type WorkspaceGitResult =
  | { outcome: "status"; porcelain: string; head_commit: string | null }
  | WorkspaceGitSummary
  | WorkspaceGitCommits
  | { outcome: "conflict-file"; path: string; text: string; conflicts: number; ours: string; theirs: string; revision: string }
  | { outcome: "diff"; path: readonly string[]; previous_path?: readonly string[]; side: "index" | "worktree";
      before_exists: boolean; after_exists: boolean; before: string; after: string;
      before_mode: GitFileMode | null; after_mode: GitFileMode | null; revision: string }
  /** A folder that is not a repository, not made yet, or where the platform's executor does not run: a calm answer, never an error. */
  | { outcome: "not-a-repository"; message: string; reason?: "directory_not_created" }
  | { outcome: "denied" | "unavailable" | "changed" | "unsupported" | "binary" | "too-large" | "conflict" | "missing" | "error"; message: string };

export interface WorkspaceGitCommits {
  outcome: "commits";
  /** The local branch this speaks of: the one named, or the one the folder is on. Null on a detached HEAD. */
  branch: string | null;
  /** Null on a branch with no commit yet. */
  head_commit: string | null;
  /** What came after the commit asked about: how many, and the newest of them. Absent when that cannot be said: another line of commits, a history written anew. */
  gained?: { count: number; commits: readonly { commit: string; subject: string }[] };
}

export interface WorkspaceGitSummary {
  outcome: "summary";
  /** Null on a detached HEAD. */
  branch: string | null;
  head_commit: string | null;
  upstream: string | null;
  upstream_gone?: true;
  ahead: number;
  behind: number;
  branches: readonly string[];
  /** The branch others are merged into, as the remote names it; else a local `main` or `master`. Null when neither says. */
  main_branch: string | null;
  remotes: readonly { name: string; url: string }[];
  staged: readonly { path: string; status: string }[];
  /** Files changed but not staged, untracked ones included. */
  unstaged: number;
  conflicted: readonly string[];
  merging: boolean;
  /** What a merge under way brings in, as Git names it. */
  merging_from?: string;
  /** HEAD, branch, upstream and staged content: an operation prepared against it is refused once it moves. */
  revision: string;
}

/** What became of each Git operation in a folder, from its review and what it produced. */
export interface GitOperationRecord {
  operation_id: string;
  review_id: string;
  tool: string;
  /** What the operation does, in Git's words (a key with its arguments), drawn in the viewer's language. */
  summary_text: OwnedTextRef;
  /** `unconfirmed`: an unknown one a person looked at and went on from; it never became known, and holds nothing up. */
  outcome: "pending" | "running" | "succeeded" | "failed" | "denied" | "cancelled" | "unknown" | "unconfirmed";
  /** What the operation produced (a commit, a push, a branch), in Git's words, when it succeeded and this was recorded. */
  detail_text?: OwnedTextRef;
  /** A local commit with one verified parent, so the page can offer to undo this very commit. */
  committed?: { readonly id: string; readonly branch: string | null };
  /** Why it failed, as the platform recorded it: a code and the words for a person. */
  failure?: ReviewNotice;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  /** Staging and unstaging: the files it was asked for. */
  paths?: readonly string[];
  /** Staging and unstaging: the fixed version its result was kept as (`git.save-result`). */
  saved_version?: number;
}

export type GitResultOutcome =
  | "succeeded"
  | "failed"
  /** A required approval was refused. */
  | "denied"
  | "cancelled"
  /** Git and the platform disagree about what happened and a person must settle it; folding it into `failed` would hide a partial write. */
  | "reconcile"
  | "conflict";

export interface GitOperationResult {
  workspace_id: string;
  operation_id: string;
  outcome: GitResultOutcome;
  /** The key of Git's sentence for how it ended (`indexResultKey`), which the page draws in the viewer's language; never the sentence. */
  summary: string;
}

export interface GitReviewedResult extends GitOperationResult {
  review: {
    review_id: string;
    action: "stage" | "unstage";
    paths: readonly string[];
    requested_at: string;
    decided_by: string | null;
    decided_at: string | null;
    failure?: ReviewNotice;
    reconciliation?: { actor_id: string; at: string; reason: string };
  };
}

/** A writer's own worktree under the output: its branch, the commit it started from, and where it is. */
export interface WriterWorktree {
  worktree_id: string;
  branch: string;
  base_commit: string;
  /** The worktree's real path, as Git reports it. */
  directory: string;
}
export type WriterFileTarget = "added" | "modified" | "deleted";

export interface PreparedWriterDirectory {
  worktree_id: string;
  branch: string;
  base_commit: string;
  canonical_path: string;
  /**
   * Why this directory in the writers' folder can no longer serve as a writer (its branch was switched, its origin is missing). Such an
   * entry is listed so the person sees it, and is never assigned or integrated.
   */
  problem?: string;
}

export interface WriterIntegrationFile {
  path: readonly string[];
  target: WriterFileTarget;
  selectable: boolean;
  reason?: string;
  revision?: string;
  before_text?: string | null;
  after_text?: string | null;
  before_mode?: GitFileMode | null;
  after_mode?: GitFileMode | null;
  /** The output file's fingerprint as read, so the reviewed write refuses a file that moved since. */
  before_fingerprint?: string | null;
  /** Both sides changed this path since the child started: the base and a three-way merge for a person to finish. */
  conflict?: { base_text: string | null; merged_text: string; clean: boolean; markers: number };
}

export interface WriterIntegrationView {
  /** The output the child's result comes back to. */
  workspace_id: string;
  /** The writer's worktree the child wrote in. */
  worktree_id: string;
  source_path: string;
  target_path: string;
  branch: string;
  base_commit: string;
  files: WriterIntegrationFile[];
}


// --- Output wire schemas ---

const outcomeSchema = { enum: ["pending", "running", "succeeded", "failed", "denied", "cancelled", "unknown"] };
const reviewIdentity = object({ review_id: id });
/** `outcome`: what came of one that waited for nobody: the person's press approved it, or their standing answer did. */
const pressedIdentity = object({ review_id: id, outcome: outcomeSchema }, ["review_id"]);
/** A staging review, and which of the asked files it covers: the card names the ones it leaves out. */
const indexReviewIdentity = object({ review_id: id, outcome: outcomeSchema, paths: { type: "array", items: text }, left_out: { type: "array", items: OWNED_TEXT_REF_SCHEMA } }, ["review_id", "paths"]);
/** Why a review failed, as the platform recorded it (`ReviewNotice`). */
const failureSchema = object({ code: text, text: OWNED_TEXT_REF_SCHEMA, reason: OWNED_TEXT_REF_SCHEMA }, ["code", "text"]);
/** What became of one Git operation (`GitOperationRecord`). */
const operationRecord = object({ operation_id: id, review_id: id, tool: text, summary_text: OWNED_TEXT_REF_SCHEMA, outcome: { enum: [...outcomeSchema.enum, "unconfirmed"] }, detail_text: OWNED_TEXT_REF_SCHEMA, failure: failureSchema,
  committed: object({ id, branch: nullable(text) }),
  requested_at: text, decided_by: nullable(text), decided_at: nullable(text), paths: { type: "array", items: text }, saved_version: integer }, ["operation_id", "review_id", "tool", "summary_text", "outcome", "requested_at", "decided_by", "decided_at"]);
/** A settled stage or unstage with its review (`GitReviewedResult`). */
const result = object({ workspace_id: id, operation_id: id, outcome: { enum: ["succeeded", "failed", "denied", "cancelled", "reconcile", "conflict"] }, summary: text,
  review: object({ review_id: id, action: { enum: ["stage", "unstage"] }, paths: { type: "array", items: text }, requested_at: text,
    decided_by: nullable(text), decided_at: nullable(text), failure: failureSchema,
    reconciliation: object({ actor_id: text, at: text, reason: text }) }, ["review_id", "action", "paths", "requested_at", "decided_by", "decided_at"]) });
// The separate worktrees' wire shapes: what Coding calls for a worktree a session works in and to bring its changes back.
const writerDirectory = object({ worktree_id: id, branch: text, base_commit: text, canonical_path: id, problem: text },
  ["worktree_id", "branch", "base_commit", "canonical_path"]);
const writerIntegrationFile = object({ path: { type: "array", items: text }, target: { enum: ["added", "modified", "deleted"] }, selectable: boolean, reason: text, revision: text,
  before_text: nullable(text), after_text: nullable(text), before_mode: nullable(fileMode), after_mode: nullable(fileMode), before_fingerprint: nullable(text),
  conflict: object({ base_text: nullable(text), merged_text: text, clean: boolean, markers: integer }) }, ["path", "target", "selectable"]);
const writerIntegrationView = object({ workspace_id: id, worktree_id: id, source_path: id, target_path: id, branch: text, base_commit: text,
  files: { type: "array", items: writerIntegrationFile } });

// --- Action definitions ---

const ACTION_TEXT = {
  "git.state": ["git.cap.state.title", "git.cap.state.description"],
  "git.select-diff": ["git.cap.select-diff.title", "git.cap.select-diff.description"],
  "git.prepare-index": ["git.cap.prepare-index.title", "git.cap.prepare-index.description"],
  "git.results": ["git.cap.results.title", "git.cap.results.description"],
  "git.summary": ["git.cap.summary.title", "git.cap.summary.description"],
  "git.conflict": ["git.cap.conflict.title", "git.cap.conflict.description"],
  "git.pulls.list": ["git.cap.pulls-list.title", "git.cap.pulls-list.description"],
  "git.commits.hand-over": ["git.cap.commits-hand-over.title", "git.cap.commits-hand-over.description"],
  "git.commits.take": ["git.cap.commits-take.title", "git.cap.commits-take.description"],
  "git.pulls.here": ["git.cap.pulls-here.title", "git.cap.pulls-here.description"],
  "git.pulls.read": ["git.cap.pulls-read.title", "git.cap.pulls-read.description"],
  "git.pulls.discussion": ["git.cap.pulls-discussion.title", "git.cap.pulls-discussion.description"],
  "git.pulls.handle": ["git.cap.pulls-handle.title", "git.cap.pulls-handle.description"],
  "git.pulls.file": ["git.cap.pulls-file.title", "git.cap.pulls-file.description"],
  "git.pulls.check": ["git.cap.pulls-check.title", "git.cap.pulls-check.description"],
  "git.pulls.fix": ["git.cap.pulls-fix.title", "git.cap.pulls-fix.description"],
  "git.pulls.fixes": ["git.cap.pulls-fixes.title", "git.cap.pulls-fixes.description"],
  "git.pulls.fix-stop": ["git.cap.pulls-fix-stop.title", "git.cap.pulls-fix-stop.description"],
  "git.notes.read": ["git.cap.notes-read.title", "git.cap.notes-read.description"],
  "git.notes.review": ["git.cap.notes-review.title", "git.cap.notes-review.description"],
  "git.notes.open": ["git.cap.notes-open.title", "git.cap.notes-open.description"],
  "git.notes.close": ["git.cap.notes-close.title", "git.cap.notes-close.description"],
  "git.notes.check": ["git.cap.notes-check.title", "git.cap.notes-check.description"],
  "git.notes.wake": ["git.cap.notes-wake.title", "git.cap.notes-wake.description"],
  "git.notes.find": ["git.cap.notes-find.title", "git.cap.notes-find.description"],
  "git.notes.look": ["git.cap.notes-look.title", "git.cap.notes-look.description"],
  "git.pulls.ask": ["git.cap.pulls-ask.title", "git.cap.pulls-ask.description"],
  "git.pulls.sends": ["git.cap.pulls-sends.title", "git.cap.pulls-sends.description"],
  "git.pulls.send-offer": ["git.cap.pulls-send-offer.title", "git.cap.pulls-send-offer.description"],
  "git.pulls.send": ["git.cap.pulls-send.title", "git.cap.pulls-send.description"],
  "git.pulls.check-send": ["git.cap.pulls-check-send.title", "git.cap.pulls-check-send.description"],
  "git.signing.read": ["git.cap.signing-read.title", "git.cap.signing-read.description"],
  "git.signing.set": ["git.cap.signing-set.title", "git.cap.signing-set.description"],
  "git.signing.known": ["git.cap.signing-known.title", "git.cap.signing-known.description"],
  "git.withdraw-operation": ["git.cap.withdraw-operation.title", "git.cap.withdraw-operation.description"],
  "git.operations": ["git.cap.operations.title", "git.cap.operations.description"],
  "git.prepare-operation": ["git.cap.prepare-operation.title", "git.cap.prepare-operation.description"],
  "git.prepare-remote-operation": ["git.cap.prepare-remote-operation.title", "git.cap.prepare-remote-operation.description"],
  "git.pushes.follow": ["git.cap.pushes-follow.title", "git.cap.pushes-follow.description"],
  "git.save-result": ["git.cap.save-result.title", "git.cap.save-result.description"],
  "git.inspect": ["git.cap.inspect.title", "git.cap.inspect.description"],
  "git.reconcile-operation": ["git.cap.reconcile-operation.title", "git.cap.reconcile-operation.description"],
  "git.reconcile-index": ["git.cap.reconcile-index.title", "git.cap.reconcile-index.description"],
  "git.writers.list": ["git.cap.writers-list.title", "git.cap.writers-list.description"],
  "git.writers.removed": ["git.cap.writers-removed.title", "git.cap.writers-removed.description"],
  "git.writers.remove": ["git.cap.writers-remove.title", "git.cap.writers-remove.description"],
  "git.writers.prepare": ["git.cap.writers-prepare.title", "git.cap.writers-prepare.description"],
  "git.writers.integration.read": ["git.cap.integration-read.title", "git.cap.integration-read.description"],
  "git.writers.integration.prepare": ["git.cap.integration-prepare.title", "git.cap.integration-prepare.description"],
} as const;

const define = <O>() => <const S extends ActionSchema>(
  capability_id: keyof typeof ACTION_TEXT,
  title: string,
  description: string,
  kind: "query" | "operation",
  permissions: string[],
  input_schema: S,
  output_schema: ActionSchema,
  audiences: ActionAudience[] = ["user", "agent", "workflow", "mcp", "plugin"],
) =>
  createActionDefinition<InferActionInput<S>, O>(
    capability_id,
    kind === "query" ? "query" : "local_write",
    {
      title, owner_only: true,
      title_text: { key: ACTION_TEXT[capability_id][0] },
      description,
      description_text: { key: ACTION_TEXT[capability_id][1] },
      kind,
      audiences,
      permissions,
      subject_kinds: ["workspace", "git"],
      // What a command answers with is a review, a fix or a setting: records of Git's own that nothing opens as an object. A send and a note are, and say so (`ofKind`).
      ...(kind === "query" ? {} : { result_subject: false as const }),
      input_schema,
      output_schema,
    },
  );
const commitHandoverInput = objectSchema({ workspace_id: sId, paths: { type: "array", minItems: 1, items: { ...limited(1000), minLength: 1 } }, message: sText });
export type CommitHandover = Omit<InferActionInput<typeof commitHandoverInput>, "workspace_id">;
const read = ["artifact:read", "storage:private"], write = [...read, "artifact:write"];
/**
 * An action that reads the repository says so: its callers hold `workspace:read` (a declaration never grants what the read needs), and
 * `vcs:run`, since the read runs git through the platform: a caller holds that itself and never runs a program on Git's holding
 * (总规范 §5.9 统筹口径二十四; 统筹 12-05 security review). The platform refuses a git run in an action that does not name it.
 */
const readingRepository = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, owner_only: true,
  permissions: [...new Set([...definition.action.permissions, "workspace:read", PLUGIN_VCS_PERMISSION])] } });
const listItem = object({ kind: { enum: ["staged", "changes", "conflicts"] }, path, orig_path: path, label: text, code: text }, ["kind", "path", "label", "code"]);
const view = object({ phase: { enum: ["waiting", "loading", "ready", "not-a-repository", "unavailable", "error"] }, head: text, upstream: nullable(object({ name: text, ahead: integer, behind: integer, gone: { const: true } }, ["name", "ahead", "behind"])),
  counts: object({ conflicts: integer, staged: integer, changes: integer }), message: text,
  reason: { const: "directory_not_created" }, recovery: text, truncated: boolean, committable: boolean, selected: listItem }, ["phase", "head", "upstream", "counts", "message", "truncated", "committable"]);
const selected = object({ workspace_id: id, path, side: { enum: ["index", "worktree"] }, previous_path: path, changed_mode: fileMode, revision: id, version: integer, reference }, ["workspace_id", "path", "side", "revision", "version", "reference"]);
const diffResult = object({ outcome: { const: "diff" }, path, previous_path: path, side: { enum: ["index", "worktree"] }, before_exists: boolean, after_exists: boolean,
  before: text, after: text, before_mode: nullable(fileMode), after_mode: nullable(fileMode), revision: id }, ["outcome", "path", "side", "before_exists", "after_exists", "before", "after", "before_mode", "after_mode", "revision"]);
const failureResult = object({ outcome: { enum: ["denied", "not-a-repository", "unavailable", "changed", "unsupported", "binary", "too-large", "conflict", "missing", "error"] }, message: text });
const saved = object({ reference, version: integer, result, saved_at: text });
// Source control: where the repository stands, the operations asked for, and one operation to put under a person's review.
const count = { type: "integer", minimum: 0 };
const summary = object({ outcome: { const: "summary" }, branch: nullable(text), head_commit: nullable(text), upstream: nullable(text), upstream_gone: { const: true }, ahead: count, behind: count,
  branches: { type: "array", items: text }, main_branch: nullable(text), remotes: { type: "array", items: object({ name: text, url: text }) },
  staged: { type: "array", items: object({ path: text, status: text }) }, unstaged: count, conflicted: { type: "array", items: text }, merging: boolean, merging_from: text, revision: id },
  ["outcome", "branch", "head_commit", "upstream", "ahead", "behind", "branches", "main_branch", "remotes", "staged", "unstaged", "conflicted", "merging", "revision"]);
const conflictFile = object({ outcome: { const: "conflict-file" }, path: text, text: { type: "string" }, conflicts: count, ours: text, theirs: text, revision: id });
/** How the folder stands, as labelled values on the platform's recovery view (`PluginReviewReconcileAnswer.fields`). */
const standingFields = { type: "array", items: object({ label_text: OWNED_TEXT_REF_SCHEMA, value: text, value_text: OWNED_TEXT_REF_SCHEMA }, ["label_text"]) };
const operationObservation = object({ revision: id, matches_before: boolean, matches_after: boolean, fields: standingFields });
const observation = object({ revision: id, observed_at: text, fields: standingFields, files: { type: "array", items: object({ path: text, text: nullable(text), mode: nullable(fileMode) }) },
  matches_before: boolean, matches_after: boolean });
interface Workspace { workspace_id: string; name: string; handle: string }
const historyPage = (items: Record<string, unknown>) => object({ workspace, items: { type: "array", items }, next_cursor: nullable(text) });

export interface GitSelected { workspace_id: string; path: readonly string[]; side: "index" | "worktree"; previous_path?: readonly string[]; changed_mode?: "100644" | "100755"; revision: string; version: number; reference: ArtifactReference }
interface GitSaved { version: number; reference: ArtifactReference; result: GitReviewedResult; saved_at: string }
type ResultRow = { result: GitReviewedResult; saved: GitSaved | null; unavailable?: string };
export interface GitIndexObservation { revision: string; observed_at: string; files: { path: string; text: string | null; mode: "100644" | "100755" | null }[]; matches_before: boolean; matches_after: boolean; fields: readonly PluginReviewField[] }
const pluginOnly: ActionAudience[] = ["plugin"];
/**
 * Pull requests, for Git's own page. Each reads GitHub through the GitHub plugin's actions with the account the person chose for Git, so it
 * names both permissions that takes. An agent reads GitHub through those actions itself.
 */
const readingGithub = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, owner_only: true, audiences: ["user"], permissions: ["connections:use", "actions:invoke"] } });
const readingPulls = <Input, Output>(definition: ActionDefinition<Input, Output>) => readingRepository(readingGithub(definition));

/** The person's own settings and decisions on Git's page; no agent, workflow or plugin reads or changes them. */
const forPerson = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, audiences: ["user"] } });

const concurrent = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, scheduling: "concurrent" } });
/** The repository stays as it is: a copy is kept beside it, or a review waits for the person, who runs it or not. */
const changesNothing = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, nothing_to_undo: true } });
/** It pushes from the folder it is given (S-push-standing). */
const pushing = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, to_repository: { folder: "workspace_id" } } });
const external = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, external: true } });
/** It is about an object of its own, which its answer or its input names by `id`. */
const ofKind = <Input, Output>(definition: ActionDefinition<Input, Output>, kind: string, more: Partial<ActionDefinition["action"]>): ActionDefinition<Input, Output> => {
  const { result_subject: _none, ...action } = definition.action;
  return { ...definition, action: { ...action, subject_kinds: [kind], ...more } };
};
/** One send to GitHub is an object of its own: the decision about it is held to that one and its version. */
const aboutSend = <Input, Output>(definition: ActionDefinition<Input, Output>, more: Partial<ActionDefinition["action"]> = {}): ActionDefinition<Input, Output> => ofKind(definition, "git_send", more);
const pullsSendOffer = aboutSend(forPerson(define<TrustedReviewOffer>()("git.pulls.send-offer", "发送前预览", "Show exactly what would be sent, for the person to review and edit before sending.", "query", ["storage:private"], TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, { type: "object" })));

/** What the person writes on their own pull requests for Molis to do (S-git-pull-notes): one piece of work, turned on from the platform's card and by nothing else. */
const aboutNotes = <Input, Output>(definition: ActionDefinition<Input, Output>, more: Partial<ActionDefinition["action"]> = {}): ActionDefinition<Input, Output> => ofKind(definition, "git_notes", more);
/** Not the person's own call: the platform's, at its time, and the work itself, which holds no more than the card said. */
const byItself = <Input, Output>({ action: { owner_only: _owner, ...action }, ...definition }: ActionDefinition<Input, Output>, audience: "plugin" | "workflow"): ActionDefinition<Input, Output> => ({ ...definition, action: { ...action,
  audiences: [audience], subject_kinds: [], scheduling: "concurrent", ...(definition.operation === "query" ? {} : { permissions: [...new Set([...action.permissions, "notifications:write"])], execution: { cost: "metered" as const } }) } });
const notesReview = aboutNotes(forPerson(readingPulls(define<TrustedReviewOffer>()("git.notes.review", "查看 PR 评论自动执行范围", "Show what will be read and modified automatically, and which steps still require approval, before enabling.", "query", ["storage:private"], TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, { type: "object" }))));

const gitActionDefinitions = {
  directoryList: readingRepository(defineDirectoryListAction("git.directory.list", read)),
  // Version 2: the view gives the upstream as fields (name, ahead, behind) instead of one sentence (user 2026-10-23 ⑧).
  state: readingRepository(define<Page<GitListItem> & { workspace: Workspace; elsewhere?: true; handed: string[]; view: GitStateView; selected: GitSelected | null }>()("git.state", "读取 Git 状态", "Read repository status and the pinned diff selection. Use the default working folder if the named project folder is missing or no longer linked. Say `elsewhere` when that is not the default one, and in `handed` the folders for which files were handed over to be committed and wait to be taken. Leave the index and worktree untouched.", "query", read, stateInput, object({ workspace, elsewhere: { const: true }, handed: { type: "array", items: text }, view, selected: nullable(selected), items: { type: "array", items: listItem }, next_cursor: nullable(text) }, ["workspace", "handed", "view", "selected", "items", "next_cursor"]))),
  selectDiff: changesNothing(readingRepository(define<{ result: WorkspaceGitResult; selected?: GitSelected }>()("git.select-diff", "保存并选中 Git 差异", "Save and select a fixed copy of the specified index or worktree diff without changing the repository.", "operation", write, selectDiffInput, { oneOf: [object({ result: diffResult, selected }), object({ result: failureResult })] }))),
  prepareIndex: changesNothing(concurrent(define<{ review_id: string; outcome?: PluginReviewOutcome; paths: string[]; left_out?: OwnedTextRef[] }>()("git.prepare-index", "准备暂存审批", "Request one review to stage or unstage the named files, or every change on that side when files is omitted, and return the review ID, the files it covers and, in `left_out`, those it leaves alone and why. Include a file's revision from its inspected diff to refuse it if it has changed. Files that cannot be reviewed as text are left out and named on the card. The index changes only after the person approves; what they press for on Git's own page is approved by that press.", "operation", write, indexInput, indexReviewIdentity))),
  results: tellsOf(define<Page<ResultRow> & { workspace: Workspace }>()("git.results", "读取 Git 暂存和取消暂存结果", "Read settled staging and unstaging review results and their saved fixed versions for the selected or default project folder. Reviews with pending, running, or unknown outcomes are excluded.", "query", read, resultsInput, historyPage(object({ result, saved: nullable(saved), unavailable: text }, ["result", "saved"]))), "workspace:read"),
  summary: readingRepository(define<{ workspace: Workspace; summary: WorkspaceGitSummary | null; draft?: string; message?: string }>()("git.summary", "读取提交与分支状态", "Read branch, upstream, ahead and behind counts, and staged files for the selected or default project folder, plus a draft commit message based on staged changes. Leave the repository untouched.", "query", read, named, object({ workspace, summary: nullable(summary), draft: text, message: text }, ["workspace", "summary"]))),
  conflict: readingRepository(define<WorkspaceGitResult>()("git.conflict", "读取冲突文件", "Read the current contents of one file left in conflict after a merge or pull, including conflict markers, in the selected or default project folder.", "query", read, conflictInput, { oneOf: [conflictFile, failureResult] })),
  // Writing to GitHub: Git keeps what waits, the platform's card shows it, and the person's press there sends it, once (S-plugin-send-card).
  pullsAsk: aboutSend(forPerson(readingRepository(define<{ send: PullSend }>()("git.pulls.ask", "准备向 GitHub 发送 PR 操作请求", "Stage what the person is about to send to a GitHub pull request until they approve it on the confirmation card. Nothing is sent yet.", "operation", ["storage:private"], sendAskInput, sendOutput)))),
  pullsSends: forPerson(readingRepository(define<{ sends: PullSend[]; now: string }>()("git.pulls.sends", "读取 PR 发送记录", "Read pull request actions awaiting confirmation, in progress, or unconfirmed, along with submitted reviews.", "query", ["storage:private"], sendsInput, sendsOutput))),
  pullsSendOffer,
  pullsSend: aboutSend(forPerson(define<{ send: PullSend }>()("git.pulls.send", "发送", "Send what the person just reviewed and approved on the confirmation card to GitHub, once.", "operation", ["storage:private"], sendInput, sendOutput)),
    { requires_trusted_decision: true, trusted_decision_request: { capability_id: pullsSendOffer.capability_id }, trusted_send: { action: "action", input: "input" }, scheduling: "concurrent" }),
  // Both wait on GitHub, for as long as it takes; the folder's own commands go on meanwhile.
  pullsCheckSend: aboutSend(concurrent(readingGithub(define<{ send: PullSend }>()("git.pulls.check-send", "核对发送结果", "Check GitHub after an interrupted send to see whether the request arrived. Never resends automatically.", "operation", ["storage:private"], sendCheckInput, sendOutput)))),
  // Having it fixed: handed to a plugin that changes the project's files, on the person's press, and told only how it goes (S-git-pull-fix).
  pullsFix: concurrent(forPerson(readingPulls(define<{ fix: PullFix }>()("git.pulls.fix", "委派 PR 修复", "Delegate a failed check, open thread, or comment on the person's own pull request to a plugin that can edit project files.", "operation", ["storage:private"], pullFixInput, pullFixOutput)))),
  pullsFixes: concurrent(forPerson(readingPulls(define<PullFixes>()("git.pulls.fixes", "读取 PR 修复进度", "Read the progress of fixes started from a pull request and whether another can start from this folder.", "query", ["storage:private"], pullFixesInput, pullFixesOutput)))),
  pullsFixStop: forPerson(define<{ stopped: true }>()("git.pulls.fix-stop", "停止修复", "Stop an in-progress fix started here. Changes already written are kept.", "operation", ["storage:private"], pullFixStopInput, pullFixStopOutput)),
  notesRead: forPerson(define<NotesView>()("git.notes.read", "读取 PR 评论自动执行设置", "Read whether automatic execution for /molis comments on the person's own pull requests is enabled here, along with the account and executor plugin.", "query", ["storage:private", "connections:use"], none, notesOutput)),
  notesReview,
  notesOpen: aboutNotes(forPerson(readingPulls(define<{ on: true }>()("git.notes.open", "启用 PR 评论自动执行", "Enable automatically acting on the person's own /molis comments for the exact scope just approved on the confirmation card.", "operation", ["storage:private"], notesOpenInput, notesOpenOutput))),
    { requires_trusted_decision: true, trusted_decision_request: { capability_id: notesReview.capability_id }, trusted_grant: { id: "id", title: "title", version: "version", uses: "uses" } }),
  notesClose: forPerson(define<{ on: false }>()("git.notes.close", "停用 PR 评论自动执行", "Stop automatically acting on /molis comments. In-progress tasks also stop, and changes already made are kept.", "operation", ["storage:private"], none, notesCloseOutput)),
  notesCheck: byItself(readingPulls(define<{ wake: boolean }>()("git.notes.check", "检查待执行的 PR 评论", "Check whether there is a new /molis comment or a completed task to report before starting further work.", "query", ["storage:private"], none, notesCheckOutput)), "plugin"),
  notesWake: byItself(readingPulls(define<{ looked: true }>()("git.notes.wake", "定时检查 PR 评论", "Triggered on schedule by the platform to check for new /molis comments.", "operation", ["storage:private"], objectSchema({ started: { type: "boolean" } }), notesLookOutput)), "plugin"),
  notesFind: byItself(readingPulls(define<{ found: NotesFound | null }>()("git.notes.find", "读取自己在 PR 中的评论", "Read the person's own pull requests for unprocessed /molis comments.", "query", ["storage:private"], none, notesFindOutput)), "workflow"),
  notesLook: byItself(readingPulls(define<{ looked: true }>()("git.notes.look", "执行下一条 PR 评论任务", "Check for new /molis comments by the person and delegate the next one to a plugin that can edit project files.", "operation", ["storage:private"], none, notesLookOutput)), "workflow"),
  signingRead: forPerson(readingRepository(define<SigningView>()("git.signing.read", "读取提交签名设置", "Read how this project's commits are signed and authored, what Git itself is configured to do, and the keys ssh-agent holds.", "query", ["storage:private"], signingReadInput, signingOutput))),
  signingSet: forPerson(readingRepository(define<SigningView>()("git.signing.set", "更改提交签名设置", "Choose how this project's commits are signed and authored.", "operation", ["storage:private"], signingSetInput, signingOutput))),
  signingKnown: readingGithub(define<KeyKnown>()("git.signing.known", "核对 GitHub 上的签名公钥", "Check whether the connected GitHub account lists this public key as a signing key.", "query", [], keyKnownInput, keyKnownOutput)),
  withdrawOperation: forPerson(define<{ withdrawn: boolean }>()("git.withdraw-operation", "撤回待审批的 Git 操作", "Withdraw a Git operation still awaiting approval. Already decided requests are left unchanged.", "operation", ["storage:private"], withdrawInput, objectSchema({ withdrawn: { type: "boolean" } }))),
  pullsList: readingPulls(define<PullsAnswer>()("git.pulls.list", "列出仓库的 PR", "Read the open and recently merged pull requests of the folder's GitHub repository, and whose turn each one is.", "query", [], pullsInput, pullOutputs.list)),
  // From another plugin's page, on the person's press: Git opens on what is to be committed, and nothing is staged or committed by it.
  commitsHandOver: define<{ surface: string; item_id: string }>()("git.commits.hand-over", "将本轮改动交由 Git 提交", "Keep the files of one round of work and a message for them, for Git's page to open on. Nothing is staged or committed.", "operation", ["storage:private"], commitHandoverInput, object({ surface: text, item_id: text }), ["user", "plugin"]),
  commitsTake: forPerson(define<{ handed: CommitHandover | null }>()("git.commits.take", "接收移交的改动", "Take the files and the message another page handed over for this folder. They are given once.", "operation", ["storage:private"], objectSchema({ workspace_id: sId }), object({ handed: nullable(object({ paths: { type: "array", items: text }, message: { type: "string" } })) }))),
  // For another plugin's page in the same folder: GitHub is not asked, so it takes no account.
  pullsHere: readingRepository(define<{ pull: PullHere | null }>()("git.pulls.here", "读取当前分支的 PR", "Read the open pull request for the current branch in the default working folder and its last known status. Returns null for other folders. GitHub is not queried again.", "query", [], pullsInput, pullHereOutput, ["user", "plugin"])),
  pullsRead: readingPulls(define<PullDetail>()("git.pulls.read", "读取 PR 详情", "Read one pull request of the folder's repository: checks, files, commits, reviewers, and deployments.", "query", [], pullInput, pullOutputs.read)),
  pullsDiscussion: readingPulls(define<PullTalk>()("git.pulls.discussion", "读取 PR 讨论", "Read the threads, comments, and reviews on one pull request, with any hidden text listed separately.", "query", ["storage:private"], pullInput, pullOutputs.talk)),
  pullsHandle: forPerson(define<{ handled: boolean }>()("git.pulls.handle", "标记评论为已处理", "Mark on this computer whether a plain comment has been handled. Does not update GitHub.", "operation", ["storage:private"], pullHandleInput, pullHandleOutput)),
  pullsFile: readingPulls(define<PullFile>()("git.pulls.file", "读取 PR 单文件改动", "Read the patch of one file in a pull request.", "query", [], pullFileInput, pullOutputs.file)),
  pullsCheck: readingGithub(define<PullCheck>()("git.pulls.check", "读取检查结果", "Read why one check of a pull request ended as it did.", "query", [], pullCheckInput, pullOutputs.check)),
  // What was staged, committed or said by git is of the files in the folder.
  operations: tellsOf(withResultItems(define<Page<GitOperationRecord> & { workspace: Workspace }>()("git.operations", "读取 Git 操作记录", "Read staging, commit, branch, and push review results and outputs for the selected or default project folder. Do not count pending or unknown outcomes as successful.", "query", read, operationsInput, historyPage(operationRecord)), { list: "items", id: "review_id" }), "workspace:read"),
  prepareOperation: changesNothing(concurrent(define<{ review_id: string; outcome?: PluginReviewOutcome }>()("git.prepare-operation", "准备本地 Git 操作审批", "Prepare a review for a local Git operation (commit, commit-undo, branch-create, branch-switch, merge, resolve, or merge-abort) against the inspected repository state. Runs only after the person approves and is refused if the repository changes during review. On Git's own page, pressing commit or undo is itself approval.", "operation", read, localOperationInput, pressedIdentity))),
  prepareRemoteOperation: pushing(changesNothing(external(define<{ review_id: string; outcome?: PluginReviewOutcome }>()("git.prepare-remote-operation", "准备远端 Git 操作审批", "Prepare a review for a remote Git operation (push, pull, or commit-push) against the inspected repository state. Runs only after the person approves, or at once where they always allow pushing to this repository: outcome then says what came of it, and denied means it was not done, because they do not allow it or nobody is asked during scheduled work: leave it out and say so in the result. Refused if the repository changes during review. A pull request is not opened here: use github.pull.create once the branch is pushed.", "operation", read, remoteOperationInput, pressedIdentity)))),
  // The Host's word that an operation ended reaches Git outside any call: what it means for the person is told from this one, Git's own.
  pushesFollow: concurrent(readingRepository(define<{ followed: true }>()("git.pushes.follow", "跟进推送结果", "Notify the person when a push they approved failed or couldn't be confirmed, and clear the notification once the branch is pushed or deleted. What happened is what Git itself recorded; the caller only names the operation that ended.", "operation", ["storage:private", "notifications:write"], pushesFollowInput, object({ followed: { const: true } }), pluginOnly))),
  saveResult: changesNothing(define<GitSaved>()("git.save-result", "保存 Git 暂存结果为固定版本", "Save a settled staging or unstaging review result as a read-only fixed version. Saving it again reuses that version without repeating the Git operation.", "operation", write, saveResultInput, saved)),
  // The repository read every caller shares: the person, the built-in Agent, workflows, MCP clients and plugins (was projects.workspace.git.inspect).
  inspect: define<WorkspaceGitResult>()("git.inspect", "读取仓库状态与差异", "Use the required workspace_id of a linked project folder to read Git status, summary, a diff, a conflict file, or the commits since an earlier one. Report a non-repository without changing the folder.", "query", ["workspace:read"], gitQueryInput, { type: "object" }),
  // What an uncertain staging review left in the index now: the `git-index` kind's reconcile action, offered on the platform's recovery view.
  reconcileIndex: define<GitIndexObservation>()("git.reconcile-index", "核对暂存结果", "Read the current index for files in a staging or unstaging review. Report whether it matches the before or after state without running the operation again.", "query", ["workspace:read"], reconcileInput, observation, ["user", "plugin"]),
  // How the folder, and the remote a push went to, stand after any other operation of Git's whose outcome is not known.
  reconcileOperation: define<Required<PluginReviewReconcileAnswer>>()("git.reconcile-operation", "核对 Git 操作结果", "Read how the folder stands after a Git operation whose result is unknown, and for a push, ask the remote where the branch is. Report whether it matches the state before or after the operation. Never run the operation again.", "query", ["workspace:read"], reconcileInput, operationObservation, ["user"]),
  // Separate worktrees, for a plugin that runs rounds (Coding) only: one a session works in, and bringing its changes back (were projects.workspace.writers.*, 109-2).
  writersList: define<PreparedWriterDirectory[]>()("git.writers.list", "列出独立工作树", "List worktrees created by this installation for the default workspace. Include unavailable trees and reasons. Trees with a changed branch or missing source cannot be worked in or integrated. Return an empty list outside a repository.", "query", ["workspace:read"], writersListInput, { type: "array", items: writerDirectory }, pluginOnly),
  writersRemoved: define<string[]>()("git.writers.removed", "读取已移除工作树", "Read successful worktree removal receipts for this installation.", "query", ["storage:private"], writersListInput, { type: "array", items: id }, pluginOnly),
  writersRemove: define<{ review_id: string }>()("git.writers.remove", "审批移除独立工作树", "Request approval to remove this installation's worktree. Reject removal while it is in use. Uncommitted files will be lost and the branch retained.", "operation", ["workspace:read"], writersRemoveInput, object({ review_id: id }), pluginOnly),
  writersPrepare: define<{ review_id: string; directory: Omit<PreparedWriterDirectory, "canonical_path"> }>()("git.writers.prepare", "准备独立工作树", "Request a review to create a separate worktree beside the default workspace and a local branch. Return the review ID and planned branch. Creation requires human approval and unchanged repository state and permissions.", "operation", ["workspace:read"], writersPrepareInput, object({ review_id: id, directory: object({ worktree_id: id, branch: text, base_commit: text }) }), pluginOnly),
  integrationRead: define<WriterIntegrationView>()("git.writers.integration.read", "读取独立工作树改动", "Read what a finished round of the caller's own session changed in its worktree. Compare each file to the default workspace, explain eligibility and provide a three-way merge for text changed on both sides.", "query", ["workspace:read"], integrationReadInput, writerIntegrationView, pluginOnly),
  integrationPrepare: define<{ review_id: string }>()("git.writers.integration.prepare", "准备整合独立工作树成果", "Request a review to integrate selected files from the round's worktree into the default workspace using the inspected revisions. Return the review ID. Write only after human approval and refuse if either side has changed.", "operation", ["workspace:read"], integrationPrepareInput, reviewIdentity, pluginOnly),
};

/**
 * Git's actions that run git (or gh) through the platform, besides those `readingRepository` marks: each names `vcs:run`, so its caller holds
 * it itself (总规范 §5.9 统筹口径二十四; 统筹 12-05 security review). Reading a result or an operation record already kept runs nothing.
 */
const RUNS_GIT = ["inspect", "reconcileIndex", "reconcileOperation", "prepareIndex", "prepareOperation", "prepareRemoteOperation", "writersList", "writersPrepare", "writersRemove", "integrationRead", "integrationPrepare"] as const;
const runsGit = <D extends ActionDefinition>(definition: D) =>
  ({ ...definition, action: { ...definition.action, permissions: [...new Set([...definition.action.permissions, PLUGIN_VCS_PERMISSION])] } });
export const gitActions: typeof gitActionDefinitions = { ...gitActionDefinitions,
  ...Object.fromEntries(RUNS_GIT.map(key => [key, runsGit(gitActionDefinitions[key])])) };
export const GIT_ACTIONS = Object.values(gitActions);
