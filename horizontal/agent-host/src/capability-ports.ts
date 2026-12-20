import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityInvocation, HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentConversationAskResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentMcpLibrary, AgentRunRef, AgentSessionRef, AgentSessionView, AgentSkillOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost, AgentStartAuthority } from "./index.js";

export type Call = { invocation: HostCapabilityInvocation };
/** The registration helper, for actions only: each of these is in the action directory, never a typed-only capability. */
export type Register<C extends Call> = <Input, Output>(definition: ActionDefinition<Input, Output>, handler: (call: C, input: Input) => Output | Promise<Output>) => () => void;

/** What a question beside a conversation is answered from: the conversation so far, where its tasks stand, and the questions before it. */
export interface AsideMaterial {
  readonly question: string;
  readonly earlier: ReadonlyArray<{ readonly question: string; readonly answer: string }>;
  readonly conversation: string;
  readonly tasks: ReadonlyArray<{ readonly title: string; readonly state: string }>;
}

/**
 * What the Agent Host's registration resolves for every call (capability-registration.ts), shared by the families of
 * actions it registers: who calls, in which project, with which start authority, and whether a session or round is the caller's.
 */
export interface AgentCallPorts<C extends Call> {
  /** The calling plugin, held to this project and still active; absent for a call made without one. */
  pluginFor(call: C): (HostPluginCaller & { readonly project_id: string }) | undefined;
  /** The refusal for a caller that is not the owner (or no plugin at all). */
  denied(): Error;
  agentHost(call: C): AgentHost;
  projectId(call: C): string;
  /** The calling plugin's own start authority, checked current again before it is returned. */
  authority(call: C): Promise<AgentStartAuthority>;
  /** After an owner's MCP servers changed: republished for that owner alone, never undoing the change. */
  mcpChanged(call: C, runtimeId: string, library: AgentMcpLibrary, owner: AgentSkillOwner): Promise<void>;
  /** One answer from the configured model, read from the material alone. */
  answerAside(call: C, aside: AsideMaterial): Promise<AgentConversationAskResult>;
  /** The session is in this project and is the caller's own (its plugin, installation and person). */
  readScopedSession(call: C, session: AgentSessionRef): Promise<AgentSessionView>;
  /** As readScopedSession, and the round is one of that session's own. */
  requireRun(call: C, session: AgentSessionRef, run: AgentRunRef): Promise<AgentSessionView>;
}
