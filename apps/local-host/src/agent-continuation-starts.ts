import { isDeepStrictEqual } from "node:util";
import {
  ActionError,
  type ActionCallContext,
  type ActionClient,
  type ActionNamedSkills,
  type ActionSkillRound,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { HOST_AGENT_CONTINUATION_READY_EVENT, type HostAgentContinuationReadyPayload, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentCollaborationPort, AgentContinuationStartAnswer, AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { SkillRef, SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  SKILLS_PROVIDER_ID,
  SKILLS_READ_PERMISSION,
  skillCatalogActions,
  type SkillBodyReadResult,
  type SkillCatalogEntry,
} from "@molis-ai/molis-work-contracts/services/skills";
import { currentPluginInvocation, type PluginHostEvents } from "@molis-ai/molis-work-plugin-runtime";
import type { AgentRoleSkillList, AgentRoundSkillCatalog, AgentSkillSource } from "@molis-ai/molis-work-service-agent-host";
import { attentionChanged } from "./attention-reader.js";

// ── Continuation start hub & plugin forwarder ────────────────────────────────────────────────────────────────────────

const RUNTIME = "prologue";

export interface AgentContinuationStarts {
  /** An owner's own start for its sessions' continuations; one per owner. The returned function withdraws it. */
  serve(owner: AgentContinuationStartRequest["owner"], start: (request: AgentContinuationStartRequest) => Promise<AgentContinuationStartAnswer>): () => void;
  /** A project's platform hears the continuations of its plugins' sessions. The returned function stops it. */
  observeProject(projectId: string, listener: (request: AgentContinuationStartRequest) => void): () => void;
}

/** What the hub needs of the Agent Host: its registered runtimes, and the continuation port each may have. */
export interface ContinuationStartHost {
  descriptors(): ReadonlyArray<{ runtime_id: string }>;
  adapter(runtimeId: string): { collaboration?: Pick<AgentCollaborationPort, "serveStarts"> };
}

const HUBS = new WeakMap<ContinuationStartHost, { hub: AgentContinuationStarts; serve(): void }>();

export function agentContinuationStarts(host: ContinuationStartHost): AgentContinuationStarts {
  const known = HUBS.get(host);
  if (known) { known.serve(); return known.hub; }
  const owners = new Map<string, (request: AgentContinuationStartRequest) => Promise<AgentContinuationStartAnswer>>();
  const ownerKey = (owner: AgentContinuationStartRequest["owner"]) => JSON.stringify([owner.plugin_id, owner.install_id]);
  const projects = new Map<string, Set<(request: AgentContinuationStartRequest) => void>>();
  const hub: AgentContinuationStarts = {
    serve(owner, start) {
      const key = ownerKey(owner);
      owners.set(key, start);
      return () => { if (owners.get(key) === start) owners.delete(key); };
    },
    observeProject(projectId, listener) {
      const listeners = projects.get(projectId) ?? new Set();
      listeners.add(listener); projects.set(projectId, listeners);
      return () => { listeners.delete(listener); if (!listeners.size && projects.get(projectId) === listeners) projects.delete(projectId); };
    },
  };
  let served = false;
  const serve = () => {
    if (served || !host.descriptors().some(descriptor => descriptor.runtime_id === RUNTIME)) return;
    served = true;
    host.adapter(RUNTIME).collaboration?.serveStarts(async request => {
      const own = owners.get(ownerKey(request.owner));
      if (own) return own(request);
      attentionChanged(request.project_id);
      const listeners = projects.get(request.project_id);
      if (!listeners?.size) return { later: { code: "agent.continuation_owner_not_running" } };
      for (const listener of [...listeners]) { try { listener(request); } catch { /* one project's fault stays its own */ } }
      return { later: { code: "agent.continuation_app_starts" } };
    });
  };
  HUBS.set(host, { hub, serve });
  serve();
  return hub;
}

/** A project's continuations of its plugins' sessions, as the entry point that opened it hears them. */
export type ObserveContinuations = (listener: (request: AgentContinuationStartRequest) => void) => () => void;

export function continuationForwarder(hostEvents: Pick<PluginHostEvents, "notify">) {
  let current: ObserveContinuations | undefined, unsubscribe: (() => void) | undefined;
  return {
    update(next: ObserveContinuations | undefined): void {
      if (next === current) return;
      unsubscribe?.(); current = next;
      unsubscribe = next?.(request => {
        const payload: HostAgentContinuationReadyPayload = { runtime_id: request.runtime_id, session_id: request.session_id, request_key: request.request_key, wait_id: request.wait_id };
        hostEvents.notify(request.owner, { event_type_id: HOST_AGENT_CONTINUATION_READY_EVENT, type_version: 1, payload, correlation_id: request.request_key });
      });
    },
    stop(): void { unsubscribe?.(); unsubscribe = undefined; current = undefined; },
  };
}

// ── Background work authority lookup (S-27) ──────────────────────────────────────────────────────────────────────────

type WorkAuthorityResolver = (at: { taskboard_id: string; node_id: string }) => Promise<{ actions: { client: AgentActionClient } } | undefined>;

const workAuthorityResolvers = new WeakMap<object, WorkAuthorityResolver>();

export function registerWorkAuthority(owner: object, resolver: WorkAuthorityResolver): () => void {
  workAuthorityResolvers.set(owner, resolver);
  return () => { if (workAuthorityResolvers.get(owner) === resolver) workAuthorityResolvers.delete(owner); };
}

/** The runtime's `checks.workAuthority` for `owner`: whoever registered answers; before anyone has, the look throws (not known yet). */
export function workAuthorityCheck(owner: object): WorkAuthorityResolver {
  return async at => {
    const resolve = workAuthorityResolvers.get(owner);
    if (!resolve) throw new ActionError("actions.service_unavailable", "Background task service not configured", { text_key: "common.error.unavailable" });
    return resolve(at);
  };
}

// ── Round skill catalog & delegation binding (S-skill-catalog, S-skill-delegation) ───────────────────────────────────

export function currentNamedSkills(caller: HostPluginCaller | undefined): { named: ActionNamedSkills; person: ActionCallContext } | undefined {
  const invocation = currentPluginInvocation();
  if (!invocation || !("definition" in invocation) || !caller || invocation.install_id !== caller.install_id) return undefined;
  const named = invocation.caller.named_skills;
  return named && named.install_id === caller.install_id && named.action.capability_id === invocation.definition.capability_id ? { named: structuredClone(named), person: invocation.caller } : undefined;
}

/** The starting plugin's own installation as a `SkillSelection` names it, from its installation record. */
export function ownSkillSource(record: PluginInstanceRecord): AgentSkillSource {
  return { source: { kind: "plugin", plugin_id: record.plugin_id }, install_id: record.install_id };
}

export interface RoundSkillReaders {
  client: ActionClient;
  /** The plugin starting the round, as its own installation calls with its own grants. */
  plugin: ActionCallContext;
  /** The Host's delegation that started this call named these: they are read as the delegating person (§3.1, the one exception). */
  delegated?: { person: ActionCallContext; refs: readonly SkillSelection[] };
  named: readonly SkillSelection[];
  /** The starting plugin's declared scene, or `agent` (`AgentRoundSkillCatalog.consumer`). */
  consumer: string;
}

/** A round's own catalog call: `skill_round` is written only here, so nothing a plugin or a model sends can carry it. */
function skillReading(caller: ActionCallContext, consumer: NonNullable<ActionSkillRound["consumer"]>, named: readonly SkillSelection[], assembled?: readonly SkillRef[]): ActionCallContext {
  if (caller.audience === "plugin" && !caller.permissions.includes(SKILLS_READ_PERMISSION)) {
    throw new ActionError("actions.forbidden", "Plugin lacks skill catalog access", { text_key: "workbench.skill-catalog.error.plugin-scope" });
  }
  return { ...caller, skill_round: { consumer, named: structuredClone(named), ...(assembled ? { assembled: structuredClone(assembled) } : {}) },
    allowed_actions: [skillCatalogActions.list, skillCatalogActions.readBodies].map(action => ({ capability_id: action.capability_id, provider_id: SKILLS_PROVIDER_ID })) };
}

export function roundSkillCatalog(readers: RoundSkillReaders): AgentRoundSkillCatalog {
  const groups = (refs: readonly SkillSelection[]) => {
    const delegated = refs.filter(ref => readers.delegated?.refs.some(named => isDeepStrictEqual(named, ref)));
    const own = refs.filter(ref => !delegated.includes(ref));
    return [...(own.length ? [{ caller: readers.plugin, refs: own }] : []), ...(delegated.length ? [{ caller: readers.delegated!.person, refs: delegated }] : [])];
  };
  const reading = (caller: ActionCallContext, consumer: NonNullable<ActionSkillRound["consumer"]>) => skillReading(caller, consumer, readers.named);
  const list = { capability_id: skillCatalogActions.list.capability_id, provider_id: SKILLS_PROVIDER_ID };
  const read = { capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID };
  return {
    named: readers.named,
    consumer: readers.consumer,
    list: async (consumer, refs) => (await Promise.all(groups(refs).map(async group =>
      (await readers.client.invoke(reading(group.caller, consumer), list, { view: "model" }) as { skills: SkillCatalogEntry[] }).skills))).flat(),
    readBodies: async (consumer, refs) => (await Promise.all(groups(refs).map(async group =>
      (await readers.client.invoke(reading(group.caller, consumer), read, { refs: group.refs }) as { results: SkillBodyReadResult[] }).results))).flat(),
  };
}

export function roundRoleSkills(readers: RoundSkillReaders): AgentRoleSkillList {
  return async (consumer, refs) => !readers.plugin.permissions.includes(SKILLS_READ_PERMISSION) ? [] : (await readers.client.invoke(skillReading(readers.plugin, consumer, readers.named, refs),
    { capability_id: skillCatalogActions.list.capability_id, provider_id: SKILLS_PROVIDER_ID }, { view: "model" }) as { skills: SkillCatalogEntry[] }).skills;
}
