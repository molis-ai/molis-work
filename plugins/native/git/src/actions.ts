import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindOwnerPluginAction, directoryList } from "@molis-ai/molis-work-plugin-sdk";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { gitActions, type GitSelected } from "./action-definitions.js";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { GitResultsInput } from "./action-schema.js";
import { parseFilePath, workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { parsePorcelainStatus } from "./porcelain.js";
import { gitDirectorySections, pageGitChanges, projectGit } from "./projection.js";
import { gitErrors, gitFailureText, gitRefusal } from "./errors.js";
import { gitSays } from "./review-text.js";
import { GIT_RESULT_SCHEMA_VERSION, GIT_RESULT_TYPE } from "./result.js";
import { gitPlatform, inspectRepository, prepareIndexReview, prepareOperationReview, readIndexResults, readOperations, reconcileIndex } from "./reviewed-actions.js";
import type { GitOperation, GitReviewedResult, WorkspaceGitQuery, WorkspaceGitSummary } from "./types.js";
import { removedWriters, listWriters, prepareIntegration, prepareWriter, prepareWriterRemoval, readIntegration, readIntegrationResults } from "./writers.js";

/** How a file changed, as Git's status letter names it, in Git's own words (a letter Git adds later reads as an update). */
const STATUS_KEYS: Readonly<Record<string, string>> = {
  A: "git.commit.draft.status.added", M: "git.commit.draft.status.modified", D: "git.commit.draft.status.deleted",
  R: "git.commit.draft.status.renamed", C: "git.commit.draft.status.copied", T: "git.commit.draft.status.type-changed",
};
const statusWord = (status: string) => gitSays(STATUS_KEYS[status] ?? "git.commit.draft.status.other");
/** A starting point the person edits, in their language: a title from what is staged and one line per file. Never sent on its own. */
function commitDraft(summary: WorkspaceGitSummary): string {
  const files = summary.staged;
  if (summary.merging_from) return gitSays("git.commit.draft.title-merge", { branch: summary.merging_from });
  if (!files.length) return "";
  const base = (file: string) => file.slice(file.lastIndexOf("/") + 1), folders = new Set(files.map(file => file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ""));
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
    case "branch-create": return { action: "branch-create", name: limited(input.name, 200), checkout: input.checkout };
    case "branch-switch": return { action: "branch-switch", name: limited(input.name, 200) };
    case "push": return { action: "push", remote: limited(input.remote, 200), set_upstream: input.set_upstream };
    case "pr-create": return { action: "pr-create", base: limited(input.base, 200), title: input.title, body: input.body, draft: input.draft };
    case "merge": return { action: "merge", branch: limited(input.branch, 200) };
    case "pull": return { action: "pull" };
    case "resolve": return { action: "resolve", path: limited(input.path, 1000), content: input.content };
    case "merge-abort": return { action: "merge-abort" };
  }
}

