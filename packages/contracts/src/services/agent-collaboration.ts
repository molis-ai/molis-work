import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { ActionDefinition, ExactActionReference } from "../platform/actions.js";
import type { AgentBoardChange, AgentBoardChangeResult, AgentBoardStepWork, AgentRunRef } from "./agent-host-runtime.js";
import type { AgentHandoutOriginal } from "./agent-host-start.js";
import type { AgentPendingQuestion } from "./agent-interaction.js";

/** The step that stands for the whole of a work on its conversation's board: the Host opens it, and the work's rounds stand on it. */
export const WORK_STEP = "work";

/** What was last seen of one condition: not yet, yes (with grounds), it failed, or it could not be told. */
export type AgentCollaborationObservation = "pending" | "satisfied" | "failed" | "unknown";

export interface AgentCollaborationCondition {
  kind: "node" | "envelope" | "command" | "pending" | "external";
  /** What it points at, as its owner names it: `board/node`, an envelope, a background command, a question. */
  ref: string;
  /** For a person: "会话「A」的答复", "后台命令 npm test", "「A」那一轮". */
  label: string;
  /** The session of another tool it is; `label` names that tool. */
  session?: { surface: string; id: string };
  /** What the Assistant keeps of a thing that is to appear or change (`molis.change-arrived`), by its id. */
  change_id?: string;
  last: { status: AgentCollaborationObservation; at: string; note?: string; checker_error?: string };
}

export type AgentCollaborationWaitState = "waiting" | "satisfied" | "failed" | "expired" | "cancelled" | "needs-reconciliation";

/** The attempt that actually satisfied the wait. A child session can be retried under a different grant. */
export interface AgentSubagentReturn {
  parent_run: AgentRunRef;
  subagent_id: string;
  child_run: AgentRunRef;
  /** What it still works on and asks that no round of the assigning session was started with (`AgentConversationBoardPort.returned`): the pending ids. */
  asks?: string[];
}

export interface AgentCollaborationWait {
  wait_id: string;
  session_id: string;
  /** The round that registered it, or whose stopped reply left the sub-tasks it waits for; none when the Host did, for the person. */
  run_id?: string;
  /** The rounds it is for: that one, or of the Host's wait for what was handed to roles, those that handed these parts out or last called them back. */
  for_rounds: readonly string[];
  /** The conversation board the waiting cell is on, and the cell. */
  taskboard_id: string;
  node_id: string;
  /** "agent": the model waits; "app": the Host waits, for the person (`queuedByPerson`) or for what a round handed to roles (`background_subtasks`). */
  by: "agent" | "app";
  /** What it waits for, in the words of whoever registered it. */
  reason: string;
  /** The runtime armed this wait for a delegated task to finish or ask a question. Its reason contains internal references. */
  background_subtasks?: readonly AgentSubagentReturn[];
  /** Every sub-task it waited for was stopped: nothing came back, so going on claims no result and needs no proof of one. */
  background_stopped?: true;
  mode: "all" | "any";
  until: "success" | "settled";
  on_failure: "block" | "continue";
  deadline_at?: string;
  conditions: AgentCollaborationCondition[];
  state: AgentCollaborationWaitState;
  /** The person had it go on before all it waited for was back; `conditions` says what was. Absent when it went on by itself for what was back or asks. */
  continued?: true;
  created_at: string;
  settled_at?: string;
  note?: string;
}

/** The round the person queued behind another conversation: the Host's wait, and not the one for what a round handed out. */
export const queuedByPerson = (wait: Pick<AgentCollaborationWait, "by" | "background_subtasks">): boolean => wait.by === "app" && !wait.background_subtasks;

export type AgentContinuationState = "armed" | "eligible" | "claimed" | "started" | "blocked" | "cancelled" | "needs-reconciliation";

/** How the step goes on after its wait: ready to (eligible), taken up (claimed, started), or held for a person. */
export interface AgentContinuationView {
  taskboard_id: string;
  node_id: string;
  /** The session that goes on. */
  session_id: string;
  /** Stable for the wait; the next round of that session is started under it, and only once. */
  request_key: string;
  state: AgentContinuationState;
  /** Whether it may go on by itself once the wait is over; when not, it stays eligible for the person. */
  auto: boolean;
  /** The round that took it up. */
  run_id?: string;
  /** Why it did not go on by itself: the wait's end, or the refusal of the start. The person decides then. */
  reason?: { code: string; note?: string };
  /** Its round is being started right now: it can no longer be given up. */
  starting?: true;
}

/** One open wait on a session, with its continuation when it has one. */
export interface AgentCollaborationOpenWait {
  wait: AgentCollaborationWait;
  continuation?: AgentContinuationView;
}

/** One session's wait (the open one, or the last one whose continuation was not taken up yet) and its continuation. */
export interface AgentCollaborationSessionView {
  session_id: string;
  wait?: AgentCollaborationWait;
  continuation?: AgentContinuationView;
  /** All open waits on this session (newest first) when more than one is open at once. */
  waits?: AgentCollaborationOpenWait[];
  /** Something that works for this conversation waits for the person's approval, however many steps down: it is given here as well. */
  asks_approval?: true;
  /** What its parts ask that is the person's to answer. */
  asks?: AgentPartQuestion[];
}

