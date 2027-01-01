import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionReviewControl, AgentSubagentRequestResult, AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { answerablePhase } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantPendingReview, AssistantRequestResult, AssistantSendInput, AssistantSendResult, AssistantSubtaskBinding, AssistantSubtaskCommand, AssistantSubtaskRef, AssistantSubtaskReview, AssistantSubtaskView, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { factualQuestion } from "@molis-ai/molis-work-service-agent-host";
import { assistantErrors, assistantFailureWords } from "./assistant-errors.js";
import { presentActivity, stopInWords } from "./assistant-present.js";
import type { AssistantSdkSubtasks } from "./assistant-sdk-subtasks.js";
import type { AssistantSendCaller } from "./assistant-service-shared.js";
import type { AssistantAnswerControl } from "./assistant-work-lifetimes.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantSubtaskReports, AssistantWorkSubtasks, PartTakeBack } from "./assistant-work-subtasks.js";

/** Who acts, as the page's door attests them: `send` for words that begin or join a round, `control` for everything else. */
export interface SubtaskCaller {
  readonly send: AssistantSendCaller;
  readonly control: AgentActionReviewControl;
  /** The person pressed it themselves in the workbench: a sub-task stopped so is theirs, and the round that sent it is told. */
  readonly by_person?: true;
  stillCurrent?(): boolean;
}

interface Links {
  readonly helpers: Pick<AssistantSdkSubtasks, "read" | "check" | "command" | "review">;
  readonly parts: Pick<AssistantWorkSubtasks, "conversation" | "checkRequest" | "answer" | "resume" | "stop" | "review">;
  readonly reports: Pick<AssistantSubtaskReports, "checkStop">;
  read(workId: string): Promise<AssistantWorkView>;
  /** What one session of that conversation waits for the person's yes to. */
  reviews(work: StoredWork, session_id: string): Promise<AssistantPendingReview[]>;
  send(input: AssistantSendInput, caller: AssistantSendCaller, writtenBy: undefined, stillCurrent?: () => boolean): Promise<AssistantSendResult>;
  takeBack(workId: string, input: PartTakeBack, caller?: AgentActionReviewControl): Promise<AssistantWorkView>;
}

const TITLE_CHARS = 60;

/**
 * The sub-tasks of a conversation as the person opens them, reads them and acts on them, whichever of the two one is: a helper a round sent off, which
 * lives with that round, or a part handed out, which is a conversation of its own. The page knows one way in; how either is kept is its own affair.
 */
export class AssistantSubtasks {
  constructor(private readonly store: Pick<AssistantStore, "get" | "requests" | "rounds">, private readonly actor: string, private readonly link: Links) {}

  read(ref: AssistantSubtaskRef): Promise<AssistantSubtaskView> { return ref.helper ? this.helper(ref.work_id, ref.helper) : this.part(ref.work_id); }

  async command(ref: AssistantSubtaskRef, input: AssistantSubtaskCommand, caller: SubtaskCaller): Promise<AgentSubagentRequestResult> {
    const { command, part, draft_revision } = structuredClone(input);
    if (ref.helper) {
      if (command.kind === "take-back") throw notOffered();
      return this.link.helpers.command(ref.work_id, ref.helper.parent_run_id, ref.helper.child_id, command,
        { ...direct(caller.control), ...(caller.by_person ? { by_person: true as const } : {}), ...(caller.send.original_input ? { original: caller.send.original_input } : {}) });
    }
    const { work_id } = ref, { request_id } = command, subtask = seen(work_id, { child_run: command.child_run, part }), applied = { state: "applied" as const, run: subtask.run };
    try {
      switch (command.kind) {
        case "send": case "continue": {
          const sent = await this.link.send({ work_id, text: command.text, request_id, submission_id: request_id, ...(draft_revision === undefined ? {} : { draft_revision }), subtask: { binding: subtask, operation: command.kind } },
            caller.send, undefined, caller.stillCurrent);
          return { ...applied, run: { ...subtask.run, ...(sent.run_id ? { run_id: sent.run_id } : {}) } };
        }
        case "answer": {
          const { kind: _, child_run: __, ...answer } = command, view = await this.link.parts.answer(work_id, { ...answer, subtask }, caller.send);
          return { ...applied, answer_delivery: queuedAnswerFor(view.queued_inputs, subtask.run.run_id, command.pending_id) ? "queued" : "delivered" };
        }
        case "resume-answer": {
          // Pressed again once it went on: the answer is no longer queued, and the request says what became of it.
          if (this.store.requests.workOf(this.actor, request_id) === work_id && this.store.requests.read(this.actor, request_id).state === "sent") return applied;
          const queued = queuedAnswerFor((await this.link.read(work_id)).queued_inputs, subtask.run.run_id, command.pending_id);
          if (!queued) throw assistantErrors.stale("Accepted answer no longer queued", { key: "workbench.assistant.error.answer-not-queued" });
          await this.link.parts.resume(work_id, { request_id, subtask, pending_id: command.pending_id, queued_input_id: queued.input_id }, caller.send);
          return applied;
        }
        case "stop": await this.link.parts.stop(work_id, { kind: "stop", request_id, subtask }, caller.control); return applied;
        case "take-back": await this.link.takeBack(work_id, { request_id, subtask }, caller.control); return applied;
        // How often a part is sent back is the conversation's that handed it out; the person may say more to it as often as they like.
        default: throw notOffered();
      }
    } catch (error) { return refused(error); }
  }

