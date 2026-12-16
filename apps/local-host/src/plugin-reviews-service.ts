import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  PLUGIN_REVIEW_PERMISSION_PREFIX,
  type PluginReviewDocument, type PluginReviewExecution, type PluginReviewField, type PluginReviewHandlers, type PluginReviewKindDeclaration, type PluginReviewOutcome,
  type PluginReviewRecord, type PluginReviewRequest, type PluginReviewsClient, type PluginReviewTicket,
} from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsSourceRun, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { directoryReadOnly, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { isTerminalAgentPhase, type AgentPluginOperation, type AgentPluginReviewDocument, type AgentReviewReceipt, type AgentReviewRequest, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  assertPluginReviewHeld, pluginOperationOf, reviewProposalVersion,
  type AgentReviewQueue, type ProloguePluginOperationPort, type ReviewAuthority,
} from "@molis-ai/molis-work-service-agent-host";
import { assertCapturedPluginActionCurrent, assertPluginReadCurrent, currentPluginInvocation, inPluginInstance, pluginCallSignal, pluginInvocationReadOnly } from "@molis-ai/molis-work-plugin-runtime";
import { ownedTextRef, pluginTextOwner, type TextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { reviewAuthority } from "./plugin-callers.js";
import { activePermissionService } from "./permission-host.js";
import { derivedDirectory } from "./plugin-vcs-files.js";
import { DERIVED_NAME } from "./plugin-vcs-arguments.js";
import { holdFolders } from "./folder-busy.js";
import { vcsErrors } from "./plugin-vcs-errors.js";

/** The Agent runtime's reads a `source_run` is resolved and checked with (the same ones the Host's own writer entries used). */
export type PluginReviewSourceRuntime = Pick<AgentRuntimeAdapter, "readSession" | "read" | "subagents"> & { assertDirectoriesIdle(paths: readonly string[]): Promise<void> };

/** What the review service needs from the Host, once the Agent runtime is up; the composition hands it (`AgentHostComposition.pluginReviews`). */
export interface PluginReviewsHostPorts {
  /** The runtime's reviewed-operation port, starting the runtime on first use. */
  operations(): Promise<ProloguePluginOperationPort | undefined>;
  /** The Host's review queue. */
  queue(): Promise<AgentReviewQueue>;
  /** The runtime's reads of sessions, runs and children, for a `source_run`. */
  runtime(): Promise<PluginReviewSourceRuntime | undefined>;
  /** The project's folders from the directory library, verified. */
  workspaces(projectId: string): Promise<readonly ProjectWorkspaceRef[]>;
  /** The project's default working directory: whose worktrees a finished run's source comes from. */
  defaultDirectory(projectId: string): Promise<ProjectWorkspaceRef | null>;
  /** The project's read-write folders, read now: the only ones a writing kind runs in (batch 113 D-10, SSC-15). */
  writable(projectId: string): Promise<readonly string[]>;
  /** Whether a folder is on disk; a default location not made yet is not, and nothing makes it here. Absent, every folder is. */
  made?(projectId: string, workspaceId: string): Promise<boolean>;
}

/**
 * One execution of one approved review, as the restricted executor binds its writing client to it (109-2 `plugin-vcs-service.ts`): the
 * installation, the execution's own signal and check, and the reviewed folder, paths and document. Built only by this service.
 */
export interface PluginReviewVcsExecution {
  readonly install: { readonly plugin_id: string; readonly install_id: string; readonly installation_generation: string };
  /** Aborted when the execution ends (settled, failed or cancelled): the client must refuse every later call. */
  readonly signal: AbortSignal;
  /** The execution's fence: awaited before every process start and every write. */
  beforeEffect(): Promise<void>;
  /** A synchronous check that the execution is still current (the approval stands, the installation still holds the kind). */
  check(): void;
  readonly review: {
    readonly review_id: string;
    readonly kind: string;
    readonly workspace_id: string;
    /** The folder's canonical path as the platform resolved it, again right before this execution. */
    readonly directory: string;
    /** The paths a `file-changes` document names; empty for an `operation`. */
    readonly paths: readonly string[];
    readonly document: PluginReviewDocument;
    readonly remove_derived?: { readonly name: string; readonly discard_changes: boolean };
  };
  /** The frozen place of the `source_run`, resolved and checked by the platform right before this execution. */
  readonly source_run?: PluginVcsSourceRun & { readonly directory: string };
  /** The plugin that called the action the review was asked from, as the Host issued its caller: whose run a `{source_run}` read may name. */
  readonly calling: { readonly plugin_id: string; readonly install_id: string } | null;
}

export interface PluginReviewsServiceOptions {
  readonly manifest: PluginManifest;
  readonly context: PluginStartContext;
  /** The caller the Host issued this installation: who asks, and whether that activation still holds the kind (`reviewAuthority`). */
  readonly caller: HostPluginCaller;
  readonly project_id: string;
  readonly home: string | undefined;
  readonly assertActive: () => void;
  readonly ports: () => PluginReviewsHostPorts | undefined;
  /**
   * The writing executor for one execution. 109-2 wiring: plugin-vcs-service — the Host passes
   * `execution => createVcsWriteClient({ install: pluginVcsInstall(activation), signal, beforeEffect, check, review })` from
   * `apps/local-host/src/plugin-vcs-service.ts`; the service calls `close()` once `execute` settles (success, failure or cancel).
   * Absent, or answering undefined (no `vcs` declared), `execute` gets no `vcs`.
   */
  readonly vcsWriteClientFor?: (execution: PluginReviewVcsExecution) => (PluginVcsWriteClient & { close(): Promise<void> }) | undefined;
}

const OPERATION_ID = /^[a-zA-Z0-9-]{8,80}$/;
const invalid = (message: string) => new ActionError("actions.input_invalid", message);
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));

