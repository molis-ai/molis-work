import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentMemorySourceSnapshot, AgentOriginalInputRef, AgentRuntimeAdapter, AgentScheduledTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MatterRound } from "./matters.js";
import type { MemoryCaller } from "./service.js";

/* What the Assistant's conversations give the platform memory to learn from, and whose memory one of them is. */

/** Source identities point into the Runtime's immutable originals; run_id is only the route used to re-read them. */
export interface AssistantMemorySourceRef {
  run_id: string;
  input_id: string | null;
  /** @record-revision Initial revision of immutable source input. */
  version: "1";
  original?: AgentOriginalInputRef;
  /** `input_id` names what they wrote on a question card (`AgentSaidAnswer.input_id`), not a supplement. */
  answer?: true;
}

/** Only references cross the durable learning queue. Their bodies stay with the original owners. */
export interface AssistantMemoryLearningRequest {
  actor_id: string;
  work_id: string;
  session_id: string;
  run_id: string;
  sources: AssistantMemorySourceRef[];
}

export interface AssistantConversationRef { actor_id: string; work_id: string; session_id: string }

export type AssistantMemorySourceWork = (actorId: string, sessionId: string, explicit?: boolean) => { project_id: string } | undefined;

/** Narrow port supplying Assistant work ownership and original inputs to Memory without importing assistant/. */
export interface AssistantMemorySourcePort {
  sourceWork: AssistantMemorySourceWork;
  /** What the person chose for a work of the Assistant's before it has a conversation, and that conversation once there is one. Refused where there is no such work. */
  choiceOf(actorId: string, workId: string): { remembering?: { incognito: boolean; no_earlier: boolean; ended_at?: string }; session_id?: string; title: string; /** The person named it. */ renamed?: true };
  wordsFor(actorId: string, conversationId: string, latest: string | undefined): Promise<{ text: string; occurred_at_ms: number }[]>;
  /** Settles once no message of the person's is on its way to a round there, or `over` says to stop waiting. */
  messageTaken(actorId: string, sessionId: string, over: () => boolean): Promise<void>;
  /**
   * All the person said in the rounds of one work that came to their end, for what took several (`MemoryService.accountForMatters`). Null where the
   * work is archived, held or gone. `current`: every one of these messages can still be read as it was, whatever was said since.
   */
  conversationSources(adapter: AgentRuntimeAdapter, conversation: AssistantConversationRef): Promise<{ caller: MemoryCaller; rounds: MatterRound[]; current(): Promise<boolean> } | null>;
  /** Waits for such a message first. What it returns, and `current`, never waits. */
  queuedSources(adapter: AgentRuntimeAdapter, task: Pick<AgentScheduledTask, "key" | "session_id" | "payload">, over: () => boolean, most_ms?: number): Promise<{
    source: AssistantMemoryLearningRequest;
    request: MemoryLearningRequest;
    current(): Promise<boolean>;
  } | null>;
}

export interface MemoryLearningRequest {
  caller: MemoryCaller;
  said: string[];
  sources?: readonly AgentMemorySourceSnapshot[];
  /** What the person said before in the same conversation: read for what the new messages mean, and drawn on already. */
  earlier?: readonly AgentMemorySourceSnapshot[];
}

export interface AssistantMemoryBindingProjection {
  session_id: string | null; project_ref: LocalHostProjectReference; archived: boolean;
  /** The plugin's own conversation that carries the work now: what is said and kept is said and kept there. */
  carried_by?: { plugin_id: string; session_id: string };
}
