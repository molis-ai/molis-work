/**
 * The Studio's builder on the Home's one Agent Host (spec §5.5 pillar one): the Studio is a platform entry like the Assistant, so the Host
 * gives its rounds their start authority here, the same way it does the Assistant's (`assistant/assistant-round-actions.ts`), and the Agent Host
 * makes the same checks on it before anything reaches the runtime (role, execution, directory, tools). Nothing here calls a model.
 *
 * A round works in the draft's real folder and nowhere else: it is the round's only authorized directory, so the Agent Host refuses any
 * other (`placeOf`), and every write in it is reviewed as Coding's writes are. Its only actions are the Studio's own that the round names
 * (`STUDIO_ROUND_TOOLS`), called as this round's runtime with no permissions of its own, and only on its own draft.
 */
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionReference, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient, AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_INSTALL_ID, PLUGIN_STUDIO_PROMPTS, PLUGIN_STUDIO_ROLE_ID,
  PLUGIN_STUDIO_STANDARDS, studioErrors, studioStandardsText, type StudioAgentPort, type StudioRound,
} from "@molis-ai/molis-work-plugin-studio";
import { PROLOGUE_RUNTIME_ID, type AgentHost, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { currentCallId, newCallId } from "@molis-ai/molis-work-kernel";
import type { HostActionClient } from "./local-host-types.js";
import { modelRoundLocale, replyLanguage } from "./reply-language.js";
import { isWebLocale } from "./web-locale.js";

export interface PluginStudioAgentPorts {
  readonly homeDirectory: string;
  readonly agentHost: Pick<AgentHost, "createSession" | "start" | "adapter">;
  /** Starts the Agent runtime when it has not started yet. */
  ready(): Promise<void>;
  homeActionClient(): HostActionClient;
  lifecycle(): string;
}

const same = (a: ActionReference, b: ExactActionReference) =>
  a.capability_id === b.capability_id && a.provider_id === b.provider_id;
const closed = () => new ActionError("actions.host_closed", "Studio agent host closed", { text_key: "common.error.unavailable" });

/** The round's actions: only the Studio's own it names, each only for this round's draft. */
function roundActions(ports: PluginStudioAgentPorts, round: StudioRound, runtimeId: string, callId: string,
  validate: (() => void | Promise<void>) | undefined, session: AgentSessionRef | undefined): AgentActionClient {
  const client = ports.homeActionClient();
  const context = (signal?: AbortSignal): ActionCallContext => ({
    actor_id: `agent:${runtimeId}`, call_id: callId, project_id: null, audience: "agent", principal: { kind: "system" },
    permissions: [], ...(round.locale ? { locale: round.locale } : {}), ...(signal ? { signal } : {}),
    ...(session ? { runtime_session_id: session.session_id, audit_actor_id: `agent:${runtimeId}:${session.session_id}` } : {}),
  });
  const named = (reference: ActionReference) => round.action_tools.some(tool => same(reference, tool));
  const ownDraft = (input: unknown) => {
    const buildUuid = input && typeof input === "object" ? (input as { build_uuid?: unknown }).build_uuid : undefined;
    if (buildUuid !== round.build_uuid) throw new ActionError("plugin_builder.draft_missing", "Studio round cannot access another draft", { kind: "not_found", text_key: "workbench.plugin-studio.error.round-draft" });
  };
  const current = async () => { await validate?.(); if (ports.lifecycle() !== "running") throw closed(); };
  return {
    discover: async () => { await current(); return (await client.discover(context())).filter(view => named({ ...view, provider_id: view.provider.provider_id })); },
    discoverOne: async reference => {
      await current();
      if (!named(reference)) return undefined;
      return client.discoverOne ? client.discoverOne(context(), reference) : (await client.discover(context())).find(view => named({ ...view, provider_id: view.provider.provider_id }) && view.capability_id === reference.capability_id);
    },
    check: async (reference, input) => { await current(); if (!named(reference)) throw closed(); ownDraft(input); },
    invoke: async (reference, input, signal) => {
      if (!named(reference)) throw new ActionError("actions.missing", "Action not available to this Studio round", { kind: "not_found", text_key: "common.error.not-found" });
      ownDraft(input);
      await current();
      return client.invoke(context(signal), reference, input);
    },
  };
}

/** The Studio's builder rounds, run on the Home's Agent Host. */
export function pluginStudioAgentPort(ports: PluginStudioAgentPorts): StudioAgentPort {
  const runtimeId = PROLOGUE_RUNTIME_ID;
  const authority = (round: StudioRound): AgentStartAuthority => {
    const callId = round.call_id ?? currentCallId() ?? newCallId();
    const locale = round.locale && isWebLocale(round.locale) ? round.locale : modelRoundLocale(ports.homeDirectory);
    const { signal, beforeEffect } = round;
    return {
      call_id: callId, reply_language: replyLanguage(locale), manifest: PLUGIN_STUDIO_AGENT, prompts: PLUGIN_STUDIO_PROMPTS,
      base_settings: { declaration: PLUGIN_STUDIO_STANDARDS, body: studioStandardsText(round.settings) },
      authorizedDirectories: [round.directory],
      // The original call's checks, run again right before the round is handed to the runtime: a cancelled or revoked send starts nothing.
      beforeStart: async () => { signal?.throwIfAborted(); await beforeEffect?.(); signal?.throwIfAborted(); },
      assertBeforeStart: () => { signal?.throwIfAborted(); if (ports.lifecycle() !== "running") throw closed(); },
      assertBeforeDispatch: () => { if (ports.lifecycle() !== "running") throw closed(); },
      actions: async (id, validate, session) => roundActions(ports, round, id, callId, validate, session),
    };
  };
  return {
    async send(round) {
      await ports.ready();
      const owner = { project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: PLUGIN_STUDIO_AGENT_OWNER, install_id: PLUGIN_STUDIO_INSTALL_ID, actor_id: round.actor_id };
      const directory = { canonical_path: round.directory, realpath_verified: true };
      const held = authority(round);
      const session = round.session_id ? { runtime_id: runtimeId, session_id: round.session_id }
        : await ports.agentHost.createSession(runtimeId, { ...owner, title: round.title, directory, role_id: PLUGIN_STUDIO_ROLE_ID }, held);
      const { agent } = round.settings;
      const handle = await ports.agentHost.start(runtimeId, {
        ...owner, session, role_id: PLUGIN_STUDIO_ROLE_ID, directory, task: round.task, session_title: round.title, history: "session",
        action_tools: round.action_tools.map(tool => ({ ...tool })), text_materials: round.materials.map(material => ({ ...material })),
        budget: { max_turns: agent.max_turns },
        ...(agent.model ? { model_selection: { ...agent.model } } : {}), ...(agent.reasoning_effort ? { reasoning_effort: agent.reasoning_effort } : {}),
      }, held);
      return { session_id: session.session_id, run_id: handle.ref.run_id };
    },
    async read(sessionId) {
      await ports.ready();
      return ports.agentHost.adapter(runtimeId).readSession({ runtime_id: runtimeId, session_id: sessionId });
    },
    async control(run, control, call = {}) {
      await ports.ready();
      const adapter = ports.agentHost.adapter(runtimeId);
      // The same guards as the Agent Host's own run control (`agent.run.control`): the caller's check right before the runtime acts, and a
      // model switch only on a runtime that can make it under the original call's authority.
      if (control.kind === "switch-model" && !adapter.withEffect) throw studioErrors.agent_unavailable("Runtime cannot switch models under the original call authority", { key: "workbench.agent-host.error.switch-unavailable" });
      call.signal?.throwIfAborted();
      await call.beforeEffect?.();
      if (ports.lifecycle() !== "running") throw closed();
      if (control.kind === "switch-model" && call.beforeEffect) {
        await adapter.withEffect!({ beforeEffect: call.beforeEffect, assert_current: () => { call.signal?.throwIfAborted(); } }, () => adapter.control(run, control));
      } else await adapter.control(run, control);
    },
    async end(sessionId) {
      await ports.ready();
      const adapter = ports.agentHost.adapter(runtimeId), session = { runtime_id: runtimeId, session_id: sessionId };
      // Archiving ends the conversation first: its round stops and its unfinished work is cancelled. A runtime without archiving gets
      // its latest round cancelled.
      if (adapter.sessionLifecycle) { await adapter.sessionLifecycle.archive(session); return; }
      const view = await adapter.readSession(session);
      if (view.latest_run) await adapter.control(view.latest_run.ref, { kind: "cancel" }).catch(() => undefined);
    },
  };
}

/** The port each running Host lends the Studio's actions, once its Agent service is up. */
const ports = new WeakMap<object, StudioAgentPort>();
export function registerPluginStudioAgent(host: object, port: StudioAgentPort): () => void {
  ports.set(host, port);
  return () => { if (ports.get(host) === port) ports.delete(host); };
}
export const pluginStudioAgentFor = (host: object): StudioAgentPort | undefined => ports.get(host);
