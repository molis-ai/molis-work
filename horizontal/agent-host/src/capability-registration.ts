import { agentErrors } from "./errors.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, requireSynchronous, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { withAgentEffect } from "./invocation-effects.js";
import type { AgentCallPorts, AsideMaterial } from "./capability-ports.js";
import { registerConversationActions } from "./conversation-actions.js";
import { registerLibraryActions } from "./library-actions.js";
import { registerMessageActions } from "./message-actions.js";
import { registerRecoveryActions } from "./recovery-actions.js";
import { registerRunActions } from "./run-actions.js";
import { registerSessionActions } from "./session-actions.js";
import { registerWriteCheckerActions } from "./write-checker-actions.js";
import type { HostCapabilityInvocation, HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentConversationAskResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentHostCapabilities, isTerminalAgentPhase, type AgentMcpLibrary, type AgentSessionRef, type AgentSessionView, type AgentRunRef, type AgentSkillOwner, type AgentWriteCheckerStore } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";

import { type AgentHost, type AgentStartAuthority } from "./index.js";
import { checkPickedMaterials } from "./start-materials.js";

/**
 * Registers the Agent Host's actions with a Host registry: every one is offered to plugins only (R8).
 *
 * Plugins reach the Agent Host only through these, never by holding it. The
 * Host resolves start authority from the calling Plugin's own declarations, so
 * a Plugin cannot name a role or a directory that is not already its own.
 *
 * Deciding an approval is deliberately absent: that is a user action in the
 * Host's review surface, and exposing it as a Capability would let a Plugin
 * approve its own effect.
 */
export interface AgentCapabilityRegistrar<Context> {
  register<Input, Output>(
    definition: ActionDefinition<Input, Output>,
    handler: (context: Context, input: Input, invocation: HostCapabilityInvocation) => Output | Promise<Output>,
  ): () => void;
}

export interface AgentCapabilityPorts<Context> {
  /** Protected original of the current plugin Action; never read from capability arguments. */
  originalInput?(context: Context, caller?: HostPluginCaller): import("./original-inputs.js").SupplementAuthority | undefined;
  /** The Agent Host serving this context. */
  agentHost(context: Context): AgentHost;
  /**
   * Start authority for the Plugin making this call: its own Agent Manifest,
   * the directories the Host authorized for it, and its Prompt bodies.
   *
   * May be async: the authorized directory comes from the project catalog,
   * which is opened per call rather than held open.
   */
  authority(context: Context, pluginId: string, caller?: HostPluginCaller): AgentStartAuthority | Promise<AgentStartAuthority>;
  /** The board this context belongs to, used to scope the review queue. */
  projectId(context: Context): string;
  /**
   * After an owner's MCP servers were listed, saved or connected/disconnected: what they offer now may be republished
   * (the Host's action directory follows it), for that owner alone and idempotently. `check` is the call's final authority
   * check, run again right before anything is written. A failure here never undoes the change itself.
   */
  mcpChanged?(context: Context, runtimeId: string, library: AgentMcpLibrary, owner: AgentSkillOwner, check: () => void): void | Promise<void>;
  /** Answers a question beside a conversation with one call of the configured model; the call's own checks run before it is sent. */
  answerAside?(context: Context, aside: AsideMaterial, invocation: HostCapabilityInvocation): Promise<AgentConversationAskResult>;
  /** The project's workspaces as the catalog reads them now, and where the runtime keeps their after-write checkers. */
  writeCheckers?(context: Context): Promise<{ workspaces: readonly ProjectWorkspaceRef[]; store: AgentWriteCheckerStore }>;
}