  /** What became of a request the person made of it, by its own record. Nothing is done again; a stop whose ending was cut off is brought to its end. */
  async check(ref: AssistantSubtaskRef, request_id: string, control: AgentActionReviewControl): Promise<AgentSubagentRequestResult> {
    if (ref.helper) return this.link.helpers.check(ref.work_id, ref.helper.parent_run_id, ref.helper.child_id, request_id);
    const { work_id } = ref, { requests } = this.store, work = this.store.get(this.actor, work_id);
    if (requests.workOf(this.actor, request_id) !== work_id) return { state: "unknown" };
    const kept = requests.read(this.actor, request_id);
    // Only a stop is ever kept as not sent.
    const { state } = kept.state === "not-sent" || requests.pendingStops(this.actor, work_id).some(stop => stop.request_id === request_id)
      ? await this.link.reports.checkStop(work_id, request_id, control) : await this.link.parts.checkRequest(work_id, request_id);
    if (state === "not-applied") return { state, reason: say("common.conversation.action-failed") };
    if (state === "unknown") return { state };
    const run_id = kept.state === "sent" ? (kept.result as AssistantRequestResult).run_id : undefined;
    return { state, run: { session_id: work.session_id ?? "", run_id: run_id ?? this.store.rounds(work_id, 1).at(-1)?.run_id ?? "" } };
  }

  async review(ref: AssistantSubtaskRef, input: AssistantSubtaskReview, { control }: { readonly control: AssistantAnswerControl }): Promise<void> {
    const { part, ...decision } = structuredClone(input);
    if (ref.helper) await this.link.helpers.review(ref.work_id, ref.helper.parent_run_id, ref.helper.child_id, decision, { ...direct(control), assertStanding: () => { control.assertStanding(); } });
    else {
      const { child_run, ...rest } = decision;
      await this.link.parts.review(ref.work_id, { ...rest, subtask: seen(ref.work_id, { child_run, part }) }, { beforeStart: async () => { await control.beforeEffect(); }, assertBeforeStart: control.assertCurrent, assertReview: () => { control.assertCurrent(); },
        assertStanding: () => { control.assertStanding(); } });
    }
  }