/**
 * `services.reviews` (batch 109-2, design §2(b), S-50): a plugin the Host runs itself, whose Manifest declares `reviews.kinds`, asks the
 * platform's review queue for a person's decision on one of its own declared kinds. Who asks is the running call's installation, never
 * the request; the kind must be its own Manifest's and held (`review:<kind>`) when asked, before the review is published, when a person
 * approves and before it runs. The folder and any `source_run` are resolved by the platform and checked again at each of those moments.
 * The plugin's `check` runs again before execution; its `execute` runs once, after the recorded approval, with a writing executor bound to
 * that execution only. Texts on the card are the plugin's own (`ownedTextRef`): it cannot word its card as the platform's or another's.
 */
export function pluginReviewsFor(options: PluginReviewsServiceOptions): { client: PluginReviewsClient } | undefined {
  const { manifest, context, caller, project_id: projectId, home, assertActive } = options;
  const declared = manifest.reviews?.kinds ?? [];
  if (!declared.length) return undefined;
  const kindOf = (kind: unknown): PluginReviewKindDeclaration => {
    const found = typeof kind === "string" ? declared.find(entry => entry.kind === kind) : undefined;
    // A kind another plugin declares, or none declares, is never this installation's to ask for (S-50).
    if (!found) assertPluginReviewHeld({ plugin_id: manifest.plugin_uuid, install_id: context.install_id, kind: String(kind), holds: () => false }, String(kind));
    return found!;
  };
  const ports = () => {
    const found = options.ports();
    if (!found) throw new ActionError("actions.connection_required", "这个 Home 的审查服务尚未接通");
    return found;
  };

  const client = Object.freeze<PluginReviewsClient>({
    async prepare<Result>(given: PluginReviewRequest, handlers: PluginReviewHandlers<Result>): Promise<PluginReviewTicket> {
      const scope = currentPluginInvocation();
      if (!scope || !inPluginInstance(scope, context) || !("definition" in scope) || scope.definition.operation !== "command" || pluginInvocationReadOnly(scope)) {
        throw new ActionError("actions.forbidden", "需要人审查的操作只能由本插件正在执行的命令动作发起");
      }
      if (!plain(handlers) || typeof handlers.check !== "function" || typeof handlers.execute !== "function") throw invalid("审查要带 check 与 execute");
      const request = structuredClone(given);
      const declaration = kindOf(request?.kind);
      const grant = { scopeKey: permissionScopeKey({ kind: "partition", partitionId: projectId }), capability: PLUGIN_REVIEW_PERMISSION_PREFIX + declaration.kind };
      const authority: ReviewAuthority = reviewAuthority(caller, declaration.kind, pluginCallSignal(context, undefined, grant));
      // The plugin that called this action, as the Host issued its caller: whose finished run a `source_run` may be. Never from input.
      const calling = scope.caller.host_plugin ? { plugin_id: scope.caller.host_plugin.plugin_id, install_id: scope.caller.host_plugin.install_id } : null;
      let preparing = true;
      const assertCallCurrent = () => {
        assertActive();
        if (preparing) assertCapturedPluginActionCurrent(scope, context);
        assertPluginReviewHeld(authority, declaration.kind);
      };
      assertCallCurrent();
      if (typeof request.operation_id !== "string" || !OPERATION_ID.test(request.operation_id)) throw invalid("操作标识要是 8 到 80 位的字母、数字或连字符");
      if (typeof request.workspace_id !== "string" || !request.workspace_id) throw invalid("要写明操作所在的目录");
      if (typeof request.proposal_fingerprint !== "string" || !request.proposal_fingerprint || request.proposal_fingerprint.length > 512) throw invalid("要写明提案指纹");
      let document = boundDocument(request.document, declaration, pluginTextOwner(manifest));
      if (request.quiet_directories !== undefined && (!Array.isArray(request.quiet_directories) || request.quiet_directories.length > 16
        || request.quiet_directories.some(id => typeof id !== "string" || !id))) throw invalid("quiet_directories 要是目录标识的列表");
      if (request.quiet_derived !== undefined && (!Array.isArray(request.quiet_derived) || request.quiet_derived.length > 16
        || request.quiet_derived.some(name => typeof name !== "string" || !DERIVED_NAME.test(name)))) throw invalid("quiet_derived 必须是本安装的派生目录名");
      const quietDerived = [...(request.quiet_derived ?? [])];
      if (quietDerived.length && !declaration.writes_workspace) throw invalid("派生目录保护只用于写操作审查");
      const removal = request.remove_derived === undefined ? undefined : structuredClone(request.remove_derived);
      if (removal && (!plain(removal) || typeof removal.name !== "string" || !declaration.writes_workspace || document.kind !== "operation"
        || typeof removal.discard_changes !== "boolean" || !DERIVED_NAME.test(removal.name) || quietDerived.length !== 1 || quietDerived[0] !== removal.name)) throw invalid("移除必须绑定本次审查保护的工作树及丢弃修改确认");
      const sourceRun = request.source_run === undefined ? undefined : sourceRunOf(request.source_run);
      const place = async () => {
        const where = await resolvePlace(ports(), projectId, request.workspace_id, declaration.writes_workspace, request.quiet_directories ?? []);
        for (const name of quietDerived) where.quiet.push(await derivedDirectory(where.workspace.canonical_path, context.install_id, name));
        if (quietDerived.length) {
          const runtime = await ports().runtime();
          if (!runtime) throw new ActionError("actions.connection_required", "运行时尚未接通，不能核对目录使用状态");
          await runtime.assertDirectoriesIdle(where.quiet);
        }
        const permissions = home ? activePermissionService(home) : undefined;
        if (permissions) {
          const subject = { kind: "plugin", pluginUuid: manifest.plugin_uuid } as const;
          const permCaller = { principal: { kind: "plugin", plugin_uuid: manifest.plugin_uuid } as const, project_id: projectId, call_id: scope.caller.call_id };
          const checkPath = (resourcePath: string) => {
            const decision = permissions.check({
              scope: { kind: "partition", partitionId: projectId },
              subject,
              caller: permCaller,
              capability: capability.dirRead(request.workspace_id),
              effect: "read",
              resourcePath,
            });
            if (decision.verdict === "deny" && decision.floorId === "C-03") {
              throw new ActionError("actions.forbidden", "目标路径未通过 C-03 路径边界核验");
            }
          };
          checkPath(where.workspace.canonical_path);
          if (document.kind === "file-changes") {
            for (const file of document.files) checkPath(path.resolve(where.workspace.canonical_path, file.path));
          }
        }
        const source = sourceRun ? await resolveSourceRun(ports(), projectId, sourceRun, calling, where.workspace) : undefined;
        return { ...where, source };
      };
      const first = await place();
      if (removal && document.kind === "operation") {
        document = { ...document, fields: [...document.fields, { label_text: { owner: "workbench", key: "workbench.review.remove-directory" }, value: await derivedDirectory(first.workspace.canonical_path, context.install_id, removal.name) }], boundary_text: { owner: "workbench", key: removal.discard_changes ? "workbench.review.discard-worktree" : "workbench.review.clean-worktree" } };
      }
      assertCallCurrent();
      const operation: AgentPluginOperation = {
        operation_id: request.operation_id, workspace_id: request.workspace_id, kind: declaration.kind, writes_workspace: declaration.writes_workspace,
        directory: first.workspace.canonical_path, plugin_text: pluginNameText(manifest),
        ...(first.quiet.length || first.source ? { quiet_directories: [...first.quiet, ...first.source ? [first.source.directory] : []] } : {}),
        ...(declaration.reconcile_action ? { reconcile_action: { capability_id: declaration.reconcile_action.capability_id, provider_id: manifest.plugin_uuid } } : {}),
        ...(sourceRun ? { source_run: sourceRun } : {}),
      };
      const fingerprint = reviewProposalVersion({ plugin: request.proposal_fingerprint, kind: declaration.kind, operation, document, removal });
      let reviewId = "";
      // At approval and right before execution: the installation still holds the kind, and the folder and the source are as they were.
      // While the review is being asked, the plugin's call must still be current too.
      const platformCheck = async () => {
        assertCallCurrent();
        const now = await place();
        if (now.workspace.canonical_path !== first.workspace.canonical_path || now.source?.directory !== first.source?.directory || JSON.stringify(now.quiet) !== JSON.stringify(first.quiet)) {
          throw new ActionError("actions.conflict", "操作所在的目录或来源已改变，请重新预览");
        }
        assertCallCurrent();
        return now;
      };
      // The plugin's own check. After the approval it is part of the execution: it gets the same execution-bound executor `execute` gets,
      // since no action call of the plugin is running then (reads bind to a call, writes to the review's execution).
      const pluginCheck = async (given: PluginReviewExecution) => {
        await handlers.check(given);
        assertCallCurrent();
      };
      /** One execution of the approved review: the writing executor bound to it, refused once `close` ran (S-git-plugin-command-scope ⑩). */
      const openExecution = (now: Awaited<ReturnType<typeof place>>, assertCurrent?: () => void) => {
        const controller = new AbortController();
        const stillCurrent = () => {
          controller.signal.throwIfAborted();
          assertCurrent?.();
          assertCallCurrent();
        };
        const execution: PluginReviewVcsExecution = {
          install: { plugin_id: manifest.plugin_uuid, install_id: context.install_id, installation_generation: context.installation_generation },
          signal: controller.signal,
          async beforeEffect() { stillCurrent(); },
          check: stillCurrent,
          review: { review_id: reviewId, kind: declaration.kind, workspace_id: request.workspace_id, directory: now.workspace.canonical_path,
            paths: document.kind === "file-changes" ? document.files.map(file => file.path) : [], document: structuredClone(reviewDocument), ...(removal ? { remove_derived: { ...removal } } : {}) },
          ...(sourceRun && now.source ? { source_run: { ...sourceRun, directory: now.source.directory } } : {}),
          calling,
        };
        // 109-2 wiring: plugin-vcs-service — the writing executor bound to this one execution.
        const vcs = options.vcsWriteClientFor?.(execution);
        const given: PluginReviewExecution = vcs ? { vcs } : {};
        return { given, async close() {
          controller.abort();
          await vcs?.close();
        } };
      };
      await scope.caller.beforeEffect();
      assertCallCurrent();
      const port = await ports().operations();
      if (!port) throw new ActionError("actions.connection_required", "这个 Home 的审查执行方尚未接通");
      const reviewDocument = pluginDocumentOf(document);
      const stored = await port.prepare({ project_id: projectId, proposal_fingerprint: fingerprint, operation, document }, {
        authority,
        async check() {
          const now = await platformCheck();
          // While the review is being asked the plugin's own command is running: its reads bind to that call, and nothing writes yet.
          if (preparing) return pluginCheck({});
          // The person's approval: the check runs as part of the approved execution, with an executor bound to it and closed right after.
          const approval = openExecution(now);
          try { await pluginCheck(approval.given); } finally { await approval.close(); }
        },
        async execute(assertCurrent) {
          const now = await platformCheck();
          assertCurrent();
          // One executor for the whole execution: made before the plugin's last check, closed once `execute` settles.
          const run = openExecution(now, assertCurrent);
          try {
            await pluginCheck(run.given);
            assertCurrent();
            const release = declaration.writes_workspace && home
              ? holdFolders(home, { directories: [now.workspace.canonical_path, ...now.quiet, ...now.source ? [now.source.directory] : []], plugin_text: pluginNameText(manifest) })
              : () => {};
            try {
              if (quietDerived.length) {
                const runtime = await ports().runtime();
                if (!runtime) throw new ActionError("actions.connection_required", "运行时尚未接通，不能核对目录使用状态");
                await runtime.assertDirectoriesIdle(now.quiet);
              }
              await handlers.execute(run.given);
            } finally { release(); }
          } finally { await run.close(); }
        },
      });
      preparing = false;
      reviewId = stored.review_id;
      return { review_id: stored.review_id };
    },

    async list(input) {
      const scope = currentPluginInvocation();
      if (!scope || !inPluginInstance(scope, context)) throw new ActionError("actions.forbidden", "审查记录只能在本插件的动作里读取");
      if (input !== undefined && (!plain(input) || Object.keys(input).some(name => name !== "kind" && name !== "workspace_id")
        || input.kind !== undefined && typeof input.kind !== "string" || input.workspace_id !== undefined && typeof input.workspace_id !== "string")) throw invalid("只能按 kind 与 workspace_id 读取");
      const check = () => {
        assertActive();
        assertPluginReadCurrent(context);
      };
      check();
      const queue = await ports().queue();
      await queue.refresh(projectId);
      check();
      const kinds = new Set(declared.map(entry => entry.kind));
      // Only this very installation's own reviews (S-50): what the queue recorded for this plugin and installation, never another's.
      return Object.freeze(queue.list(projectId)
        .filter(row => row.plugin_id === manifest.plugin_uuid && row.reference.owner.install_id === context.install_id)
        .flatMap(row => {
          const operation = pluginOperationOf(row);
          if (!operation || !kinds.has(operation.kind) || input?.kind !== undefined && operation.kind !== input.kind
            || input?.workspace_id !== undefined && operation.workspace_id !== input.workspace_id) return [];
          return [recordOf(row, operation, queue.receipt(row.review_id))];
        })
        .sort((a, b) => b.requested_at.localeCompare(a.requested_at)));
    },
  });
  return { client };
}