/**
 * A question of a part that the conversation which handed it out leaves to the person: it was for them from the start, or that conversation was told it
 * and did not answer. `agent.subagents.command` brings the answer, by the round that handed the part out and the part's id.
 */
export interface AgentPartQuestion {
  readonly question: AgentPendingQuestion;
  readonly parent_run: AgentRunRef;
  readonly subagent_id: string;
  /** The round that asks. */
  readonly child_run: AgentRunRef;
}

/** All a session still waits for or is held at after its last round, newest first: what it read last may be a wait that is over and gone on from. */
export const openWaits = (view: AgentCollaborationSessionView | undefined): Array<AgentCollaborationOpenWait & { readonly session_id: string }> => {
  const { session_id, wait, continuation, waits } = view ?? {};
  return (waits ?? (wait ? [{ wait, ...(continuation ? { continuation } : {}) }] : [])).flatMap(one => one.wait.state === "waiting"
    || one.continuation && ["armed", "eligible", "claimed", "blocked", "needs-reconciliation"].includes(one.continuation.state) ? [{ session_id: session_id!, ...one }] : []);
};
/** The one it would go on from first. */
export const openWait = (view: AgentCollaborationSessionView | undefined) => {
  const all = openWaits(view);
  return all.find(one => one.wait.wait_id === view!.wait?.wait_id) ?? all[0];
};

/** The rounds that wait for something there. One the person queued waits for none: it is theirs. */
export const waitingRounds = (view: AgentCollaborationSessionView | undefined): string[] => [...new Set(openWaits(view).flatMap(({ wait }) => queuedByPerson(wait) ? [] : wait.for_rounds))];

/** Whether a session goes on from its wait only by the person's word: it failed, was refused, or may not by itself. */
export const heldForPerson = ({ continuation }: Pick<AgentCollaborationSessionView, "continuation">): boolean => !!continuation && (["blocked", "needs-reconciliation"].includes(continuation.state)
  || continuation.state === "eligible" && (!!continuation.reason || !continuation.auto));

export type AgentCollaborationControl =
  /**
   * The person gives the wait up: the step stops waiting and its continuation is cancelled. A wait already over whose
   * step is held for the person (it failed, expired, or needs reconciling) gives the step back instead. The step of a part that was handed
   * to the session ends with its wait, as stopped: nothing is left it could go on from.
   */
  | { kind: "cancel-wait"; wait_id: string; note?: string }
  /**
   * The person goes on before it is over: the continuation is eligible at once and nothing waited for is counted as
   * done. Whether the steps it waited on keep going was frozen when the wait was registered. Pressed by the person themselves it is their
   * round, begun at once and whatever holds the wait for them: it failed, the most rounds in a row were run, they had stopped the
   * conversation, or a start came to nothing. Such a start that comes to nothing again is refused with why. Only they, or the plugin's open page, may ask.
   */
  | { kind: "continue-now"; wait_id: string; note?: string }
  /**
   * The person has it wait for the same once more, after they gave the wait up or its time ran out: the Host registers that very wait again for the same step and round, with no end
   * this time. Only one for what is to appear or change (`change_id`), and only for who keeps those: no plugin can ask it.
   */
  | { kind: "wait-again"; wait_id: string; note?: string };

/**
 * A continuation that may go on by itself now (its wait is over, it is `auto`, its session has no round going or starting):
 * which session, under which request key, from which wait, and the installation that owns the session.
 */
export interface AgentContinuationStartRequest {
  runtime_id: string;
  project_id: string;
  session_id: string;
  owner: { plugin_id: string; install_id: string };
  request_key: string;
  wait_id: string;
  /** Other waits of the session that were over at about the same time: one round takes all of them up, or none. */
  together?: readonly string[];
  taskboard_id: string;
  node_id: string;
  /** Rounds in a row the session went on in by itself since a person last started one. */
  rounds_alone: number;
  /** The person queued this round behind another conversation: it is theirs, and neither of the other two holds it. */
  queued?: true;
  /** The person stopped the session's latest round: what it waits for stays for them until a round of theirs has run. The Assistant keeps its own word of that (a work's hold). */
  stopped?: true;
}

/**
 * The starter's answer. `run`: a round of the session was started under the request key. `refused`: it should not go on by
 * itself (no authority, out of budget, the work stopped); the continuation is held for the person with the code. `later`:
 * not now (a person's round is being sent, the owner does not run); it stays eligible and is asked again once the session's next
 * round ends or its owner comes back, and shortly when nothing will say that it can (`again`).
 */
export type AgentContinuationStartAnswer =
  | { run: AgentRunRef }
  | { refused: { code: string; /** The dictionary's words for it. */ text_key?: string; text_args?: import("../platform/ui.js").TextArgs } }
  | { later: { code: string; again?: true } };