  private async helper(work_id: string, { parent_run_id, child_id }: NonNullable<AssistantSubtaskRef["helper"]>): Promise<AssistantSubtaskView> {
    const { work, conversation } = await this.link.helpers.read(work_id, parent_run_id, child_id), { child, messages, phase, questions, queued_answer, input_unavailable, extend_budget_available } = conversation;
    const { child_run, queued, queue_unconfirmed, budget, role_id, role_name } = child, ended = !queued && child.state !== "running";
    const reviews = child_run ? (await this.link.reviews(work, child_run.session_id)).filter(review => review.run_id === child_run.run_id) : [];
    // The permissions the person sets for it are the conversation's, and are opened there.
    const task = child.task || say("common.conversation.notice.task-unavailable");
    // Its record begins with what it was asked, once it has begun and that can still be read there.
    const opened = messages[0]?.kind === "notice" && messages[0].text.trim() === child.task.trim() && child.task.trim() !== "";
    return { work_id, project_id: work.scope.project_id, parent: { title: work.title }, reviews, process: presentActivity(child.activity ?? [], ended),
      conversation: { phase, questions: questions.map(question => factualQuestion(question, child.parent_run.session_id) ? { ...question, shared_draft: true as const } : question), messages: opened ? messages : [{ ...given(messages[0]?.at ?? "", "task", task), run: child_run ?? child.parent_run }, ...messages],
        ...(queued_answer ? { queued_answer } : {}), ...(input_unavailable !== undefined ? { input_unavailable } : {}), ...(extend_budget_available ? { extend_budget_available } : {}),
        child: { role_id, role_name: cutHead(child.task.trim().split("\n", 1)[0] ?? "", TITLE_CHARS) || role_name || role_id, ...(child_run ? { child_run } : {}), ...(queued ? { queued } : {}), ...(queue_unconfirmed ? { queue_unconfirmed } : {}), ...(budget ? { budget } : {}) } },
      ...(queued ? { note: say("workbench.subtask-conversation.in-line") }
        : phase === "failed" && (child.stop_category || child.model_failure) ? { note: unfinished(stopInWords({ phase, ...(child.stop_category ? { stop_category: child.stop_category } : {}), ...(child.model_failure ? { model_failure: child.model_failure } : {}) })) } : {}) };
  }

  private async part(work_id: string): Promise<AssistantSubtaskView> {
    const { view, binding, parent_subtask, input_unavailable, in_line } = await this.link.parts.conversation(work_id), { work, rounds } = view, last = rounds.at(-1);
    const phase = last?.phase ?? "unknown", current = binding && input_unavailable === undefined && binding.run.run_id === last?.run_id ? binding : undefined;
    const parked = Boolean(current && (phase === "awaiting-input" || phase === "reconcile-required") && last?.awaiting_input.some(question => question.parked && question.answerable !== false));
    const unsure = !in_line && !parked && (phase === "unknown" || phase === "reconcile-required"), session_id = binding?.run.session_id ?? work.session_id ?? "";
    // The person said themselves what became of what it broke off on: it did not fail them. One stopped between its rounds is held as one stopped in a round is.
    const stands = in_line ? "starting" as const : parked ? "awaiting-input" as const : phase === "unknown" || unsure ? "reconcile-required" as const
      : phase === "failed" && last?.activity.some(step => step.said_at) ? "stopped" as const
      : phase === "completed" && (work.state === "stopped" || work.state === "failed") ? work.state : phase;
    const tell = in_line ? say("workbench.subtask-conversation.in-line-tell") : input_unavailable ?? (!current ? say("workbench.subtask-conversation.not-available") : parked ? say("workbench.assistant-parked-answer.answer-question") : undefined);
    const queued = current && view.queued_inputs?.find(input => input.key?.startsWith("answer.") && input.left_by?.run_id === current.run.run_id && !input.left_by.applied), pending_id = queued?.key!.slice("answer.".length);
    const asked = rounds.flatMap(round => round.awaiting_input.map(card => round.run_id === current?.run.run_id && round.phase === answerablePhase(card) ? { ...card, shared_draft: true as const } : { ...card, answerable: false }));
    const delegated = work.delegated_by, { executor } = work;
    // The session to open is the executor's own object. A runtime session id or a plugin's name does not say where that page keeps it.
    const kept = executor.kind === "plugin" && executor.session_id ? view.objects.filter(object => object.relation === "session" && object.subject.id === executor.session_id && (object.state === "current" || object.state === "changed") && object.open) : [];
    const opens = kept.length === 1 && executor.kind === "plugin" ? { open: kept[0]!.open!, title: kept[0]!.title, plugin: executor.title } : undefined;
    return { work_id, project_id: work.scope.project_id, parent: { title: delegated?.title ?? say("workbench.subtask-conversation.parent-task"), ...(parent_subtask && delegated ? { work_id: delegated.work_id } : {}) },
      ...(view.delegated?.length ? { children: view.delegated.map(({ work_id, title }) => ({ work_id, title })) } : {}),
      process: rounds.flatMap(round => round.activity), reviews: binding ? view.reviews.filter(review => review.run_id === binding.run.run_id) : [],
      conversation: { phase: stands, questions: asked, ...(tell === undefined ? {} : { input_unavailable: tell }),
        ...(queued && pending_id ? { queued_answer: { pending_id, pending_revision: last?.awaiting_input.find(question => question.pending_id === pending_id)?.pending_revision ?? 1 } } : {}),
        child: { role_id: work_id, role_name: work.title, ...(delegated?.acceptance ? { task: say("workbench.subtask-conversation.done-when", { acceptance: delegated.acceptance }) } : {}), ...(binding ? { child_run: binding.run } : {}), ...(in_line ? { queued: true as const } : {}) },
        messages: [...rounds.flatMap(round => {
          const run = { session_id, run_id: round.run_id };
          return [...givenTo(round.started_at, round.person_said, round.trigger === "subtask-update" ? undefined : round.text, round.written_by === "host"), ...round.turns.filter(turn => turn.kind !== "user" || turn.steer)].map(turn => ({ ...turn, run }));
        }), ...(in_line ? givenTo(work.created_at, in_line.person_said, in_line.brief, true).map(turn => ({ ...turn, run: { session_id, run_id: "in-line" } })) : [])] },
      ...(in_line ? { note: inLine(in_line.behind) } : unsure ? { note: say("common.conversation.reconcile") } : phase === "failed" && last?.stop_reason ? { note: unfinished(last.stop_reason) } : {}),
      part: { ...(binding ? { binding } : {}), work, ...(work.archived || delegated?.taken_back_at ? { closed: true as const } : {}), ...(current || in_line ? {} : { unconfirmed: true as const }),
        // Taking it back stands also where nothing more can be said to it; where nobody knows how it ended, that comes first.
        ...(current && !unsure ? { returnable: true as const, ...(parked && !queued ? { stoppable: true as const } : {}) } : {}), ...(opens ? { opens } : {}) } };
  }
}