export function gitActionHandlers(context: PluginStartContext): ActionHandlerBinding[] {
  const services = context.services!;
  const platform = gitPlatform(context);
  const browsing = [projectDirectoryActions.get];
  const reading = [...browsing, workspaceReadActions.file];
  let selectionSequence = 0;
  /**
   * The project folder a call names, or the project's default directory when it names none (SSC-17): the page keeps which folder it
   * shows and says so. With `fallback`, a folder that has left the project reads as the default directory instead of refusing.
   */
  const findWorkspace = async (asked?: string, fallback = false) => {
    const all = await platform.directories();
    const named = asked ? all.directories.find(item => item.workspace_id === asked) : undefined;
    const selected = named ?? (!asked || fallback ? all.directories.find(item => item.default) : undefined);
    // A folder that has left the project is unavailable, in Git's words, as a review's folder is (`reviewed-actions.ts`).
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
      return projectGit({ phase: result.outcome === "not-a-repository" ? "not-a-repository" : "error", status: null,
        message: "message" in result ? result.message : gitSays("git.error.status-unreadable"),
        ...(result.outcome === "not-a-repository" && result.reason ? { reason: result.reason } : {}) });
    }
    const status = parsePorcelainStatus({ stdout: result.porcelain });
    if (status.head.kind !== "unborn" && result.head_commit) status.head = { ...status.head, commit: result.head_commit };
    return projectGit({ phase: "ready", status });
  };
  const savedResults = () => {
    const saved = services.storage?.get("git-results");
    return typeof saved === "string" ? JSON.parse(saved) as Record<string, ArtifactReference> : {};
  };
  const key = (result: GitReviewedResult) => JSON.stringify([result.workspace_id, result.operation_id]);
  const results = async (input: GitResultsInput) => {
    const current = await workspace(input.workspace_id);
    const page = await readIndexResults(platform, current.workspace_id, input);
    if ((await workspace(current.workspace_id)).workspace_id !== current.workspace_id) throw gitRefusal("Workspace changed during the read", { key: "git.error.workspace-revoked" });
    return { workspace: current, ...page };
  };
  const readSaved = (result: GitReviewedResult, references = savedResults()) => {
    const reference = references[key(result)];
    if (!reference) return null;
    const artifact = services.outputs!.read(reference);
    if (!artifact || artifact.artifact_type_id !== GIT_RESULT_TYPE || artifact.schema_version !== GIT_RESULT_SCHEMA_VERSION) throw gitRefusal("Saved Git result is missing or unreadable", { key: "git.error.result-unreadable" });
    const payload = artifact.payload as unknown as GitReviewedResult;
    if (payload.workspace_id !== result.workspace_id || payload.operation_id !== result.operation_id || payload.review?.review_id !== result.review.review_id) throw gitRefusal("Saved Git result does not match its review", { key: "git.error.result-mismatch" });
    return { reference, version: artifact.version, result: payload, saved_at: artifact.created_at };
  };
  return [
    // The repository read every caller shares (was the Host's projects.workspace.git.inspect).
    bindOwnerPluginAction(context, gitActions.inspect, async input => inspectRepository(platform, input), reading),
    bindOwnerPluginAction(context, gitActions.reconcileIndex, async input => reconcileIndex(platform, input), reading),
    bindOwnerPluginAction(context, gitActions.results, async input => {
      const value = await results(input), references = savedResults();
      return { ...value, items: value.items.map(result => {
        try { return { result, saved: readSaved(result, references) }; }
        catch (error) {
          const text = gitFailureText(error, "git.error.result-unreadable");
          return { result, saved: null, unavailable: gitSays(text.text_key, text.text_args) };
        }
      }) };
    }, browsing),
    bindOwnerPluginAction(context, gitActions.saveResult, async (input, beforeWrite) => {
      const value = await results({ workspace_id: input.workspace_id, review_id: input.review_id });
      const result = value.items[0];
      if (!result) throw gitRefusal("No settled index result for this review", { key: "git.error.result-not-settled" });
      const existing = readSaved(result);
      if (existing) return existing;
      await beforeWrite();
      const concurrent = readSaved(result);
      if (concurrent) return concurrent;
      const published = services.outputs!.publish({ port: "result", content: { kind: "inline", payload: JSON.parse(JSON.stringify(result)) },
        // The saved result's name is the command and the files it was about: data, the same in every language.
        metadata: { title: cutWithEllipsis(`${result.review.action === "stage" ? "git add" : "git restore --staged"} · ${result.review.paths.join(", ")}`, 200), operation_id: result.operation_id, review_id: result.review.review_id } });
      const reference = { version_uuid: published.artifact.version_uuid };
      services.outputs!.retain(reference);
      services.storage!.set("git-results", JSON.stringify({ ...savedResults(), [key(result)]: reference }));
      return { reference, version: published.artifact.version, result, saved_at: published.artifact.created_at };
    }, browsing),
    bindOwnerPluginAction(context, gitActions.prepareIndex, async (input, beforeWrite) => {
      const current = await workspace(input.workspace_id);
      return prepareIndexReview(platform, { ...input, workspace_id: current.workspace_id }, beforeWrite);
    }, reading),
    // Source control: commit, branch, push and PR, each prepared against the repository as the person saw it and run only after review.
    bindOwnerPluginAction(context, gitActions.summary, async input => {
      const current = await workspace(input.workspace_id), value = await read({ workspace_id: current.workspace_id, kind: "summary" });
      if (value.result.outcome !== "summary") return { workspace: current, summary: null, message: "message" in value.result ? value.result.message : gitSays("git.error.status-unreadable") };
      return { workspace: current, summary: value.result, draft: commitDraft(value.result) };
    }, reading),
    bindOwnerPluginAction(context, gitActions.prSupport, async input => {
      const current = await workspace(input.workspace_id);
      return (await read({ workspace_id: current.workspace_id, kind: "pr-support" })).result;
    }, reading),
    // A file a merge or pull left conflicted, markers included, so the person can pick and edit before resolving.
    bindOwnerPluginAction(context, gitActions.conflict, async (input) => {
      const current = await workspace(input.workspace_id);
      return (await read({ workspace_id: current.workspace_id, kind: "conflict", path: input.path })).result;
    }, reading),
    bindOwnerPluginAction(context, gitActions.operations, async input => {
      const current = await workspace(input.workspace_id);
      const page = await readOperations(platform, current.workspace_id, input);
      if ((await workspace(current.workspace_id)).workspace_id !== current.workspace_id) throw gitRefusal("Workspace changed during the read", { key: "git.error.workspace-revoked" });
      const references = savedResults();
      return { workspace: current, ...page, items: page.items.map(record => {
        const reference = record.paths && references[JSON.stringify([current.workspace_id, record.operation_id])];
        const saved = reference && services.outputs!.read(reference);
        return saved ? { ...record, saved_version: saved.version } : record;
      }) };
    }, browsing),
    bindOwnerPluginAction(context, gitActions.prepareOperation, async (input, beforeWrite) => {
      const current = await workspace(input.workspace_id);
      return prepareOperationReview(platform, { workspace_id: current.workspace_id, operation_id: input.operation_id, revision: input.revision, operation: gitOperation(input.operation) }, beforeWrite);
    }, reading),
    bindOwnerPluginAction(context, gitActions.directoryList, async ({ limit }) => {
      const current = await findWorkspace();
      if (!current) return directoryList([], limit);
      const view = await readStatus(current.workspace_id);
      if (view.phase === "error") throw gitRefusal("Git status could not be read", { key: "git.error.status-unreadable" }, gitErrors.read_failed);
      return directoryList(gitDirectorySections(view), limit);
    }, browsing),
    bindOwnerPluginAction(context, gitActions.state, async input => {
      const current = await workspace(input.workspace_id, true), view = await readStatus(current.workspace_id);
      const saved = services.storage?.get("git-selection");
      const selected = typeof saved === "string" ? JSON.parse(saved) as GitSelected : null;
      return { workspace: current, ...pageGitChanges(view, input), selected: view.phase === "ready" && selected?.workspace_id === current.workspace_id ? selected : null };
    }, reading),
    bindOwnerPluginAction(context, gitActions.selectDiff, async (input, beforeWrite) => {
      const sequence = ++selectionSequence;
      const path = parseFilePath(input.path);
      const { workspace: current, result } = await read({ kind: "diff", workspace_id: input.workspace_id, path, side: input.side });
      if (result.outcome !== "diff") return { result };
      await beforeWrite();
      if (sequence !== selectionSequence) throw gitRefusal("Diff selection was superseded", { key: "git.error.diff-switched" });
      // Opened again unchanged, it is the copy already kept: looking at a file never piles up versions of it.
      const last = services.storage?.get("git-selection"), kept = typeof last === "string" ? JSON.parse(last) as GitSelected : null;
      if (kept && kept.workspace_id === current.workspace_id && kept.side === result.side && kept.revision === result.revision
        && kept.path.join("/") === path.join("/") && services.outputs!.read(kept.reference)) return { result, selected: kept };
      const published = services.outputs!.publish({ port: "changeset", content: { kind: "inline", payload: {
        workspace: { workspace_id: current.workspace_id, name: current.name }, path,
        before_exists: result.before_exists, after_exists: result.after_exists, before: result.before, after: result.after,
        file_meta: { before_mode: result.before_mode, after_mode: result.after_mode, ...(result.previous_path ? { previous_path: [...result.previous_path] } : {}) },
        source: { kind: "comparison", comparison_id: result.revision },
      } } });
      const selected = { workspace_id: current.workspace_id, path, side: result.side, ...(result.previous_path ? { previous_path: result.previous_path } : {}),
        ...(result.before_mode && result.after_mode && result.before_mode !== result.after_mode ? { changed_mode: result.after_mode } : {}),
        revision: result.revision, version: published.artifact.version, reference: { version_uuid: published.artifact.version_uuid } };
      services.storage?.set("git-selection", JSON.stringify(selected));
      return { result, selected };
    }, reading),
    // Parallel writers, for a plugin that runs rounds: its writers' directories and bringing a child's result back.
    bindOwnerPluginAction(context, gitActions.writersList, async input => listWriters(platform, input.workspace_id), browsing),
    bindOwnerPluginAction(context, gitActions.writersRemoved, (input, _beforeWrite, caller) => removedWriters(platform, input.workspace_id, caller)),
    bindOwnerPluginAction(context, gitActions.writersRemove, (input, beforeWrite, caller) => prepareWriterRemoval(platform, input, beforeWrite, caller), browsing),
    bindOwnerPluginAction(context, gitActions.writersPrepare, async (input, beforeWrite) => prepareWriter(platform, input, beforeWrite), browsing),
    bindOwnerPluginAction(context, gitActions.integrationRead, async input => readIntegration(platform, input), reading),
    bindOwnerPluginAction(context, gitActions.integrationPrepare, async (input, beforeWrite, caller) => prepareIntegration(platform, input, beforeWrite, caller), reading),
    bindOwnerPluginAction(context, gitActions.integrationResults, async (input, _beforeWrite, caller) => readIntegrationResults(platform, input.workspace_id, caller), browsing),
  ];
}
