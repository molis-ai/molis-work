import { type AgentConversationDeclaration, type AgentManifest, type AgentRoleDeclaration, CONVERSATION_FULL_AT, CONVERSATION_HOST_TOOLS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { AGENT_ROUNDS_ALONE, type AgentContinuationStartAnswer, type AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentErrors } from "../errors.js";

type Declared = AgentConversationDeclaration;

/** `agent.conversation` with everything it leaves out filled in. A field still absent here is one the platform has no word on either. */
export interface AgentConversationRules extends Pick<Declared, "materials_action" | "effort" | "max_output_tokens" | "max_total_tokens"> {
  role_id: string | undefined;
  own_role_only: string[];
  full: NonNullable<Declared["full"]> & { window_ratio: number };
  done: NonNullable<Declared["done"]> & { stuck_after: number };
  rounds_alone: number;
  /** Absent where the platform answers for no work handed to it. */
  takes_work: Required<NonNullable<Declared["takes_work"]>> | undefined;
}

/** A role with what it left out filled in: how far it may act, and the tools it holds. */
export type AgentRole = AgentRoleDeclaration & Required<Pick<AgentRoleDeclaration, "execution" | "host_tools">>;

/** An Agent declaration with nothing left open: no code after `withDefaults` asks what an absent field means. */
export type AgentDeclaration = Omit<AgentManifest, "roles" | "conversation"> & { roles: AgentRole[]; conversation: AgentConversationRules };

/** Replies in a row that moved nothing on before a round stops and says so (decision 118). */
const STUCK_AFTER = 3;

/**
 * The declaration in force: what the plugin wrote, and the platform's default for each field it left out. This is the one place that knows
 * the defaults: the Agent Host asks it where an authority comes in (`completed`), the Host's own readers of a Manifest before they read one.
 */
export function withDefaults(manifest: AgentManifest): AgentDeclaration {
  const said = manifest.conversation ?? {};
  return { ...manifest,
    // A role that says nothing of its tools holds the conversation's own; `[]` says it holds none.
    roles: manifest.roles.map(role => ({ ...role, execution: role.execution ?? "read-only", host_tools: role.host_tools ?? [...CONVERSATION_HOST_TOOLS] })),
    conversation: {
      role_id: said.role_id ?? manifest.roles[0]?.role_id,
      own_role_only: said.own_role_only ?? [],
      full: { ...said.full, window_ratio: said.full?.window_ratio ?? CONVERSATION_FULL_AT },
      done: { ...said.done, stuck_after: said.done?.stuck_after ?? STUCK_AFTER },
      rounds_alone: said.rounds_alone ?? AGENT_ROUNDS_ALONE,
      takes_work: said.takes_work && { ...said.takes_work, role_ids: said.takes_work.role_ids ?? manifest.roles.map(role => role.role_id) },
      // Nothing of the platform's stands in for these: none is given, and the person's settings or the model's own hold.
      materials_action: said.materials_action, effort: said.effort, max_output_tokens: said.max_output_tokens, max_total_tokens: said.max_total_tokens,
    } };
}

/**
 * The role of a round that names none: the first that was said, else the one a new conversation starts as. One the plugin has no longer is refused
 * and never swapped for another, which might do more than the one that was meant.
 */
export function standingRole({ roles, conversation }: AgentDeclaration, ...said: ReadonlyArray<string | undefined>): AgentRole | undefined {
  const wanted = said.find(role_id => role_id !== undefined) ?? conversation.role_id, role = roles.find(({ role_id }) => role_id === wanted);
  if (!role && wanted !== undefined) throw agentErrors.role_execution_exceeded("Original role is no longer available", { key: "workbench.agent-host.error.role-unavailable" });
  return role;
}

/**
 * What a session is refused before it goes on by itself, whoever starts its rounds: the person stopped it, or it went on in as many rounds in a
 * row as it may with nobody there (`rounds_alone`). One that only waited for its turn was let go on already.
 */
export function mayGoOnAlone({ rounds_alone, queued, stopped }: Pick<AgentContinuationStartRequest, "rounds_alone" | "queued" | "stopped">, agent: AgentManifest | undefined): AgentContinuationStartAnswer | undefined {
  if (stopped) return { refused: { code: "agent.stopped_by_person" } };
  if (!queued && rounds_alone >= (agent ? withDefaults(agent).conversation.rounds_alone : AGENT_ROUNDS_ALONE)) return { refused: { code: "agent.auto_round_cap" } };
  return undefined;
}

/** An authority whose declaration is complete. */
export type Completed<Authority> = Omit<Authority, "manifest"> & { manifest: AgentDeclaration };

/**
 * The authority a composition gave, with its declaration complete. Underneath it stays the composition's own object, so a check that reads
 * live state (a Character removed mid-round) still reads it live.
 */
export const completed = <Authority extends { manifest: AgentManifest }>(authority: Authority) =>
  Object.create(authority, { manifest: { value: withDefaults(authority.manifest), enumerable: true } }) as Completed<Authority>;