/** The person stopped the conversation, or all it waited for. */
export const STOPPED_BY_PERSON = { refused: { code: "agent.stopped_by_person" } } as const satisfies AgentContinuationStartAnswer;
/** All it waited for is over, nothing of it may go back, and it was not the person who stopped it. */
export const NOTHING_BACK = { refused: { code: "agent.handout_changed" } } as const satisfies AgentContinuationStartAnswer;

/** The most rounds in a row a plugin's session goes on in by itself, whatever it declares (`agent.conversation.rounds_alone`); then it stops and says so (`agent.auto_round_cap`), and the person's next word starts the count again. */
export const AGENT_ROUNDS_ALONE = 50;

export type AgentContinuationStarter = (request: AgentContinuationStartRequest) => Promise<AgentContinuationStartAnswer>;

/** The Agent Host runtime's side: the project's waits and continuations, read and controlled; the views are always read anew. */
export interface AgentCollaborationPort {
  /** With `waitId`, the session as that one of its waits stands, while it is open: it may have another. */
  read(project: string, sessionId?: string, waitId?: string): Promise<AgentCollaborationSessionView[]>;
  /**
   * Who starts a continuation once it may go on by itself (specs/work-line/spec.md, result return): the runtime asks
   * `starter` each time, and only when the session has no round going or starting. One starter at a time; the returned
   * function withdraws it. Without one, every ask is answered `later` and the continuation stays eligible.
   */
  serveStarts(starter: AgentContinuationStarter): () => void;
  /** The round of a session that somebody last started, and its latest one (`upTo`: as of that round of it): what lies between came by itself, one wait after another. None before its first round. */
  lastStarted(sessionId: string, upTo?: string): Promise<{ started: string; latest: string } | undefined>;
  /**
   * The owner can start again, in one project or in every one: what may go on in its sessions is asked for once more, a refused start
   * included. With a session, in that one alone: the person let it go on.
   */
  ownerRuns(owner: { project_id?: string; plugin_id: string; install_id: string }, session_id?: string): void;
  /**
   * `actorId`: the person whose doing it is. None where the conversation that handed a part out has it wait no more. `by_round`: a round of the
   * conversation gives the wait up itself, told to by the person, and answers for what comes of that: nothing is counted as left undone by it.
   */
  control(project: string, control: AgentCollaborationControl & { readonly by_round?: true }, actorId?: string, /** With `continue-now`: the person's own round, started once the wait lets it. */ start?: () => Promise<unknown>,
    /**
     * With `cancel-wait`: the round about to be stopped with all the session waits for. A wait that is over and that very round has to take up is given up too, by stopping
     * it: nothing goes on from that wait then. Where the stop fails the round keeps it. Without this, or for another round, such a wait is refused as ended.
     */
    stopping?: { readonly run_id: string; stop(): Promise<void> }): Promise<AgentCollaborationSessionView>;
  /** A person changes the steps of a conversation's board. It applies to the board as it is now; the step's own state guards it (decision 88 D6). */
  revise(sessionId: string, change: AgentBoardChange, actorId: string): Promise<AgentBoardChangeResult>;
  /** The Host's own works on their conversations' boards (an Assistant Work and the parts it hands out); absent where the runtime keeps none. */
  boards?: AgentConversationBoardPort;
  /**
   * Ask the person, in the review queue, whether a part of a round under way may go to another plugin or tool, or into which folder there: the round
   * waits for them like at any approval. Their yes with the folder they chose, or undefined for a no, a stopped round or a closed queue. A no
   * stands for that round: asked again in it, it is given back without a card. With `lasting`, the card also offers to let this conversation's
   * plugin hand work to that one for good, kept (`capability.handWork`) before the answer is given back.
   */
  askHandout?(run: AgentRunRef, question: { title: string; document: import("./agent-host-reviews.js").AgentToolOperationReviewDocument; hands_to: import("../platform/permissions.js").HandsTo; lasting: boolean; /** It is about a round to come: a no to it is none to handing over now. */ later?: true; /** What the card names under `document.sends`. */ sends?: readonly import("./agent-host-reviews.js").AgentSend[] }):
    Promise<{ folder?: string; lasting: boolean } | undefined>;
}

/** A cell of a work's conversation board as the work's owner reads it: the SDK's state, who holds it, and whether a person ended it. */
export interface AgentBoardCell {
  node_id: string;
  /** The authority and attempts on this exact step, including attempts interrupted at dispatch. */
  generation?: number;
  attempted?: true;
  attempt_run?: string;
  /** A settled attempt can be returned to the assigning session on restart. */
  settled_session?: string;
  /** The step it hangs under; the work's root has none. */
  parent?: string;
  title: string;
  state: "not-started" | "ready" | "running" | "waiting" | "blocked" | "needs-reconciliation" | "succeeded" | "failed" | "cancelled";
  session_id?: string;
  /** Set when a person ended it before it was done: when, and what they said. */
  ended_by_person?: { at: string; note: string };
  /** When it ended. */
  ended_at?: string;
  /** What goes on after the step's wait (the root's, while the work waits for its parts): the key its round starts under. */
  continuation?: { request_key: string; state: AgentContinuationState };
  /**
   * A job the work started (`follow`): the exact owner and status action from its query, its id there, when it began to be followed,
   * and, once its step has ended, how and when: done, failed, past its deadline, or no longer checkable (the
   * work's authority refused the query, it failed too often in a row, or the step was ended otherwise).
   */
  job?: Pick<AgentWorkJobQuery, "action"> & { job_id: string; started_at: string; ended?: "done" | "failed" | "expired" | "unchecked"; ended_at?: string };
}

