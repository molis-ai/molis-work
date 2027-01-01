import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { parseFilePath, workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { bindActionHandler, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFileChangesReviewDocument, PluginReviewRecord } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { bindOwnerPluginAction, titleDirectory, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { gitActions, type CommitHandover, type GitIndexInput, type GitOperation, type GitOperationInput, type GitOperationRecord, type GitOperationsInput, type GitResultsInput, type GitReviewedResult, type GitSelected, type WorkspaceGitQuery, type WorkspaceGitResult, type WorkspaceGitSummary } from "./action-definitions.js";
import { LOCAL_PRESS, handoverId } from "./changes.js";
import { gitErrors, gitFailureText, gitRefusal, gitSays, indexResultKey, ownFailure, vcsUnavailable } from "./errors.js";
import { GIT_RESULT_SCHEMA_VERSION, GIT_RESULT_TYPE } from "./events.js";
import { GIT_PLUGIN_ID } from "./manifest.js";
import { indexDocument, inspectGitIndex, prepareGitIndex, prepareGitOperation, readConflictFile, readGitSummary, readStanding } from "./operations.js";
import { inspectOperation, operationStart, type OperationStart, standingFields } from "./reconcile.js";
import { gitPulls } from "./pulls.js";
import type { GitPushNotices } from "./push-notices.js";
import { gitPullFixes } from "./pull-fixes.js";
import { gitPullNotes } from "./pull-notes.js";
import { gitPullSends } from "./pull-sends.js";
import { gitSigning } from "./signing.js";
import { gitDirectorySections, pageByKey, pageGitChanges, parsePorcelainStatus, projectGit } from "./porcelain.js";
import { GIT_OPERATION_META_KEY, notRepository, operationMetaKey, proposalFingerprint, readCommits, readStatusOrDiff, type GitPlatform, type OperationMeta } from "./vcs.js";
import { listWriters, prepareIntegration, prepareWriter, prepareWriterRemoval, readIntegration, removedWriters } from "./writers.js";

/** Reading an unmade project output does not create it. */
const notMade = () => ({ outcome: "not-a-repository", message: gitSays("git.error.not-made") } as const);
const answerNotRepository = () => ({ outcome: "not-a-repository", message: gitSays("git.error.not-repository") } as const);
const DETAILS = "git-operation-details";
interface KeptDetail { readonly detail: OwnedTextRef; readonly committed?: GitOperationRecord["committed"] }
/** Why an operation that was approved did not go through, or is not known to have. The platform's own record cannot read a plugin's words, so it says only that much. */
const REASONS = "git-operation-reasons";
/** How each folder stood as the last operation in it began, and which that was (`reconcile.ts`). No other begins while one is not settled. */
const STARTS = "git-operation-starts";
/** What was handed over to be committed in a folder and no page has taken yet. */
const HANDED = "git-commits-handed";
interface KeptStart { readonly operation: string; readonly start: OperationStart }
const RESULTS_KEY = "git-results";
const RESOLVE_KEY = "git.review.resolve.action";
const isResolve = (record: PluginReviewRecord) => record.document.action_text && "key" in record.document.action_text && record.document.action_text.key === RESOLVE_KEY;
const reviewKey = (record: PluginReviewRecord) => record.requested_at + "/" + record.review_id;
const indexAction = (record: PluginReviewRecord): "stage" | "unstage" =>
  "key" in record.document.action_text && record.document.action_text.key === "git.review.unstage.action" ? "unstage" : "stage";

/** The repository read (`git.inspect@1`), for every caller: a folder that is not a repository answers so, never an error. */
async function inspectRepository(platform: GitPlatform, query: WorkspaceGitQuery): Promise<WorkspaceGitResult> {
  const row = await platform.folderOf(query.workspace_id);
  if (!row) return { outcome: "denied", message: gitSays("git.error.workspace-revoked") };
  if (row.state === "missing") return { outcome: "unavailable", message: gitSays("git.projection.unavailable") };
  if (row.state === "not_created") return query.kind === "status" ? { ...notMade(), reason: "directory_not_created" } : notMade();
  const client = platform.vcs();
  if (!client || !await client.available("git")) return answerNotRepository();
  const context = platform.readContext(client);
  if (query.kind === "status" || query.kind === "diff") return readStatusOrDiff(context, query);
  try {
    if (query.kind === "commits") return await readCommits(context, query);
    return query.kind === "summary" ? await readGitSummary(context, query.workspace_id) : await readConflictFile(context, query.workspace_id, query.path);
  } catch (error) {
    if (notRepository(error)) return answerNotRepository();
    const text = gitFailureText(error, "git.error.read-failed");
    return { outcome: "error", message: gitSays(text.text_key, text.text_args) };
  }
}

/** Staging: a review of kind `git-index` the person approves, by their own press on this page or on its card; the write happens only in its execution, through the platform. */
async function prepareIndexReview(platform: GitPlatform, input: GitIndexInput, beforeWrite: () => Promise<void>) {
  const { row, client } = await platform.writableFolder(input.workspace_id);
  const prepared = await prepareGitIndex(platform.readContext(client), input);
  await beforeWrite();
  const document = indexDocument(input.action, row.display_name ?? gitSays("git.review.current-repository"), prepared);
  const ticket = await platform.reviews().prepare({
    kind: "git-index", operation_id: input.operation_id, workspace_id: input.workspace_id, document,
    proposal_fingerprint: proposalFingerprint([input, prepared.index, prepared.files]), local_press: true,
  }, {
    async check({ vcs }) {
      const { client } = await platform.writableFolder(input.workspace_id, vcs);
      await prepared.check(client);
    },
    async execute({ vcs }) {
      if (!vcs) throw vcsUnavailable();
      await platform.writableFolder(input.workspace_id);
      await prepared.execute(vcs);
    },
  });
  const left_out = document.fields!.flatMap(field => field.value_text ? [field.value_text] : []);
  return { ...ticket, paths: prepared.paths, ...(left_out.length ? { left_out } : {}) };
}

/** Commit, branch, push, merge, pull, resolve and abort: prepared against the reviewed repository state, run only after approval, which the person's press is for `LOCAL_PRESS`. */
async function prepareOperationReview(platform: GitPlatform, pushes: GitPushNotices, input: GitOperationInput, beforeWrite: () => Promise<void>) {
  const { client } = await platform.writableFolder(input.workspace_id);
  const authorship = await gitSigning(platform).authorship(client, input.workspace_id, input.operation.action);
  const prepared = await prepareGitOperation(platform.readContext(client), input.workspace_id, input.revision, input.operation, authorship);
  await beforeWrite();
  const kind = prepared.kind ?? (prepared.document ? "git-index" : "git-operation");
  const metaKey = operationMetaKey(kind, input.operation_id);
  const ended = (error?: unknown) => { if (prepared.push) pushes.ended(kind, input.operation_id, input.workspace_id, prepared.push, error); };
  const kept = (error: unknown): never => {
    ended(error);
    const reason = ownFailure(error);
    try { if (reason) platform.remember(REASONS, metaKey, reason); } catch { /* the refusal itself is what counts */ }
    throw error;
  };
  const document = prepared.document ?? {
    shape: "operation" as const, action_text: prepared.action_text,
    ...(prepared.boundary_text ? { boundary_text: prepared.boundary_text } : {}), fields: prepared.fields,
  };
  const ticket = await platform.reviews().prepare({
    kind, operation_id: input.operation_id, workspace_id: input.workspace_id, document, ...(authorship.commit_as ? { commit_as: authorship.commit_as } : {}),
    proposal_fingerprint: proposalFingerprint([input, prepared.tool, prepared.action_text, prepared.boundary_text, prepared.fields]),
    ...(LOCAL_PRESS.has(input.operation.action) ? { local_press: true } : {}),
    ...(input.operation.action === "push" && prepared.push ? { pushes_to: prepared.push.remote } : {}),
  }, {
    check: ({ vcs }) => platform.writableFolder(input.workspace_id, vcs).then(({ client }) => prepared.check(client)).catch(kept),
    async execute({ vcs }) {
      const run = async () => {
        if (!vcs) throw vcsUnavailable();
        await platform.writableFolder(input.workspace_id);
        const start = await operationStart(platform.readContext(vcs), input.workspace_id, input.operation, prepared.push);
        platform.remember(STARTS, input.workspace_id, { operation: metaKey, start } satisfies KeptStart);
        return prepared.execute(vcs);
      };
      const detail = await run().catch(kept);
      ended();
      try { platform.remember(DETAILS, metaKey, { detail, committed: prepared.committed } satisfies KeptDetail); } catch { /* the operation happened; only its description is missing */ }
    },
  });
  // Write metadata only after `reviews().prepare` accepts the operation (S-50): a conflicting operation_id never overwrites another record.
  platform.rememberOnce(GIT_OPERATION_META_KEY, metaKey, { tool: prepared.tool, action_text: prepared.action_text } satisfies OperationMeta);
  return ticket;
}

/** What became of each Git operation in a folder, staging included, from the platform's review queue and Git's own words for each. */
async function readOperations(platform: GitPlatform, workspaceId: string, request: GitOperationsInput, forPerson: boolean): Promise<Page<GitOperationRecord>> {
  const meta = platform.readJson<OperationMeta>(GIT_OPERATION_META_KEY), details = platform.readJson<KeptDetail>(DETAILS), reasons = platform.readJson<OwnedTextRef>(REASONS);
  const records = await platform.reviews().list({ workspace_id: workspaceId });
  const page = pageByKey(records.filter(record => (["git-operation", "git-index", "git-commit-push"].includes(record.kind))
    && (request.operation_id === undefined || record.operation_id === request.operation_id)), request, reviewKey, "descending");
  return {
    ...page,
    items: page.items.map(record => {
      const key = operationMetaKey(record.kind, record.operation_id);
      const own = meta[key], staging = record.kind === "git-index" && !isResolve(record);
      const result = record.outcome === "succeeded" ? details[key] : undefined;
      const detail = forPerson && (record.outcome === "failed" || record.outcome === "unknown") ? reasons[key] : result?.detail;
      return {
        operation_id: record.operation_id, review_id: record.review_id,
        tool: own?.tool ?? (staging ? `git-${indexAction(record)}` : record.kind === "git-index" ? "git-resolve" : record.kind),
        ...(staging && record.document.shape === "file-changes" ? { paths: record.document.files.map(file => file.path) } : {}),
        summary_text: own?.action_text ?? record.document.action_text, outcome: record.outcome === "unknown" && record.acknowledged ? "unconfirmed" : record.outcome,
        ...(forPerson && result?.committed ? { committed: result.committed } : {}),
        ...(detail ? { detail_text: detail } : {}), ...(record.failure ? { failure: record.failure } : {}),
        requested_at: record.requested_at, decided_by: record.decided_by, decided_at: record.decided_at,
      };
    }),
  };
}

/** Settled stage and unstage reviews of a folder; waiting, running or unknown ones are not listed. */
async function readIndexResults(platform: GitPlatform, workspaceId: string, request: GitResultsInput): Promise<Page<GitReviewedResult>> {
  const records = await platform.reviews().list({ kind: "git-index", workspace_id: workspaceId });
  const settled = records.filter((record): record is PluginReviewRecord & { document: PluginFileChangesReviewDocument } =>
    record.document.shape === "file-changes" && !isResolve(record) && !["pending", "running", "unknown"].includes(record.outcome)
    && (request.review_id === undefined || request.review_id === record.review_id));
  const page = pageByKey(settled, request, reviewKey, "descending");
  return {
    ...page,
    items: page.items.map(record => {
      const action = indexAction(record);
      const outcome = record.outcome === "succeeded" ? "succeeded" : record.outcome === "denied" ? "denied" : record.outcome === "cancelled" ? "cancelled" : "failed";
      return {
        workspace_id: workspaceId, operation_id: record.operation_id, outcome, summary: indexResultKey(outcome, action, Boolean(record.reconciliation)),
        review: {
          review_id: record.review_id, action, paths: record.document.files.map(file => file.path), requested_at: record.requested_at, decided_by: record.decided_by, decided_at: record.decided_at,
          ...(record.failure ? { failure: record.failure } : {}), ...(record.reconciliation ? { reconciliation: { ...record.reconciliation } } : {}),
        },
      };
    }),
  };
}

/** What an uncertain staging review left in the index now: evidence for a person, never proof of who wrote it. */
async function reconcileIndex(platform: GitPlatform, input: { review_id: string; operation_id: string; workspace_id: string }) {
  const record = (await platform.reviews().list({ kind: "git-index", workspace_id: input.workspace_id })).find(item => item.review_id === input.review_id);
  // Resolving a conflict is a review of this kind too, and no staging: the whole folder is what it is held against.
  if (record && isResolve(record)) return { ...await reconcileOperation(platform, input), observed_at: new Date().toISOString(), files: [] };
  if (!record || record.document.shape !== "file-changes"
    || record.workspace_id !== input.workspace_id || record.operation_id !== input.operation_id) {
    throw gitRefusal("Index review not found or has the wrong shape", { key: "git.error.not-index-review" });
  }
  const client = platform.vcs();
  if (!client) throw gitRefusal("Git is unavailable for this workspace", { key: "git.error.not-repository" }, gitErrors.not_a_repository);
  const context = platform.readContext(client);
  try {
    const found = await inspectGitIndex(context, record.workspace_id, { files: record.document.files });
    return { ...found, fields: await standingFields(context, record.workspace_id, await readStanding(context, record.workspace_id), false) };
  } catch (error) {
    // The staging area is locked, or holds one of these files as something that cannot be compared any more: how the folder stands is still
    // said, so the person can go on. What moved while it was read is only read again.
    const { locked } = await client.indexState({ directory: { workspace_id: record.workspace_id } });
    if (!locked && (!ownFailure(error) || errorCode(error) === "git.changed")) throw error;
    return { ...await inspectOperation(context, record.workspace_id, undefined), observed_at: new Date().toISOString(), files: [] };
  }
}

/** How the folder, and the remote of a push, stand after any other operation of Git's nobody knows the outcome of. */
async function reconcileOperation(platform: GitPlatform, input: { review_id: string; operation_id: string; workspace_id: string }) {
  const record = (await platform.reviews().list({ workspace_id: input.workspace_id })).find(item => item.review_id === input.review_id);
  if (!record || record.operation_id !== input.operation_id) throw gitRefusal("Operation review not found", { key: "git.error.not-operation-review" });
  const client = platform.vcs();
  if (!client || !await client.available("git")) throw gitRefusal("Git is unavailable for this workspace", { key: "git.error.not-repository" }, gitErrors.not_a_repository);
  const kept = platform.readJson<KeptStart>(STARTS)[record.workspace_id];
  return inspectOperation(platform.readContext(client), record.workspace_id, kept?.operation === operationMetaKey(record.kind, record.operation_id) ? kept.start : undefined);
}

const STATUS_KEYS: Readonly<Record<string, string>> = {
  A: "git.commit.draft.status.added", M: "git.commit.draft.status.modified", D: "git.commit.draft.status.deleted",
  R: "git.commit.draft.status.renamed", C: "git.commit.draft.status.copied", T: "git.commit.draft.status.type-changed",
};
const statusWord = (status: string) => gitSays(STATUS_KEYS[status] ?? "git.commit.draft.status.other");

function commitDraft(summary: WorkspaceGitSummary): string {
  const files = summary.staged;
  if (summary.merging_from) return gitSays("git.commit.draft.title-merge", { branch: summary.merging_from });
  if (!files.length) return "";
  const base = (file: string) => file.slice(file.lastIndexOf("/") + 1);
  const folders = new Set(files.map(file => file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ""));
  const folder = folders.size === 1 ? [...folders][0] : "";
  const title = files.length === 1 ? gitSays("git.commit.draft.title-one", { status: statusWord(files[0]!.status), name: base(files[0]!.path) })
    : folder ? gitSays("git.commit.draft.title-folder", { folder, count: files.length }) : gitSays("git.commit.draft.title-many", { count: files.length });
  if (files.length === 1) return title;
  const lines = files.slice(0, 30).map(file => "- " + gitSays("git.commit.draft.line", { status: statusWord(file.status), path: file.path }));
  if (files.length > 30) lines.push("- " + gitSays("git.commit.draft.more", { count: files.length - 30 }));
  return `${title}\n\n${lines.join("\n")}`;
}

function gitOperation(input: GitOperation): GitOperation {
  const limited = (value: string, max: number) => {
    if (value.length > max) throw gitErrors.invalid("Git operation argument exceeds its length limit", { key: "git.error.request-invalid", args: { limit: max } }, { text: "git.error.request-invalid" });
    return value;
  };
  switch (input.action) {
    case "commit": return { action: "commit", message: input.message };
    case "commit-undo": return { action: "commit-undo", commit: limited(input.commit, 64) };
    case "branch-create": return { action: "branch-create", name: limited(input.name, 200), checkout: input.checkout };
    case "branch-switch": return { action: "branch-switch", name: limited(input.name, 200) };
    case "push": return { action: "push", remote: limited(input.remote, 200), set_upstream: input.set_upstream };
    case "merge": return { action: "merge", branch: limited(input.branch, 200) };
    case "pull": return { action: "pull" };
    case "resolve": return { action: "resolve", path: limited(input.path, 1000), content: input.content };
    case "merge-abort": return { action: "merge-abort" };
    case "commit-push": return { action: "commit-push", paths: input.paths.map(path => limited(path, 1000)), message: input.message, remote: limited(input.remote, 200) };
  }
}

function createActionScope(platform: GitPlatform) {
  const { services } = platform;
  const findWorkspace = async (asked?: string, fallback = false) => {
    const all = await platform.directories();
    const named = asked ? all.directories.find(item => item.workspace_id === asked) : undefined;
    const selected = named ?? (!asked || fallback ? all.directories.find(item => item.default) : undefined);
    if (!selected && asked && !fallback) throw gitRefusal("Workspace is no longer in the project", { key: "git.error.workspace-revoked" }, gitErrors.workspace_unavailable);
    return selected && { workspace_id: selected.workspace_id, name: selected.display_name, handle: selected.workspace_id };
  };
  const workspace = async (asked?: string, fallback = false) => {
    const current = await findWorkspace(asked, fallback);
    if (!current) throw gitRefusal("Project has no default folder", { key: "git.error.no-default-folder" });
    return current;
  };
  const read = async (query: WorkspaceGitQuery) => {
    const current = await workspace(query.workspace_id);
    const result = await inspectRepository(platform, query);
    if ((await workspace(query.workspace_id)).workspace_id !== current.workspace_id) throw gitRefusal("Workspace changed during the read", { key: "git.error.workspace-revoked" });
    return { workspace: current, result };
  };
  const readStatus = async (workspace_id: string) => {
    const { result } = await read({ workspace_id, kind: "status" });
    if (result.outcome !== "status") {
      return projectGit({
        phase: result.outcome === "not-a-repository" || result.outcome === "unavailable" ? result.outcome : "error", status: null,
        message: "message" in result ? result.message : gitSays("git.error.status-unreadable"),
        ...(result.outcome === "not-a-repository" && result.reason ? { reason: result.reason } : {}),
      });
    }
    const status = parsePorcelainStatus({ stdout: result.porcelain });
    if (status.head.kind !== "unborn" && result.head_commit) status.head = { ...status.head, commit: result.head_commit };
    return projectGit({ phase: "ready", status });
  };
  const savedKey = (result: GitReviewedResult) => JSON.stringify([result.workspace_id, result.operation_id]);
  const savedResults = () => platform.readJson<ArtifactReference>(RESULTS_KEY);
  const results = async (input: GitResultsInput) => {
    const current = await workspace(input.workspace_id);
    const page = await readIndexResults(platform, current.workspace_id, input);
    if ((await workspace(current.workspace_id)).workspace_id !== current.workspace_id) throw gitRefusal("Workspace changed during the read", { key: "git.error.workspace-revoked" });
    return { workspace: current, ...page };
  };
  const readSaved = (result: GitReviewedResult, references = savedResults()) => {
    const reference = references[savedKey(result)];
    if (!reference) return null;
    const artifact = services.outputs!.read(reference);
    if (!artifact || artifact.artifact_type_id !== GIT_RESULT_TYPE || artifact.schema_version !== GIT_RESULT_SCHEMA_VERSION) throw gitRefusal("Saved Git result is missing or unreadable", { key: "git.error.result-unreadable" });
    const payload = artifact.payload as unknown as GitReviewedResult;
    if (payload.workspace_id !== result.workspace_id || payload.operation_id !== result.operation_id || payload.review?.review_id !== result.review.review_id) throw gitRefusal("Saved Git result does not match its review", { key: "git.error.result-mismatch" });
    return { reference, version: artifact.version, result: payload, saved_at: artifact.created_at };
  };
  return { findWorkspace, workspace, read, readStatus, savedKey, savedResults, results, readSaved };
}

export function gitActionHandlers(context: PluginStartContext, platform: GitPlatform, pushes: GitPushNotices): ActionHandlerBinding[] {
  const services = context.services!;
  const scope = createActionScope(platform), pulls = gitPulls(platform), signing = gitSigning(platform), sends = gitPullSends(platform, pulls), fixes = gitPullFixes(platform, pulls), notes = gitPullNotes(platform, pulls, fixes, () => scope.workspace());
  const browsing = [projectDirectoryActions.get], reading = [...browsing, workspaceReadActions.file];
  // What Git's page and its list read, and what it prepares for the person's approval, names no dependencies: the platform would ask this plugin
  // about them again at every step, several times for each run of git, and everything else in the Host waits for each answer. That was most of the
  // time a refresh took. The calls stay checked: the project's folders are asked for before and after each read, and before and in the check of each
  // preparation, every run of git finds its folder anew, and the Host itself holds the caller to the owner and to the permissions. Only the directory
  // of actions no longer says beforehand that a Host has no project folders: the call does.
  let selectionSequence = 0;
  return [
    bindOwnerPluginAction(context, gitActions.inspect, async input => inspectRepository(platform, input), reading),
    bindOwnerPluginAction(context, gitActions.reconcileIndex, async input => reconcileIndex(platform, input), reading),
    bindOwnerPluginAction(context, gitActions.reconcileOperation, async input => reconcileOperation(platform, input), reading),
    bindOwnerPluginAction(context, gitActions.results, async input => {
      const value = await scope.results(input), references = scope.savedResults();
      return {
        ...value,
        items: value.items.map(result => {
          try { return { result, saved: scope.readSaved(result, references) }; }
          catch (error) {
            const text = gitFailureText(error, "git.error.result-unreadable");
            return { result, saved: null, unavailable: gitSays(text.text_key, text.text_args) };
          }
        }),
      };
    }),
    bindOwnerPluginAction(context, gitActions.saveResult, async (input, beforeWrite) => {
      const result = (await scope.results({ workspace_id: input.workspace_id, review_id: input.review_id })).items[0];
      if (!result) throw gitRefusal("No settled index result for this review", { key: "git.error.result-not-settled" });
      const existing = scope.readSaved(result);
      if (existing) return existing;
      await beforeWrite();
      const concurrent = scope.readSaved(result);
      if (concurrent) return concurrent;
      const published = services.outputs!.publish({
        port: "result", content: { kind: "inline", payload: JSON.parse(JSON.stringify(result)) },
        metadata: { title: cutWithEllipsis(`${result.review.action === "stage" ? "git add" : "git restore --staged"} · ${result.review.paths.join(", ")}`, 200), operation_id: result.operation_id, review_id: result.review.review_id },
      });
      const reference = { version_uuid: published.artifact.version_uuid };
      platform.remember(RESULTS_KEY, scope.savedKey(result), reference);
      return { reference, version: published.artifact.version, result, saved_at: published.artifact.created_at };
    }, browsing),
    bindOwnerPluginAction(context, gitActions.prepareIndex, async (input, beforeWrite) => {
      const current = await scope.workspace(input.workspace_id);
      return prepareIndexReview(platform, { ...input, workspace_id: current.workspace_id }, beforeWrite);
    }),
    bindOwnerPluginAction(context, gitActions.summary, async input => {
      const current = await scope.workspace(input.workspace_id), value = await scope.read({ workspace_id: current.workspace_id, kind: "summary" });
      if (value.result.outcome !== "summary") return { workspace: current, summary: null, message: "message" in value.result ? value.result.message : gitSays("git.error.status-unreadable") };
      return { workspace: current, summary: value.result, draft: commitDraft(value.result) };
    }),
    bindOwnerPluginAction(context, gitActions.conflict, async input => (await scope.read({ workspace_id: (await scope.workspace(input.workspace_id)).workspace_id, kind: "conflict", path: input.path })).result),
    bindOwnerPluginAction(context, gitActions.signingRead, async input => signing.view((await scope.workspace(input.workspace_id)).workspace_id)),
    bindOwnerPluginAction(context, gitActions.signingSet, async (input, beforeWrite) => {
      const { workspace_id } = await scope.workspace(input.workspace_id), { client } = await platform.writableFolder(workspace_id);
      await beforeWrite();
      await signing.set(client, workspace_id, input);
      return signing.view(workspace_id);
    }),
    bindOwnerPluginAction(context, gitActions.signingKnown, input => pulls.knowsKey(input.public_key)),
    bindOwnerPluginAction(context, gitActions.withdrawOperation, async (input, beforeWrite) => { await beforeWrite(); return { withdrawn: await platform.reviews().withdraw({ review_id: input.review_id }) }; }),
    bindOwnerPluginAction(context, gitActions.commitsHandOver, async (input, beforeWrite) => {
      const { workspace_id } = await scope.workspace(input.workspace_id);
      await beforeWrite();
      // One for each folder: the next one takes the place of one no page has taken.
      platform.remember(HANDED, workspace_id, { paths: input.paths, message: input.message } satisfies CommitHandover);
      // The page it is for may be on show already, with nothing to tell it: what waits is in what it reads again.
      context.services?.ui.invalidate();
      return { surface: GIT_PLUGIN_ID, item_id: handoverId(workspace_id) };
    }),
    bindOwnerPluginAction(context, gitActions.commitsTake, async (input, beforeWrite) => {
      const { workspace_id } = await scope.workspace(input.workspace_id), handed = platform.readJson<CommitHandover>(HANDED)[workspace_id] ?? null;
      if (!handed) return { handed };
      await beforeWrite();
      platform.forget(HANDED, workspace_id);
      return { handed };
    }),
    // Only of the folder Git's page opens on: pressed, any other one would lead to whatever has that number there.
    bindOwnerPluginAction(context, gitActions.pullsHere, async input => {
      const { workspace_id } = await scope.workspace(input.workspace_id);
      return { pull: (await scope.findWorkspace())?.workspace_id === workspace_id ? await pulls.here(workspace_id) : null };
    }),
    // These wait on GitHub, and name no dependencies either: what they call is checked as it is called.
    bindOwnerPluginAction(context, gitActions.pullsList, async input => pulls.list((await scope.workspace(input.workspace_id)).workspace_id)),
    bindOwnerPluginAction(context, gitActions.pullsRead, async input => pulls.read((await scope.workspace(input.workspace_id)).workspace_id, input.number)),
    bindOwnerPluginAction(context, gitActions.pullsDiscussion, async input => pulls.talk((await scope.workspace(input.workspace_id)).workspace_id, input.number)),
    bindOwnerPluginAction(context, gitActions.pullsFile, async input => pulls.file((await scope.workspace(input.workspace_id)).workspace_id, input.number, input.path, input.position)),
    bindOwnerPluginAction(context, gitActions.pullsCheck, input => pulls.check(input.id)),
    bindOwnerPluginAction(context, gitActions.pullsHandle, async (input, beforeWrite) => { await beforeWrite(); await pulls.handle(input.comment_id, input.handled); return { handled: input.handled }; }),
    bindOwnerPluginAction(context, gitActions.pullsFix, async (input, beforeWrite) => ({ fix: await fixes.start((await scope.workspace(input.workspace_id)).workspace_id, input.number, { kind: input.kind, target: input.target }, beforeWrite, input.plugin_id) }), browsing),
    bindOwnerPluginAction(context, gitActions.pullsFixes, async input => {
      const { workspace_id } = await scope.workspace(input.workspace_id), found = await pulls.remote(workspace_id);
      return { ...await fixes.list(workspace_id, input.number), notes: notes.on(found ? `${found.where.owner}/${found.where.repository}`.toLowerCase() : "", input.number) };
    }, browsing),
    bindOwnerPluginAction(context, gitActions.pullsFixStop, async (input, beforeWrite) => { await beforeWrite(); return fixes.stop(input.id); }),
    bindOwnerPluginAction(context, gitActions.notesRead, () => notes.view()),
    bindOwnerPluginAction(context, gitActions.notesReview, input => notes.offer(input.request_id)),
    bindOwnerPluginAction(context, gitActions.notesOpen, (input, beforeWrite) => notes.open(input, beforeWrite), browsing),
    bindOwnerPluginAction(context, gitActions.notesClose, async (_input, beforeWrite) => { await beforeWrite(); await notes.close(); return { on: false as const }; }),
    // Neither is the person's own call: the platform's at its time, and then the work itself, which `look` holds to its grant.
    bindActionHandler(gitActions.notesCheck, async () => ({ wake: await notes.check() })),
    bindActionHandler(gitActions.notesWake, async ({ started }) => { await notes.wake(started); return { looked: true as const }; }),
    bindActionHandler(gitActions.notesFind, (_input, caller) => notes.find(caller)),
    bindActionHandler(gitActions.notesLook, async (_input, caller) => { await notes.look(caller); return { looked: true as const }; }),
    bindOwnerPluginAction(context, gitActions.pullsAsk, async (input, beforeWrite) => {
      const { workspace_id } = await scope.workspace(input.workspace_id);
      await beforeWrite();
      return { send: await sends.ask(workspace_id, input.what) };
    }),
    bindOwnerPluginAction(context, gitActions.pullsSends, async input => ({ sends: await sends.list((await scope.workspace(input.workspace_id)).workspace_id, input.number ?? null), now: new Date().toISOString() })),
    bindOwnerPluginAction(context, gitActions.pullsSendOffer, input => sends.offer(input.request_id, input.draft)),
    bindOwnerPluginAction(context, gitActions.pullsSend, async (input, beforeWrite) => ({ send: await sends.send(input, beforeWrite) })),
    bindOwnerPluginAction(context, gitActions.pullsCheckSend, async input => ({ send: await sends.check(input.id, input.absent === true) })),
    bindOwnerPluginAction(context, gitActions.operations, async (input, _beforeWrite, caller) => {
      const current = await scope.workspace(input.workspace_id);
      // Why one did not go through can quote what a program of the repository printed: that is told to the person alone.
      const page = await readOperations(platform, current.workspace_id, input, caller.audience === "user" && caller.delegated_audience === undefined);
      if ((await scope.workspace(current.workspace_id)).workspace_id !== current.workspace_id) throw gitRefusal("Workspace changed during the read", { key: "git.error.workspace-revoked" });
      const references = scope.savedResults();
      return {
        workspace: current, ...page,
        items: page.items.map(record => {
          const reference = record.paths && references[JSON.stringify([current.workspace_id, record.operation_id])];
          const saved = reference && services.outputs!.read(reference);
          return saved ? { ...record, saved_version: saved.version } : record;
        }),
      };
    }),
    bindOwnerPluginAction(context, gitActions.prepareOperation, async (input, beforeWrite) => {
      const current = await scope.workspace(input.workspace_id);
      return prepareOperationReview(platform, pushes, { workspace_id: current.workspace_id, operation_id: input.operation_id, revision: input.revision, operation: gitOperation(input.operation) }, beforeWrite);
    }),
    bindOwnerPluginAction(context, gitActions.prepareRemoteOperation, async (input, beforeWrite) => {
      const current = await scope.workspace(input.workspace_id);
      return prepareOperationReview(platform, pushes, { workspace_id: current.workspace_id, operation_id: input.operation_id, revision: input.revision, operation: gitOperation(input.operation) }, beforeWrite);
    }),
    bindOwnerPluginAction(context, gitActions.pushesFollow, async (input, beforeWrite) => { await pushes.follow(input.operation, beforeWrite); return { followed: true as const }; }),
    bindOwnerPluginAction(context, gitActions.directoryList, async input => {
      const current = await scope.findWorkspace();
      if (!current) return titleDirectory([], input);
      const view = await scope.readStatus(current.workspace_id);
      if (view.phase === "error") throw gitRefusal("Git status could not be read", { key: "git.error.status-unreadable" }, gitErrors.read_failed);
      return titleDirectory([...pulls.directory(current.workspace_id), ...gitDirectorySections(view)], input);
    }),
    bindOwnerPluginAction(context, gitActions.state, async input => {
      const current = await scope.workspace(input.workspace_id, true), view = await scope.readStatus(current.workspace_id);
      const elsewhere = input.workspace_id !== undefined && (await scope.findWorkspace())?.workspace_id !== current.workspace_id;
      const saved = services.storage?.get("git-selection");
      const selected = typeof saved === "string" ? JSON.parse(saved) as GitSelected : null;
      return { workspace: current, ...(elsewhere ? { elsewhere: true as const } : {}), handed: Object.keys(platform.readJson<CommitHandover>(HANDED)), ...pageGitChanges(view, input), selected: view.phase === "ready" && selected?.workspace_id === current.workspace_id ? selected : null };
    }),
    bindOwnerPluginAction(context, gitActions.selectDiff, async (input, beforeWrite) => {
      const sequence = ++selectionSequence, path = parseFilePath(input.path);
      const { workspace: current, result } = await scope.read({ kind: "diff", workspace_id: input.workspace_id, path, side: input.side });
      if (result.outcome !== "diff") return { result };
      await beforeWrite();
      if (sequence !== selectionSequence) throw gitRefusal("Diff selection was superseded", { key: "git.error.diff-switched" });
      const published = services.outputs!.publish({
        port: "changeset", content: { kind: "inline", payload: {
          workspace: { workspace_id: current.workspace_id, name: current.name }, path,
          before_exists: result.before_exists, after_exists: result.after_exists, before: result.before, after: result.after,
          file_meta: { before_mode: result.before_mode, after_mode: result.after_mode, ...(result.previous_path ? { previous_path: [...result.previous_path] } : {}) },
          source: { kind: "comparison", comparison_id: result.revision },
        } },
      });
      const selected = {
        workspace_id: current.workspace_id, path, side: result.side, ...(result.previous_path ? { previous_path: result.previous_path } : {}),
        ...(result.before_mode && result.after_mode && result.before_mode !== result.after_mode ? { changed_mode: result.after_mode } : {}),
        revision: result.revision, version: published.artifact.version, reference: { version_uuid: published.artifact.version_uuid },
      };
      services.storage?.set("git-selection", JSON.stringify(selected));
      return { result, selected };
    }),
    bindOwnerPluginAction(context, gitActions.writersList, async input => listWriters(platform, input.workspace_id), browsing),
    bindOwnerPluginAction(context, gitActions.writersRemoved, (input, _beforeWrite, caller) => removedWriters(platform, input.workspace_id, caller)),
    bindOwnerPluginAction(context, gitActions.writersRemove, (input, beforeWrite, caller) => prepareWriterRemoval(platform, input, beforeWrite, caller), browsing),
    bindOwnerPluginAction(context, gitActions.writersPrepare, async (input, beforeWrite) => prepareWriter(platform, input, beforeWrite), browsing),
    bindOwnerPluginAction(context, gitActions.integrationRead, async input => readIntegration(platform, input), reading),
    bindOwnerPluginAction(context, gitActions.integrationPrepare, async (input, beforeWrite, caller) => prepareIntegration(platform, input, beforeWrite, caller), reading),
  ];
}
