import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { WORK_EXECUTOR_TELLINGS, type WorkExecutorRunControl, type WorkExecutorRunStart, type WorkExecutorSession, type WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentAnswerControl, AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AgentHandedBack, AgentHandout, AgentHandoutPending, AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentDelegatedReview, AgentDelegatedWork, AgentDelegation, AgentHandoutOriginal, AgentParentAnswer, AgentReviewWords, AgentRunRef, AgentSend, AgentStartExecution, AgentStartRequest, AgentSubagentCommand, AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "../index.js";
import type { OutsideParts } from "./outside.js";
import type { DispatchRole } from "./roles.js";
import type { DispatchSlots } from "./slots.js";

/**
 * A conversation hands a part of its work to another conversation of the same scene. The platform owns the hand-out: the step on the board,
 * the permissions it stands on, the queue, what comes back and what is asked. A scene (whoever has the conversations) only says what its
 * conversations are, and opens and runs them. A part whose role works in another plugin is a conversation of that plugin's, reached only by
 * what that plugin takes work with (`DispatchTakers`); everything else about it is the same. What another AI tool on this computer does is no
 * conversation here at all (`OutsideParts`), but is handed out, asked for, waited for and brought back the same way.
 */

/** What the materials a round opens with say of the endings and questions behind them, by receipt. `returned`: its own helpers that ask while it waits for a part. */
export interface HandedBackNow extends AgentHandedBack { returned: AgentSubagentReturn[] }
/** Each question such a helper asks wakes the conversation once: the runtime keeps with the round it was started with (`delivered_questions`). */
export const askedNow = ({ returned }: { readonly returned: readonly AgentSubagentReturn[] }): string[] => returned.flatMap(({ asks }) => asks ?? []);

/** A conversation as its scene has it now. Asked for again by id at every check; nothing here keeps one. */
export interface DispatchConversation {
  /** How the scene, and a model that handed it work, name it. */
  readonly id: string;
  readonly title: string;
  readonly session_id: string | null;
  /** What its plugin's page knows it by, where the plugin said so. */
  readonly item_id?: string;
  /** The board its own hand-outs stand on: its conversation's, once it was opened for that. */
  readonly board?: string;
  /** The board it was handed out on, for a part: that of the conversation that did. */
  readonly handed_on?: string;
  /** The project or personal space it is in. A hand-out never leaves it. */
  readonly space: string;
  /** The person put it away: nothing is started in it, asked of it or taken from it. */
  readonly archived?: true;
  /** The person took it back into the conversation that handed it out. */
  readonly taken_back?: true;
  /** The person's hold: a message of theirs on its way, or their pause or stop. */
  readonly held?: "input" | "paused" | "stopped";
  /** The role it works as, by its catalogue id, and whose content that is; null for the scene's own. */
  readonly role: { readonly id: string; readonly character_id: string } | null;
  /** It works in another plugin, which took it: that plugin, and the id the conversation has there. */
  readonly taken?: DispatchTaken;
}

export interface DispatchTaken { readonly plugin_id: string; readonly session_id: string }

/** Another plugin that takes work, as it is now. */
export interface DispatchTaker {
  readonly plugin_id: string;
  /** Its name, as the person knows it. */
  readonly title: string;
  /** Its own roles that take work, in the words it has for each; none while it can take no work (no model, no folder, turned off). */
  readonly roles: readonly { readonly role_id: string; readonly title: string; readonly purpose?: string; /** It changes files. */ readonly changes_files?: true;
    /** It is declared to change nothing at all (`execution`). */ readonly read_only?: true; /** What its conversations have as their mode while they work so. */ readonly mode?: string }[];
  /** The folders it can work in, and the one it works in when nobody says; none for one that works in no folder. */
  readonly folders: readonly { readonly workspace_id: string; readonly name: string }[];
  readonly folder: string | null;
  /** Of one that can take no work now, where that was asked for (`why`): its ways as its Manifest has them, and the reason in words for the person. */
  readonly idle?: { readonly roles: DispatchTaker["roles"]; readonly problem: string };
}

/** Another AI tool on this computer that work can be handed to, as it is now: the person has it, lets Molis read its sessions, and Molis can start it. */
export interface OutsideTool {
  /** Its entry in the external tool registry, and its name. */
  readonly tool: string;
  readonly plugin_id?: never;
  readonly title: string;
  /** The project's folders its AI may change, where the tool's sessions may be read. */
  readonly folders: DispatchTaker["folders"];
  readonly folder: string | null;
}

/** How a run of a tool ended: it was through, it was stopped, or it could not go on, and why. */
export type OutsideEnd = { readonly as: "done" | "stopped" } | { readonly as: "failed"; readonly why: unknown };
export interface OutsideMessage { readonly message_id: string; readonly text: string }

/**
 * The other AI tools on this computer, over the service that keeps their sessions (apps/local-host `outside-tools.ts`). Work goes to one in a session
 * that is made for it, under the person's own account and that tool's own settings, and never into a session the person has there.
 */
export interface OutsideTools {
  /** Read anew each time. */
  list(space: string): Promise<readonly OutsideTool[]>;
  /** The check that the tool may still be started in this folder, or its session told more: asked in the tick something is sent to it. */
  standing(space: string, at: { readonly tool: string; readonly workspace_id: string }): Promise<() => void>;
  /** Starts the tool on a session of its own. `made` hears its key before anything is sent to it. Resolves once the tool has the message. */
  begin(space: string, at: { readonly tool: string; readonly workspace_id: string }, given: OutsideMessage & { readonly title: string }, made: (session_key: string) => Promise<void>, assertCurrent: () => void): Promise<{ readonly over: Promise<OutsideEnd> }>;
  /** Goes on in the session it has with its next turn. */
  more(space: string, session_key: string, given: OutsideMessage, assertCurrent: () => void): Promise<{ readonly over: Promise<OutsideEnd> }>;
  /** Adds to the turn it is at. False once it is at none: nothing is started for it. */
  add(space: string, session_key: string, given: OutsideMessage, assertCurrent: () => void): Promise<boolean>;
  /** Has it end its turn and what that started. Nothing happens to one that is not at work. */
  stop(session_key: string): void;
  /** Whether it asks the person something now. */
  asks(session_key: string): boolean;
  /** Hear each time where one of its sessions stands changed. */
  watch(changed: (session_key: string) => void): () => void;
  /** By the tool's own record: what it said last after that message, and whether it was through with it. `others`: those that began its other turns. */
  read(space: string, session_key: string, message_id: string, others: readonly string[]): Promise<{ readonly text?: string; readonly over: boolean }>;
}

/** The one repository, as the person reads it, what is sent there, and the key of each answer. */
export interface DispatchSends { readonly place: string; readonly what: AgentReviewWords[]; readonly sends: readonly AgentSend[] }

/** Where a part is to be done in another plugin. */
export interface DispatchPlace { readonly plugin_id: string; readonly title: string; readonly role_id: string; readonly workspace_id: string | null }

/**
 * Every plugin that takes work in a space, called through its own protocol as the person (the work-executor protocol; apps/local-host
 * `work-takers.ts`). The one way work leaves for another plugin: nothing here names one, and no Agent is given any of it.
 */
export interface DispatchTakers {
  /** Read anew each time: one that was turned off, or lost its model or folder, is given with no roles. */
  list(space: string, why?: boolean): Promise<readonly DispatchTaker[]>;
  /** The installation that has a part, as long as it is there and takes work: its permission for the part, its name, and what its conversations are to whoever opens one. */
  standing(space: string, plugin_id: string): Promise<DispatchPermission & { readonly title: string; readonly session_kind: string }>;
  /** `assertCurrent` is asked at each of that plugin's own steps, here and in what follows. */
  open(space: string, place: DispatchPlace, given: { readonly title: string; readonly done_when?: string }, assertCurrent: () => void): Promise<{ readonly session_id: string; readonly runtime_session_id: string }>;
  /** `caller_tells`: what whoever hands it over tells the person of it itself (`frozen.caller_tells`); the platform tells the rest in that plugin's name. */
  start(space: string, part: DispatchTaken, given: Pick<WorkExecutorRunStart, "task" | "resume_answer"> & { readonly caller_tells?: readonly WorkExecutorTelling[]; /** Whose work it is (`AgentStartAuthority.pieces_of_work`); none is said when it is the person's own. */ readonly pieces_of_work?: AgentStartExecution["pieces_of_work"]; readonly materials?: DispatchInput["materials"]; /** Whose words the task is, for a round told in its own words. */ readonly original_input?: AgentStartRequest["original_input"] }, assertCurrent: () => void): Promise<{ readonly run_id: string }>;
  read(space: string, part: DispatchTaken): Promise<WorkExecutorSession>;
  /**
   * What that plugin's AI could send out of a folder of its own (`null`: the one it works in when nobody says) at a time nobody is there, and that the person
   * gave no answer on yet: a push and what goes with it, to the one repository the folder pushes to (decision 143 ⑤). None where nothing is left to ask.
   */
  sends?(space: string, plugin_id: string, workspace_id: string | null): Promise<DispatchSends | undefined>;
  control(space: string, part: DispatchTaken, run_id: string, control: DispatchTakenControl, assertCurrent: () => void): Promise<void>;
}
/**
 * What the platform tells the person of a round it starts at a taker (`news.ts`; the Assistant for its own). How an exchange the person started in
 * the part ends is not among it: nothing goes on from that, so it is told in the name of the plugin that does it.
 */
export const tellsOf = (person: boolean): WorkExecutorTelling[] => person ? ["asks"] : [...WORK_EXECUTOR_TELLINGS];
export type DispatchTakenControl = { readonly kind: "stop" } | Omit<Extract<WorkExecutorRunControl, { kind: "answer" }>, "session_id" | "run_id">;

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
export type DispatchInput = Pick<AgentHandoutPending, "original" | "brief" | "acceptance" | "materials" | "scene" | "looks">;

type StartInput = Parameters<AgentDelegation["start"]>[0];

/**
 * What a part brought, as the scene knows it. `for_result` goes with its result to the round that takes it up. So does `review`, once its answer can be read:
 * `review_prompt_id` names the instruction of the scene's own plugin that says there how to tell it.
 */
export interface DispatchFacts {
  readonly shown?: Pick<AgentDelegatedWork, "results" | "requirements">;
  readonly for_result?: Record<string, unknown>;
  readonly review?: AgentDelegatedReview;
  readonly review_prompt_id?: string;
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
  /** Whose conversations these are: the plugin, or the Assistant, the person lets hand work to another. */
  readonly plugin_id: string;
  readonly takers?: DispatchTakers;
  /** The parts the other AI tools on this computer do, for the whole Home; absent, none can be handed to one from here. */
  readonly outside?: OutsideParts;
  /** Where one of those stands that this conversation handed out changed: whoever shows it reads it again. */
  outsideMoved?(session_id: string): void;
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

  // Opening and running one. `there`: it is to be a conversation of that plugin's, opened by `takers`.
  open(parent: DispatchConversation, given: StartInput & { readonly node_id: string; readonly as: DispatchRole | undefined; readonly there?: DispatchPlace },
    assertCurrent: () => void, signal?: AbortSignal): Promise<{ readonly part: DispatchConversation; readonly instruction_run?: string; readonly scene?: Record<string, unknown> }>;
  /** A part that never started leaves nothing behind. */
  discard(part: DispatchConversation): void | Promise<void>;
  /** The part's own session, opened now when it has none. */
  session(part: DispatchConversation, assertCurrent: () => void): Promise<DispatchConversation>;
  /** Start its next round, once per `request`. */
  start(part: DispatchConversation, input: DispatchInput, request: string, assertCurrent: () => void): Promise<unknown>;
  /** What of it can still go: what came with the person's words and was taken back since, or is kept from the AI by now, is named in `left_out` instead. */
  stands?(parent: DispatchConversation, original: AgentHandoutOriginal): Promise<AgentHandoutOriginal>;
  /** Words of the person's own for the round of the part that is under way, `run`, once per `request`; a round that ended takes none. Absent, this scene has none to pass on. */
  tell?(part: DispatchConversation, original: AgentHandoutOriginal, run: AgentRunRef, request: string, assertCurrent: () => void): Promise<void>;
  /** What became of that start: none was sent, `run` is the round it began, or something else happened (it cannot be told, or another run did). */
  startOf(part: DispatchConversation, request: string, run?: string): "none" | "this" | "other";
  stop(part: DispatchConversation, assertCurrent: () => void): Promise<void>;
  /** Nothing of the part starts by itself any more: it was withdrawn, or could not start. Which one is on its record (`AgentHandout.unstarted`). */
  hold(part: DispatchConversation): void | Promise<void>;
  /** It could not be started and nothing of it ran: the person is told why. */
  blocked(part: DispatchConversation, error: unknown, key: string): void;

  // Where one stands. `inspect`: as it really is, not as a message of the person's on its way holds it.
  state(part: DispatchConversation, inspect?: boolean): Promise<string>;
  /** Whether one round of it is over, and what it said last in its own words; none when it had no such round, or it cannot be read. */
  reply(part: DispatchConversation, attempt: string): Promise<{ readonly run_id: string; readonly over: boolean; readonly text?: string } | undefined>;
  facts?(part: DispatchConversation): Promise<DispatchFacts>;
  /** Hear that one of these changed; `undefined` when it is gone. */
  watch(parts: readonly string[], changed: (id: string) => void): () => void;
  /** `AgentDelegation.decides`, for every conversation of this scene. */
  readonly decides?: true;
  /** `AgentDelegation.members`, for every conversation of this scene. */
  readonly members?: true;
  /** The words a fact may be quoted from: the person's instruction it was handed out under, and what it was handed. */
  words(parent: DispatchConversation, handout: AgentHandout): readonly { readonly key: string; readonly text: string }[] | Promise<readonly { readonly key: string; readonly text: string }[]>;
  /**
   * What the person said last for what `parent` is at, and named or attached with it, to go along with each part. `to`: the plugin that takes the part; what
   * they let only one plugin have goes to no other, which is refused. `begins`: a round there is to begin with it, which alone takes along what an earlier
   * message of theirs still owes that plugin. Absent: these conversations hand out their Agent's words alone.
   */
  original?(parent: DispatchConversation, to?: string, begins?: "begins"): Promise<AgentHandoutOriginal | undefined>;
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
