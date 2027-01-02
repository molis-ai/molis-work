import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import path from "node:path";
import { asksNobody, invalidActionInput as invalid, type ActionCallContext, ActionError, wasSetOffByItself } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isDirectLocalPerson, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  PLUGIN_REVIEW_PERMISSION_PREFIX,
  type PluginReviewCommitAs, type PluginReviewDocument, type PluginReviewExecution, type PluginReviewField, type PluginReviewHandlers, type PluginReviewKindDeclaration, type PluginReviewOutcome,
  type PluginReviewRecord, type PluginReviewRequest, type PluginReviewsClient, type PluginReviewTicket,
} from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginVcsClient, PluginVcsSourceRun, PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { directoryReadOnly, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { isTerminalAgentPhase, type AgentPluginOperation, type AgentPluginReviewDocument, type AgentReviewReceipt, type AgentReviewRequest, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  assertPluginReviewHeld, nobodyAsked, pluginOperationOf, reviewProposalVersion, sendPermission,
  type AgentReviewQueue, type ProloguePluginOperationPort, type ReviewAuthority,
} from "@molis-ai/molis-work-service-agent-host";
import { assertCapturedPluginActionCurrent, assertPluginReadCurrent, currentPluginInvocation, inPluginInstance, isPluginRaised, platformRefusal, pluginCallSignal, pluginInvocationReadOnly, pluginRefusalDoor } from "@molis-ai/molis-work-plugin-runtime";
import { ownedTextRef, pluginTextOwner, textArgs, type TextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pressedOnPluginPage, reviewAuthority } from "./plugin-callers.js";
import { readWorkbenchRef } from "@molis-ai/molis-work-host-base";
import { readReviewNotice, type ReviewNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import { derivedDirectory } from "./plugin-vcs-files.js";
import { DERIVED_NAME, validRemoteName, vcsErrors } from "./plugin-vcs-arguments.js";
import { repositoryKey } from "@molis-ai/molis-work-contracts/platform/repository-key";
import { plainIdentity, remoteUsesVcsHelper, validSshPublicKey } from "./plugin-vcs-process.js";
import { holdFolders } from "./directory-access.js";
import { refusedPluginWorkspacePath, workspacePathForbidden } from "./workspace-path-permission.js";

/** The Agent runtime's reads a `source_run` is resolved and checked with (the same ones the Host's own writer entries used). */
export type PluginReviewSourceRuntime = Pick<AgentRuntimeAdapter, "readSession" | "read"> & { assertDirectoriesIdle(paths: readonly string[]): Promise<void> };

/** What the review service needs from the Host, once the Agent runtime is up; the composition hands it (`AgentHostComposition.pluginReviews`). */
export interface PluginReviewsHostPorts {
  /** The runtime's reviewed-operation port, starting the runtime on first use. */
  operations(): Promise<ProloguePluginOperationPort | undefined>;
  /** The Host's review queue. */
  queue(): Promise<AgentReviewQueue>;
  /** The runtime's reads of sessions and runs, for a `source_run`. */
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
    readonly commit_as?: PluginReviewCommitAs;
    /** Approved by the person's press on the plugin's own page, with no card read: the client only stages, commits and takes back a commit. */
    readonly local_press?: true;
    /** The one repository this review pushes to, as the platform read it when it was asked: the client pushes nowhere else. */
    readonly pushes_to?: { readonly remote: string; readonly repository: string };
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
  /** The installation's reading executor, to find what a `commit_as` names; absent when the Manifest declares no `vcs`. */
  readonly vcs?: PluginVcsClient;
  /**
   * The writing executor for one execution. 109-2 wiring: plugin-vcs-service — the Host passes
   * `execution => createVcsWriteClient({ install: pluginVcsInstall(activation), signal, beforeEffect, check, review })` from
   * `apps/local-host/src/plugin-vcs-service.ts`; the service calls `close()` once `execute` settles (success, failure or cancel).
   * Absent, or answering undefined (no `vcs` declared), `execute` gets no `vcs`.
   */
  readonly vcsWriteClientFor?: (execution: PluginReviewVcsExecution) => (PluginVcsWriteClient & { close(): Promise<void> }) | undefined;
}

const OPERATION_ID = /^[a-zA-Z0-9-]{8,80}$/;

interface ReviewsRuntime {
  readonly options: PluginReviewsServiceOptions;
  readonly declared: readonly PluginReviewKindDeclaration[];
  readonly owner: TextOwner;
  readonly refusals: ReturnType<typeof pluginRefusalDoor>;
  /** What takes back each operation this activation asked for that has not run, by `operationKey`: asking again for the same one shares it. */
  readonly waiting: Map<string, AbortController>;
  kindOf(kind: unknown): PluginReviewKindDeclaration;
  ports(): PluginReviewsHostPorts;
}

interface ParsedPrepareRequest {
  readonly operation_id: string;
  readonly workspace_id: string;
  readonly proposal_fingerprint: string;
  readonly document: AgentPluginReviewDocument;
  readonly quietDirectories: readonly string[];
  readonly quietDerived: readonly string[];
  readonly removal: { readonly name: string; readonly discard_changes: boolean } | undefined;
  readonly commitAs: PluginReviewCommitAs | undefined;
  readonly sourceRun: PluginVcsSourceRun | undefined;
  readonly localPress: boolean;
  readonly pushesTo: string | undefined;
}

interface ResolvedReviewPlace {
  readonly workspace: ProjectWorkspaceRef;
  readonly quiet: string[];
  readonly source: { directory: string } | undefined;
}

function parsePrepareRequest(request: PluginReviewRequest, declaration: PluginReviewKindDeclaration, owner: TextOwner): ParsedPrepareRequest {
  if (typeof request.operation_id !== "string" || !OPERATION_ID.test(request.operation_id)) throw invalid("Invalid review operation ID");
  if (typeof request.workspace_id !== "string" || !request.workspace_id) throw invalid("Review requires a workspace ID");
  if (typeof request.proposal_fingerprint !== "string" || !request.proposal_fingerprint || request.proposal_fingerprint.length > 512) throw invalid("Missing or invalid review proposal fingerprint");
  const document = boundDocument(request.document, declaration, owner);
  if (request.quiet_directories !== undefined && (!Array.isArray(request.quiet_directories) || request.quiet_directories.length > 16
    || request.quiet_directories.some(id => typeof id !== "string" || !id))) throw invalid("Invalid list of idle workspace IDs");
  if (request.quiet_derived !== undefined && (!Array.isArray(request.quiet_derived) || request.quiet_derived.length > 16
    || request.quiet_derived.some(name => typeof name !== "string" || !DERIVED_NAME.test(name)))) throw invalid("Invalid list of derived directories");
  const quietDerived = [...(request.quiet_derived ?? [])];
  if (quietDerived.length && !declaration.writes_workspace) throw invalid("Only write reviews can reserve derived directories");
  const removal = request.remove_derived === undefined ? undefined : structuredClone(request.remove_derived);
  if (removal && (!isRecord(removal) || typeof removal.name !== "string" || !declaration.writes_workspace || document.kind !== "operation"
    || typeof removal.discard_changes !== "boolean" || !DERIVED_NAME.test(removal.name) || quietDerived.length !== 1 || quietDerived[0] !== removal.name)) {
    throw invalid("Removal requires a reserved worktree and a discard decision");
  }
  const commitAs = request.commit_as === undefined ? undefined : commitAsOf(request.commit_as);
  if (commitAs && !declaration.writes_workspace) throw invalid("Only a review that writes can say who its commits are by");
  const sourceRun = request.source_run === undefined ? undefined : sourceRunOf(request.source_run);
  if (request.pushes_to !== undefined && (typeof request.pushes_to !== "string" || !validRemoteName(request.pushes_to) || !declaration.writes_workspace || request.local_press)) throw invalid("Invalid push remote");
  if (request.local_press !== undefined && (request.local_press !== true || !declaration.writes_workspace || sourceRun || removal || quietDerived.length)) throw invalid("Only staging and committing in the folder itself can go by the person's press");
  return {
    operation_id: request.operation_id,
    workspace_id: request.workspace_id,
    proposal_fingerprint: request.proposal_fingerprint,
    document,
    quietDirectories: request.quiet_directories ?? [],
    quietDerived,
    removal,
    commitAs,
    sourceRun,
    localPress: request.local_press === true,
    pushesTo: request.pushes_to,
  };
}

/** The one repository a push to `remote` goes to, as Git resolves it now; none where the remote has several addresses, uses a helper (`remote.<remote>.vcs`), or names no repository. */
async function pushedRepository(vcs: PluginVcsClient | undefined, workspaceId: string, remote: string, directory: string): Promise<string | undefined> {
  if (!vcs) return undefined;
  const read = await vcs.run({ program: "git", directory: { workspace_id: workspaceId }, args: ["remote", "get-url", "--push", "--all", "--", remote] });
  const [address, ...others] = read?.exit_code === 0 ? read.stdout.split("\n").filter(Boolean) : [];
  const repository = address !== undefined && !others.length ? repositoryKey(address) : undefined;
  if (repository === undefined || await remoteUsesVcsHelper(directory, remote, path.dirname(directory))) return undefined;
  return repository;
}

/** The AI this call is made for, whose answer of the person's may stand for it: none for the person, another plugin's code, a workflow or an outside tool. */
function askingAgent({ audience, principal }: ActionCallContext): string | undefined {
  if (audience !== "agent") return undefined;
  return principal.kind === "assistant" ? ASSISTANT_PLUGIN_ID : principal.kind === "plugin" ? principal.plugin_uuid : undefined;
}

function commitAsOf(value: unknown): PluginReviewCommitAs {
  const { signature, identity } = isRecord(value) ? value : {};
  if (!isRecord(value) || signature === undefined && identity === undefined || Object.keys(value).some(name => name !== "signature" && name !== "identity")
    || signature !== undefined && signature !== "none" && !(isRecord(signature) && Object.keys(signature).length === 1 && validSshPublicKey(signature.ssh))
    || identity !== undefined && !plainIdentity(identity)) throw invalid("Invalid commit identity or signature");
  return value as unknown as PluginReviewCommitAs;
}

/** What the card says of the commits, in the platform's words. What could not be carried out as said is refused before anyone is asked. */
async function commitAsFields(vcs: PluginVcsClient | undefined, workspaceId: string, { signature, identity }: PluginReviewCommitAs): Promise<PluginReviewField[]> {
  if (!vcs) throw invalid("Only a plugin that runs git can say who its commits are by");
  const fields: PluginReviewField[] = [];
  if (identity) {
    const kept = (await vcs.commitIdentity({ directory: { workspace_id: workspaceId }, identity }))?.author;
    if (kept?.name !== identity.name || kept.email !== identity.email) throw new ActionError("actions.input_invalid", "Git would record another commit identity than the one given", { text_key: "workbench.plugin-reviews.error.commit-identity" });
    fields.push({ label_text: { owner: "workbench", key: "workbench.review.commit-author" }, value: `${identity.name} <${identity.email}>` });
  }
  if (typeof signature === "object") {
    const key = (await vcs.signingKeys()).keys.find(one => one.public_key === signature.ssh);
    if (!key) throw vcsErrors.signing_key_missing("The ssh-agent does not hold the signing key", { key: "workbench.plugin-vcs.error.signing-key-missing" });
    fields.push({ label_text: { owner: "workbench", key: "workbench.review.commit-signature" }, value_text: { owner: "workbench", key: "workbench.review.signed-ssh", args: textArgs({ key: key.name || key.public_key.split(" ")[0]!, fingerprint: key.fingerprint }) } });
  } else if (signature) fields.push({ label_text: { owner: "workbench", key: "workbench.review.commit-signature" }, value_text: { owner: "workbench", key: "workbench.review.unsigned" } });
  return fields;
}

async function resolveReviewPlace(
  runtime: ReviewsRuntime,
  params: {
    readonly workspaceId: string;
    readonly writesWorkspace: boolean;
    readonly quietDirectories: readonly string[];
    readonly quietDerived: readonly string[];
    readonly document: AgentPluginReviewDocument;
    readonly sourceRun: PluginVcsSourceRun | undefined;
    readonly calling: { readonly plugin_id: string; readonly install_id: string } | null;
    readonly callId: string | undefined;
  },
): Promise<ResolvedReviewPlace> {
  const { manifest, context, project_id: projectId, home } = runtime.options;
  const where = await resolvePlace(runtime.ports(), projectId, params.workspaceId, params.writesWorkspace, params.quietDirectories);
  for (const name of params.quietDerived) where.quiet.push(await derivedDirectory(where.workspace.canonical_path, context.install_id, name));
  if (params.quietDerived.length) {
    const agentRuntime = await runtime.ports().runtime();
    if (!agentRuntime) throw new ActionError("actions.unavailable", "Runtime unavailable for directory usage checks", { text_key: "common.error.unavailable" });
    await agentRuntime.assertDirectoriesIdle(where.quiet);
  }
  if (home) {
    const root = where.workspace.canonical_path;
    const files = params.document.kind === "file-changes" ? params.document.files.map(file => path.resolve(root, file.path)) : [];
    for (const resourcePath of [root, ...files]) {
      const refused = refusedPluginWorkspacePath(home, { pluginUuid: manifest.plugin_uuid, projectId, workspaceId: params.workspaceId, resourcePath, writing: params.writesWorkspace, callId: params.callId });
      if (refused) throw workspacePathForbidden(refused, refused.verdict === "deny" && refused.floorId === "C-03" ? "common.error.path-protected" : undefined);
    }
  }
  const source = params.sourceRun ? await resolveSourceRun(runtime.ports(), projectId, params.sourceRun, params.calling, where.workspace) : undefined;
  return { ...where, source };
}

/** One execution of the approved review: the writing executor bound to it, refused once `close` ran (S-git-plugin-command-scope ⑩). */
function openReviewExecution(
  runtime: ReviewsRuntime,
  params: {
    readonly authority: ReviewAuthority;
    readonly declaration: PluginReviewKindDeclaration;
    readonly workspaceId: string;
    readonly document: AgentPluginReviewDocument;
    readonly reviewDocument: PluginReviewDocument;
    readonly removal: { readonly name: string; readonly discard_changes: boolean } | undefined;
    readonly commitAs: PluginReviewCommitAs | undefined;
    readonly sourceRun: PluginVcsSourceRun | undefined;
    readonly calling: { readonly plugin_id: string; readonly install_id: string } | null;
    readonly reviewId: string;
    readonly pressed: boolean;
    readonly pushesTo: PluginReviewVcsExecution["review"]["pushes_to"];
    readonly assertCallCurrent: () => void;
    readonly now: ResolvedReviewPlace;
    readonly assertCurrent?: () => void;
  },
): { readonly given: PluginReviewExecution; close(): Promise<void> } {
  const { manifest, context } = runtime.options;
  const controller = new AbortController();
  const activationSignal = pluginCallSignal(context, undefined);
  const stop = () => controller.abort();
  if (activationSignal?.aborted || params.authority.signal?.aborted) controller.abort();
  else {
    activationSignal?.addEventListener("abort", stop, { once: true });
    params.authority.signal?.addEventListener("abort", stop, { once: true });
  }
  const stillCurrent = () => {
    controller.signal.throwIfAborted();
    if (params.assertCurrent) params.assertCurrent();
    params.assertCallCurrent();
  };
  const execution: PluginReviewVcsExecution = {
    install: { plugin_id: manifest.plugin_uuid, install_id: context.install_id, installation_generation: context.installation_generation },
    signal: controller.signal,
    async beforeEffect() { stillCurrent(); },
    check: stillCurrent,
    review: {
      review_id: params.reviewId,
      kind: params.declaration.kind,
      workspace_id: params.workspaceId,
      directory: params.now.workspace.canonical_path,
      paths: params.document.kind === "file-changes" ? params.document.files.map(file => file.path) : [],
      document: structuredClone(params.reviewDocument),
      ...(params.removal ? { remove_derived: { ...params.removal } } : {}),
      ...(params.commitAs ? { commit_as: structuredClone(params.commitAs) } : {}),
      ...(params.pressed ? { local_press: true as const } : {}),
      ...(params.pushesTo ? { pushes_to: params.pushesTo } : {}),
    },
    ...(params.sourceRun && params.now.source ? { source_run: { ...params.sourceRun, directory: params.now.source.directory } } : {}),
    calling: params.calling,
  };
  // 109-2 wiring: plugin-vcs-service — the writing executor bound to this one execution.
  const vcs = runtime.options.vcsWriteClientFor ? runtime.options.vcsWriteClientFor(execution) : undefined;
  const given: PluginReviewExecution = vcs ? { vcs } : {};
  return {
    given,
    async close() {
      activationSignal?.removeEventListener("abort", stop);
      params.authority.signal?.removeEventListener("abort", stop);
      controller.abort();
      if (vcs) await vcs.close();
    },
  };
}

async function preparePluginReview<Result>(
  runtime: ReviewsRuntime,
  given: PluginReviewRequest,
  handlers: PluginReviewHandlers<Result>,
): Promise<PluginReviewTicket> {
  const { manifest, context, caller, project_id: projectId, home, assertActive } = runtime.options;
  // Track errors thrown by the plugin's own `check` handler so Host refusals are vouched while raw plugin callback errors are never vouched.
  let callbackFailure: { cause: unknown } | undefined;
  let unasked = () => {};
  try {
    const scope = currentPluginInvocation();
    if (!scope || !inPluginInstance(scope, context) || !("definition" in scope) || scope.definition.operation !== "command" || pluginInvocationReadOnly(scope)) {
      throw new ActionError("actions.forbidden", "Review preparation requires a writable command from this plugin", { text_key: "common.error.forbidden" });
    }
    if (!isRecord(handlers) || typeof handlers.check !== "function" || typeof handlers.execute !== "function") throw invalid("Review requires check and execute handlers");
    const request = structuredClone(given);
    const declaration = runtime.kindOf(request?.kind);
    const grant = { scopeKey: permissionScopeKey({ kind: "partition", partitionId: projectId }), capability: PLUGIN_REVIEW_PERMISSION_PREFIX + declaration.kind };
    const parsed = parsePrepareRequest(request, declaration, runtime.owner);
    // Taking the review back ends it the way losing its authority does, and only while it still waits (`withdrawPluginReview`).
    const waitingKey = operationKey(declaration.kind, parsed.operation_id), asked = runtime.waiting.get(waitingKey), takenBack = asked ?? new AbortController(), held = pluginCallSignal(context, undefined, grant);
    runtime.waiting.set(waitingKey, takenBack);
    if (!asked) unasked = () => { runtime.waiting.delete(waitingKey); };
    const authority: ReviewAuthority = reviewAuthority(caller, declaration.kind, held ? AbortSignal.any([held, takenBack.signal]) : takenBack.signal);
    // Their own press on this plugin's page, as the shell proved it: never an AI, another plugin or a tool acting for them, a page asking by itself, or what an input says.
    const pressed = parsed.localPress && isDirectLocalPerson(scope.caller) && pressedOnPluginPage(scope.caller) === manifest.plugin_uuid;
    // The plugin that called this action, as the Host issued its caller: whose finished run a `source_run` may be. Never from input.
    const calling = scope.caller.host_plugin ? { plugin_id: scope.caller.host_plugin.plugin_id, install_id: scope.caller.host_plugin.install_id } : null;
    let preparing = true;
    const assertCallCurrent = () => {
      assertActive();
      if (preparing) assertCapturedPluginActionCurrent(scope, context);
      assertPluginReviewHeld(authority, declaration.kind);
    };
    assertCallCurrent();
    let document = parsed.document;
    const place = () => resolveReviewPlace(runtime, {
      workspaceId: parsed.workspace_id, writesWorkspace: declaration.writes_workspace, quietDirectories: parsed.quietDirectories,
      quietDerived: parsed.quietDerived, document, sourceRun: parsed.sourceRun, calling, callId: scope.caller.call_id,
    });
    const first = await place();
    if (parsed.removal && document.kind === "operation") {
      document = {
        ...document,
        fields: [...document.fields, { label_text: { owner: "workbench", key: "workbench.review.remove-directory" }, value: await derivedDirectory(first.workspace.canonical_path, context.install_id, parsed.removal.name) }],
        boundary_text: { owner: "workbench", key: parsed.removal.discard_changes ? "workbench.review.discard-worktree" : "workbench.review.clean-worktree" },
      };
    }
    if (parsed.commitAs) document = { ...document, fields: [...document.fields ?? [], ...await commitAsFields(runtime.options.vcs, parsed.workspace_id, parsed.commitAs)] };
    assertCallCurrent();
    const agent = askingAgent(scope.caller), unattended = !pressed && asksNobody(scope.caller.pieces_of_work), alone = !unattended && wasSetOffByItself(scope.caller.pieces_of_work), repository = parsed.pushesTo === undefined ? undefined : await pushedRepository(runtime.options.vcs, parsed.workspace_id, parsed.pushesTo, first.workspace.canonical_path);
    const pushesTo = repository === undefined ? undefined : { remote: parsed.pushesTo!, repository };
    const lets = agent && repository !== undefined ? sendPermission(projectId, { plugin_id: agent, provider_id: manifest.plugin_uuid, capability_id: scope.definition.capability_id, object: repository, place: repository }) : undefined;
    const operation: AgentPluginOperation = {
      operation_id: parsed.operation_id, workspace_id: parsed.workspace_id, kind: declaration.kind, writes_workspace: declaration.writes_workspace,
      directory: first.workspace.canonical_path, plugin_text: pluginNameText(manifest),
      ...(first.quiet.length || first.source ? { quiet_directories: [...first.quiet, ...(first.source ? [first.source.directory] : [])] } : {}),
      ...(declaration.reconcile_action ? { reconcile_action: { capability_id: declaration.reconcile_action.capability_id, provider_id: manifest.plugin_uuid } } : {}),
      ...(parsed.sourceRun ? { source_run: parsed.sourceRun } : {}),
    };
    const fingerprint = reviewProposalVersion({ plugin: parsed.proposal_fingerprint, kind: declaration.kind, operation, document, removal: parsed.removal, commit_as: parsed.commitAs });
    let reviewId = "";
    // At approval and right before execution: the installation still holds the kind, and the folder and the source are as they were.
    const platformCheck = async () => {
      assertCallCurrent();
      const now = await place();
      if (now.workspace.canonical_path !== first.workspace.canonical_path || now.source?.directory !== first.source?.directory || JSON.stringify(now.quiet) !== JSON.stringify(first.quiet)) {
        throw new ActionError("actions.conflict", "Review directory or source changed", { text_key: "workbench.plugin-reviews.error.preview-changed" });
      }
      assertCallCurrent();
      return now;
    };
    // The plugin's own check. After the approval it is part of the execution: it gets the same execution-bound executor `execute` gets.
    const pluginCheck = async (execution: PluginReviewExecution) => {
      try { await runtime.refusals.guard(async () => { await handlers.check(execution); }); }
      catch (error) {
        if (preparing) callbackFailure = { cause: error };
        throw error;
      }
      assertCallCurrent();
    };
    await scope.caller.beforeEffect();
    assertCallCurrent();
    const port = await runtime.ports().operations();
    if (!port) throw new ActionError("actions.unavailable", "Review executor is unavailable", { text_key: "common.error.unavailable" });
    const reviewDocument = pluginDocumentOf(document);
    const openFor = (now: ResolvedReviewPlace, assertCurrent?: () => void) => openReviewExecution(runtime, {
      authority, declaration, workspaceId: parsed.workspace_id, document, reviewDocument, removal: parsed.removal, commitAs: parsed.commitAs,
      sourceRun: parsed.sourceRun, calling, reviewId, pressed, pushesTo, assertCallCurrent, now, ...(assertCurrent ? { assertCurrent } : {}),
    });
    const stored = await port.prepare({ project_id: projectId, proposal_fingerprint: fingerprint, operation, document }, {
      authority,
      isPluginRaised,
      ...(lets ? { permission: lets } : {}), ...(lets || unattended ? { answered_first: true as const } : {}),
      async check() {
        const now = await platformCheck();
        // While the review is being asked the plugin's own command is running: its reads bind to that call, and nothing writes yet.
        if (preparing) return pluginCheck({});
        // The person's approval: the check runs as part of the approved execution, with an executor bound to it and closed right after.
        const approval = openFor(now);
        try { await pluginCheck(approval.given); } finally { await approval.close(); }
      },
      async execute(assertCurrent) {
        runtime.waiting.delete(waitingKey);
        const now = await platformCheck();
        assertCurrent();
        // One executor for the whole execution: made before the plugin's last check, closed once `execute` settles.
        const run = openFor(now, assertCurrent);
        try {
          await pluginCheck(run.given);
          assertCurrent();
          const release = declaration.writes_workspace && home
            ? holdFolders(home, { directories: [now.workspace.canonical_path, ...now.quiet, ...(now.source ? [now.source.directory] : [])], plugin_text: pluginNameText(manifest) })
            : () => {};
          try {
            if (parsed.quietDerived.length) {
              const agentRuntime = await runtime.ports().runtime();
              if (!agentRuntime) throw new ActionError("actions.unavailable", "Runtime unavailable for directory usage checks", { text_key: "common.error.unavailable" });
              await agentRuntime.assertDirectoriesIdle(now.quiet);
            }
            await runtime.refusals.guard(async () => { await handlers.execute(run.given); });
          } finally { release(); }
        } finally { await run.close(); }
      },
    });
    preparing = false;
    reviewId = stored.review_id;
    const queue = await runtime.ports().queue(), standing = () => queue.receipt(stored.review_id);
    if (!pressed) {
      if (!lets && !unattended) return { review_id: stored.review_id };
      const waits = () => standing()?.status === "pending", refuse = (source: Parameters<AgentReviewQueue["respondAutomatically"]>[1]) => queue.respondAutomatically(stored, source, assertCallCurrent, undefined, "reject").catch(() => undefined);
      // What the person let this AI do for good, or told it not to, answers for them. With neither, once it was taken back (C-09), or where nobody set the round off, the card is theirs;
      // in work a time they set gave out nobody is asked, and it is left undone.
      const refused = lets && waits() ? queue.refusal(lets) : undefined, kept = lets && waits() && !refused && !alone ? await queue.matchRule(lets, true) : undefined;
      if (refused) await refuse(refused);
      if (kept) await queue.respondAutomatically(stored, kept.source, () => { assertCallCurrent(); kept.assertCurrent(); }, () => scope.caller.beforeEffect()).catch(() => undefined);
      if (waits() && unattended) await refuse(nobodyAsked());
      if (!waits()) return { review_id: stored.review_id, outcome: outcomeOf(standing()) };
      queue.awaitPerson(stored.review_id);
      return { review_id: stored.review_id };
    }
    // The same press sent again finds what came of it.
    if (standing()?.status === "pending") {
      try {
        await queue.respond({ review_id: stored.review_id, version: stored.reference.version, decision: "approve", actor_id: scope.caller.actor_id },
          { beforeEffect: () => scope.caller.beforeEffect(), assertCurrent: () => assertCapturedPluginActionCurrent(scope, context) });
      } catch (error) {
        // Refused before it began: nothing of it is left waiting for a decision that was already given.
        if (standing()?.status === "pending") { runtime.waiting.delete(waitingKey); takenBack.abort(); throw error; }
      }
    }
    return { review_id: stored.review_id, outcome: outcomeOf(standing()) };
  } catch (error) {
    unasked();
    if (error instanceof ActionError && !isPluginRaised(error) && !(callbackFailure && error === callbackFailure.cause)) {
      platformRefusal(error);
    }
    throw error;
  }
}

async function listPluginReviews(
  runtime: ReviewsRuntime,
  input?: { readonly kind?: string; readonly workspace_id?: string },
): Promise<readonly PluginReviewRecord[]> {
  const { manifest, context, project_id: projectId, assertActive } = runtime.options;
  try {
    const scope = currentPluginInvocation();
    if (!scope || !inPluginInstance(scope, context)) throw new ActionError("actions.forbidden", "Review records require a call from the owning plugin", { text_key: "common.error.forbidden" });
    if (input !== undefined && (!isRecord(input) || Object.keys(input).some(name => name !== "kind" && name !== "workspace_id")
      || input.kind !== undefined && typeof input.kind !== "string" || input.workspace_id !== undefined && typeof input.workspace_id !== "string")) throw invalid("Invalid review kind or workspace filter");
    const check = () => {
      assertActive();
      assertPluginReadCurrent(context);
    };
    check();
    const queue = await runtime.ports().queue();
    await queue.refresh(projectId);
    check();
    const kinds = new Set(runtime.declared.map(entry => entry.kind));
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
  } catch (error) {
    if (error instanceof ActionError && !isPluginRaised(error)) platformRefusal(error);
    throw error;
  }
}

const operationKey = (kind: string, operationId: string) => `${kind} ${operationId}`;

/** Only a review this activation asked for and nobody has decided: anything else is left as it is and answers false. */
async function withdrawPluginReview(runtime: ReviewsRuntime, input: { readonly review_id: string }): Promise<boolean> {
  const { manifest, context, project_id: projectId, assertActive } = runtime.options;
  try {
    const scope = currentPluginInvocation();
    if (!scope || !inPluginInstance(scope, context) || !("definition" in scope) || scope.definition.operation !== "command" || pluginInvocationReadOnly(scope))
      throw new ActionError("actions.forbidden", "Taking a review back requires a writable command from this plugin", { text_key: "common.error.forbidden" });
    if (!isRecord(input) || typeof input.review_id !== "string" || Object.keys(input).length !== 1) throw invalid("Invalid review reference");
    const queue = await runtime.ports().queue();
    await queue.refresh(projectId);
    await scope.caller.beforeEffect();
    assertActive();
    const row = queue.get(input.review_id), operation = row && row.project_id === projectId && row.plugin_id === manifest.plugin_uuid && row.reference.owner.install_id === context.install_id ? pluginOperationOf(row) : undefined;
    const key = operation && operationKey(operation.kind, operation.operation_id), waiting = key && runtime.waiting.get(key);
    // Nothing comes between this read and the abort: a decision made first stands.
    if (!waiting || queue.receipt(input.review_id)?.status !== "pending") return false;
    runtime.waiting.delete(key);
    waiting.abort();
    // What is answered is what the queue then says of it, not that it was asked.
    return queue.receipt(input.review_id)?.status === "cancelled";
  } catch (error) {
    if (error instanceof ActionError && !isPluginRaised(error)) platformRefusal(error);
    throw error;
  }
}

/**
 * `services.reviews` (batch 109-2, design §2(b), S-50): a plugin the Host runs itself, whose Manifest declares `reviews.kinds`, asks the
 * platform's review queue for a person's decision on one of its own declared kinds. Who asks is the running call's installation, never
 * the request; the kind must be its own Manifest's and held (`review:<kind>`) when asked, before the review is published, when a person
 * approves and before it runs. The folder and any `source_run` are resolved by the platform and checked again at each of those moments.
 * The plugin's `check` runs again before execution; its `execute` runs once, after the recorded approval, with a writing executor bound to
 * that execution only. Texts on the card are the plugin's own (`ownedTextRef`): it cannot word its card as the platform's or another's.
 */
export function pluginReviewsFor(options: PluginReviewsServiceOptions): { client: PluginReviewsClient } | undefined {
  const { manifest, context } = options;
  const declared = manifest.reviews?.kinds ?? [];
  if (!declared.length) return undefined;
  const owner = pluginTextOwner(manifest);
  const refusals = pluginRefusalDoor(owner.prefix, context);
  const runtime: ReviewsRuntime = {
    options,
    declared,
    owner,
    refusals,
    waiting: new Map(),
    kindOf(kind: unknown): PluginReviewKindDeclaration {
      const found = typeof kind === "string" ? declared.find(entry => entry.kind === kind) : undefined;
      // A kind another plugin declares, or none declares, is never this installation's to ask for (S-50).
      if (!found) assertPluginReviewHeld({ plugin_id: manifest.plugin_uuid, install_id: context.install_id, kind: String(kind), holds: () => false }, String(kind));
      return found!;
    },
    ports(): PluginReviewsHostPorts {
      const found = options.ports();
      if (!found) throw new ActionError("actions.unavailable", "Review service is unavailable", { text_key: "common.error.unavailable" });
      return found;
    },
  };
  const client = Object.freeze<PluginReviewsClient>({
    prepare: <Result>(given: PluginReviewRequest, handlers: PluginReviewHandlers<Result>) => preparePluginReview(runtime, given, handlers),
    list: input => listPluginReviews(runtime, input),
    withdraw: input => withdrawPluginReview(runtime, input),
  });
  return { client };
}

/** The plugin's own name as its Manifest words it (`name_text`), else its plain name: who a card or a busy folder is from. */
export function pluginNameText(manifest: PluginManifest): OwnedTextRef {
  return (manifest.name_text && tryOwnedTextRef(manifest.name_text, pluginTextOwner(manifest))) || { literal: manifest.name };
}

function sourceRunOf(value: unknown): PluginVcsSourceRun {
  if (!isRecord(value) || typeof value.session_id !== "string" || !value.session_id || typeof value.run_id !== "string" || !value.run_id
    || Object.keys(value).some(name => !["session_id", "run_id"].includes(name))) throw invalid("Invalid review source run reference");
  return { session_id: value.session_id, run_id: value.run_id };
}

/** A text on the card, bound to the plugin itself: a key of its own (or a shared `common.*` word), never a literal or another owner's. */
function ownText(value: unknown, owner: TextOwner, field: string): OwnedTextRef {
  if (!isRecord(value) || typeof value.key !== "string" || value.literal !== undefined) throw invalid(`Review ${field} requires a text key`);
  const { owner: _owner, ...ref } = value;
  try { return ownedTextRef(ref as TextRef, owner); } catch { throw invalid(`Review ${field} references an unowned key`); }
}

/** Labelled values of a card or of how a place stands now, with every text bound to the plugin. */
export const boundReviewFields = (list: unknown, owner: TextOwner): PluginReviewField[] => {
  if (!Array.isArray(list)) throw invalid("Review fields must be an array");
  return list.map((field, index): PluginReviewField => {
    if (!isRecord(field) || (field.value === undefined) === (field.value_text === undefined)
      || field.value !== undefined && typeof field.value !== "string") throw invalid(`Review field ${index + 1} requires either value or value_text`);
    const label_text = ownText(field.label_text, owner, "field.label_text");
    // Data the plugin read is shown as it is; the plugin's own words about it are a key of its own, drawn in the viewer's language.
    return typeof field.value === "string" ? { label_text, value: field.value } : { label_text, value_text: ownText(field.value_text, owner, "field.value_text") };
  });
};

/** The plugin's document in the shape its declared kind names, with every text bound to the plugin; how much it holds is the plugin's to decide. */
function boundDocument(value: unknown, declaration: PluginReviewKindDeclaration, owner: TextOwner): AgentPluginReviewDocument {
  if (!isRecord(value) || value.shape !== declaration.document) throw invalid(`Review ${declaration.kind} requires a ${declaration.document} document`);
  const fields = (list: unknown, required: boolean) => {
    if (list === undefined && !required) return undefined;
    return boundReviewFields(list, owner);
  };
  const common = {
    title_text: { owner: owner.owner, key: declaration.title_text.key } as OwnedTextRef,
    action_text: ownText(value.action_text, owner, "action_text"),
    ...(value.boundary_text === undefined ? {} : { boundary_text: ownText(value.boundary_text, owner, "boundary_text") }),
  };
  if (declaration.document === "operation") return { kind: "operation", ...common, fields: fields(value.fields, true)! };
  const mode = (mode: unknown, text: unknown, which: string) => {
    if (text === null ? mode !== null : typeof text !== "string" || (mode !== "100644" && mode !== "100755")) throw invalid(`File mode does not match the ${which} content`);
    return mode as "100644" | "100755" | null;
  };
  if (!Array.isArray(value.files) || value.files.length === 0) throw invalid("File review requires at least one file");
  const seen = new Set<string>();
  const files = value.files.map((file, index) => {
    if (!isRecord(file) || typeof file.path !== "string" || !file.path || file.path.length > 4096 || file.path.includes("\0") || path.isAbsolute(file.path)
      || file.path.split(/[\\/]/).includes("..") || seen.has(file.path)) throw invalid(`Invalid path for review file ${index + 1}`);
    seen.add(file.path);
    if (file.before_text !== null && typeof file.before_text !== "string" || file.after_text !== null && typeof file.after_text !== "string") throw invalid(`Invalid content for review file ${index + 1}`);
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
  if (!workspace) throw new ActionError("actions.missing", "Review workspace is missing or unverified", { text_key: "workbench.plugin-reviews.error.folder-missing" });
  if (writes && !(await ports.writable(projectId)).includes(workspaceId)) throw directoryReadOnly(workspaceId);
  if (ports.made && !await ports.made(projectId, workspaceId)) throw new ActionError("actions.conflict", "Review workspace has not been created", { text_key: "workbench.plugin-reviews.error.folder-not-created" });
  const quietPaths = quiet.map(id => {
    const found = workspaces.find(item => item.workspace_id === id && item.realpath_verified);
    if (!found) throw new ActionError("actions.missing", "Required idle workspace is missing or unverified", { text_key: "workbench.plugin-reviews.error.folder-missing" });
    return found.canonical_path;
  });
  return { workspace, quiet: quietPaths };
}

/**
 * A finished agent run as an operation's source (design §2(b) B3), resolved and checked by the platform as the Host's own writer entries
 * did: the session is this project's and belongs to the plugin that called the action (plugin and installation together, from the call),
 * it awaits no reconciling, the run and the session's latest run have ended, and its frozen place is a worktree that
 * still comes back to the project's default directory. Asked when the review is asked, at approval and
 * before execution.
 */
async function resolveSourceRun(ports: PluginReviewsHostPorts, projectId: string, source: PluginVcsSourceRun,
  calling: { plugin_id: string; install_id: string } | null, output: ProjectWorkspaceRef): Promise<{ directory: string }> {
  const runtime = await ports.runtime();
  if (!runtime) throw new ActionError("actions.unavailable", "Agent runtime unavailable for source lookup", { text_key: "common.error.unavailable" });
  // A conversation deleted since (by its owner, or with its project) took its rounds along: the source is gone.
  const session = await runtime.readSession({ runtime_id: "prologue", session_id: source.session_id }).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === "agent.session_unknown") throw vcsErrors.source_missing("Source session was deleted", { key: "workbench.plugin-reviews.error.session-deleted" }, { reason: "run" });
    throw error;
  });
  if (session.owner.project_id !== projectId) throw vcsErrors.source_foreign("Source session belongs to a different project", { key: "workbench.plugin-reviews.error.other-project" }, { reason: "project" });
  if (!calling) throw new ActionError("actions.forbidden", "Source access requires a call from the session owner", { text_key: "common.error.forbidden" });
  if (session.owner.plugin_id !== calling.plugin_id || session.owner.install_id !== calling.install_id) throw vcsErrors.source_foreign("Source session belongs to a different plugin installation", { key: "workbench.plugin-reviews.error.other-plugin" }, { reason: "installation" });
  if (session.recovery) throw vcsErrors.source_unsettled("Source session needs reconciliation", { key: "workbench.plugin-reviews.error.check-result" }, { reason: "recovery" });
  const ref = session.runs.find(run => run.run_id === source.run_id);
  if (!ref) throw vcsErrors.source_missing("Source run is missing from its session", { key: "workbench.plugin-reviews.error.run-missing" }, { reason: "run" });
  const run = await runtime.read(ref);
  if (!isTerminalAgentPhase(run.phase) || session.latest_run && !isTerminalAgentPhase(session.latest_run.phase)) throw vcsErrors.source_unsettled("Source run or a later run is not settled", { key: "workbench.plugin-reviews.error.run-pending" });
  if (!output.realpath_verified) throw new ActionError("actions.conflict", "Default workspace path is unverified", { text_key: "workbench.plugin-reviews.error.default-unverified" });
  const place = run.frozen.directories?.execution, directory = run.frozen.directory;
  if (place?.kind !== "worktree" || !directory?.realpath_verified) throw vcsErrors.source_missing("Source run has no verified worktree", { key: "workbench.plugin-reviews.error.no-separate-folder" }, { reason: "worktree" });
  if (run.frozen.directories!.default !== output.workspace_id) throw new ActionError("actions.conflict", "Default workspace differs from the frozen run workspace", { text_key: "workbench.plugin-reviews.error.default-changed" });
  await runtime.assertDirectoriesIdle([output.canonical_path, directory.canonical_path]);
  return { directory: directory.canonical_path };
}

/**
 * The same `source_run` checks for whoever else needs a finished run's frozen place (the version-control executor's `{ source_run }`
 * directory, `plugin-vcs-service.ts` `VcsSourceRunPort`): the calling installation from the call, the project's default directory read now.
 */
export function pluginSourceRunResolver(ports: () => PluginReviewsHostPorts | undefined) {
  return Object.freeze({
    async resolveSourceRun(caller: { readonly plugin_id: string; readonly install_id: string; readonly project_id: string | null }, source_run: PluginVcsSourceRun): Promise<{ readonly directory: string }> {
      if (!caller.project_id) throw new ActionError("actions.forbidden", "Source lookup requires a project", { text_key: "common.error.forbidden" });
      const found = ports();
      if (!found) throw new ActionError("actions.unavailable", "Review service is unavailable", { text_key: "common.error.unavailable" });
      const output = await found.defaultDirectory(caller.project_id);
      if (!output) throw new ActionError("actions.conflict", "Project has no default workspace", { text_key: "workbench.plugin-reviews.error.no-default" });
      return resolveSourceRun(found, caller.project_id, sourceRunOf(source_run), { plugin_id: caller.plugin_id, install_id: caller.install_id }, output);
    },
  });
}

/** The plugin's own document back from the card the platform keeps: its shape, without the declared kind's title. */
function pluginDocumentOf(document: AgentPluginReviewDocument): PluginReviewDocument {
  const { kind: shape, title_text: _title, ...rest } = structuredClone(document);
  return { shape, ...rest } as PluginReviewDocument;
}

/**
 * A plugin's page reads only its own words and the shared ones, so a platform notice reaches the plugin already read in the caller's
 * language, as an error's words do: the code stays for the plugin to act on, the words are a literal it can show.
 */
const readableNotice = (notice: ReviewNotice): ReviewNotice =>
  ({ code: notice.code, text: { literal: readReviewNotice(notice, text => "literal" in text ? text.literal : readWorkbenchRef(text)) } });

/** One review as the asking installation reads it back; the outcome follows the queue's receipt. */
const outcomeOf = (receipt: AgentReviewReceipt | null): PluginReviewOutcome => !receipt ? "unknown" : receipt.effect_uncertain ? "unknown" : receipt.status === "pending" ? "pending"
  : receipt.status === "rejected" ? "denied" : receipt.status === "cancelled" ? "cancelled"
  : receipt.effect_settled ? "succeeded" : receipt.effect_error ? "failed" : "running";

function recordOf(row: AgentReviewRequest, operation: AgentPluginOperation, receipt: AgentReviewReceipt | null): PluginReviewRecord {
  return Object.freeze({
    review_id: row.review_id, kind: operation.kind, operation_id: operation.operation_id, workspace_id: operation.workspace_id,
    document: pluginDocumentOf(row.document as AgentPluginReviewDocument), outcome: outcomeOf(receipt), requested_at: row.requested_at,
    decided_by: receipt?.decided_by ?? null, decided_at: receipt?.decided_at ?? null,
    ...(receipt?.effect_error ? { failure: readableNotice(receipt.effect_error) } : {}),
    ...(receipt?.reconciliation ? { reconciliation: { ...receipt.reconciliation } } : {}),
    ...(receipt?.acknowledged ? { acknowledged: { ...receipt.acknowledged } } : {}),
  });
}