/** The plugin's own name as its Manifest words it (`name_text`), else its plain name: who a card or a busy folder is from. */
export function pluginNameText(manifest: PluginManifest): OwnedTextRef {
  return (manifest.name_text && tryOwnedTextRef(manifest.name_text, pluginTextOwner(manifest))) || { literal: manifest.name };
}

function sourceRunOf(value: unknown): PluginVcsSourceRun {
  if (!plain(value) || typeof value.session_id !== "string" || !value.session_id || typeof value.run_id !== "string" || !value.run_id
    || value.subagent_id !== undefined && (typeof value.subagent_id !== "string" || !value.subagent_id)
    || Object.keys(value).some(name => !["session_id", "run_id", "subagent_id"].includes(name))) throw invalid("source_run 要写明会话、轮次，可选子任务");
  return { session_id: value.session_id, run_id: value.run_id, ...(value.subagent_id === undefined ? {} : { subagent_id: value.subagent_id as string }) };
}

/** A text on the card, bound to the plugin itself: a key of its own (or a shared `common.*` word), never a literal or another owner's. */
function ownText(value: unknown, owner: TextOwner, field: string): OwnedTextRef {
  if (!plain(value) || typeof value.key !== "string" || value.literal !== undefined) throw invalid(`${field} 要写成本插件语言文件里的键`);
  const { owner: _owner, ...ref } = value;
  try { return ownedTextRef(ref as TextRef, owner); } catch { throw invalid(`${field} 的键要以本插件的名字开头`); }
}

