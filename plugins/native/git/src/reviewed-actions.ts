import { createHash } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { directoryReadOnly, projectDirectoryActions, type ProjectDirectory } from "@molis-ai/molis-work-contracts/modules/projects";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginVcsClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { PluginFileChangesReviewDocument, PluginReviewRecord, PluginReviewsClient } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { GitIndexInput, GitOperationInput, GitOperationsInput, GitResultsInput } from "./action-schema.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { pageByKey } from "./pagination.js";
import { gitErrors, gitFailureText, gitRefusal, vcsUnavailable } from "./errors.js";
import { indexDocument, inspectGitIndex, prepareGitIndex } from "./index-review.js";
import { prepareGitOperation, readConflictFile, readGitSummary, readPullRequestSupport } from "./operations.js";
import { readStatusOrDiff } from "./repository.js";
import type { WriterIntegrationSource, GitOperationRecord, GitReviewedResult, WorkspaceGitQuery, WorkspaceGitResult } from "./types.js";
import { notRepository, type GitReadContext } from "./vcs.js";
import { indexResultKey } from "./say.js";
import { gitSays } from "./review-text.js";

/**
 * What a review's `proposal_fingerprint` carries: a digest of everything the proposal was prepared from. The platform takes at most 512
 * characters, and the proposal itself (the input, the files, the fields) is longer than that for any real change.
 */
export const proposalFingerprint = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * A folder that is not made yet, or where the executor does not run: a calm answer (non-Git folders such as `outputs/personal` too), in Git's
 * words in the current language.
 */
const notMade = () => ({ outcome: "not-a-repository", message: gitSays("git.error.not-made") } as const);
const answerNotRepository = () => ({ outcome: "not-a-repository", message: gitSays("git.error.not-repository") } as const);

/** The private storage keys Git keeps its operations' own words under (moved out of the Home's `git-operation-details.json`, 109-2). */
const DETAILS = "git-operation-details", META = "git-operation-meta";
export const operationMetaKey = (kind: string, operationId: string): string => JSON.stringify([kind, operationId]);
interface OperationMeta { worktree_id?: string; tool: string; action_text?: OwnedTextRef; caller_install_id?: string; source?: WriterIntegrationSource }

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
  return { services, directories, folderOf, vcs, readContext, reviews, writableFolder, readJson, remember, rememberOnce };
}
export type GitPlatform = ReturnType<typeof gitPlatform>;

/** The repository read (`git.inspect@1`), for every caller: a folder that is not a repository answers so, never an error. */
export async function inspectRepository(platform: GitPlatform, query: WorkspaceGitQuery): Promise<WorkspaceGitResult> {
  const row = await platform.folderOf(query.workspace_id);
  if (!row) return { outcome: "denied", message: gitSays("git.error.workspace-revoked") };
  if (row.state !== "ok") return query.kind === "status" ? { ...notMade(), reason: "directory_not_created" } : notMade();
  const client = platform.vcs();
  if (!client || !await client.available("git")) return answerNotRepository();
  const context = platform.readContext(client);
  if (query.kind === "status" || query.kind === "diff") return readStatusOrDiff(context, query);
  // Where committing, branching, pushing or a PR starts from; reads only.
  try {
    return query.kind === "summary" ? await readGitSummary(context, query.workspace_id) : query.kind === "conflict" ? await readConflictFile(context, query.workspace_id, query.path)
      : await readPullRequestSupport(context, query.workspace_id);
  } catch (error) {
    if (notRepository(error)) return answerNotRepository();
    const text = gitFailureText(error, "git.error.read-failed");
    return { outcome: "error", message: gitSays(text.text_key, text.text_args) };
  }
}