/**
 * How a job the work started is looked at (specs/prologue-adoption §6.0o): its owner's read-only status query, the input
 * that names the job, where the answer says the state, and which states mean done or failed. The Host asks it again on
 * the SDK's bounded schedule, as the work's authority allows at that look.
 */
export interface AgentWorkJobQuery {
  action: ExactActionReference;
  input: Record<string, unknown>;
  /** Field names leading to the state in the query's answer. */
  path: string[];
  done: string[];
  failed: string[];
}

/** One accepted hand-out waiting for its turn: what it starts with. The board owns the step, the scene the receipt of the start. */
export interface AgentHandoutPending {
  node_id: string;
  generation: number;
  accepted_at: string;
  /** The conversation that handed it out, as it was then: work that moved to another one is not started for it. */
  parent_session: string;
  /** What goes along as the person gave it; its brief is the Agent's. */
  original?: AgentHandoutOriginal;
  brief: string;
  /** What counts as done, on the first start: a follow-up only says what to change. */
  acceptance?: string;
  materials: Array<{ title: string; text: string }>;
  /** What the scene wants back when it starts the part, as it gave it (JSON). */
  scene?: Record<string, unknown>;
  /** A round that may change nothing gave it (`AgentDelegation.looking`): it starts only where nothing is changed. */
  looks?: true;
}

/** A part another AI tool on this computer does, in a session of its own (`AgentHandout.outside`). */
export interface AgentOutsidePart {
  /** The tool, by its entry in the external tool registry, and its name then. */
  readonly tool: string;
  readonly title: string;
  readonly workspace_id: string;
  /** When it was handed out. */
  readonly since: string;
  /** The session it works in, once the tool has made it: that one alone may be told more or stopped from here. */
  readonly session_key?: string;
  /** Per step, the message it was started with, written down before the tool is started or told: a step that has one is never sent a second time. */
  readonly sent?: Readonly<Record<string, string>>;
  /** Why the last step of it that did not get done did not, for the person to read. `what`: the same for the Agent, as whoever runs the tool names it. `began`: the tool was at work by then, and what it changed is there. */
  readonly failed?: { readonly node_id: string; readonly reason: AgentUnstartedReason; readonly what?: string; readonly began?: true };
}

/** What a conversation handed to another one, kept with the conversation that did (`SessionIndex.handed_out`). */
export interface AgentHandout {
  /** The step it was handed out as, on that conversation's board. Following it up adds steps named after this one. */
  node_id: string;
  /** How the scene, and the model that handed it out, name the conversation that does it. */
  part_id: string;
  title: string;
  acceptance: string;
  /** The catalogue id of the role it was given to; null for the scene's own. */
  role: string | null;
  /** The round that handed it out: a fact in what the person wrote for that round may answer a question of the part. */
  instruction_run?: string;
  /** The session that round was in: the conversation may have gone on in a fresh one since (`agent.conversation.continue`). */
  instruction_session?: string;
  /** What of the person's own it was given so far (`AgentHandoutOriginal.said`): it is not told the same again. */
  told_inputs?: readonly string[];
  /** The round that last called it back: what it does since is for that one. */
  called_by?: AgentRunRef;
  /** The model's calls that handed it out and called it back since, each with its round and the step it made: what became of a call is what became of that step. */
  calls?: ReadonlyArray<{ readonly run_id?: string; readonly call_id: string; readonly node_id: string }>;
  /**
   * What of the person's own it was given and may not have read: put into that round (`run_id`), or carried by the start on that step (`node_id`) until it is
   * known to have been taken; with neither, it is kept for the part, as nothing could take it in. What was not read goes along with the next call-back.
   */
  unheard?: readonly { readonly run_id?: string; readonly node_id?: string; readonly original: AgentHandoutOriginal }[];
  /** The steps of it that carried words of the person's it had not been given: those were asked for by them, and do not count against how often it may be called back. */
  asked_for?: readonly string[];
  /** The steps of it that whoever handed it out stopped itself. Of any other that was stopped, the person stopped it. */
  stopped?: readonly string[];
  /** The two permissions it was handed out under. A later grant of either never takes it up. */
  parent_version: string;
  child_version: string;
  /** It works in another plugin or tool, and the person let it go there this one time: following it up needs no other yes. */
  let_once?: true;
  /** It changes files: the folder, where one at a time is at work, whoever does it. */
  alone_in?: string;
  /** Another tool does it. No conversation here is the part then, and `part_id` names it alone. */
  outside?: AgentOutsidePart;
  pending?: AgentHandoutPending;
  /** This step of it ended before anything ran on it, and not by the person: whoever handed it out withdrew it, or it could not be started (`failure`: why, for the person to read). */
  unstarted?: { node_id: string; failure?: AgentUnstartedReason };
}