/** The plugin's document in the shape its declared kind names, with every text bound to the plugin; how much it holds is the plugin's to decide. */
function boundDocument(value: unknown, declaration: PluginReviewKindDeclaration, owner: TextOwner): AgentPluginReviewDocument {
  if (!plain(value) || value.shape !== declaration.document) throw invalid(`种类 ${declaration.kind} 的审查文档形状是 ${declaration.document}`);
  const fields = (list: unknown, required: boolean) => {
    if (list === undefined && !required) return undefined;
    if (!Array.isArray(list)) throw invalid("fields 要是列表");
    return list.map((field, index): PluginReviewField => {
      if (!plain(field) || (field.value === undefined) === (field.value_text === undefined)
        || field.value !== undefined && typeof field.value !== "string") throw invalid(`第 ${index + 1} 项 field 要有 value 或 value_text 之一`);
      const label_text = ownText(field.label_text, owner, "field.label_text");
      // Data the plugin read is shown as it is; the plugin's own words about it are a key of its own, drawn in the viewer's language.
      return typeof field.value === "string" ? { label_text, value: field.value } : { label_text, value_text: ownText(field.value_text, owner, "field.value_text") };
    });
  };
  const common = {
    title_text: { owner: owner.owner, key: declaration.title_text.key } as OwnedTextRef,
    action_text: ownText(value.action_text, owner, "action_text"),
    ...(value.boundary_text === undefined ? {} : { boundary_text: ownText(value.boundary_text, owner, "boundary_text") }),
  };
  if (declaration.document === "operation") return { kind: "operation", ...common, fields: fields(value.fields, true)! };
  const mode = (mode: unknown, text: unknown, which: string) => {
    if (text === null ? mode !== null : typeof text !== "string" || (mode !== "100644" && mode !== "100755")) throw invalid(`${which} 的文件模式与内容不一致`);
    return mode as "100644" | "100755" | null;
  };
  if (!Array.isArray(value.files) || value.files.length === 0) throw invalid("files 至少要有一个文件");
  const seen = new Set<string>();
  const files = value.files.map((file, index) => {
    if (!plain(file) || typeof file.path !== "string" || !file.path || file.path.length > 4096 || file.path.includes("\0") || path.isAbsolute(file.path)
      || file.path.split(/[\\/]/).includes("..") || seen.has(file.path)) throw invalid(`第 ${index + 1} 个文件的路径无效`);
    seen.add(file.path);
    if (file.before_text !== null && typeof file.before_text !== "string" || file.after_text !== null && typeof file.after_text !== "string") throw invalid(`第 ${index + 1} 个文件的内容无效`);
    return { path: file.path, before_text: file.before_text as string | null, after_text: file.after_text as string | null,
      before_mode: mode(file.before_mode, file.before_text, "before"), after_mode: mode(file.after_mode, file.after_text, "after") };
  });
  return { kind: "file-changes", ...common,
    ...(value.before_label_text === undefined ? {} : { before_label_text: ownText(value.before_label_text, owner, "before_label_text") }),
    ...(value.after_label_text === undefined ? {} : { after_label_text: ownText(value.after_label_text, owner, "after_label_text") }),
    ...(value.fields === undefined ? {} : { fields: fields(value.fields, false)! }), files };
}