export function registerAgentHostCapabilities<Context>(
  registrar: AgentCapabilityRegistrar<Context>,
  owners: AgentCapabilityPorts<Context>,
): () => void {
  type Call = { source: Context; invocation: HostCapabilityInvocation };
  const denied = () => agentErrors.session_unknown("Caller does not own the plugin or session", { key: "common.error.invalid" });
  // The Host-issued caller itself, never a copy: the Host knows its own issued callers by identity, so a round's reads as the plugin
  // (`skills:read`, specs/capability-pack §3.1) carry the very one this call was admitted with.
  const pluginFor = (call: Call): (HostPluginCaller & { readonly project_id: string }) | undefined => {
    const caller = call.invocation.plugin;
    if (call.invocation.consumer === "plugin" && !caller) throw denied();
    if (!caller) return undefined;
    caller.assertActive();
    if (!inProject(caller) || caller.project_id !== owners.projectId(call.source)) throw denied();
    return caller;
  };
  const ports = {
    agentHost: (call: Call) => owners.agentHost(call.source),
    projectId: (call: Call) => owners.projectId(call.source),
    // After the call's last check, and checked again before anything is written: a cancelled, revoked or stopped call republishes nothing.
    mcpChanged: async (call: Call, runtimeId: string, library: AgentMcpLibrary, owner: AgentSkillOwner) => {
      const check = () => call.invocation.assertAuthorityCurrent();
      await call.invocation.beforeEffect(); check();
      try { await owners.mcpChanged?.(call.source, runtimeId, library, owner, check); }
      catch {
        // The change itself succeeded; whoever follows it catches up on the next list. A call no longer current is refused, though.
        check();
      }
    },
    /** The calling plugin's own start authority: its declarations and grants, never a plugin an input names (R8 rule 1). */
    authority: async (call: Call): Promise<AgentStartAuthority> => {
      const caller = pluginFor(call);
      if (!caller) throw denied();
      const authority = await owners.authority(call.source, caller.plugin_id, caller);
      await call.invocation.beforeEffect(); call.invocation.assertAuthorityCurrent();
      return invocationAuthority(authority, call.invocation, caller);
    },
  };
  const register = <Input, Output>(definition: ActionDefinition<Input, Output>, handler: (call: Call, input: Input) => Output | Promise<Output>) =>
    registrar.register(definition, async (source, input, invocation) => {
      if (!invocation || typeof invocation.beforeEffect !== "function" || typeof invocation.assertAuthorityCurrent !== "function") throw denied();
      // Plugin hooks can run at every await. Validate and execute the same data,
      // even if a hook mutates the original request after its owner was checked.
      const snapshot = structuredClone(input);
      const call = { source, invocation };
      pluginFor(call);
      await invocation.beforeEffect(); invocation.assertAuthorityCurrent();
      const result = await withAgentEffect(owners.agentHost(source), invocation, async () => handler(call, snapshot)); invocation.assertAuthorityCurrent(); return result;
    });
  /** Who a session or round is for: the calling plugin's installation and person, never an input (R8 rule 1). */
  const ownerOf = (call: Call) => {
    const caller = pluginFor(call);
    if (!caller) throw denied();
    return { caller, owner: { project_id: caller.project_id, plugin_id: caller.plugin_id, install_id: caller.install_id, actor_id: caller.actor_id } };
  };
  const assertSessionOwner = (context: Call, owner: AgentSessionView["owner"]) => {
    if (owner?.project_id !== ports.projectId(context)) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
    const caller = pluginFor(context);
    if (caller && (owner.plugin_id !== caller.plugin_id || owner.install_id !== caller.install_id || owner.actor_id !== caller.actor_id)) throw denied();
  };
  const readScopedSession = async (context: Call, session: AgentSessionRef) => {
    const view = await ports.agentHost(context).adapter(session.runtime_id).readSession(session);
    assertSessionOwner(context, view.owner);
    await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
    return view;
  };
  const requireRun = async (context: Call, session: AgentSessionRef, run: AgentRunRef) => {
    const view = await readScopedSession(context, session);
    if (run.session_id !== session.session_id || !view.runs.some(entry => entry.run_id === run.run_id && entry.session_id === session.session_id)) {
      throw agentErrors.run_unknown("Run not found in this session", { key: "workbench.agent-host.error.run-missing" });
    }
    return view;
  };
  const answerAside = (call: Call, aside: AsideMaterial) => owners.answerAside?.(call.source, aside, call.invocation)
    ?? Promise.reject(agentErrors.capability_unavailable("No model answers questions beside a conversation", { key: "common.error.model-required" }));
  const calls: AgentCallPorts<Call> = { ...ports, answerAside, pluginFor, denied, readScopedSession, requireRun };
  const disposers = [
    register(agentHostCapabilities.listActions, async (context, [runtimeId]) => {
      const authority = await ports.authority(context);
      if (!ports.agentHost(context).adapter(runtimeId).descriptor.supports_action_tools || !authority.actions) return [];
      return (await authority.actions(runtimeId)).discover();
    }),
    register(agentHostCapabilities.listRuntimes, (context) => { if (!pluginFor(context)) throw denied(); return ports.agentHost(context).descriptors(); }),
    // Read from the caller's own declarations, which are public Manifest data.
    register(agentHostCapabilities.availableRoles, async (context, [runtimeId]) =>
      ports.agentHost(context).availableRoles(runtimeId, (await ports.authority(context)).manifest)
        .map(role => role.available ? role : { ...role, reason: tryUiText(role.text_key) ?? role.code })),

    register(agentHostCapabilities.createSession, async (context, [runtimeId, input]) => {
      const { owner } = ownerOf(context), authority = await ports.authority(context);
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      // Only what the contract names reaches the Runtime: a session takes no folder or anything else a caller adds (SSC-15).
      return ports.agentHost(context).createSession(runtimeId, { title: input.title, ...(input.role_id === undefined ? {} : { role_id: input.role_id }), ...owner }, authority);
    }),

    ...registerLifecycleActions(register, {
      adapter: (context: Call, runtime: string) => ports.agentHost(context).adapter(runtime),
      caller: pluginFor, assertOwner: assertSessionOwner, denied,
      check: async (context: Call) => { await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent(); },
      assertCurrent: (context: Call) => context.invocation.assertAuthorityCurrent(),
    }),
    register(agentHostCapabilities.readFinishedRuns, async (context, [sessions]) => {
      const host = ports.agentHost(context), live = new Set(host.descriptors().map(runtime => runtime.runtime_id));
      const rows = [];
      for (const session of sessions) {
        if (!live.has(session.runtime_id)) continue;
        const view = await readScopedSession(context, session);
        for (const ref of view.runs) {
          await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
          const run = view.latest_run?.ref.run_id === ref.run_id ? view.latest_run : await host.adapter(session.runtime_id).read(ref);
          if (isTerminalAgentPhase(run.phase) && run.ended_at) rows.push({ ...session, run_id: ref.run_id, phase: run.phase, ended_at: run.ended_at });
        }
      }
      return rows;
    }),
    register(agentHostCapabilities.readSession, async (context, [session]) =>
      await readScopedSession(context, session)),

    register(agentHostCapabilities.listPendingReviewIds, (context, [sessions]) => {
      const { owner } = ownerOf(context);
      return ports.agentHost(context).reviews.pendingIds(owner, sessions);
    }),

    register(agentHostCapabilities.endSessionWork, async (context, [session]) => {
      const { owner } = ownerOf(context), host = ports.agentHost(context);
      const assertIdle = async () => {
        const view = await readScopedSession(context, session);
        if (view.checkpoint_busy || view.recovery || view.latest_run && !isTerminalAgentPhase(view.latest_run.phase)) {
          throw agentErrors.delegation_changed("Session still has an active run or an unresolved result", { key: "workbench.agent-host.error.archive-pending" });
        }
      };
      await assertIdle();
      const store = host.workDelegations(session.runtime_id);
      if (!store) return;
      const control = { beforeEffect: assertIdle, assertCurrent: () => context.invocation.assertAuthorityCurrent() };
      await store.endSessionWork(owner, session.session_id, control);
    }),

    register(agentHostCapabilities.readSessionStatuses, async (context, [runtimeId, sessionIds]) => {
      if (!Array.isArray(sessionIds) || sessionIds.length > 1000 || sessionIds.some(id => typeof id !== "string" || !id)) throw agentErrors.session_unknown("Invalid session list", { key: "common.error.invalid" });
      const adapter = ports.agentHost(context).adapter(runtimeId), board = ports.projectId(context), caller = pluginFor(context);
      return Promise.all(sessionIds.map(async session_id => {
        const session = { runtime_id: runtimeId, session_id };
        try {
          if (adapter.readSessionStatus) {
            const { owner, status } = await adapter.readSessionStatus(session);
            if (owner?.project_id !== board) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
            // The fast path answers the same caller check as a full scoped read.
            if (caller && (owner.plugin_id !== caller.plugin_id || owner.install_id !== caller.install_id
              || owner.actor_id !== caller.actor_id)) throw denied();
            return status;
          }
          const view = await readScopedSession(context, session);
          return { session_id, latest_phase: view.latest_run?.phase ?? null, recovery: Boolean(view.recovery), checkpoint_busy: view.checkpoint_busy === true };
        } catch (error) {
          const code = error instanceof ActionError ? error.code : "actions.execution_failed";
          const text_key = error instanceof ActionError && error.text_key ? error.text_key : "workbench.agent-host.error.session-unreadable";
          const args = error instanceof ActionError ? error.text_args : undefined;
          return { session_id, code, text_key, ...(args && { text_args: args }), error: tryUiText(text_key, args) ?? code };
        }
      }));
    }),

    // The round is the caller's, in a session that is the caller's (readScopedSession), on the runtime that session is on.
    register(agentHostCapabilities.startRun, async (context, [runtimeId, input]) => {
      const { owner } = ownerOf(context);
      if (runtimeId !== input.session.runtime_id) throw agentErrors.session_unknown("Run and session runtimes differ", { key: "common.error.invalid" });
      const authority = await ports.authority(context);
      await readScopedSession(context, input.session);
      return ports.agentHost(context).start(runtimeId, { ...input, ...owner }, authority);
    }),
    // Picks a plugin carries for a later round, read now as that plugin reads them (the readers its start would get, never wider).
    register(agentHostCapabilities.checkMaterials, async (context, input) => {
      const authority = await ports.authority(context);
      // It ends with the plugin and with the call that asked for it.
      const signals = [authority.revocationSignal, context.invocation.signal].filter((signal): signal is AbortSignal => signal !== undefined);
      return checkPickedMaterials(input, authority.materialReaders, signals.length > 1 ? AbortSignal.any(signals) : signals[0]);
    }),

    ...registerConversationActions(register, calls),
    ...registerLibraryActions(register, calls),
    ...registerRunActions(register, calls),
    ...registerMessageActions(register, calls),
    // What this project's sessions wait for and how they go on, and what a plugin tells one of their rounds (session-actions), and the person's after-write checkers (write-checker-actions).
    ...registerSessionActions(register, { pluginFor, originalInput: call => owners.originalInput?.(call.source, pluginFor(call)), adapter: (call, runtimeId) => ports.agentHost(call).adapter(runtimeId), projectId: ports.projectId, requireRun,
      ownsSession: (call, session) => readScopedSession(call, session).then(() => true, () => false), actions: async (call, runtimeId, session) => { const authority = await ports.authority(call); return authority.actions ? authority.actions(runtimeId, undefined, session) : undefined; } }),
    ...registerWriteCheckerActions(register, { pluginFor, projectId: ports.projectId, writeCheckers: call => owners.writeCheckers?.(call.source) ?? Promise.reject(agentErrors.capability_unavailable("Write checker service is not connected", { key: "common.error.invalid" })) }),
    ...registerRecoveryActions(register, calls),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** Canonical lifecycle never restores Run controls or loads transcript history for an owner check. */
function registerLifecycleActions<Context>(register: <Input, Output>(definition: ActionDefinition<Input, Output>,
  handler: (context: Context, input: Input) => Output | Promise<Output>) => () => void, ports: {
  adapter(context: Context, runtime: string): import("@molis-ai/molis-work-contracts/services/agent-host").AgentRuntimeAdapter;
  caller(context: Context): HostPluginCaller | undefined;
  assertOwner(context: Context, owner: AgentSessionView["owner"]): void;
  denied(): Error; check(context: Context): Promise<void>; assertCurrent(context: Context): void;
}) {
  const operations = [["read", agentHostCapabilities.readSessionLifecycle], ["archive", agentHostCapabilities.archiveSession],
    ["unarchive", agentHostCapabilities.unarchiveSession]] as const;
  const lifecycle = operations.map(([command, definition]) => register(definition, async (context, [session]) => {
    if (!ports.caller(context)) throw ports.denied();
    const adapter = ports.adapter(context, session.runtime_id), capability = adapter.sessionLifecycle;
    if (!capability || !adapter.withEffect) throw agentErrors.capability_unavailable("Runtime does not support session lifecycle changes", { key: "common.error.invalid" });
    const current = await capability.read(session); ports.assertOwner(context, current.owner);
    await ports.check(context);
    if (command !== "read") await capability[command](session);
    const result = await capability.read(session);
    ports.assertOwner(context, result.owner); ports.assertCurrent(context);
    return result.view;
  }));
  // Ending and deleting a conversation: its owner only; the round stops before any cell is cancelled.
  const conversation = ([["end", agentHostCapabilities.endConversation], ["remove", agentHostCapabilities.removeConversation]] as const)
    .map(([command, definition]) => register(definition, async (context, [session]) => {
      if (!ports.caller(context)) throw ports.denied();
      const capability = ports.adapter(context, session.runtime_id).sessionLifecycle;
      if (!capability) throw agentErrors.capability_unavailable("Runtime has no conversation board", { key: "common.error.invalid" });
      ports.assertOwner(context, (await capability.read(session)).owner);
      await ports.check(context);
      return capability[command](session);
    }));
  return [...lifecycle, ...conversation];
}
/** A caller issued for a project, not the Home. */
const inProject = (caller: HostPluginCaller): caller is HostPluginCaller & { readonly project_id: string } => caller.project_id !== null;

function invocationAuthority(authority: AgentStartAuthority, invocation: HostCapabilityInvocation, caller?: HostPluginCaller): AgentStartAuthority {
  // A Host whose authority carries a revocation signal decides how the caller's stop reaches the round (it already follows the caller);
  // without one, the caller's own stop ends it.
  const revocationSignal = authority.revocationSignal ?? caller?.signal;
  return { ...authority,
    ...(revocationSignal ? { revocationSignal } : {}),
    beforeStart: async () => { await authority.beforeStart?.(); await invocation.beforeEffect(); },
    assertBeforeStart: () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authorization check must be synchronous"); invocation.assertAuthorityCurrent(); },
    assertBeforeDispatch: () => { caller?.assertActive(); requireSynchronous(authority.assertBeforeDispatch?.(), "Final authorization check must be synchronous"); },
    beforeDispatch: async () => {
      caller?.assertActive();
      const fence = await authority.beforeDispatch?.();
      caller?.assertActive();
      return () => { caller?.assertActive(); requireSynchronous(fence?.(), "Final dispatch check must be synchronous"); caller?.assertActive(); };
    },
  };
}