/** Why a part could not be started, by the platform's own words for it; a refusal of another owner has its kind alone. */
export type AgentUnstartedReason = Pick<import("../platform/action-errors-and-client.js").ActionError, "code" | "kind" | "text_key" | "text_args">;

/**
 * Endings and questions, by receipt, that a round was handed (`delivered`), or told of without being able to read them (`unread`). `run_id`: that round.
 * `read`: those of `delivered` the round before it had read by itself already, and which round that was.
 */
export interface AgentHandedBack { delivered: string[]; unread: string[]; run_id?: string; read?: { run_id: string; delivered: string[] } }

/** Where a plugin's conversation that was handed work got it: kept with that conversation (`SessionIndex.handed_from`). */
export interface AgentHandedFrom {
  /** The board it was handed out on: that of the conversation that did. */
  board: string;
  /** The role of the plugin's its rounds run in, the one it was handed out from. */
  role_id: string;
  /** The role it does the work as: its catalogue id, whose content that is, and its name as it was then; null for the plugin's own. */
  as: { id: string; character_id: string; title: string } | null;
  /** The person stopped it: nothing of it goes on until they go on with it themselves. */
  stopped?: true;
  /**
   * It is a conversation of another plugin's that took the work: the id it has there. That plugin runs its rounds, in its own folder and by its
   * own settings; here only whose part it is is kept.
   */
  taken_as?: string;
  /**
   * What that conversation answered to then, by the ids of `AgentHandoutsPort.answersTo`: once it is deleted, what was chosen for it holds here
   * until this one is chosen for again, and while it cannot be told of it holds beside this one's.
   */
  answers_to?: readonly string[];
}

/**
 * What of its conversation was still open as a round began: rounds that waited for something, or stopped on a question. It goes on from these; `said`:
 * somebody began it with words of their own meanwhile, so it only may take up what they waited for.
 */
export interface AgentRoundOrigin { readonly rounds: readonly string[]; readonly said?: true }

/** A plugin's conversation as this process holds it now, for a check that reads in the tick it writes in. */
export interface AgentHandoutSession {
  readonly title: string;
  readonly owner: import("./agent-host-start.js").AgentSessionOwner;
  readonly board?: string;
  readonly handed_from?: AgentHandedFrom;
  /** How its next round starts, where its latest one does not say. */
  readonly next?: import("./agent-host-start.js").AgentSessionNext;
  /** The role the person last picked for it: a round that was begun with that pick at hand says so (`rounds[].saw_pick`). */
  readonly picked?: import("./agent-host-start.js").AgentChosenNow & { readonly id: string };
  /** What counts as done for the work it was opened for. */
  readonly done_when?: string;
  /** What its plugin's page knows it by, as its latest round said (`AgentStartInput.session_item`). */
  readonly item_id?: string;
  /** Its rounds, oldest first: the plugin's role each ran in, and the words it was started with (`person`: theirs). One it went on with by itself (`by_itself`) has none. `given_up`: when something the conversation waited for was given up, with that its latest round. */
  readonly rounds: readonly { readonly run_id: string; readonly role_id: string; readonly by_itself?: true; readonly goes_on_from?: AgentRoundOrigin; readonly given_up?: string; readonly saw_pick?: string; readonly given?: { readonly text: string; readonly person: boolean };
    /** Whose work it is (`AgentStartExecution.pieces_of_work`). */ readonly pieces_of_work?: readonly import("../platform/actions.js").PieceOfWork[] }[];
}

/** A session another tool keeps, as the holder of a step: by the key Sessions knows it by, or, before the tool has made it, by the part's own id (`waiting`). */
export interface AgentOutsideHolder { readonly entry_id: string; readonly session_key: string; readonly waiting?: true }