/**
 * The folder the operation is about, from the directory library now: verified, on disk, and for a writing kind read-write (SSC-15).
 * The quiet folders are the project's own, verified too. Asked when the review is asked, at approval and before execution.
 */
async function resolvePlace(ports: PluginReviewsHostPorts, projectId: string, workspaceId: string, writes: boolean, quiet: readonly string[]) {
  const workspaces = await ports.workspaces(projectId);
  const workspace = workspaces.find(item => item.workspace_id === workspaceId && item.realpath_verified);
  if (!workspace) throw new ActionError("actions.missing", "这个目录已不在项目里，或位置未核实");
  if (writes && !(await ports.writable(projectId)).includes(workspaceId)) throw directoryReadOnly(workspaceId);
  if (ports.made && !await ports.made(projectId, workspaceId)) throw new ActionError("actions.conflict", "这个文件夹还没有建立");
  const quietPaths = quiet.map(id => {
    const found = workspaces.find(item => item.workspace_id === id && item.realpath_verified);
    if (!found) throw new ActionError("actions.missing", "要求保持安静的目录已不在项目里");
    return found.canonical_path;
  });
  return { workspace, quiet: quietPaths };
}

/**
 * A finished agent run as an operation's source (design §2(b) B3), resolved and checked by the platform as the Host's own writer entries
 * did: the session is this project's and belongs to the plugin that called the action (plugin and installation together, from the call),
 * it awaits no reconciling, the run and the session's latest run have ended, no child still runs or awaits reconciling, and its frozen place
 * still comes back to the project's default directory. Asked when the review is asked, at approval and
 * before execution.
 */
