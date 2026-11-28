import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentReviewQueue, ProloguePluginOperationPort } from "@molis-ai/molis-work-service-agent-host";
import { pluginOperationOf, reviewProposalVersion } from "@molis-ai/molis-work-service-agent-host";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { pluginNameText } from "./plugin-reviews-service.js";
import { holdingWhile } from "./folder-busy.js";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { directoryInputOnly, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { prepareGitIndexCapability, prepareGitOperationCapability, readGitOperationsCapability, readGitResultsCapability, type GitOperationRecord, type GitReviewedResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MolisWorkLocalHost } from "./project-host.js";
import { prepareGitOperation } from "./workspace-git-operations.js";
import { prepareGitIndex } from "./workspace-git-index.js";
import { reviewAuthority } from "./plugin-callers.js";

const workspaceGitErrors = defineErrorCodes("workspace_git", {
  /** The workspace the call names is no longer authorized for this project (or its folder no longer matches). */
  workspace_unavailable: "unavailable",
  /** The project's default output directory is not made yet, so there is no repository to stage or commit in. */
  not_a_repository: "invalid",
});

/**
 * Interim until the coordinator moves these entries into the Git plugin (batch 109-2, design §2(c)): the Host still asks the platform's
 * generic reviewed-operation port, with a document in one of the two platform shapes. Texts are the asking plugin's own keys under its
 * `review.` prefix (`git.review.*` in Git's language files); the key prefix is derived from the caller, never written here.
 */
export function askerText(caller: HostPluginCaller, name: string): OwnedTextRef {
  return { owner: caller.plugin_id, key: `${caller.plugin_id.slice(caller.plugin_id.lastIndexOf(".") + 1)}.review.${name}` };
}
/** The asking plugin's declared title for a kind, from its own Manifest (`reviews.kinds`). */
export function askerTitle(caller: HostPluginCaller, kind: string): OwnedTextRef {
  const declared = caller.declaration.manifest.reviews?.kinds.find(entry => entry.kind === kind);
  return declared ? { owner: caller.plugin_id, key: declared.title_text.key } : { literal: kind };
}
/** Where an operation runs and what the asking installation declared about its kind, for the generic port. */
export function hostOperation(caller: HostPluginCaller, kind: string, operationId: string, workspace: ProjectWorkspaceRef, extra: { source_run?: { session_id: string; run_id: string; subagent_id?: string }; quiet?: readonly string[] } = {}) {
  const declared = caller.declaration.manifest.reviews?.kinds.find(entry => entry.kind === kind);
  return { operation_id: operationId, workspace_id: workspace.workspace_id, kind, writes_workspace: declared?.writes_workspace ?? true, directory: workspace.canonical_path,
    plugin_text: pluginNameText(caller.declaration.manifest),
    ...(extra.quiet?.length ? { quiet_directories: [...extra.quiet] } : {}),
    ...(declared?.reconcile_action ? { reconcile_action: { capability_id: declared.reconcile_action.capability_id, version: declared.reconcile_action.version } } : {}),
    ...(extra.source_run ? { source_run: extra.source_run } : {}) };
}

export interface WorkspaceGitActionPorts {
  readonly localHost: MolisWorkLocalHost;
  /** Where the description of what each operation produced is kept (`git-operation-details.json`). */
  readonly homeDirectory: string;
  /** Starts the Agent runtime on first use; its reviewed-operation port, once wired. */
  operations(): Promise<ProloguePluginOperationPort | undefined>;
  /** The Host review queue, once the Agent runtime has started. */
  reviews(): Promise<AgentReviewQueue>;
  /** The project's authorized workspaces. */
  workspaces(projectId: string): Promise<readonly ProjectWorkspaceRef[]>;
  /** The project's output directory, the only folder Git writes in (SSC-15). */
  output(projectId: string): Promise<ProjectWorkspaceRef | null>;
  /** Whether the folder is on disk: a default output directory is made the first time something writes or runs there. Absent, it always is. */
  made?(projectId: string, workspaceId: string): Promise<boolean>;
}

const notWired = () => new ActionError("actions.connection_required", "Git 宿主审查执行方尚未接通");
/** The asking plugin's title words for the operations that have one (`<prefix>.review.<name>`); the others are named by their summary. */
const OPERATION_TITLES: Record<string, string> = { "git-commit": "commit", "git-branch-create": "new-branch", "git-branch-switch": "switch-branch", "git-push": "push", "git-pr-create": "create-pr" };

/**
 * The platform's workspace Git service as four plugin-only actions (PG-035): staging and the other Git operations start a Host review a person
 * approves, under the calling installation's `review:<kind>` (PG-009, S-50); the two reads list what became of them.
 */
export function registerWorkspaceGitActions(ports: WorkspaceGitActionPorts): () => void {
  const verifiedWorkspace = async (projectId: string, workspaceId: string, refusal: string) => {
    const workspace = (await ports.workspaces(projectId)).find(item => item.workspace_id === workspaceId && item.realpath_verified);
    if (!workspace) throw workspaceGitErrors.workspace_unavailable(refusal);
    return workspace;
  };
  // Git writes only in the output: an input-only folder is read, never staged, committed, branched or pushed in (SSC-15). It is checked
  // when the review is prepared and again right before an approved one runs, so a folder made input-only in between is refused then.
  const writable = async (projectId: string, workspaceId: string) => {
    if ((await ports.output(projectId))?.workspace_id !== workspaceId) throw directoryInputOnly(workspaceId);
    // A default output directory not made yet holds no repository: answered before git runs, and nothing makes it (§3 「碰磁盘的调用方」).
    if (ports.made && !await ports.made(projectId, workspaceId)) throw workspaceGitErrors.not_a_repository("这个文件夹还没有建立，不是 Git 仓库");
  };
  const writing = (projectId: string, workspaceId: string, prepared: { check(): Promise<void>; execute(assertCurrent: () => void): Promise<unknown> }) => ({
    async check() { await writable(projectId, workspaceId); await prepared.check(); },
    async execute(assertCurrent: () => void) { await writable(projectId, workspaceId); assertCurrent(); await prepared.execute(assertCurrent); },
  });

  const unregisterIndex = ports.localHost.registerAction(prepareGitIndexCapability, async (project, input, invocation) => {
    const reviews = await ports.operations();
    if (!reviews) throw notWired();
    const authority = reviewAuthority(invocation.plugin, "git-index"), caller = invocation.plugin!;
    const workspace = await verifiedWorkspace(project.project_id, input.workspace_id, "工作区已取消授权");
    await writable(project.project_id, input.workspace_id);
    const prepared = await prepareGitIndex(input, () => ports.workspaces(project.project_id));
    await invocation.beforeEffect();
    const operation = hostOperation(caller, "git-index", input.operation_id, workspace), written = writing(project.project_id, input.workspace_id, prepared);
    const request = await reviews.prepare({ project_id: project.project_id, operation,
      proposal_fingerprint: reviewProposalVersion({ input, root: workspace.canonical_path, files: prepared.files }),
      document: { kind: "file-changes", title_text: askerTitle(caller, "git-index"), action_text: askerText(caller, input.action === "stage" ? "stage-fixed" : "unstage-to-head"),
        boundary_text: askerText(caller, "index-boundary"), before_label_text: askerText(caller, "index-before"), after_label_text: askerText(caller, "index-after"),
        fields: [{ label_text: askerText(caller, "destination-directory"), value: workspace.display_name ?? workspace.canonical_path }], files: prepared.files } },
      { ...written, execute: holdingWhile(ports.homeDirectory, operation, written.execute), authority });
    return { review_id: request.review_id };
  });

  // Commit, branch, push and PR: prepared against the repository as the person saw it, run only as the review shows.
  // What each produced is kept beside the review, since a receipt only says whether it happened.
  const detailsFile = path.join(ports.homeDirectory, "git-operation-details.json");
  const readDetails = async (): Promise<Record<string, string>> => { try { return JSON.parse(await readFile(detailsFile, "utf8")); } catch { return {}; } };
  // Operations approved together finish together: saves run one after another, so each reads what the one before it wrote and
  // none renames the temporary file from under another.
  let saving: Promise<void> = Promise.resolve();
  const saveDetail = (key: string, detail: string, assertCurrent: () => void) => {
    const save = saving.then(async () => {
      const next = { ...await readDetails(), [key]: detail }, temporary = detailsFile + "." + process.pid + ".tmp";
      try { assertCurrent(); await writeFile(temporary, JSON.stringify(next)); assertCurrent(); await rename(temporary, detailsFile); }
      finally { await rm(temporary, { force: true }); }
    });
    saving = save.catch(() => undefined);
    return save;
  };
  const unregisterOperation = ports.localHost.registerAction(prepareGitOperationCapability, async (project, input, invocation) => {
    const reviews = await ports.operations();
    if (!reviews) throw notWired();
    const authority = reviewAuthority(invocation.plugin, "git-operation"), caller = invocation.plugin!;
    // The action's schema refuses it first; kept here for whoever reaches this handler another way.
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(input.operation_id)) throw new ActionError("actions.input_invalid", "Git 操作标识无效");
    const workspace = await verifiedWorkspace(project.project_id, input.workspace_id, "工作区已取消授权");
    await writable(project.project_id, input.workspace_id);
    const prepared = await prepareGitOperation(workspace, input.revision, input.operation);
    // The caller's authority is checked again right before the review is created, as for staging.
    await invocation.beforeEffect();
    const titled = OPERATION_TITLES[prepared.tool];
    const operation = hostOperation(caller, "git-operation", input.operation_id, workspace);
    const request = await reviews.prepare({ project_id: project.project_id, operation,
      proposal_fingerprint: reviewProposalVersion({ input, root: workspace.canonical_path }),
      document: { kind: "operation", title_text: askerTitle(caller, "git-operation"), action_text: titled ? askerText(caller, titled) : { literal: prepared.summary },
        fields: [...titled ? [{ label_text: { literal: "摘要" } as OwnedTextRef, value: prepared.summary }] : [], ...prepared.fields.map(field => ({ label_text: { literal: field.label } as OwnedTextRef, value: field.value }))] } },
      { authority, ...((written) => ({ ...written, execute: holdingWhile(ports.homeDirectory, operation, written.execute) }))(writing(project.project_id, input.workspace_id, { check: prepared.check, async execute(assertCurrent) {
        const detail = await prepared.execute(assertCurrent);
        try { await saveDetail(`${project.project_id}:${input.operation_id}`, detail, assertCurrent); } catch { /* the operation happened; only its description is missing */ }
      } })) });
    return { review_id: request.review_id };
  });

  const unregisterOperations = ports.localHost.registerAction(readGitOperationsCapability, async (project, input) => {
    const queue = await ports.reviews();
    await verifiedWorkspace(project.project_id, input.workspace_id, "工作区已取消授权，不能读取操作结果");
    await queue.refresh(project.project_id);
    const details = await readDetails(), records: GitOperationRecord[] = [];
    for (const request of queue.list(project.project_id)) {
      const operation = pluginOperationOf(request);
      if (operation?.kind !== "git-operation" || operation.workspace_id !== input.workspace_id || request.document.kind !== "operation") continue;
      const receipt = queue.receipt(request.review_id);
      const outcome: GitOperationRecord["outcome"] = !receipt ? "unknown" : receipt.effect_uncertain ? "unknown" : receipt.status === "pending" ? "pending"
        : receipt.status === "rejected" ? "denied" : receipt.status === "cancelled" ? "cancelled" : receipt.status === "expired" ? "expired"
        : receipt.effect_settled ? "succeeded" : receipt.effect_error ? "failed" : "running";
      const detail = details[`${project.project_id}:${operation.operation_id}`];
      const card = request.document, action = card.action_text;
      const summary = card.fields.find(field => "literal" in field.label_text && field.label_text.literal === "摘要")?.value
        ?? ("literal" in action ? action.literal : "");
      const tool = Object.entries(OPERATION_TITLES).find(([, name]) => "key" in action && action.key.endsWith(`.review.${name}`))?.[0] ?? "git-operation";
      records.push({ operation_id: operation.operation_id, review_id: request.review_id, tool, summary, outcome,
        ...(outcome === "succeeded" && detail ? { detail } : {}), ...(receipt?.effect_error ? { failure_reason: receipt.effect_error } : {}),
        requested_at: request.requested_at, decided_by: receipt?.decided_by ?? null, decided_at: receipt?.decided_at ?? null });
    }
    return records.reverse();
  });

  const unregisterResults = ports.localHost.registerAction(readGitResultsCapability, async (project, input) => {
    const queue = await ports.reviews();
    await verifiedWorkspace(project.project_id, input.workspace_id, "工作区已取消授权，不能读取操作结果");
    await queue.refresh(project.project_id);
    const results: GitReviewedResult[] = [];
    for (const request of queue.list(project.project_id)) {
      const operation = pluginOperationOf(request);
      if (operation?.kind !== "git-index" || operation.workspace_id !== input.workspace_id || request.document.kind !== "file-changes") continue;
      const action = "key" in request.document.action_text && request.document.action_text.key.endsWith(".review.stage-fixed") ? "stage" as const : "unstage" as const;
      const receipt = queue.receipt(request.review_id);
      if (!receipt || receipt.effect_uncertain || receipt.delivery_error || receipt.status === "pending") continue;
      if (receipt.status === "approved" && !receipt.effect_settled && !receipt.effect_error) continue;
      const outcome = receipt.status === "rejected" ? "denied" : receipt.status === "cancelled" ? "cancelled"
        : receipt.status === "expired" ? "expired" : receipt.effect_settled ? "succeeded" : "failed";
      const summary = outcome === "succeeded" ? (action === "stage" ? "已将审查版本放入暂存区；磁盘文件未改写。" : "已取消所选版本的暂存；磁盘文件未改写。")
        : outcome === "denied" ? "用户拒绝，原操作未执行。" : outcome === "cancelled" ? "原等待已撤回，没有重新执行。"
        : outcome === "expired" ? "原等待已过期，没有重新执行。" : receipt.reconciliation ? "已核对原操作未发生；不会自动重试。" : "原操作未完成；具体说明保留在宿主审查记录中。";
      results.push({ workspace_id: input.workspace_id, operation_id: operation.operation_id, outcome, summary,
        review: { review_id: request.review_id, action, paths: request.document.files.map(file => file.path),
          requested_at: request.requested_at, decided_by: receipt.decided_by, decided_at: receipt.decided_at,
          ...(receipt.effect_error ? { failure_reason: receipt.effect_error } : {}),
          ...(receipt.reconciliation ? { reconciliation: receipt.reconciliation } : {}) } });
    }
    return results.reverse();
  });

  return () => { unregisterIndex(); unregisterOperation(); unregisterOperations(); unregisterResults(); };
}