/** Staging: a review a person approves, of kind `git-index`; the write happens only in its execution, through the platform. */
export async function prepareIndexReview(platform: GitPlatform, input: GitIndexInput, beforeWrite: () => Promise<void>) {
  const { row, client } = await platform.writableFolder(input.workspace_id);
  const prepared = await prepareGitIndex(platform.readContext(client), input);
  await beforeWrite();
  const document = indexDocument(input.action, row.display_name ?? "当前仓库", prepared);
  const ticket = await platform.reviews().prepare({ kind: "git-index", operation_id: input.operation_id, workspace_id: input.workspace_id, document,
    proposal_fingerprint: proposalFingerprint([input, prepared.index, prepared.files]) }, {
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
  return { ...ticket, paths: prepared.paths };
}

/**
 * Commit, branch, push, PR, merge, pull and abort: prepared against the repository as the person saw it, run only as the review shows.
 * What each produced is kept in Git's private storage beside the review, since a receipt only says whether it happened. A conflict
 * resolution writes a file, so its card is a file-changes card of kind `git-index` (listed with the operations by its words).
 */
export async function prepareOperationReview(platform: GitPlatform, input: GitOperationInput, beforeWrite: () => Promise<void>) {
  const { client } = await platform.writableFolder(input.workspace_id);
  const prepared = await prepareGitOperation(platform.readContext(client), input.workspace_id, input.revision, input.operation);
  await beforeWrite();
  const kind = prepared.document ? "git-index" : "git-operation";
  const metaKey = operationMetaKey(kind, input.operation_id);
  const document = prepared.document ?? { shape: "operation" as const, action_text: prepared.action_text,
    ...(prepared.boundary_text ? { boundary_text: prepared.boundary_text } : {}), fields: prepared.fields };
  const ticket = await platform.reviews().prepare({ kind, operation_id: input.operation_id, workspace_id: input.workspace_id, document,
    proposal_fingerprint: proposalFingerprint([input, prepared.tool, prepared.action_text, prepared.boundary_text, prepared.fields]) }, {
    async check({ vcs }) {
      const { client } = await platform.writableFolder(input.workspace_id, vcs);
      await prepared.check(client);
    },
    async execute({ vcs }) {
      if (!vcs) throw vcsUnavailable();
      await platform.writableFolder(input.workspace_id);
      const detail = await prepared.execute(vcs);
      try { platform.remember(DETAILS, metaKey, detail); } catch { /* the operation happened; only its description is missing */ }
    },
  });
  // Write metadata only after `reviews().prepare` accepts the operation (S-50): a conflicting operation_id never overwrites another record.
  platform.rememberOnce(META, metaKey, { tool: prepared.tool, action_text: prepared.action_text } satisfies OperationMeta);
  return ticket;
}

const RESOLVE_KEY = "git.review.resolve.action";
const isResolve = (record: PluginReviewRecord) => record.document.action_text && "key" in record.document.action_text && record.document.action_text.key === RESOLVE_KEY;

const reviewKey = (record: PluginReviewRecord) => record.requested_at + "/" + record.review_id;

const indexAction = (record: PluginReviewRecord): "stage" | "unstage" =>
  "key" in record.document.action_text && record.document.action_text.key === "git.review.unstage.action" ? "unstage" : "stage";

/** What became of each Git operation in a folder, staging included, from the platform's review queue and Git's own words for each. */
export async function readOperations(platform: GitPlatform, workspaceId: string, request: GitOperationsInput): Promise<Page<GitOperationRecord>> {
  const reviews = platform.reviews(), meta = platform.readJson<OperationMeta>(META), details = platform.readJson<OwnedTextRef>(DETAILS);
  const records = await reviews.list({ workspace_id: workspaceId });
  const page = pageByKey(records.filter(record => (record.kind === "git-operation" || record.kind === "git-index")
    && (request.operation_id === undefined || record.operation_id === request.operation_id)), request, reviewKey, "descending");
  return { ...page, items: page.items.map(record => {
    const key = operationMetaKey(record.kind, record.operation_id);
    const own = meta[key], detail = details[key], staging = record.kind === "git-index" && !isResolve(record);
    return { operation_id: record.operation_id, review_id: record.review_id,
      tool: own?.tool ?? (staging ? `git-${indexAction(record)}` : record.kind === "git-index" ? "git-resolve" : "git-operation"),
      ...(staging && record.document.shape === "file-changes" ? { paths: record.document.files.map(file => file.path) } : {}),
      summary_text: own?.action_text ?? record.document.action_text, outcome: record.outcome,
      ...(record.outcome === "succeeded" && detail ? { detail_text: detail } : {}), ...(record.failure ? { failure: record.failure } : {}),
      requested_at: record.requested_at, decided_by: record.decided_by, decided_at: record.decided_at };
  }) };
}

/** Settled stage and unstage reviews of a folder; waiting, running or unknown ones are not listed. */
export async function readIndexResults(platform: GitPlatform, workspaceId: string, request: GitResultsInput): Promise<Page<GitReviewedResult>> {
  const records = await platform.reviews().list({ kind: "git-index", workspace_id: workspaceId });
  const settled = records.filter((record): record is PluginReviewRecord & { document: PluginFileChangesReviewDocument } =>
    record.document.shape === "file-changes" && !isResolve(record) && !["pending", "running", "unknown"].includes(record.outcome)
    && (request.review_id === undefined || request.review_id === record.review_id));
  const page = pageByKey(settled, request, record => reviewKey(record), "descending");
  return { ...page, items: page.items.map(record => {
    const action = indexAction(record);
    const outcome = record.outcome === "succeeded" ? "succeeded" : record.outcome === "denied" ? "denied" : record.outcome === "cancelled" ? "cancelled" : "failed";
    // The key of Git's sentence for how it ended, which the page draws in the viewer's language (`indexResultKey`), never the sentence.
    const summary = indexResultKey(outcome, action, Boolean(record.reconciliation));
    return { workspace_id: workspaceId, operation_id: record.operation_id, outcome, summary,
      review: { review_id: record.review_id, action, paths: record.document.files.map(file => file.path), requested_at: record.requested_at, decided_by: record.decided_by, decided_at: record.decided_at,
        ...(record.failure ? { failure: record.failure } : {}), ...(record.reconciliation ? { reconciliation: { ...record.reconciliation } } : {}) } };
  }) };
}

/** What an uncertain staging review left in the index now: evidence for a person, never proof of who wrote it. */
export async function reconcileIndex(platform: GitPlatform, input: { review_id: string; operation_id: string; workspace_id: string }) {
  const record = (await platform.reviews().list({ kind: "git-index", workspace_id: input.workspace_id })).find(item => item.review_id === input.review_id);
  if (!record || record.document.shape !== "file-changes" || isResolve(record)
    || record.workspace_id !== input.workspace_id || record.operation_id !== input.operation_id) {
    throw gitRefusal("Index review not found or has the wrong shape", { key: "git.error.not-index-review" });
  }
  const client = platform.vcs();
  if (!client) throw gitRefusal("Git is unavailable for this workspace", { key: "git.error.not-repository" }, gitErrors.not_a_repository);
  return inspectGitIndex(platform.readContext(client), record.workspace_id, { files: record.document.files });
}

export { META as GIT_OPERATION_META_KEY };
export type { OperationMeta };