/** The durable record of what conversations handed out. Reads are synchronous over what `load` brought in: a guard asks in the tick it writes in. */
export interface AgentHandoutsPort {
  load(session_id: string): Promise<void>;
  of(session_id: string): readonly AgentHandout[];
  /** Change one, add it, or (answering undefined) forget it. `check` runs last, before anything is kept. */
  write(session_id: string, part_id: string, change: (now: AgentHandout | undefined) => AgentHandout | undefined, check?: () => void): Promise<void>;
  /** Every loaded conversation that has a hand-out waiting for its turn. */
  pending(): ReadonlyArray<{ session_id: string; handout: AgentHandout & { pending: AgentHandoutPending } }>;
  /** What the conversation's rounds were handed, oldest first. */
  told(session_id: string): readonly AgentHandedBack[];
  tell(session_id: string, back: AgentHandedBack): Promise<void>;
  /** A plugin's conversation itself, for one that was loaded, and the conversation a board is of: null once that was deleted. */
  session(session_id: string): AgentHandoutSession | undefined;
  conversationOf(taskboard_id: string): string | null | undefined;
  /**
   * The conversations of the person's a session answers to, the nearest first, as far up as is loaded: a sub-task and a part that was handed
   * out are of the one they work for; one another plugin took has a page of its own there, and answers to both. Each by the ids to look for
   * it under: the one it began with, which going on in a new session does not change, then those of what it branched off, was asked for
   * in (`AgentCreateSessionRequest.asked_in`), or was taken from and outlived.
   */
  answersTo(session_id: string): readonly (readonly string[])[];
  /** Say whose part this conversation is, before anything of it runs. */
  adopt(session_id: string, from: AgentHandedFrom): Promise<void>;
  /** Say how its next round starts, in place of what was said before. */
  expect(session_id: string, next: import("./agent-host-start.js").AgentSessionNext): Promise<void>;
  /** Keep the role the person picked for it, in place of the one before. */
  pick(session_id: string, chosen: import("./agent-host-start.js").AgentChosenNow): Promise<void>;
  /** This installation's conversations that handed something out, themselves and their parts loaded: what a restart takes up again. */
  parents(owner: import("./agent-host-start.js").AgentSessionOwner): Promise<string[]>;
  /** Every part another tool has that is not over, by the conversation that handed it out, which is loaded, whether or not its plugin runs. */
  outside(): Promise<ReadonlyArray<{ readonly giver: string; readonly board: string; readonly handout: AgentHandout & { readonly outside: AgentOutsidePart } }>>;
  /** Every part another plugin took that is not over, by the two conversations, which are loaded, and its first step, whether or not either plugin runs. */
  taken(): Promise<ReadonlyArray<{ readonly giver: string; readonly part: string; readonly node_id: string }>>;
}

/**
 * A work's cells on its session's conversation board (specs/prologue-adoption §6.0k): its root, held by the work's session, and the parts the
 * work hands to other sessions, each a cell under the root held by that session. A round of a
 * session that holds an unfinished cell on its work's board stands on that cell. A part's cell ends with the round that
 * stands on it, as that round ended; the root stays open while the work goes on. The board owns states, holders and
 * generations; the work keeps only the board's id, and a part only its cell.
 *
 * Hand-back (§6.0n, specs/work-line/contract-design.md §9): the root waits, by the Host, for every unfinished part under it:
 * a part is a step a session holds, so a job the work follows (§6.0o) is not one. Each time one of them ends the root's
 * continuation may go on, and the work's next round waits again for the rest: a round of the work running then takes it at its next model boundary; otherwise the work's next
 * round is started under the continuation's request key, which takes it up. One step has one continuation: the Host
 * changes only the waits it armed, and hands nothing out while the root waits on one its round armed.
 */