const say = (key: string, args?: Record<string, string>) => readWorkbenchText(key, undefined, args && textArgs(args));
const direct = (control: AgentActionReviewControl) => ({ beforeEffect: async () => { await control.beforeEffect(); }, assertCurrent: () => { control.assertCurrent(); } });
const notOffered = () => assistantErrors.invalid("This sub-task has no such control", { key: "common.error.invalid" });
const unfinished = (reason: string) => say("workbench.assistant-conversation.did-not-finish-reason", { reason });

/** What it was given, first among what was said in it. */
const given = (at: string, turn_id: string, text: string, kind: "notice" | "user" = "notice"): AgentTurnView => ({ turn_id, kind, text, at });
/** What the person said comes first and as they said it, then what the Assistant made of it. */
const givenTo = (at: string, words: readonly string[] | undefined, brief: string | undefined, host: boolean): AgentTurnView[] => [
  ...(words ? [given(at, "said", say("workbench.subtask-conversation.your-words", { words: words.join("\n\n") }))] : []),
  ...(brief === undefined ? [] : [given(at, "input", brief, host ? "notice" : "user")]),
];

const inLine = (behind: { title?: string } | undefined) => !behind ? say("workbench.subtask-conversation.in-line")
  : behind.title ? say("workbench.subtask-conversation.in-line-behind", { title: behind.title }) : say("workbench.subtask-conversation.in-line-folder");

/** The assignment the person had in front of them, for exactly the round they acted on. */
function seen(work_id: string, { child_run, part }: Pick<AssistantSubtaskReview, "child_run" | "part">): AssistantSubtaskBinding {
  if (!part || part.work_id !== work_id || !part.run || part.run.run_id !== child_run?.run_id || part.run.session_id !== child_run.session_id) throw assistantErrors.invalid("Missing original subtask binding", { key: "workbench.assistant-board.unavailable" });
  return part;
}

/** Refused before anything was done: why, in words, and what they can do. Whatever may have been taken all the same is no refusal, and is asked about. */
function refused(error: unknown): AgentSubagentRequestResult {
  const { code, problems } = error as { code?: string; problems?: Extract<AgentSubagentRequestResult, { state: "not-applied" }>["problems"] };
  if (code === "agent.answer_invalid") return { state: "not-applied", reason: say("workbench.assistant.error.answer-invalid"), ...(Array.isArray(problems) ? { problems } : {}) };
  if (!(error instanceof ActionError) || error.recovery === "check_result" && code !== "assistant.needs_check") throw error;
  return { state: "not-applied", reason: assistantFailureWords(error), ...(error.recovery ? { recovery: error.recovery } : {}) };
}
