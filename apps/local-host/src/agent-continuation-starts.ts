import { isDeepStrictEqual } from "node:util";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import {
  ActionError,
  type ActionCallContext,
  type ActionClient,
  type ActionNamedSkills,
  type ActionSkillRound,
  platformErrorKind,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { type AgentCollaborationPort, type AgentContinuationStartAnswer, type AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { SkillRef, SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  SKILLS_PROVIDER_ID,
  SKILLS_READ_PERMISSION,
  skillCatalogActions,
  type SkillBodyReadResult,
  type SkillCatalogEntry,
} from "@molis-ai/molis-work-contracts/services/skills";
import { hostLog, repeatingFailure } from "@molis-ai/molis-work-host-base";
import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentRoleSkillList, AgentRoundSkillCatalog } from "@molis-ai/molis-work-service-agent-host";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";

// ── Who starts a continuation ────────────────────────────────────────────────────────────────────────────────────────

const RUNTIME = "prologue";

type Start = (request: AgentContinuationStartRequest) => Promise<AgentContinuationStartAnswer>;

/**
 * What a start that failed comes to, whoever's it was. Only what the owner itself lacks is later: "unavailable" is also said of a model or a key, which
 * asking again brings nobody to. Any other failure is a refusal the person sees, with the dictionary's words for it where it has some.
 */
export function failedStart(error: unknown, { owner, project_id, session_id }: Pick<AgentContinuationStartRequest, "owner" | "project_id" | "session_id">): AgentContinuationStartAnswer {
  const failure = (error ?? {}) as { code?: unknown; kind?: unknown }, aborted = isAbortError(error);
  const code = typeof failure.code === "string" ? failure.code : aborted ? "actions.cancelled" : "agent.continuation_failed";
  const kind = aborted ? "cancelled" : failure.kind ?? platformErrorKind(code), reason = { code };
  if (kind === "forbidden" || kind === "cancelled" || code === "actions.plugin_unavailable" || code === "actions.host_closed") return { later: reason };
  hostLog.warn("agent-host", "continuation_start_failed", error, { plugin_id: owner.plugin_id, partition_id: project_id, session_id });
  return { refused: { ...reason, ...(error instanceof ActionError && error.text_key ? { text_key: error.text_key, ...(error.text_args ? { text_args: error.text_args } : {}) } : {}) } };
}

export interface AgentContinuationStarts {
  /** An owner's own start for its sessions' continuations; one per owner. The returned function withdraws it. */
  serve(owner: AgentContinuationStartRequest["owner"], start: Start): () => void;
  /**
   * How every other owner's are started: by the plugin that owns the session (`continuePluginRound`). `held`: one was refused, whoever's it is, and
   * now waits for the person, so what shows that session reads it again.
   */
  servePlugins(start: Start, held: (request: AgentContinuationStartRequest) => void): void;
  /** Asked of every start first, whoever's session it is: it calls the owner's own start, or answers in its stead (`AgentWorks.goOn`). */
  through(gate: (request: AgentContinuationStartRequest, start: () => Promise<AgentContinuationStartAnswer>) => Promise<AgentContinuationStartAnswer>): void;
}

/** What the hub needs of the Agent Host: its registered runtimes, and the continuation port each may have. */
export interface ContinuationStartHost {
  descriptors(): ReadonlyArray<{ runtime_id: string }>;
  adapter(runtimeId: string): { collaboration?: Pick<AgentCollaborationPort, "serveStarts" | "ownerRuns"> };
}

/** A start that broke is asked for again and again by the runtime's side: written once until that session's start works. */
const startFailures = repeatingFailure("agent-host", "continuation_start_broken");

const HUBS = new WeakMap<ContinuationStartHost, { hub: AgentContinuationStarts; serve(): void }>();

export function agentContinuationStarts(host: ContinuationStartHost): AgentContinuationStarts {
  const known = HUBS.get(host);
  if (known) { known.serve(); return known.hub; }
  const owners = new Map<string, Start>();
  const ownerKey = (owner: AgentContinuationStartRequest["owner"]) => JSON.stringify([owner.plugin_id, owner.install_id]);
  let plugins: { start: Start; held(request: AgentContinuationStartRequest): void } | undefined, gate: Parameters<AgentContinuationStarts["through"]>[0] = (_request, start) => start(), served = false;
  const hub: AgentContinuationStarts = {
    serve(owner, start) {
      const key = ownerKey(owner);
      owners.set(key, start);
      // What became ready while nobody started this owner's sessions was put off, and nothing else asks again.
      if (served) host.adapter(RUNTIME).collaboration?.ownerRuns(owner);
      return () => { if (owners.get(key) === start) owners.delete(key); };
    },
    servePlugins(start, held) { plugins = { start, held }; },
    through(asked) { gate = asked; },
  };
  const startOf: Start = async request => {
    const start = owners.get(ownerKey(request.owner)) ?? plugins?.start;
    if (!start) return { later: { code: "agent.continuation_owner_not_running" } };
    attentionChanged(request.project_id);
    // What the Host broke on, its storage busy, decides nothing: it is asked for again.
    const answer = await start(request).catch(error => { if (error instanceof ActionError) return failedStart(error, request); throw error; });
    // Once the refusal is kept, which happens as this answer is taken.
    if ("refused" in answer) setImmediate(() => { attentionChanged(request.project_id); plugins?.held(request); });
    return answer;
  };
  const serve = () => {
    if (served || !host.descriptors().some(descriptor => descriptor.runtime_id === RUNTIME)) return;
    served = true;
    host.adapter(RUNTIME).collaboration?.serveStarts(async request => {
      try {
        const answer = await gate(request, () => startOf(request));
        startFailures.worked(request.session_id);
        return answer;
      } catch (error) { startFailures.failed(request.session_id, error, { session_id: request.session_id }); throw error; }
    });
  };
  HUBS.set(host, { hub, serve });
  serve();
  return hub;
}

// ── Background work authority lookup (S-27) ──────────────────────────────────────────────────────────────────────────

type KeptRoundsPort = NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["given"]>;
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

// ── What the Assistant's rounds were given of the looks they wait on (S-27) ───────────────────────────────────────────

const keptRounds = new WeakMap<object, KeptRoundsPort>();
export function registerKeptRounds(owner: object, port: KeptRoundsPort): () => void {
  keptRounds.set(owner, port);
  return () => { if (keptRounds.get(owner) === port) keptRounds.delete(owner); };
}
/** The runtime's `checks.given` for `owner`: a conversation of anybody else's is nobody's here, and before the Assistant is there its looks cannot be told yet. */
export const keptRoundsCheck = (owner: object, isAssistants: (sessionId: string) => Promise<boolean>): KeptRoundsPort => ({
  keep: (round, look) => keptRounds.get(owner)?.keep(round, look),
  async of(round) {
    const port = keptRounds.get(owner);
    if (port) return port.of(round);
    if (await isAssistants(round.session_id)) throw new ActionError("actions.service_unavailable", "The Assistant is not there yet", { text_key: "common.error.unavailable" });
    return undefined;
  },
});

// ── Round skill catalog & delegation binding (S-skill-catalog, S-skill-delegation) ───────────────────────────────────

export function currentNamedSkills(caller: HostPluginCaller | undefined): { named: ActionNamedSkills; person: ActionCallContext } | undefined {
  const invocation = currentPluginInvocation();
  if (!invocation || !("definition" in invocation) || !caller || invocation.install_id !== caller.install_id) return undefined;
  const named = invocation.caller.named_skills;
  return named && named.install_id === caller.install_id && named.action.capability_id === invocation.definition.capability_id ? { named: structuredClone(named), person: invocation.caller } : undefined;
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