export interface AgentConversationBoardPort {
  readonly handouts: AgentHandoutsPort;
  /** The work's conversation board and its root cell, held by `session_id`; the same session gives the same board. */
  open(input: { session_id: string; title: string }): Promise<{ taskboard_id: string }>;
  /**
   * A part handed to `session_id`: a step under `under`, a work's root when it says none, under nothing for null. Adding it again changes
   * nothing. With `wait_reason` the step above waits for it: its wait is armed again on every unfinished part under it. Refused
   * (`agent.collaboration_conflict`, with nothing added) while no round stands on that step, while that round is taking up
   * the last wait's result, or while the step waits on a wait its round armed. When the wait cannot be armed after the
   * step was added, the step is ended again (`cancelled`), the one above waits again for what it waited for, and the error is thrown.
   */
  add(input: { taskboard_id: string; node_id: string; /** `AgentOutsideHolder`: a tool's session holds it, which the runtime does not know: only `outside` moves it. */ session_id: string | AgentOutsideHolder; title: string; under?: string | null; wait_reason?: string }): Promise<void>;
  /**
   * What became of a step a tool's session holds: under way (`by`: in the session it has now), `blocked` while the tool asks the person something, or over as that ended. `person`: whose doing a stop was.
   * A step that is over, or that somebody else has by now, is left as it is, and answers false.
   */
  outside(input: { taskboard_id: string; node_id: string; to: "running" | "blocked" | "succeeded" | "failed" | "cancelled"; note: string; by?: AgentOutsideHolder; person?: string }): Promise<boolean>;
  read(taskboard_id: string): Promise<AgentBoardCell[]>;
  /** The step the latest round of this session stands on, or left under way; none for a round that took up no step. */
  standing(taskboard_id: string, session_id: string): string | undefined;
  /** The step this round was the latest to run on, whether it is over or not. Synchronous. */
  stepOf(taskboard_id: string, run_id: string): string | undefined;
  /** The step the round stood on that sent this helper off, by the helper's latest run: what it brings has the conversation go on only from there. */
  sentFrom(taskboard_id: string, run_id: string): string | undefined;
  /** Every board change, with its current original projection when available. A missing projection cannot prove an unchanged assignment. */
  watch(taskboard_id: string, listener: (nodes?: readonly AgentBoardCell[]) => void): () => void;
  /**
   * End a step that is not done: as the person `actor_id` did, or (without one) as its holder gave it up, or could not do it (`failed`). With `if_ready`,
   * only while no round has started on it (`ready`): the state is checked and the step ended against the same read of
   * the board, so a step a round took up in between is left to that round, and a change in between fails the end. The step above no longer
   * waits for one nobody ran, whose end wakes nothing, unless that is an `outcome` it is to go on from (`goOn`): it could not be started.
   */
  end(input: { taskboard_id: string; node_id: string; note: string; actor_id?: string; failed?: true; if_ready?: true; outcome?: true }): Promise<void>;
  /** Only the owner can revalidate a settled cross-session assignment on restart. No proof leaves the step untouched. */
  reconcileDelegations?(verify: (board: string, owner: string, step: AgentBoardCell, run: AgentRunRef) => Promise<(() => void) | undefined>): Promise<void>;
  /**
   * A part (`node_id`) has something for the conversation that no wait of it brings: it asks a question, or it came back as a round was
   * starting or under way and that round was not told what it brought (`brought`). The step it was handed out from may go on now, as when a part ends:
   * with what a part brought, once the others the same round handed out are back too.
   */
  goOn(taskboard_id: string, node_id: string, check: () => void, brought?: true): Promise<void>;
  /** The sub-tasks of the work's latest round that came back, or ask, and that no round was told of: the Host's wait on the root leaves them none of their own. */
  returned(taskboard_id: string): Promise<AgentSubagentReturn[]>;
  /** Of these, only those that ask: no past round is read for it. */
  asking(taskboard_id: string): Promise<AgentSubagentReturn[]>;
  /** The person stopped the work, or put the conversation away: the waits the Host armed for its parts end, and what may go on from them is held for the person. */
  hold(input: { taskboard_id: string; note: string }): Promise<void>;
  /**
   * Follow a job the conversation started (§6.0o): a step `job.<key>`, under a work's root where there is one, that no session holds and no round runs,
   * ended by the Host's wait on `query` the way the job ended: done → succeeded; failed, or not done within
   * an explicit `deadline_ms` → failed; omitted → wait until settled or stopped; no longer checkable → needs-reconciliation. The query is asked first after `every.first_ms`,
   * then twice as long each time, at most every `every.max_ms` (within the runtime's bounds). Nothing goes on from it,
   * and neither the work's wait for its parts nor its rounds take it. Following the same key again changes nothing.
   */
  follow(input: { taskboard_id: string; key: string; job_id: string; title: string; query: AgentWorkJobQuery; deadline_ms?: number; every: { first_ms: number; max_ms: number } }): Promise<{ node_id: string }>;
  /** Each time a followed job's step ends, and at once for each that has ended. */
  onJobEnded(listener: (ended: { taskboard_id: string; node_id: string }) => void): () => void;
}

const SESSION_VIEWS_OUTPUT = {
  type: "object", required: ["sessions"],
  properties: { sessions: { type: "array", items: { type: "object", required: ["session_id"], properties: {
    session_id: { type: "string" }, wait: { type: "object" }, continuation: { type: "object" }, asks_approval: { const: true },
    asks: { type: "array", items: { type: "object", required: ["question", "parent_run", "subagent_id", "child_run"], properties: { question: { type: "object" }, parent_run: { type: "object" }, subagent_id: { type: "string" }, child_run: { type: "object" } } } },
    waits: { type: "array", items: { type: "object", required: ["wait"], properties: { wait: { type: "object" }, continuation: { type: "object" } } } },
  } } } },
} as const;

/** `wait_id` with a session: that session as this one of its waits stands (it may have another). */
export interface AgentCollaborationReadInput { runtime_id: string; session_id?: string; wait_id?: string }
export type AgentCollaborationControlInput = Exclude<AgentCollaborationControl, { kind: "wait-again" }> & { runtime_id: string };
export interface AgentCollaborationStepInput { runtime_id: string; session_id: string; node: string }
export interface AgentCollaborationReviseInput { runtime_id: string; session_id: string; change: AgentBoardChange }