async function resolveSourceRun(ports: PluginReviewsHostPorts, projectId: string, source: PluginVcsSourceRun,
  calling: { plugin_id: string; install_id: string } | null, output: ProjectWorkspaceRef): Promise<{ directory: string }> {
  const runtime = await ports.runtime();
  if (!runtime) throw new ActionError("actions.connection_required", "Agent 运行时尚未接通，不能读取来源");
  // A conversation deleted since (by its owner, or with its project) took its rounds along: the source is gone.
  const session = await runtime.readSession({ runtime_id: "prologue", session_id: source.session_id }).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === "agent.session_unknown") throw vcsErrors.source_missing("来源会话已删除", undefined, { reason: "run" });
    throw error;
  });
  if (session.owner.project_id !== projectId) throw vcsErrors.source_foreign("来源会话不属于本项目", undefined, { reason: "project" });
  if (!calling) throw new ActionError("actions.forbidden", "带来源的操作只能由拥有那个会话的插件经动作发起");
  if (session.owner.plugin_id !== calling.plugin_id || session.owner.install_id !== calling.install_id) throw vcsErrors.source_foreign("来源会话不属于发起这次调用的插件安装", undefined, { reason: "installation" });
  if (session.recovery) throw vcsErrors.source_unsettled("来源会话的结果仍需核对", undefined, { reason: "recovery" });
  const ref = session.runs.find(run => run.run_id === source.run_id);
  if (!ref) throw vcsErrors.source_missing("这一轮不在来源会话里", undefined, { reason: "run" });
  const run = await runtime.read(ref);
  if (!isTerminalAgentPhase(run.phase) || session.latest_run && !isTerminalAgentPhase(session.latest_run.phase)) throw vcsErrors.source_unsettled("这一轮或会话里后来的一轮仍在执行或需核对");
  if (!output.realpath_verified) throw new ActionError("actions.conflict", "项目的默认工作目录位置未核实");
  if (source.subagent_id === undefined) {
    const place = run.frozen.directories?.execution, directory = run.frozen.directory;
    if (place?.kind !== "worktree" || !directory?.realpath_verified) throw vcsErrors.source_missing("这一轮没有在独立目录里跑，没有可取的来源", undefined, { reason: "worktree" });
    if (run.frozen.directories!.default !== output.workspace_id) throw new ActionError("actions.conflict", "这一轮冻结的默认工作目录已不是这个目录");
    await runtime.assertDirectoriesIdle([output.canonical_path, directory.canonical_path]);
    return { directory: directory.canonical_path };
  }
  if (!runtime.subagents) throw new ActionError("actions.connection_required", "子任务服务尚未接通");
  const children = await runtime.subagents.list(ref), child = children.find(item => item.subagent_id === source.subagent_id);
  if (!child || !["completed", "failed", "cancelled"].includes(child.state) || children.some(item => ["running", "reconcile-required"].includes(item.state))) {
    throw vcsErrors.source_unsettled("子任务尚未结束或有结果待核对");
  }
  if (run.frozen.directory?.canonical_path !== output.canonical_path) throw new ActionError("actions.conflict", "这一轮跑的目录已不是这个项目的默认工作目录");
  const frozen = run.frozen.subagent_workspaces?.find(entry => entry.directory.canonical_path === child.workspace_path);
  if (!frozen || !child.workspace_path) throw new ActionError("actions.conflict", "子任务的目录已不是这一轮为它建的");
  await runtime.assertDirectoriesIdle([output.canonical_path, child.workspace_path]);
  return { directory: child.workspace_path };
}

