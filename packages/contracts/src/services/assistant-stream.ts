import type { AgentConversationBoardFrame, AgentRunListTail, AgentTurnView } from "./agent-host.js";
import type { AssistantActivity, AssistantRound, AssistantWorkView } from "./assistant.js";

/** Personal workbench transport. Never put an AgentRunView on this wire: it contains
 * private start inputs and tool results which are not part of the Assistant's view. */
export type AssistantRoundChange =
  | { type: "turn-delta"; turn_id: string; from: number; text: string; html: { from: number; keep: number; open: number; html: string } }
  | { type: "turns"; tail: AgentRunListTail<AgentTurnView & { html?: string }> }
  | { type: "activity-upsert"; tail: AgentRunListTail<AssistantActivity> }
  | { type: "phase"; phase: AssistantRound["phase"]; retry_wait?: AssistantRound["retry_wait"] }
  | { type: "usage"; usage: AssistantRound["usage"] };

/** Sequence is connection-local. Every new connection starts with a fresh authorised
 * snapshot. Board versions independently belong to the session, including after a run ends. */
export type AssistantStreamFrame = { sequence: number } & (
  | { type: "snapshot"; view: AssistantWorkView }
  | { type: "round"; run_id: string; changes: readonly AssistantRoundChange[] }
  | { type: "board"; board: AgentConversationBoardFrame }
  | { type: "subtasks"; value: NonNullable<AssistantWorkView["sdk_subtasks"]> }
  | { type: "clear" }
  | { type: "end" }
);