/** A step of the conversation's board, by its id there. */
const STEP = { type: "string", minLength: 1, maxLength: 200 } as const;
const WORDS = { type: "string", minLength: 1, pattern: "\\S" } as const;
/** What the person may add in words, or leave empty. */
const SAID = { type: "string" } as const;
const STORY_POINTS = { anyOf: [{ type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, { type: "null" }] } as const;
/** One person's change, each kind with exactly its own fields (`AgentBoardChange`). */
export const AGENT_BOARD_CHANGE_SCHEMA = { oneOf: [
  { type: "object", required: ["kind", "title"],
    properties: { kind: { const: "add" }, title: WORDS } },
  { type: "object", required: ["kind", "node", "title"], properties: { kind: { const: "rename" }, node: STEP, title: WORDS } },
  { type: "object", required: ["kind", "node"], properties: { kind: { const: "remove" }, node: STEP, reason: SAID } },
  { type: "object", required: ["kind", "node", "after"], properties: { kind: { const: "order" }, node: STEP, after: { anyOf: [STEP, { type: "null" }] } } },
  { type: "object", required: ["kind", "node", "to"], properties: { kind: { const: "assign" }, node: STEP, to: { enum: ["me", "session"] } } },
  { type: "object", required: ["kind", "node", "state"],
    properties: { kind: { const: "resolve" }, node: STEP, state: { enum: ["succeeded", "failed"] }, note: SAID } },
  { type: "object", required: ["kind", "node"], properties: { kind: { const: "unblock" }, node: STEP, note: SAID } },
  { type: "object", required: ["kind", "node"], properties: { kind: { const: "skip" }, node: STEP, reason: SAID } },
  { type: "object", required: ["kind", "node", "action"],
    properties: { kind: { const: "reconcile" }, node: STEP, action: { enum: ["confirm-done", "rerun"] }, note: SAID } },
  { type: "object", required: ["kind", "node", "story_points"],
    properties: { kind: { const: "estimate" }, node: STEP, story_points: STORY_POINTS, reason: SAID } },
  { type: "object", required: ["kind", "node", "progress"],
    properties: { kind: { const: "progress" }, node: STEP, progress: { type: "number", minimum: 0, maximum: 1 }, basis: SAID } },
] } as const;

/** Read and control the project's waits. */
export const agentCollaborationActions = {
  read: {
    capability_id: "agent.collaboration.read", operation: "query",
    action: { title: "Read session waits and continuations", description: "Read what the calling plugin's own sessions in this project are waiting for, their progress and how they will resume. Do not disclose another plugin's sessions.", kind: "query", effect: "read", scope: "project", scheduling: "concurrent",
      audiences: ["plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<AgentCollaborationReadInput>()({ type: "object", required: ["runtime_id"], properties: { runtime_id: { type: "string", minLength: 1 }, session_id: { type: "string", minLength: 1 }, wait_id: { type: "string", minLength: 1 } } }),
      output_schema: SESSION_VIEWS_OUTPUT },
  } as ActionDefinition<AgentCollaborationReadInput, { sessions: AgentCollaborationSessionView[] }>,
  control: {
    capability_id: "agent.collaboration.control", operation: "command",
    action: { title: "Cancel a wait or resume early", description: "Let the person abandon a wait in the calling plugin's session or continue immediately. Change only the wait and continuation. Leave the underlying work untouched.", kind: "operation", scope: "project", effect: "local_write", scheduling: "concurrent",
      audiences: ["plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<AgentCollaborationControlInput>()({ type: "object", required: ["runtime_id", "kind", "wait_id"], properties: {
        runtime_id: { type: "string", minLength: 1 }, kind: { enum: ["cancel-wait", "continue-now"] }, wait_id: { type: "string", minLength: 1 },
        note: { type: "string" } } }),
      output_schema: { type: "object", required: ["session"], properties: { session: { type: "object", required: ["session_id"] } } } },
  } as ActionDefinition<AgentCollaborationControlInput, { session: AgentCollaborationSessionView }>,
  /** What was done at one step of a conversation's board, for the person who opens it. */
  step: {
    capability_id: "agent.collaboration.step.read", operation: "query",
    action: { title: "Read what was done at a step", description: "Read the files changed and the commands run at one step on the task board of one of the calling plugin's conversations, from the runtime's own receipts, and what whoever did it last reported of it.", kind: "query", effect: "read", scope: "project", scheduling: "concurrent",
      audiences: ["plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<AgentCollaborationStepInput>()({ type: "object", required: ["runtime_id", "session_id", "node"], properties: {
        runtime_id: { type: "string", minLength: 1 }, session_id: { type: "string", minLength: 1 }, node: STEP } }),
      output_schema: { type: "object", required: ["generation", "files", "commands"], properties: { generation: { type: "integer" }, ended: { enum: ["succeeded", "failed", "cancelled"] }, run_id: { type: "string" }, said: { type: "string" }, files: { type: "array", items: { type: "object" } }, commands: { type: "array", items: { type: "object" } }, unreadable: { type: "integer" }, elsewhere: { const: true } } } },
  } as ActionDefinition<AgentCollaborationStepInput, AgentBoardStepWork>,
  /** The person changes the steps of a conversation's board: each change is a report on the board itself, and a round running there is told. */
  revise: {
    capability_id: "agent.collaboration.revise", operation: "command",
    action: { title: "Change a conversation's steps", description: "Let the person add a step to the task board of one of the calling plugin's conversations, take one off, reword it, say what comes first and who does it, or report their own result. Refused unless the person, or the calling plugin's open page, asks for it. Only a step nobody has begun is changed. The change applies to the board as it is now, and a running round is told of it.", kind: "operation", scope: "project", effect: "local_write", scheduling: "concurrent",
      audiences: ["plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<AgentCollaborationReviseInput>()({ type: "object", required: ["runtime_id", "session_id", "change"], properties: {
        runtime_id: { type: "string", minLength: 1 }, session_id: { type: "string", minLength: 1 }, change: AGENT_BOARD_CHANGE_SCHEMA } }),
      output_schema: { type: "object", required: ["node", "told"], properties: { node: { type: "string" }, told: { type: "boolean" } } } },
  } as ActionDefinition<AgentCollaborationReviseInput, AgentBoardChangeResult>,
} as const;