/**
 * The same `source_run` checks for whoever else needs a finished run's frozen place (the version-control executor's `{ source_run }`
 * directory, `plugin-vcs-service.ts` `VcsSourceRunPort`): the calling installation from the call, the project's default directory read now.
 */
export function pluginSourceRunResolver(ports: () => PluginReviewsHostPorts | undefined) {
  return Object.freeze({
    async resolveSourceRun(caller: { readonly plugin_id: string; readonly install_id: string; readonly project_id: string | null }, source_run: PluginVcsSourceRun): Promise<{ readonly directory: string }> {
      if (!caller.project_id) throw new ActionError("actions.forbidden", "来源只能在项目里读取");
      const found = ports();
      if (!found) throw new ActionError("actions.connection_required", "这个 Home 的审查服务尚未接通");
      const output = await found.defaultDirectory(caller.project_id);
      if (!output) throw new ActionError("actions.conflict", "项目还没有默认工作目录");
      return resolveSourceRun(found, caller.project_id, sourceRunOf(source_run), { plugin_id: caller.plugin_id, install_id: caller.install_id }, output);
    },
  });
}

/** The plugin's own document back from the card the platform keeps: its shape, without the declared kind's title. */
function pluginDocumentOf(document: AgentPluginReviewDocument): PluginReviewDocument {
  const { kind: shape, title_text: _title, ...rest } = structuredClone(document);
  return { shape, ...rest } as PluginReviewDocument;
}

/** One review as the asking installation reads it back; the outcome follows the queue's receipt. */
function recordOf(row: AgentReviewRequest, operation: AgentPluginOperation, receipt: AgentReviewReceipt | null): PluginReviewRecord {
  const outcome: PluginReviewOutcome = !receipt ? "unknown" : receipt.effect_uncertain ? "unknown" : receipt.status === "pending" ? "pending"
    : receipt.status === "rejected" ? "denied" : receipt.status === "cancelled" ? "cancelled"
    : receipt.effect_settled ? "succeeded" : receipt.effect_error ? "failed" : "running";
  return Object.freeze({
    review_id: row.review_id, kind: operation.kind, operation_id: operation.operation_id, workspace_id: operation.workspace_id,
    document: pluginDocumentOf(row.document as AgentPluginReviewDocument), outcome, requested_at: row.requested_at,
    decided_by: receipt?.decided_by ?? null, decided_at: receipt?.decided_at ?? null,
    ...(receipt?.effect_error ? { failure_reason: receipt.effect_error } : {}),
    ...(receipt?.reconciliation ? { reconciliation: { ...receipt.reconciliation } } : {}),
  });
}
