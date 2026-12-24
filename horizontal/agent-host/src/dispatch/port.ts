import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AgentAnswerControl, AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AgentHandedBack, AgentHandout, AgentHandoutPending, AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentDelegatedWork, AgentDelegation, AgentParentAnswer, AgentRunRef, AgentSubagentCommand, AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "../index.js";
import type { DispatchRole } from "./roles.js";
import type { DispatchSlots } from "./slots.js";

/**
 * A conversation hands a part of its work to another conversation of the same scene. The platform owns the hand-out: the step on the board,
 * the permissions it stands on, the queue, what comes back and what is asked. A scene (whoever has the conversations) only says what its
 * conversations are, and opens and runs them.
 */

/** What the materials a round opens with say of the endings and questions behind them, by receipt. `returned`: its own helpers that came back or ask while it waits for a part. */
export interface HandedBackNow extends AgentHandedBack { returned: AgentSubagentReturn[] }
/** Each question such a helper asks wakes the conversation once: the runtime keeps with the round it was started with (`delivered_questions`). */
export const askedNow = ({ returned }: { readonly returned: readonly AgentSubagentReturn[] }): string[] => returned.flatMap(({ asks }) => asks ?? []);

/** A conversation as its scene has it now. Asked for again by id at every check; nothing here keeps one. */
export interface DispatchConversation {
  /** How the scene, and a model that handed it work, name it. */
  readonly id: string;
  readonly title: string;
  readonly session_id: string | null;
  /** The board its own hand-outs stand on: its conversation's, once it was opened for that. */
  readonly board?: string;
  /** The board it was handed out on, for a part: that of the conversation that did. */
  readonly handed_on?: string;
  /** The project or personal space it is in. A hand-out never leaves it. */
  readonly space: string;
  /** The person put it away, or something else carries it on: nothing is started in it, asked of it or taken from it. */
  readonly gone?: "archived" | "elsewhere";
  /** The person took it back into the conversation that handed it out. */
  readonly taken_back?: true;
  /** The person's hold: a message of theirs on its way, or their pause or stop. */
  readonly held?: "input" | "paused" | "stopped";
  /** The role it works as, by its catalogue id, and whose content that is; null for the scene's own. */
  readonly role: { readonly id: string; readonly character_id: string } | null;
}

/** What a conversation may do now. A version that changed is another permission, and never carries on what the former one was given. */
export interface DispatchPermission {
  readonly version: string;
  assertCurrent(): void;
  /** Throws while the person is changing what it may do: nothing is started or taken meanwhile. */
  assertSettled?(): void;
  /** It no longer holds only because the person ended the work: that a part stopped may still be recorded (S-subtask-stop-record). */
  stoppedByPerson(): boolean;
}

/** What a part is handed: its assignment, and for a follow-up what to change. */
export type DispatchInput = Pick<AgentHandoutPending, "brief" | "acceptance" | "materials" | "scene">;

type StartInput = Parameters<AgentDelegation["start"]>[0];

/** What a part brought, as the scene knows it. `for_result` goes with its result to the round that takes it up. */
export interface DispatchFacts {
  readonly shown?: Pick<AgentDelegatedWork, "results" | "requirements">;
  readonly for_result?: Record<string, unknown>;
}

/** A question of a sub-task the runtime itself runs under a round, held to the same rules as one of a part. */
export interface DispatchHelperQuestion {
  readonly pending: AgentPendingQuestion;
  readonly child: AgentRunRef;
  readonly result: { work_id: string; title: string; state: string; information: NonNullable<AgentDelegatedWork["information"]> };
  /** The round that is told of it now still holds the permission it was asked under. */
  checkMaterial(): void;
}

export interface DispatchScene {
  readonly slots: DispatchSlots;
  readonly host: () => Promise<AgentHost>;
  readonly failures: { failed(key: string, error: unknown): void; worked(key: string): void };

  // What its conversations are. `conversation` and `parentOf` answer in the same tick: a check asks them right before a write.
  conversation(id: string): DispatchConversation | undefined;
  parentOf(part: DispatchConversation): DispatchConversation | undefined;
  /** `accepting`: the check that lets a permission be made for a conversation that has none yet. */
  permission(of: DispatchConversation, accepting?: () => void): Promise<DispatchPermission>;
  /** The conversation a round of `parent` hands out from still has its work: checked for as long as the round goes on. */
  holdParent(parent: DispatchConversation, round?: AbortSignal): Promise<() => void>;
  roles?(parent: DispatchConversation): Promise<CharacterRoleCatalog | null>;
  limits(): { readonly materials: number; readonly followUps: number };

