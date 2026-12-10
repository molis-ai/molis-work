import type { AgentRunRef, AgentSessionRef } from "../services/agent-host.js";

/** One awaited run of a role declared by this plugin. Identity and workspace paths come from the Host. */
export interface PluginAgentRunInput {
  role_id: string;
  title: string;
  task: string;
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

export interface PluginAgentRunResult {
  session: AgentSessionRef;
  run: AgentRunRef;
  text: string;
  /** The last successful report action's output, if the round called it. The reply text is independent of the report. */
  report?: unknown;
}

/** Requires agent:run, a declared role and an active concurrent command or retained background job. */
export interface PluginAgentClient {
  /** Resolves only on completion. A run needing interaction is cancelled and reported to its plugin. */
  run(input: PluginAgentRunInput): Promise<PluginAgentRunResult>;
}
