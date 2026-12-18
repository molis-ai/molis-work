import type { AgentRunRef, AgentRunView, AgentSessionRef } from "../services/agent-host.js";
import type { AgentPendingQuestion } from "../services/agent-interaction.js";

/** One awaited run of a role declared by this plugin. Identity and workspace paths come from the Host. */
export interface PluginAgentRunInput {
  role_id: string;
  title: string;
  task: string;
  /** What the run is to reach, in the person's words: it goes on until its tasks and the plugin's own goal check say so (`agent.conversation_board`). */
  goal?: string;
  workspace_id?: string;
  /** One of this installation's project-local commands for a read-only role to report its result. Bound only for this run. */
  report_action?: string;
  /**
   * How long the plugin waits for the answer, used as given (D-30); absent, the run has no clock of its own. It ends only the wait: a run
   * that has answered is the plugin's. Cancelling the enclosing action, stopping the plugin or revoking `agent:run` cancels the run and
   * discards its answer.
   */
  timeout_ms?: number;
}

/** The same references address the owner's read, answer and review entries while a run is waiting. */
export type PluginAgentRunResult = {
  session: AgentSessionRef;
  run: AgentRunRef;
} & ({ phase: "completed"; text: string; report?: unknown; submitted_result?: AgentRunView["submitted_result"] }
  | { phase: "awaiting-input"; questions: readonly AgentPendingQuestion[] }
  | { phase: "awaiting-review" });

/** Requires agent:run, a declared role and an active concurrent command or retained background job. */
export interface PluginAgentClient {
  /** Resolves when the round has an answer or reaches a point where it needs input or review. */
  run(input: PluginAgentRunInput): Promise<PluginAgentRunResult>;
}