  // Opening and running one.
  open(parent: DispatchConversation, given: StartInput & { readonly node_id: string; readonly as: DispatchRole | undefined },
    assertCurrent: () => void, signal?: AbortSignal): Promise<{ readonly part: DispatchConversation; readonly instruction_run?: string; readonly scene?: Record<string, unknown> }>;
  /** A part that never started leaves nothing behind. */
  discard(part: DispatchConversation): void | Promise<void>;
  /** The part's own session, opened now when it has none. */
  session(part: DispatchConversation, assertCurrent: () => void): Promise<DispatchConversation>;
  /** Start its next round, once per `request`. */
  start(part: DispatchConversation, input: DispatchInput, request: string, assertCurrent: () => void): Promise<unknown>;
  /** What became of that start: none was sent, `run` is the round it began, or something else happened (it cannot be told, or another run did). */
  startOf(part: DispatchConversation, request: string, run?: string): "none" | "this" | "other";
  stop(part: DispatchConversation, assertCurrent: () => void): Promise<void>;
  /** Nothing of the part starts by itself any more: it was withdrawn, or could not start. Which one is on its record (`AgentHandout.unstarted`). */
  hold(part: DispatchConversation): void | Promise<void>;
  /** It could not be started and nothing of it ran: the person is told why. */
  blocked(part: DispatchConversation, error: unknown, key: string): void;

  // Where one stands. `inspect`: as it really is, not as a message of the person's on its way holds it.
  state(part: DispatchConversation, inspect?: boolean): Promise<string>;
  /** How one round of it ended or stands, and what it said last in its own words; none when it had no such round, or it cannot be read. */
  reply(part: DispatchConversation, attempt: string): Promise<{ readonly run_id: string; readonly phase: string; readonly text?: string } | undefined>;
  facts?(part: DispatchConversation): Promise<DispatchFacts>;
  /** Hear that one of these changed; `undefined` when it is gone. */
  watch(parts: readonly string[], changed: (id: string) => void): () => void;
  /** The words a fact may be quoted from: the person's instruction it was handed out under, and what it was handed. */
  words(parent: DispatchConversation, handout: AgentHandout): readonly { readonly key: string; readonly text: string }[];
  answer(part: DispatchConversation, run: AgentRunRef, answer: Omit<AgentAnswerControl, "kind">, assertCurrent: () => void, from: AgentParentAnswer): Promise<void>;
  /** The latest round the scene knows it has, in the same tick. */
  latestRun(of: DispatchConversation): string | undefined;

  /** The person's caller of a part, revalidated after a restart before what it ended is recorded. */
  authority?(part: DispatchConversation): Promise<{ assertBeforeDispatch?(purpose?: "stop-record"): void }>;
  readReport?(parent: DispatchConversation, ...range: Parameters<NonNullable<AgentDelegation["readReport"]>>): ReturnType<NonNullable<AgentDelegation["readReport"]>>;

  /** Send a helper of `run` on once more, under what a round of the conversation may do now (`Dispatches.tools`: `follow_up`). */
  callBack(parent: DispatchConversation, run: AgentRunRef, id: string, input: Extract<AgentSubagentCommand, { kind: "retry" }>, assertCurrent: () => void): Promise<AgentSubagentRequestResult>;

  /** The sub-tasks the runtime runs under a round, where the scene keeps their returns and questions with its conversations. */
  readonly helpers?: {
    returned(parent: DispatchConversation, returns: readonly AgentSubagentReturn[]): Promise<(() => boolean) | undefined>;
    questions(parent: DispatchConversation): Promise<readonly DispatchHelperQuestion[]>;
    inform(parent: DispatchConversation, id: string, pending: string, facts: readonly string[], assertCurrent: () => void): Promise<{ basis: string[] }>;
    queued(): Promise<ReadonlyArray<{ readonly accepted: number; recover(): void }>>;
  };
}
