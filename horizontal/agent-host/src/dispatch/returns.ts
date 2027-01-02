import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { NOTHING_BACK, STOPPED_BY_PERSON, type AgentBoardCell, type AgentCollaborationWait, type AgentContinuationStartAnswer, type AgentConversationBoardPort, type AgentHandedBack, type AgentHandout } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, planTextMaterial, type AgentRunView, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { factualQuestion, questionInformation, verifiedAnswer } from "../delegation-facts.js";
import { agentErrors } from "../errors.js";
import { boardsOf, checked, handoutChanged, handoutOf, inHandoutEffect, isPartStep, lastEnded, NO_LONGER_HANDED, openSteps, partSteps, personsOwn, receiptOf, standsAs, theirOwn, unstartedOf } from "./parts.js";
import { writesOf } from "./part-writes.js";
import { isOutside, type OutsideBack } from "./outside.js";
import type { DispatchConversation, DispatchFacts, DispatchScene, HandedBackNow } from "./port.js";
import { handoutPermits, type DispatchStarts } from "./starts.js";

/** What a round keeps to say this question was handed to it, beside the endings. */
export const questionReceipt = (question: { readonly pending_id: string }) => "question:" + question.pending_id;

/** Everything the conversation's rounds were handed. Only a receipt says so: a question can come between a round's start and its materials. */
export const handedTo = (told: readonly AgentHandedBack[]) => new Set(told.flatMap(one => one.delivered));

/** When what `of` waited for was given up, with its latest round; empty where nothing was. */
export const givenUp = (handouts: AgentConversationBoardPort["handouts"], of: Pick<DispatchConversation, "session_id">): string => (of.session_id ? handouts.session(of.session_id)?.rounds.at(-1)?.given_up : undefined) ?? "";

export const unsupportedFact = () => agentErrors.handout_scope("Use an exact fact from the assignment or ask the person for the missing information", { key: "common.error.forbidden" }, { reason: "delegateFacts" });
const unfitAnswer = () => agentErrors.answer_invalid("The answer does not fit what was asked", { key: "common.error.invalid" }, { reason: "delegateAnswer" });

export const questionGone = () => agentErrors.handout_changed("Original assignment or question changed", { key: "workbench.agent-host.error.handout-question" });

interface Returned {
  readonly part: DispatchConversation; readonly handout: AgentHandout; readonly step: AgentBoardCell; readonly state: string;
  readonly question?: Awaited<ReturnType<DispatchReturns["question"]>>; readonly check: () => void;
  /** Nothing of what it did may be told, only how it stands. */
  readonly bare?: true;
}

/** A successful empty answer and an unavailable run must never have the same receipt. */
export async function partReply(scene: Pick<DispatchScene, "reply">, part: DispatchConversation, attempt: string | undefined) {
  if (!part.session_id || !attempt) return;
  try { return await scene.reply(part, attempt); } catch { return undefined; }
}

/** A part is asked and read only while it is still this conversation's, in the same space. */
const stillParts = (parent: DispatchConversation, part: DispatchConversation) => Boolean(parent.session_id) && !part.archived && !part.taken_back && part.handed_on === parent.board && part.space === parent.space;

/**
 * Hand-back (specs/work-line/contract-design.md §9): each time a conversation hands a step out, its root waits on every step under it not yet
 * ended. Each time one of them ends (the others may still be under way), the runtime hands the result to the round still running, or the
 * root's continuation may go on: it is asked for and started like any other wait's. Only what it brings, and whether it still may, is said
 * here. A part's result reaches the conversation as a material of the first round that starts after the part ended.
 */
export class DispatchReturns {
  #closed = false;
  constructor(private readonly scene: DispatchScene, private readonly starts: DispatchStarts) {}

