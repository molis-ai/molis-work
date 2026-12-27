import { AsyncResource } from "node:async_hooks";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { createPrologueError, isPrologueError, type ExactRef, type McpRequestGuard, type Runtime, type ToolAbort } from "@prologue/sdk";
import { mcpReadTrust, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { mcpToolEffect, type AgentMcpLibrary, type AgentMcpOperationControl, type AgentMcpServerView, type AgentMcpSourceRef, type AgentMcpToolDescriptor, type AgentMcpToolRef, type AgentSkillOwner, type McpToolAnnotations } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createInFlightCoalescer, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { agentErrors } from "../errors.js";
import { projectScope, type ReviewDecisionControl } from "../review-decisions.js";
import type { McpProgramFolders } from "./mcp-client.js";
import { cancelledFromSignal, configurations, type HeldMcpTool, type HostMcpConnection, type McpControl, mcpConnectionId, mcpToolVersion, type McpTransport, sameOwner, type SaveMcpConnection, type Saved } from "./prologue-mcp-dispatch.js";
import type { DispatchControl } from "./prologue-node-kit.js";

export interface McpLibraryOptions {
  permissions: UnifiedPermissionService;
  withStorageGuard<T>(control: ReviewDecisionControl, operation: () => Promise<T>): Promise<T>;
  withDispatchGuard<T>(guard: DispatchControl, operation: () => Promise<T>): Promise<T>;
  requestGuard(transport: McpTransport): McpRequestGuard;
  resolveConnection?: (connectionId: string, endpoint: string, control?: McpControl) => HostMcpConnection | Promise<HostMcpConnection>;
  subscribeConnections?: (listener: (connectionId: string) => void) => () => void;
  saveConnection?: SaveMcpConnection;
  directoryAuthorized?: (projectId: string, directory: string) => Promise<boolean>;
  holdDirectory?: (projectId: string, directory: string) => Promise<(ReviewDecisionControl & { identity: string }) | undefined>;
  /** Each server's program has a folder of its own, where a runner such as `npx` puts what it downloads. */
  programFolders?: McpProgramFolders;
  credentialRefFor?: (ref: string, control?: McpControl) => Promise<ExactRef<"credential">>;
}

export type Held = { saved: Saved; version: number };

export interface ResolvedHostCredential {
  readonly credentialRef: ExactRef<"credential"> | undefined;
  readonly credentialHeader: string | undefined;
  readonly revision: string | undefined;
  readonly assertCurrent: (() => void) | undefined;
  readonly identity: string | undefined;
  readonly assertSourceCurrent: (() => void) | undefined;
}

/** What connecting, validating, and calling a configuration share with the library that owns it. */
export interface McpState {
  permissions: UnifiedPermissionService;
  runtime: Runtime;
  transports: Map<string, McpTransport>;
  linked: Map<string, { account: string; refresh?: boolean; credential?: string; revision?: string; identity?: string; assertSourceCurrent?: () => void }>;
  invalidated: Set<string>;
  held(owner: AgentSkillOwner, id: string): Promise<Held>;
  assertDirectory(saved: Saved): Promise<void>;
  holdDirectory(saved: Saved): Promise<ReviewDecisionControl & { identity?: string }>;
  programFolders: McpLibraryOptions["programFolders"];
  resolveHost(saved: Saved, control?: McpControl): Promise<ResolvedHostCredential>;
  withDispatchGuard: McpLibraryOptions["withDispatchGuard"];
  requestGuard: McpLibraryOptions["requestGuard"];
  refreshSelected(saved: Saved, options?: AgentMcpOperationControl): Promise<void>;
}

export const programFolderName = (serverId: string) => `project-${serverId}`;
export const findConnection = (runtime: Runtime, id: string) => runtime.mcp.list().find(item => item.id === id);

export async function heldConfiguration(runtime: Runtime, owner: AgentSkillOwner, id: string): Promise<Held> {
  const record = await configurations(runtime).get(id);
  if (!record || record.header.removed || !sameOwner(record.header as unknown as Saved, owner)) throw agentErrors.mcp_refused("MCP configuration not found in this project", { key: "workbench.agent-host.error.service-missing" });
  return { saved: record.header as unknown as Saved, version: record.version };
}

/** D-22. Neither an SDK configuration counter nor a token timestamp identifies the server. */
export function projectIdentity(saved: Saved, source?: string) {
  const target = saved.transport === "stdio" ? [saved.directory?.canonical_path, saved.executable, saved.argv]
    : [saved.endpoint_url, saved.auth_connection_id];
  return sha256Json([saved.project_id, saved.plugin_id, saved.id, saved.transport, target, source]);
}

/** An HTTP server's tools touch no files; the runner still needs an authorized root, so it gets the system temporary directory. */
let temporaryRoot: Promise<string> | undefined;
const callRoot = () => temporaryRoot ??= realpath(tmpdir());

/** SDK invoke.signal cancels approval waits; the runner's public abort port cancels transport work. */
function callAbort(signal: AbortSignal, deadline?: ToolAbort): ToolAbort {
  return {
    requested: () => signal.aborted || deadline?.requested() === true,
    subscribe(listener) {
      const onAbort = () => { void Promise.resolve().then(listener).catch(() => undefined); };
      signal.addEventListener("abort", onAbort, { once: true });
      const stop = deadline?.subscribe(listener);
      if (signal.aborted) onAbort();
      return () => { signal.removeEventListener("abort", onAbort); stop?.(); };
    },
  };
}

export function holdMcpTransport(state: McpState, owner: AgentSkillOwner, ref: AgentMcpSourceRef): Promise<McpTransport> {
  return state.held(owner, ref.server).then(async ({ saved, version }) => {
    // Only a notified same-source credential change needs a mid-round reconnect.
    if (saved.enabled && state.linked.get(saved.id)?.refresh) await state.refreshSelected(saved);
    const id = mcpConnectionId({ server: saved.id, configuration_version: version }), transport = state.transports.get(id);
    if (!saved.enabled || !transport || findConnection(state.runtime, id)?.health !== "connected") {
      throw agentErrors.mcp_refused("Original MCP connection is disabled or disconnected", { key: "workbench.agent-host.error.service-disconnected" });
    }
    transport.control.assertCurrent();
    return transport;
  });
}

export async function holdMcpTool(state: McpState, owner: AgentSkillOwner, ref: AgentMcpToolRef, args: Readonly<Record<string, unknown>>): Promise<HeldMcpTool> {
  const transport = await holdMcpTransport(state, owner, ref);
  const liveTool = () => {
    const conn = findConnection(state.runtime, transport.connection);
    if (state.transports.get(transport.connection) !== transport || conn?.health !== "connected") return undefined;
    return state.runtime.mcp.snapshotOf(conn.ref).tools.find(tool => tool.name === ref.tool);
  };
  const original = liveTool(), identity = transport.identity, scope = projectScope(owner.project_id);
  if (!original || mcpToolVersion(original) !== ref.version
    || identity && "connection_identity" in ref && ref.connection_identity !== identity) {
    throw agentErrors.mcp_refused("Original MCP tool or connection has changed", { key: "workbench.prologue.error.tool-changed" });
  }
  const annotations = (original as { annotations?: McpToolAnnotations }).annotations;
  const trust = () => identity && mcpReadTrust(state.permissions, scope, ref.server, identity);
  const grant = trust(), trusted_read = mcpToolEffect(annotations, !!grant) === "read";
  const assertCurrent = () => {
    const current = liveTool();
    if (!current || !isDeepStrictEqual(current, original) || trusted_read && grant !== trust()) {
      throw agentErrors.mcp_refused("Original MCP tool or connection is unavailable", { key: "workbench.agent-host.error.service-disconnected" });
    }
    transport.control.assertCurrent();
  };
  const beforeEffect = async () => { assertCurrent(); await transport.control.beforeEffect(); assertCurrent(); };
  assertCurrent();
  const facts = identity ? { scope, server: ref.server, tool: ref.tool, connection_identity: identity,
    input_schema: structuredClone(original.inputShape as Record<string, unknown>), annotations } : undefined;
  return { transport, tool: ref.tool, facts, trusted_read, args: structuredClone(args), beforeEffect, assertCurrent };
}

export async function validateMcpSources(state: McpState, owner: AgentSkillOwner, selected: readonly AgentMcpSourceRef[]) {
  const resolved: AgentMcpSourceRef[] = [];
  for (const ref of selected) {
    const { saved, version } = await state.held(owner, ref.server);
    const connectionId = mcpConnectionId({ server: saved.id, configuration_version: version });
    if (!saved.enabled || findConnection(state.runtime, connectionId)?.health !== "connected") throw agentErrors.mcp_refused("MCP source is disabled or disconnected", { key: "workbench.agent-host.error.service-disconnected" });
    await state.refreshSelected(saved);
    resolved.push({ server: saved.id, configuration_version: version, server_label: saved.label });
  }
  return resolved;
}

export async function validateMcpTools(state: McpState, owner: AgentSkillOwner, selected: readonly AgentMcpToolRef[], control?: AgentMcpOperationControl) {
  const { runtime } = state, resolved = [];
  for (const ref of selected) {
    const { saved, version } = await state.held(owner, ref.server);
    const connectionId = mcpConnectionId({ server: saved.id, configuration_version: version });
    const conn = findConnection(runtime, connectionId);
    if (!saved.enabled || conn?.health !== "connected") throw agentErrors.mcp_refused("Selected MCP server is disabled or disconnected", { key: "workbench.agent-host.error.service-selection" });
    await state.assertDirectory(saved);
    await state.refreshSelected(saved, control);
    const refreshed = findConnection(runtime, connectionId);
    if (!refreshed || refreshed.health !== "connected") throw agentErrors.mcp_refused("MCP connection is closed", { key: "workbench.agent-host.error.service-disconnected" });
    const tool = runtime.mcp.snapshotOf(refreshed.ref).tools.find(one => one.name === ref.tool);
    if (!tool) throw agentErrors.mcp_refused("Selected MCP tool no longer exists", { key: "workbench.agent-host.error.service-tool-missing" });
    const identity = state.transports.get(connectionId)?.identity;
    const trust = identity && mcpReadTrust(state.permissions, projectScope(owner.project_id), saved.id, identity);
    const annotations = (tool as { annotations?: McpToolAnnotations }).annotations;
    resolved.push({ server: saved.id, tool: tool.name, version: mcpToolVersion(tool), configuration_version: version,
      server_label: saved.label, connection_identity: identity ?? projectIdentity(saved), trusted_read: mcpToolEffect(annotations, !!trust) === "read" });
  }
  return resolved;
}

export function connectedTools({ runtime, permissions }: McpState, owner: AgentSkillOwner, servers: readonly AgentMcpServerView[]) {
  const rows: AgentMcpToolDescriptor[] = [];
  for (const server of servers) {
    const conn = server.health === "connected" ? findConnection(runtime, mcpConnectionId({ server: server.id, configuration_version: server.version })) : undefined;
    if (!conn || !server.enabled) continue;
    const trust = mcpReadTrust(permissions, projectScope(owner.project_id), server.id, server.connection_identity);
    for (const tool of runtime.mcp.snapshotOf(conn.ref).tools) {
      const annotations = (tool as { annotations?: AgentMcpToolDescriptor["annotations"] }).annotations;
      rows.push({
        server: server.id,
        server_label: server.label,
        connection_identity: server.connection_identity,
        trusted_read: mcpToolEffect(annotations, !!trust) === "read",
        configuration_version: server.version,
        tool: tool.name,
        version: mcpToolVersion(tool),
        description: tool.description ?? "",
        input_schema: structuredClone(tool.inputShape as Record<string, unknown>),
        ...(annotations ? { annotations: structuredClone(annotations) } : {}),
      });
    }
  }
  return rows;
}

type ReconnectParticipant = {
  readonly signal?: AbortSignal;
  readonly assertCurrent?: () => void;
  readonly beforeDispatch?: () => void | Promise<void>;
};

function waitForCleanup(cleanup: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(cancelledFromSignal(signal));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(cancelledFromSignal(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    cleanup.then(
      () => { signal.removeEventListener("abort", onAbort); resolve(); },
      () => { signal.removeEventListener("abort", onAbort); resolve(); },
    );
  });
}

function sharedReconnectControl(group: Set<ReconnectParticipant>, sharedSignal: AbortSignal): Required<AgentMcpOperationControl> {
  const checkParticipantSync = (participant: ReconnectParticipant): { ok: true } | { ok: false; error: unknown } => {
    if (participant.signal?.aborted) {
      group.delete(participant);
      return { ok: false, error: cancelledFromSignal(participant.signal) };
    }
    try {
      requireSynchronous(participant.assertCurrent?.());
      return { ok: true };
    } catch (error) {
      group.delete(participant);
      return { ok: false, error };
    }
  };
  const assertCurrent = () => {
    if (sharedSignal.aborted) throw cancelledFromSignal(sharedSignal);
    let lastError: unknown;
    for (const participant of [...group]) {
      const check = checkParticipantSync(participant);
      if (check.ok) return;
      lastError = check.error;
    }
    throw lastError ?? cancelledFromSignal(sharedSignal);
  };
  const beforeDispatch = async () => {
    if (sharedSignal.aborted) throw cancelledFromSignal(sharedSignal);
    const tried = new Set<ReconnectParticipant>();
    let lastError: unknown;
    while (true) {
      if (sharedSignal.aborted) throw cancelledFromSignal(sharedSignal);
      let candidate: ReconnectParticipant | undefined;
      for (const participant of group) {
        if (!tried.has(participant)) { candidate = participant; break; }
      }
      if (!candidate) break;
      tried.add(candidate);
      const before = checkParticipantSync(candidate);
      if (!before.ok) {
        lastError = before.error;
        continue;
      }
      try {
        await candidate.beforeDispatch?.();
      } catch (error) {
        group.delete(candidate);
        lastError = error;
        continue;
      }
      const after = checkParticipantSync(candidate);
      if (after.ok) return;
      lastError = after.error;
    }
    throw lastError ?? cancelledFromSignal(sharedSignal);
  };
  return { signal: sharedSignal, assertCurrent, beforeDispatch };
}

export type PrepareMcpCall = (owner: AgentSkillOwner, ref: AgentMcpSourceRef, callOptions: NonNullable<Parameters<NonNullable<AgentMcpLibrary["call"]>>[3]>) => Promise<void>;

/** Coalesces on-demand MCP reconnects across concurrent callers while keeping each waiter's cancellation and authority isolated (C-09). */
export function createMcpReconnectPreparer(
  state: McpState,
  connect: (owner: AgentSkillOwner, serverId: string, control: Required<AgentMcpOperationControl>) => Promise<void>,
): PrepareMcpCall {
  // Detached from any caller's AsyncLocalStorage dispatch/effect frame so a cancelled or revoked leader cannot kill a shared reconnect (C-09).
  const runDetachedReconnect = AsyncResource.bind(<T>(work: () => Promise<T>): Promise<T> => work());
  const reconnecting = createInFlightCoalescer<void>();
  const reconnectWaiters = new Map<string, Set<ReconnectParticipant>>();
  const finishingReconnects = new Map<string, Promise<void>>();
  return async (owner, ref, callOptions) => {
    const assertCaller = () => {
      if (callOptions.signal?.aborted) throw cancelledFromSignal(callOptions.signal);
      requireSynchronous(callOptions.assertCurrent?.());
    };
    assertCaller();
    const { saved, version } = await state.held(owner, ref.server);
    assertCaller();
    if (!saved.enabled) throw agentErrors.mcp_refused("MCP server is disabled", { key: "workbench.agent-host.error.service-disabled" });
    await state.assertDirectory(saved);
    assertCaller();
    const connectionId = mcpConnectionId({ server: saved.id, configuration_version: version });
    if (findConnection(state.runtime, connectionId)?.health !== "connected") {
      // Bind each participant's checks to its own async context so shared reconnect verification stays isolated per waiter.
      const participant: ReconnectParticipant = {
        signal: callOptions.signal,
        ...(callOptions.assertCurrent ? { assertCurrent: AsyncResource.bind(callOptions.assertCurrent) } : {}),
        ...(callOptions.beforeDispatch ? { beforeDispatch: AsyncResource.bind(callOptions.beforeDispatch) } : {}),
      };
      let joinedGroup = reconnecting.has(connectionId) ? reconnectWaiters.get(connectionId) : undefined;
      const onParticipantAbort = () => { joinedGroup?.delete(participant); };
      callOptions.signal?.addEventListener("abort", onParticipantAbort, { once: true });
      if (joinedGroup) joinedGroup.add(participant);
      try {
        await reconnecting.run(
          connectionId,
          sharedSignal => {
            const group = new Set<ReconnectParticipant>([participant]);
            joinedGroup = group;
            reconnectWaiters.set(connectionId, group);
            const onSharedAbort = () => {
              if (reconnectWaiters.get(connectionId) === group) reconnectWaiters.delete(connectionId);
            };
            sharedSignal.addEventListener("abort", onSharedAbort, { once: true });
            const sharedControl = sharedReconnectControl(group, sharedSignal);
            const prior = finishingReconnects.get(saved.id);
            const attempt = runDetachedReconnect(async () => {
              if (prior) {
                await waitForCleanup(prior, sharedSignal);
                sharedControl.assertCurrent();
              }
              if (findConnection(state.runtime, connectionId)?.health === "connected") return;
              await connect(owner, saved.id, sharedControl);
            });
            const cleanup = Promise.allSettled([prior, attempt]).then(() => undefined);
            finishingReconnects.set(saved.id, cleanup);
            void cleanup.then(() => {
              if (finishingReconnects.get(saved.id) === cleanup) finishingReconnects.delete(saved.id);
            });
            return attempt.finally(() => {
              sharedSignal.removeEventListener("abort", onSharedAbort);
              if (reconnectWaiters.get(connectionId) === group) reconnectWaiters.delete(connectionId);
            });
          },
          {
            signal: callOptions.signal,
            assertCurrent: assertCaller,
            onAbort: () => cancelledFromSignal(callOptions.signal),
          },
        );
      } finally {
        callOptions.signal?.removeEventListener("abort", onParticipantAbort);
        joinedGroup?.delete(participant);
      }
    }
    assertCaller();
    await callOptions.beforeDispatch?.();
    assertCaller();
    await state.assertDirectory(saved);
    assertCaller();
  };
}

export async function callMcpTool(
  state: McpState,
  library: AgentMcpLibrary,
  prepare: PrepareMcpCall,
  ...[owner, ref, args, callOptions = {}]: Parameters<NonNullable<AgentMcpLibrary["call"]>>
) {
  const { runtime, held, assertDirectory, resolveHost, withDispatchGuard } = state;
  let assertSourceCurrent: (() => void) | undefined;
  const assertCurrent = () => {
    // This guard runs before dispatch. Preserve cancellation through the SDK's
    // public error contract; an arbitrary DOM AbortError is otherwise an App denial.
    if (callOptions.signal?.aborted) throw createPrologueError("CANCELLED", "MCP call cancelled before dispatch.");
    requireSynchronous(callOptions.assertCurrent?.());
    requireSynchronous(assertSourceCurrent?.());
  };
  const beforeDispatch = async () => {
    assertCurrent();
    try { await callOptions.beforeDispatch?.(); await assertDirectory((await held(owner, ref.server)).saved); }
    finally { assertCurrent(); }
  };
  return withDispatchGuard({ beforeEffect: beforeDispatch, assertCurrent }, async () => {
    await beforeDispatch();
    const { saved: initial } = await held(owner, ref.server);
    if (initial.auth_connection_id) assertSourceCurrent = (await resolveHost(initial, { signal: callOptions.signal, beforeEffect: beforeDispatch, assertCurrent })).assertCurrent;
    assertSourceCurrent?.();
    await prepare(owner, ref, {
      ...callOptions,
      assertCurrent: () => {
        requireSynchronous(callOptions.assertCurrent?.());
        requireSynchronous(assertSourceCurrent?.());
      },
    });
    assertSourceCurrent?.();
    const [checked] = await library.validate(owner, [ref], { ...callOptions, beforeDispatch, assertCurrent });
    assertSourceCurrent?.();
    if (!checked || callOptions.connection_identity !== undefined && checked.connection_identity !== callOptions.connection_identity
      || callOptions.trusted_read !== undefined && (checked.trusted_read !== callOptions.trusted_read || checked.version !== ref.version)) {
      throw agentErrors.mcp_refused("Original MCP tool or connection has changed", { key: "workbench.prologue.error.tool-changed" });
    }
    let dispatched = false;
    const tool = { ...await holdMcpTool(state, owner, checked!, args), onDispatch: () => {
      if (dispatched) throw createPrologueError("EFFECT_RECONCILE_REQUIRED", "The original MCP request was already dispatched.");
      dispatched = true;
      callOptions.onBusinessDispatch?.();
    } };
    const { saved } = await held(owner, checked!.server);
    assertSourceCurrent?.();
    const name = `mcp:${mcpConnectionId(checked!)}/${checked!.tool}`;
    // Adopted on connect; adopting again after a reconnect keeps the catalog on the live shape.
    const conn = findConnection(runtime, mcpConnectionId(checked!));
    if (!conn || conn.health !== "connected") throw Object.assign(createPrologueError("EFFECT_NOT_AUTHORIZED", "The original MCP connection is closed"),
      { text_key: "workbench.agent-host.error.service-disconnected" });
    if (!runtime.tools.get(name)) runtime.adoptMcpTools(conn.ref);
    const root = await runtime.workspace.authorize({ path: saved.transport === "stdio" ? saved.directory!.canonical_path : await callRoot() });
    assertSourceCurrent?.();
    const run = runtime.createSystemToolRunner(root.ref);
    const observation = await runtime.createToolInvoker().invoke({
      request: { name, args: { ...args } },
      run: async request => {
        await beforeDispatch();
        try {
          await tool.beforeEffect();
          const result = await withDispatchGuard({ beforeEffect: () => {}, assertCurrent: () => {}, mcp: {
            tool: (toolName, actual, matches) => toolName === tool.tool && matches(tool.transport) && isDeepStrictEqual(actual, tool.args) ? tool : undefined,
          } }, () => run(callOptions.signal ? { ...request, abort: callAbort(callOptions.signal, request.abort) } : request));
          try { assertCurrent(); tool.assertCurrent(); }
          catch (error) {
            if (!dispatched) throw error;
            throw createPrologueError("EFFECT_RECONCILE_REQUIRED", "The original MCP request was dispatched but its result can no longer be used.");
          }
          callOptions.onBusinessResult?.("succeeded"); return result;
        } catch (error) {
          if (dispatched) callOptions.onBusinessResult?.(isPrologueError(error) && error.code === "MCP_CALL_FAILED" ? "failed" : "unknown");
          throw error;
        }
      },
      recheck: async () => { await beforeDispatch(); return library.live!(checked!); },
      now: await runtime.readClock(),
      ...(callOptions.signal ? { signal: callOptions.signal } : {}),
      // This call was already authorized by the Molis action directory for its caller (local user, workflow or granted client);
      // the SDK still records it as an external write and runs it through its own chain.
      onAwaiting: effect => {
        if (!effect.pending) return;
        void runtime.effects.answer(effect.pending!.ref, { kind: "effect-approval", answer: "allow" }).catch(() => undefined);
      },
    });
    assertSourceCurrent?.();
    return { text: observation.text, truncated: observation.truncated };
  });
}