  close() { this.#closed = true; }
  get over() { return this.#closed || this.scene.slots.closed; }

  async latest(of: DispatchConversation): Promise<AgentRunView | null> {
    return of.session_id ? (await (await boardsOf(this.scene)).adapter.readSession({ runtime_id: "prologue", session_id: of.session_id })).latest_run : null;
  }

  /** Only retrieve a question from the run that is still waiting on this assignment. */
  async question(parent: DispatchConversation, part: DispatchConversation) {
    if (!stillParts(parent, part)) return;
    const latest = await this.latest(part);
    if (!latest?.awaiting_input.length) return;
    const run = await (await boardsOf(this.scene)).adapter.read(latest.ref), pending = run.awaiting_input.find(question => factualQuestion(question, parent.session_id!));
    return pending?.information ? { run, pending, information: questionInformation(pending) } : undefined;
  }

  /** What the parts of `parent` stand on now, by its record: those the scene still has. */
  parts(boards: AgentConversationBoardPort, parent: DispatchConversation) {
    return (parent.session_id ? boards.handouts.of(parent.session_id) : []).flatMap(handout => {
      const part = this.scene.conversation(handout.part_id);
      return part ? [{ part, handout }] : [];
    });
  }

  /** The results the latest round read with `check-delegated-work`; one that did not end well took nothing up. */
  private readItself(parent: DispatchConversation, latest: AgentRunView | null): string[] {
    return latest?.phase === "completed" && this.scene.latestRun(parent) === latest.ref.run_id ? latest.activity.flatMap(entry => entry.read_delegated_runs ?? []) : [];
  }

  /**
   * Completed parts and unanswered factual questions on the original steps. New turns also see outstanding questions.
   * Only a receipt says a result was handed back. Times cannot: a part may end before a round opens and still be unreadable then.
   * One that could not be read wakes the conversation by itself once more; still unreadable then, it waits for the next round (`outstanding`).
   */
  private async back(parent: DispatchConversation, outstanding: boolean, latest: AgentRunView | null): Promise<Returned[]> {
    if (!this.scene.latestRun(parent) || !parent.board) return [];
    const { boards } = await boardsOf(this.scene);
    if (parent.session_id) await boards.handouts.load(parent.session_id);
    const parts = this.parts(boards, parent).filter(({ part }) => !part.taken_back && !part.archived);
    if (!parts.length) return [];
    const nodes = await boards.read(parent.board), told = boards.handouts.told(parent.session_id!);
    const read = new Set([...handedTo(told), ...this.readItself(parent, latest)]), unread = outstanding ? [] : told.flatMap(one => one.unread);
    const triedAgain = (ending: string) => unread.filter(one => one === ending).length > 1;
    const back = async (part: DispatchConversation, handout: AgentHandout, steps: readonly AgentBoardCell[], spokenTo: boolean): Promise<Returned | undefined> => {
      const active = openSteps(steps), step = active[0] ?? lastEnded(steps);
      if (!step) return;
      const handed = (now = this.scene.conversation(part.id)) => Boolean(now && !now.archived && !now.taken_back && now.session_id === part.session_id && now.handed_on === parent.board);
      // Nothing of it ever ran. That it could not be started is told once; what the conversation withdrew itself it knows.
      const unstarted = unstartedOf(handout, steps);
      if (unstarted) return unstarted.failure && !read.has(receiptOf(step)) ? { part, handout, step, state: unstarted.before ? "follow-up-not-started" : unstarted.state, check: () => { if (!handed()) throw handoutChanged(); } } : undefined;
      // On restart the runtime hands an unfinished step back to its owner. Only the original, settled run may report.
      if (step.session_id !== part.session_id && (active.length || step.session_id !== parent.session_id
        || !step.attempt_run || step.settled_session !== part.session_id || step.ended_by_person || this.scene.latestRun(part) !== step.attempt_run)) return;
      const question = active.length && !handout.pending ? await this.question(parent, part) : undefined;
      if (active.length ? !question || !outstanding && read.has(questionReceipt(question.pending)) : !step.ended_at || read.has(receiptOf(step)) || triedAgain(receiptOf(step))) return;
      // A person's next turn may see that their assignment was stopped. No payload or renewed execution right crosses that boundary.
      if (step.state === "cancelled") {
        const stopped = () => handed() && (step.ended_by_person !== undefined || this.scene.conversation(part.id)?.held === "stopped");
        return outstanding && stopped() ? { part, handout, step, state: "stopped", check: () => { if (!stopped()) throw handoutChanged("Stopped assignment changed"); } } : undefined;
      }
      try {
        const check = await this.starts.guard(parent, part);
        // Once the person has said something of their own to it, how it stands says nothing of what it was given to do: the ended step does.
        const state = standsAs(spokenTo && !question ? "completed" : await this.scene.state(part), handout, steps);
        check();
        return { part, handout, step, state, check, ...(question ? { question } : {}) };
      } catch (error) {
        if (!(error instanceof ActionError && NO_LONGER_HANDED.includes(error.code))) throw error;
        // A withdrawn assignment contributes nothing. Other authorized results can still be delivered. Of one whose plugin is off now, only that it did not get done.
        return part.taken && !question && step.state === "failed" ? { part, handout, step, state: "failed", bare: true, check: () => { if (!handed()) throw handoutChanged(); } } : undefined;
      }
    };
    // A step the person opened in the part is material for a later turn, never an automatic wake, and does not stand in for what it was given to do.
    const items = await Promise.all(parts.flatMap(({ part, handout }) => {
      const steps = partSteps(nodes, handout.node_id), own = steps.filter(personsOwn);
      return [back(part, handout, steps.filter(step => !personsOwn(step)), own.length > 0), ...(outstanding ? [back(part, handout, own, false)] : [])];
    }));
    return items.flatMap(item => item ? [item] : []);
  }

  /** The same of what another tool on this computer did for it. Nothing of that is a conversation here, and no question comes from it: what a tool asks is the person's. */
  private async outside(parent: DispatchConversation, outstanding: boolean, latest: AgentRunView | null): Promise<readonly OutsideBack[]> {
    const { outside } = this.scene, { board, session_id } = parent;
    if (!outside || !board || !session_id || !this.scene.latestRun(parent)) return [];
    const { boards } = await boardsOf(this.scene);
    await boards.handouts.load(session_id);
    const told = boards.handouts.told(session_id), unread = outstanding ? [] : told.flatMap(one => one.unread), back = await outside.back(session_id, board, new Set([...handedTo(told), ...this.readItself(parent, latest)]), outstanding);
    // As with any part: one whose record could not be read wakes the conversation by itself once more, and then waits for its next round.
    return back.filter(({ step }) => unread.filter(one => one === step.node_id).length <= 1);
  }

  /** What was handed back and is still owed to the conversation, as a material of the round that starts now. */
  async material(parent: DispatchConversation, checks: Array<() => void>, told: HandedBackNow): Promise<AgentTextMaterial[]> {
    if (parent.handed_on || !parent.board) return [];
    told.returned.push(...await (await boardsOf(this.scene)).boards.asking(parent.board));
    const latest = await this.latest(parent), back = await this.back(parent, true, latest), tools = await this.outside(parent, true, latest);
    // What the round before read by itself is receipted with this round: from here on the receipts alone say what was handed back.
    const itself = this.readItself(parent, latest);
    told.delivered.push(...itself);
    if (itself.length) told.read = { run_id: latest!.ref.run_id, delivered: itself };
    const helpers = await this.scene.helpers?.questions(parent) ?? [];
    // A correction can arrive with the result or on its own, even in the same millisecond as an earlier turn.
    const { boards } = await boardsOf(this.scene), handing = new Set(back.map(({ part }) => part.id));
    const delivery = { read: handedTo(boards.handouts.told(parent.session_id!)), delivered: told.delivered, refresh: new Map<string, Promise<void>>() };
    const answers = async (part: DispatchConversation) => {
      const delivered: string[] = [], writes = await writesOf(this.scene, part, { ...delivery, delivered, withResult: false });
      if (!writes.length) return [];
      try {
        // The person confirmed the outcome. No new call or content from the original executor is needed.
        const check = await handoutPermits(this.scene, parent, part, { giverOnly: true });
        check();
        checks.push(check);
        told.delivered.push(...delivered);
        return writes;
      } catch (error) {
        if (error instanceof ActionError && NO_LONGER_HANDED.includes(error.code)) return [];
        throw error;
      }
    };
    const said = (await Promise.all(this.parts(boards, parent).filter(({ part }) => stillParts(parent, part) && !handing.has(part.id)).map(async ({ part, handout }) => {
      const writes = await answers(part);
      return writes.length ? [{ title: handout.title, writes }] : [];
    }))).flat();
    if (!back.length && !helpers.length && !said.length && !tools.length) return [];
    for (const item of helpers) checks.push(item.checkMaterial);
    const returned = await Promise.all(back.map(async ({ part, handout, state, question, step, bare }) => {
      if (question) return { result: { work_id: part.id, title: part.title, state, information: question.information } };
      if (state === "stopped" || bare) {
        const writes = bare ? await answers(part) : [];
        return { ending: receiptOf(step), read: true, result: { title: handout.title, state, ...(writes.length ? { writes } : {}) } };
      }
      if (state === "not-started" || state === "follow-up-not-started") return { ending: receiptOf(step), read: true, result: { title: part.title, state, reason: handout.unstarted?.failure?.code } };
      const reply = await partReply(this.scene, part, step.attempt_run), facts: DispatchFacts = await this.scene.facts?.(part) ?? {}, writes = await writesOf(this.scene, part, { ...delivery, withResult: true });
      // Nothing is listed under an answer for a result that could not be read.
      const review = reply && facts.review;
      return { ending: receiptOf(step), read: reply !== undefined, result: { title: part.title, state: reply ? state : "needs-check", ...(personsOwn(step) ? { asked_by: "person" } : { acceptance: handout.acceptance }), delegate_reply: reply?.text, ...(writes.length ? { writes } : {}), ...facts.for_result, ...(review ? { review } : {}) }, ...(review ? { instruction_prompt_id: facts.review_prompt_id } : {}) };
    }));
    const elsewhere = await Promise.all(tools.map(async item => ({ ending: item.step.node_id, ...await this.scene.outside!.result(parent.space, item) })));
    for (const item of [...back, ...tools]) { item.check(); checks.push(item.check); }
    // A needs-check placeholder is not a receipt: the result it stands for is still to be handed over.
    for (const item of [...returned, ...elsewhere]) if ("ending" in item && item.ending) (item.read ? told.delivered : told.unread).push(item.ending);
    for (const { pending } of [...helpers, ...back.flatMap(item => item.question ?? [])]) told.delivered.push(questionReceipt(pending));
    const instruction_prompt_id = returned.flatMap(item => "instruction_prompt_id" in item && item.instruction_prompt_id || [])[0];
    return [planTextMaterial({ told_once: true, material_id: "handed-back", title: "Delegation results", ...(instruction_prompt_id ? { instruction_prompt_id } : {}), text: JSON.stringify({ source: "delegate", results: [...[...returned, ...elsewhere, ...helpers].map(item => item.result), ...said] }) })];
  }

  /** A missing fact is still the same question. Its card shows with the conversation that handed the part out only after that one had a turn to answer. */
  async questions(parent: DispatchConversation) {
    if (parent.archived || parent.held || parent.handed_on || !parent.board || !parent.session_id) return [];
    const back = await this.back(parent, true, await this.latest(parent)), helpers = await this.scene.helpers?.questions(parent) ?? [];
    const handed = handedTo((await boardsOf(this.scene)).boards.handouts.told(parent.session_id));
    return [...helpers.flatMap(({ pending, child }) => handed.has(questionReceipt(pending)) ? [{ ...pending, delegated_from: { work_id: parent.id, run_id: child.run_id } }] : []),
      ...back.flatMap(({ part, question }) => question && handed.has(questionReceipt(question.pending)) ? [{ ...question.pending, delegated_from: { work_id: part.id, run_id: question.run.ref.run_id } }] : [])];
  }

  /** Whether what this part asks is first its parent's to answer. One the person paused or stopped does not go on by itself: the question is theirs to hear about. */
  async asksParent(part: DispatchConversation): Promise<boolean> {
    const parent = this.scene.parentOf(part);
    return Boolean(parent && !parent.archived && parent.held !== "paused" && parent.held !== "stopped" && await this.question(parent, part));
  }

  /**
   * Whether it is the person's to answer: the conversation above cannot tell it from what it knows, or had its turn and did not. It has none where the
   * person gave up waiting after it was asked: nothing goes on for it by itself (`roundEnded`).
   */
  async asksPerson(part: DispatchConversation): Promise<boolean> {
    if (!await this.asksParent(part)) return true;
    const parent = this.scene.parentOf(part)!, question = await this.question(parent, part), latest = await this.latest(parent), { handouts } = (await boardsOf(this.scene)).boards;
    return question !== undefined && (!latest || agentRoundOver(latest))
      && (handedTo(handouts.told(parent.session_id!)).has(questionReceipt(question.pending)) || question.pending.information!.asked_at <= givenUp(handouts, parent));
  }

  /**
   * What a part waits for the person on: their yes to something it is about to do, or the answer that is theirs to give, by the round that asks. None
   * for one that is not there to ask any more, nor for what the person has going on there themselves, in the plugin that took it.
   */
  async waitsOnPerson(part: DispatchConversation): Promise<{ readonly approval: true } | { readonly run: AgentRunView } | undefined> {
    const { adapter, boards } = await boardsOf(this.scene), session = part.session_id ? { runtime_id: "prologue", session_id: part.session_id } : undefined;
    if (!session || part.archived || part.taken_back) return undefined;
    const phase = (await adapter.readSessionStatus?.(session))?.status.latest_phase;
    if (phase !== "awaiting-input" && phase !== "awaiting-review") return undefined;
    await boards.handouts.load(session.session_id);
    if (theirOwn(boards, session.session_id)) return undefined;
    if (phase === "awaiting-review") return { approval: true };
    const latest = await this.asksPerson(part) ? await this.latest(part) : null;
    return latest ? { run: await adapter.read(latest.ref) } : undefined;
  }

  /** The parts of `parent` that stand still for the person now, each with what for (`waitsOnPerson`). */
  async waiting(parent: DispatchConversation) {
    const { boards } = await boardsOf(this.scene);
    if (!parent.session_id) return [];
    await boards.handouts.load(parent.session_id);
    const waiting = await Promise.all(this.parts(boards, parent).map(async ({ part, handout }) => {
      const waits = await this.waitsOnPerson(part);
      return waits ? [{ part, handout, waits }] : [];
    }));
    return waiting.flat();
  }

  /** What the parts of `parent` ask that is the person's to answer, each by the round that asks. */
  async forPerson(parent: DispatchConversation): Promise<Array<{ readonly part: DispatchConversation; readonly handout: AgentHandout; readonly run: AgentRunView }>> {
    return (await this.waiting(parent)).flatMap(({ part, handout, waits }) => "run" in waits ? [{ part, handout, run: waits.run }] : []);
  }

  /**
   * What goes back to `parent` now that its wait for its parts is over: what its next round opens with, and the check that it still holds.
   * However its latest round ended, its assignments and their way back stand. None when the only news is a part the person stopped: its
   * next round takes the wait up instead.
   */
  async handedBack(parent: DispatchConversation, latest: AgentRunView | null): Promise<{ results: string[]; pending: number; assertCurrent(): void } | undefined> {
    if (!parent.board || !parent.session_id || parent.handed_on || !latest || !agentRoundOver(latest)) return;
    const { helpers } = this.scene, { boards } = await boardsOf(this.scene), back = await this.back(parent, false, latest), tools = await this.outside(parent, false, latest);
    const returned = helpers ? await boards.returned(parent.board) : [], still = returned.length ? await helpers!.returned(parent, returned) : undefined;
    // A cleanly parked question of a sub-task can own this wait after a restart, even while a part is still running. It must pass the same
    // checks of the question, its scope and the original grant.
    const parked = !back.length && !tools.length && !still && helpers ? (await helpers.questions(parent))
      .filter(item => item.pending.parked && !handedTo(boards.handouts.told(parent.session_id!)).has(questionReceipt(item.pending))) : [];
    if (!back.length && !tools.length && !still && !parked.length) return;
    const nodes = await boards.read(parent.board);
    const pending = this.parts(boards, parent).filter(({ part, handout }) => !part.taken_back && !part.archived && openSteps(partSteps(nodes, handout.node_id)).some(step => !personsOwn(step))).length
      + (await this.scene.outside?.open(parent.session_id) ?? []).length;
    return { results: [...back.filter(item => !item.question).map(item => item.part.title), ...tools.map(({ handout }) => handout.title)], pending, assertCurrent: () => {
      if (still && !still()) throw handoutChanged("Returned sub-tasks changed");
      for (const item of [...back, ...tools]) item.check();
      for (const item of parked) item.checkMaterial();
    } };
  }

  /**
   * Why it does not go on from this wait, with nothing to hand back. While something handed out under the same step is still open, be it one only the person
   * can end or a helper that waits for their word, it waits on. With all of it over, the person stopped it, or it may not go back: then it is theirs to go on
   * with. None of these where a round that went on from another step was told of all of it: this step goes on all the same.
   */
  async nothingBack(parent: DispatchConversation, { node_id, conditions }: AgentCollaborationWait): Promise<AgentContinuationStartAnswer | undefined> {
    const { boards } = await boardsOf(this.scene), nodes = await boards.read(parent.board!), under = nodes.filter(step => step.parent === node_id && step.session_id !== undefined && !personsOwn(step));
    if (openSteps(under).some(step => isPartStep(step.node_id) || step.session_id !== parent.session_id)) return { later: NOTHING_BACK.refused };
    const told = handedTo(boards.handouts.told(parent.session_id!)), held = this.parts(boards, parent).filter(({ part }) => part.held === "stopped").flatMap(({ handout }) => partSteps(nodes, handout.node_id));
    const stopped = (step: AgentBoardCell) => step.ended_by_person !== undefined || step.state === "cancelled" && held.includes(step);
    // What it was told already says nothing of why it waits now, except that the person stopped it.
    const over = under.filter(step => conditions.some(({ ref }) => ref === `${parent.board}/${step.node_id}`)), rest = over.filter(step => stopped(step) || !told.has(receiptOf(step)));
    if (over.length && !rest.length) return undefined;
    return rest.length && rest.every(stopped) ? STOPPED_BY_PERSON : NOTHING_BACK;
  }

  /**
   * A round of the conversation ended, or the Host is back: what a part asks, or brought while a round was under way that was not told, is on
   * no wait of its own, so the board is told and the conversation goes on from it like from any part that ends.
   */
  async roundEnded(of: DispatchConversation): Promise<void> {
    if (of.handed_on) {
      // A person may have answered before the parent took up the question's continuation.
      const above = this.scene.parentOf(of);
      if (!above || this.over) return;
      await this.catchUp([above]);
      return this.roundEnded(above);
    }
    if (!of.board || !of.session_id || of.archived || of.held || this.over) return;
    const { boards } = await boardsOf(this.scene);
    await boards.handouts.load(of.session_id);
    // A question asked while the conversation was paused, or while a message to it was on its way, has nobody to answer it until now.
    const parts = this.parts(boards, of).filter(({ part, handout }) => !handout.pending && !part.taken_back && !part.archived);
    if (!parts.length && !boards.handouts.of(of.session_id).some(isOutside)) return;
    for (const { part } of parts) this.asked(part);
    const latest = await this.latest(of);
    // What the person gave up brings nothing about by itself: their next round is told of it.
    if (!latest || !agentRoundOver(latest) || givenUp(boards.handouts, of)) return;
    const [untold] = [...await this.back(of, false, latest), ...await this.outside(of, false, latest)];
    if (untold) await boards.goOn(of.board, untold.step.node_id, () => {
      untold.check();
      if (this.over || this.scene.latestRun(of) !== latest.ref.run_id) throw handoutChanged("A newer round has it");
    }, true).catch(error => { if (!(error instanceof ActionError && error.code === "agent.handout_changed")) throw error; });
  }

  /** Ask the existing board wait to continue early. Re-reading it never creates another continuation. */
  asked(part: DispatchConversation): void {
    void this.ask(part).catch(error => { if (!this.over) this.scene.failures.failed(part.id, error); });
  }

  private async ask(part: DispatchConversation) {
    const parent = this.scene.parentOf(part);
    if (!parent?.board || !parent.session_id || parent.archived || parent.held || this.over) return;
    const { adapter, boards } = await boardsOf(this.scene), question = await this.question(parent, part);
    if (!question || this.over || !this.scene.latestRun(parent)) return;
    await boards.handouts.load(parent.session_id);
    // Given up with what waited for it, it is the person's now (`asksPerson`). What was asked since then they did not give up.
    if (question.pending.information!.asked_at <= givenUp(boards.handouts, parent)) return;
    const handout = handoutOf(boards, parent, part);
    if (!handout || handedTo(boards.handouts.told(parent.session_id)).has(questionReceipt(question.pending))) return;
    const step = openSteps(partSteps(await boards.read(parent.board), handout.node_id)).find(one => one.session_id === part.session_id);
    if (!step || this.over) return;
    const check = await this.starts.guard(parent, part);
    await inHandoutEffect(adapter, checked(check), () => boards.goOn(parent.board!, step.node_id, check));
  }

  /**
   * A missing fact is quoted from what the part was already entrusted with, or from the person's own instruction: never a new source, an approval, or a word of another space.
   * Where the scene lets its conversations settle it (`decides`), what neither says is the conversation's own answer, and kept as that.
   */
  async supply(parent: DispatchConversation, part: DispatchConversation, pendingId: string, facts: readonly string[], guard: () => void) {
    const original = await this.question(parent, part), sender = await this.latest(parent), { boards } = await boardsOf(this.scene), handout = handoutOf(boards, parent, part);
    if (!original || original.pending.pending_id !== pendingId || !handout || sender?.phase !== "running") throw questionGone();
    const { run, pending } = original, { basis, answer } = verifiedAnswer(pending, facts, await this.scene.words(parent, handout), this.scene.decides ? unfitAnswer : unsupportedFact, this.scene.decides);
    const assertCurrent = () => {
      guard();
      if (this.scene.latestRun(parent) !== sender.ref.run_id || this.scene.latestRun(part) !== run.ref.run_id) throw questionGone();
    };
    assertCurrent();
    await this.scene.answer(part, run.ref, answer, assertCurrent, { run: sender.ref, basis: [...new Set(basis)].join(",") });
    return { basis };
  }

  /**
   * What ended with nobody to tell the board: a round of a part that was over as its own app or project closed, or that was cut off with its plugin's
   * grant, says nothing itself. Told now, under the same checks as any other end.
   */
  private async catchUp(parents: readonly DispatchConversation[], signal?: AbortSignal): Promise<void> {
    const { scene } = this, { boards } = await boardsOf(scene);
    // One the person stopped is over all the same. One they only paused is not.
    const held = (part: DispatchConversation | undefined) => part?.held !== undefined && part.held !== "stopped";
    await boards.reconcileDelegations?.(async (_board, owner, step, run) => {
      const parent = parents.find(one => one.session_id === owner);
      if (!parent || parent.archived || parent.handed_on) return;
      const found = this.parts(boards, parent).find(({ part, handout }) => part.session_id === run.session_id && partSteps([step], handout.node_id).length);
      if (!found || held(found.part) || found.part.taken_back || found.part.archived) return;
      const { part } = found, caller = await scene.authority?.(part);
      return this.starts.guard(parent, part, () => {
        signal?.throwIfAborted();
        requireSynchronous(caller?.assertBeforeDispatch?.(), "Final authority check must be synchronous");
        // What the person has going on there themselves since is not the part's.
        if (scene.latestRun(part) !== run.run_id && !theirOwn(boards, run.session_id) || held(scene.conversation(part.id))) throw handoutChanged("Original attempt changed");
      });
    });
  }

  /** The Host started: what came back while it was away goes on now (the runtime kept the continuations), and what waits for its turn is queued again. */
  async attach(parents: readonly DispatchConversation[], signal?: AbortSignal): Promise<void> {
    const { scene } = this, { boards } = await boardsOf(scene), over = () => signal?.aborted || this.over;
    if (over()) return;
    for (const { session_id, board } of parents) if (session_id) {
      await boards.handouts.load(session_id);
      const alone = board ? boards.handouts.of(session_id).filter(({ alone_in, outside }) => alone_in !== undefined && !outside) : [], nodes = alone.length ? await boards.read(board!) : [];
      for (const handout of alone) if (openSteps(partSteps(nodes, handout.node_id)).some(step => !personsOwn(step))) this.starts.keepAlone(boards, board!, handout, !handout.pending);
    }
    await this.catchUp(parents, signal);
    if (over()) return;
    const mine = new Set(parents.map(parent => parent.session_id));
    const pending = boards.handouts.pending().filter(one => mine.has(one.session_id) && !one.handout.outside).map(({ session_id, handout }) => ({ accepted: Date.parse(handout.pending.accepted_at),
      recover: () => this.starts.recover(session_id, handout.part_id, handout.pending) }));
    for (const session_id of mine) if (session_id) await scene.outside?.takeUp(session_id).catch(error => { scene.failures.failed("recovery", error); });
    const helpers = await scene.helpers?.queued().catch(error => { scene.failures.failed("recovery", error); return []; }) ?? [];
    for (const item of [...pending, ...helpers].sort((a, b) => a.accepted - b.accepted)) {
      if (over()) return;
      await item.recover();
    }
    for (const parent of parents) for (const { part, handout } of this.parts(boards, parent)) {
      if (over()) return;
      if (!part.taken_back && !part.archived) await this.starts.neverBegan(parent, part, handout).catch(error => { if (!(error instanceof ActionError && NO_LONGER_HANDED.includes(error.code))) scene.failures.failed(part.id, error); });
    }
    for (const parent of parents) void this.roundEnded(parent).then(() => scene.failures.worked(parent.id), error => { if (!this.over) scene.failures.failed(parent.id, error); });
  }
}
