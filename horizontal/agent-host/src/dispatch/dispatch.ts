import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { type AgentBoardCell, type AgentHandout, WORK_STEP } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, type AgentActionReviewControl, type AgentDelegatedWork, type AgentChosenTaker, type AgentDelegation, type AgentHandoutInput, type AgentHandoutOriginal, type AgentHandoutPermit, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { boardsOf, calledBack, checked, endedAs, followUps, handoutChanged, handoutOf, handoutRequest, inHandoutEffect, lastEnded, newPartStep, openSteps, partSteps, permissionOf, personsOwn, personStep, standsAs, theirOwn, unstartedOf } from "./parts.js";
import type { DispatchConversation, DispatchScene } from "./port.js";
import { assertChosen, assertLooks, holdPermit, openThere, permitAgain, permitAhead, permitChosen, permitFor, placeOf, refusal as notHere, roleNamed } from "./hand-over.js";
import { isOutside } from "./outside.js";
import { toolOfRole } from "./roles.js";
import { DispatchReturns, partReply } from "./returns.js";
import { writesOf } from "./part-writes.js";
import { DispatchStarts } from "./starts.js";

/** `check-delegated-work` waits at most this long: waiting for a result must never hold the very caller that can unblock the part. */
const MAX_STATUS_WAIT_MS = 50_000;

const refusal = {
  missing: () => agentErrors.handout_unknown("Delegated work not found", { key: "workbench.agent-host.error.handout-missing" }, { reason: "delegateScope" }),
  scope: () => agentErrors.handout_scope("Subtask belongs to another work", { key: "workbench.agent-host.error.handout-scope" }, { reason: "delegateScope" }),
  takenBack: () => agentErrors.handout_invalid("Subtask already taken back", { key: "workbench.agent-host.error.handout-taken-back" }, { reason: "delegateTakenBack" }),
  archived: () => agentErrors.handout_invalid("Subtask archived", { key: "workbench.agent-host.error.handout-archived" }, { reason: "delegateArchived" }),
  elsewhere: () => agentErrors.handout_invalid("Subtask was given to someone else", { key: "workbench.agent-host.error.handout-elsewhere" }, { reason: "delegateElsewhere" }),
  stopped: () => agentErrors.handout_invalid("The person stopped the subtask", { key: "workbench.agent-host.error.handout-stopped" }, { reason: "delegateStopped" }),
  withdrawn: () => agentErrors.handout_invalid("The subtask was withdrawn before it started", { key: "workbench.agent-host.error.handout-withdrawn" }, { reason: "delegateWithdrawn" }),
  "not-started": () => agentErrors.handout_invalid("The subtask could not be started", { key: "workbench.agent-host.error.handout-not-started" }, { reason: "delegateNotStarted" }),
  running: notHere.running,
  /** The same, while there are words of the person's it was not given. */
  runningSaid: () => agentErrors.handout_state("Subtask still running", { key: "workbench.agent-host.error.handout-running" }, { reason: "delegateRunningSaid" }),
  nothingSaid: () => agentErrors.handout_state("The person said nothing it was not given", { key: "workbench.agent-host.error.handout-nothing-said" }, { reason: "delegateNothingSaid" }),
  noRound: () => agentErrors.handout_state("No round of the subtask is under way", { key: "workbench.agent-host.error.handout-no-round" }, { reason: "delegateNoRound" }),
  ended: () => agentErrors.handout_state("Subtask has ended", { key: "workbench.prologue.error.subtask-changed" }, { reason: "delegateOver" }),
  followUps: notHere.followUps,
  gone: () => agentErrors.handout_changed("Helper can no longer be sent on", { key: "workbench.prologue.error.subtask-changed" }, { reason: "delegateGone" }),
  leave: () => agentErrors.handout_scope("Nobody let this work go to another plugin", { key: "workbench.agent-host.error.handout-declined" }, { reason: "delegateDeclined" }),
  step: () => agentErrors.handout_state("No step to hand out from", { key: "workbench.agent-host.error.handout-no-step" }, { reason: "delegateStep" }),
  helperStep: () => agentErrors.handout_state("The round does not hold the step this helper was sent off from", { key: "workbench.agent-host.error.handout-no-step" }, { reason: "delegateHelperStep" }),
  materials: (limit: number) => agentErrors.handout_limit("Too many delegated materials", { key: "workbench.agent-host.error.handout-materials", args: { limit } }, { reason: "delegateMaterials", limit }),
};

/**
 * What one scene's conversations hand to others of it, and what comes back (dispatch/port.ts). Each part is a step on the board of the
 * conversation that handed it out, held by the part's own session; each follow-up is a step beside it named after the part (an ended step
 * takes nothing under it). A step ends with the round that stands on it. Whether a part still has something to do, how often it was followed
 * up and which conversation asked are read from the board and the record beside it.
 */
export class Dispatches {
  readonly starts: DispatchStarts;
  readonly returns: DispatchReturns;
  readonly #leaves: (() => void) | undefined;
  constructor(readonly scene: DispatchScene) {
    this.starts = new DispatchStarts(scene);
    this.returns = new DispatchReturns(scene, this.starts);
    this.#leaves = scene.outside?.joins(scene);
  }

  close(): void {
    this.#leaves?.();
    this.returns.close();
    this.scene.slots.detach(this.starts);
  }

  /**
   * Start a round of a part where it stands: on a step the part holds, or on one added for it. A step added for this round is ended again when
   * the round does not start (a later send replaced it, its Character or model was refused): left open, the part would stay "still working"
   * for what handed it out. Another round of the same session may have found the step open meanwhile and gone on with it; a step a round has
   * started on is that round's, so only one still ready is ended (`if_ready`: the board checks and ends it in one step).
   * `theirs`: it opens in the person's own words, which do not take the place in line of a part that works in another plugin (`roundOfPart`).
   */
  async placeRound<T>(part: DispatchConversation, control: AgentActionReviewControl, start: () => Promise<T>, theirs = false): Promise<T> {
    const parent = this.scene.parentOf(part);
    if (!parent?.board || !parent.session_id || !part.session_id) return start();
    const { adapter, boards } = await boardsOf(this.scene), { board } = parent;
    await boards.handouts.load(parent.session_id);
    const handout = handoutOf(boards, parent, part);
    const added = handout && await inHandoutEffect(adapter, control, async () => {
      const nodes = await boards.read(board), steps = partSteps(nodes, handout.node_id);
      if (openSteps(steps).some(step => step.session_id === part.session_id && (!theirs || !part.taken || step.attempted || personsOwn(step)))) return;
      // The person goes on with a part that ended: beside it, named after it. Its result reaches the conversation that handed it out as
      // material of its next round, which does not wait for it.
      const at = { taskboard_id: board, node_id: personStep(handout.node_id, steps) }, above = nodes.find(step => step.node_id === steps[0]?.parent);
      await boards.add({ ...at, under: above && openSteps([above]).length ? above.node_id : null, session_id: part.session_id!, title: tryUiText("workbench.agent-host.work.person-goes-on") ?? "Continued by you" });
      return at;
    });
    try { return await start(); } catch (error) {
      if (added) await inHandoutEffect(adapter, control, () => boards.end({ ...added, note: "Round did not start", if_ready: true })).catch(() => undefined);
      throw error;
    }
  }

  /** What of a part is not done ends: its round can no longer report on it (the generation moved on). `actor_id`: the person's doing; without one, that of the conversation that handed it out. */
  async endOpen(part: DispatchConversation, note: string, actor_id: string | undefined, control?: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">): Promise<void> {
    const parent = this.scene.parentOf(part);
    if (!parent?.board || !parent.session_id) return;
    const { adapter, boards } = await boardsOf(this.scene), { board } = parent;
    await boards.handouts.load(parent.session_id);
    const handout = handoutOf(boards, parent, part);
    if (!handout) return;
    const steps = openSteps(partSteps(await boards.read(board), handout.node_id));
    if (steps.some(step => step.session_id !== part.session_id)) throw handoutChanged("The original step has been reassigned");
    for (const step of steps) {
      const end = () => boards.end({ taskboard_id: board, node_id: step.node_id, note, ...(actor_id ? { actor_id } : {}) });
      if (control) await inHandoutEffect(adapter, control, end); else await end();
    }
  }

  /** The place in line of a sub-task the runtime runs under a round of `of`: its reservation names the permission it was let out under, so another one never takes it up. */
  async helperSlot(of: DispatchConversation, session: string, assertCurrent: () => void) {
    const grant = await this.scene.permission(of), reservation = sha256Json([of.id, of.session_id, session, grant.version]);
    return this.scene.slots.slot(session, reservation, () => {
      assertCurrent(); grant.assertCurrent();
      const now = this.scene.conversation(of.id);
      if (!now || now.archived || now.taken_back || now.held === "stopped" || now.session_id !== of.session_id) throw handoutChanged("Child assignment withdrawn");
    }, of.id);
  }

  /** How a part in another plugin stands while the last there is the person's own business: as it ended itself. None where it is still at something, or the last there is its own. */
  async aside(part: DispatchConversation): Promise<ReturnType<typeof endedAs>> {
    const parent = this.scene.parentOf(part), handout = part.taken && part.session_id ? await this.handout(part) : undefined;
    if (!parent?.board || !handout) return undefined;
    const { boards } = await boardsOf(this.scene);
    await boards.handouts.load(part.session_id!);
    return theirOwn(boards, part.session_id!) ? endedAs(partSteps(await boards.read(parent.board), handout.node_id)) : undefined;
  }

  /** What a part was handed out as, if it was: its input still waiting for its turn, its acceptance, its step. Loaded with its parent's record. */
  async handout(part: DispatchConversation) {
    const parent = this.scene.parentOf(part);
    if (!parent?.session_id) return undefined;
    const { boards } = await boardsOf(this.scene);
    await boards.handouts.load(parent.session_id);
    return handoutOf(boards, parent, part);
  }

  /** The person took the part back, or it goes: nothing of it waits for its turn any more. */
  async forget(part: DispatchConversation): Promise<void> {
    const parent = this.scene.parentOf(part);
    this.scene.slots.forget(part.id);
    if (!parent?.session_id || !(await this.handout(part))?.pending) return;
    await (await boardsOf(this.scene)).boards.handouts.write(parent.session_id, part.id, now => { if (!now) return now; const { pending: _dropped, ...rest } = now; return rest; });
  }

  /** The person stopped `of`: what was not started of it is withdrawn, and what its parts hand back waits for the person's next round. */
  async hold(of: DispatchConversation, control: AgentActionReviewControl, person: string): Promise<void> {
    control.assertCurrent();
    if (of.handed_on) return this.starts.withdraw(of, control, person);
    if (!of.board) return;
    const { adapter, boards } = await boardsOf(this.scene), { board } = of;
    await inHandoutEffect(adapter, control, () => boards.hold({ taskboard_id: board, note: "The user stopped this work; delegated subtask results await the user's next round" }));
    if (of.session_id) await (await this.scene.outside?.stopAll(of.session_id, control, person))?.();
  }

  /** The parts `parent` handed out, as its board shows them. */
  async parts(parent: DispatchConversation) {
    if (!parent.board || !parent.session_id) return [];
    const { boards } = await boardsOf(this.scene);
    await boards.handouts.load(parent.session_id);
    const parts = this.returns.parts(boards, parent), nodes = parts.length ? await boards.read(parent.board) : [];
    return Promise.all(parts.map(async ({ part, handout }) => {
      const steps = partSteps(nodes, handout.node_id);
      return { part, handout, steps: steps.filter(step => step.session_id && step.session_id === part.session_id), follow_ups: followUps(steps), state: standsAs(await this.scene.state(part), handout, steps) };
    }));
  }

  async #helperOf(from: DispatchConversation, id: string) {
    if (!from.session_id) return undefined;
    const { adapter } = await boardsOf(this.scene), port = adapter.subagents;
    const { runs } = await adapter.readSession({ runtime_id: "prologue", session_id: from.session_id });
    // Newest first: it is mostly the latest round's.
    for (const run of [...runs].reverse()) {
      const child = (await port?.list(run))?.find(one => one.subagent_id === id);
      if (child) return { run, child };
    }
    return undefined;
  }

  /**
   * A helper that ended is sent on once more: the same one, in its own conversation, where it worked and with what it might use, told what it
   * was handed and what falls short. The runtime counts how often it was, and checks that it is still that round's.
   */
  async #callBack(from: DispatchConversation, id: string, text: string, assertCurrent: () => void): Promise<AgentDelegatedWork> {
    const found = await this.#helperOf(from, id);
    if (!found) throw refusal.missing();
    const { run, child } = found, { child_run, budget } = child, title = cutHead(child.task.split("\n")[0] ?? "", 60);
    if (!child_run || child.state === "running") throw refusal.running();
    if (budget && budget.attempt >= budget.max_attempts) throw refusal.followUps(budget.max_attempts - 1);
    // A work goes on from what its helpers bring only by the step they were sent off from. A round that stands elsewhere, or on none beside an earlier wait, would call one back for nobody.
    if (from.board && from.session_id) {
      const { boards } = await boardsOf(this.scene), works = (await boards.read(from.board)).some(node => node.node_id === WORK_STEP && node.session_id === from.session_id);
      if (works && boards.sentFrom(from.board, child_run.run_id) !== boards.standing(from.board, from.session_id)) throw refusal.helperStep();
    }
    const result = await this.scene.callBack(from, run, id, { kind: "retry", child_run, request_id: `called-back-${child_run.run_id}`, source: "check-failed", reason: text }, assertCurrent);
    if (result.state !== "applied") throw refusal.gone();
    return { work_id: id, title, state: "running", follow_ups: budget?.attempt ?? 1 };
  }

  /** The person's yes for what a later round of this conversation is to hand to other plugins (`permitAhead`). */
  ahead(from: DispatchConversation, asked: { readonly title: string; readonly brief: string; readonly folder?: string }, wanted: readonly string[], signal?: AbortSignal, sending?: Parameters<typeof permitAhead>[5]): Promise<() => Promise<string[]>> {
    return permitAhead(this.scene, from, asked, wanted, signal, sending);
  }

  /** The tools a round of `parent` hands work out with. One that was handed out itself hands nothing on. `looks`: the round may change nothing (`AgentDelegation.looking`). `chosen`: nobody is there, and the person chose whom it goes to (`AgentDelegation.chosen`). */
  tools(parent: DispatchConversation, { looks, chosen }: { readonly looks?: true; readonly chosen?: AgentChosenTaker } = {}): AgentDelegation | undefined {
    if (parent.handed_on) return undefined;
    const { scene, starts, returns } = this, { outside } = scene;
    // Its board is opened just before its first round, after these tools were given to it.
    const now = () => scene.conversation(parent.id) ?? parent;
    // As many texts as one send carries: more is said, never dropped.
    const fits = ({ materials = [] }: Partial<Pick<AgentHandoutInput, "materials">>) => { const { materials: most } = scene.limits(); if (materials.length > most) throw refusal.materials(most); };
    const open = async () => {
      const at = await boardsOf(scene), { board, session_id } = now();
      if (!board || !session_id) throw agentErrors.capability_unavailable("No task graph for delegation", { key: "common.error.invalid" }, { reason: "delegateBoard" });
      await at.boards.handouts.load(session_id);
      return { ...at, board, session_id };
    };
    const own = async (id: string) => {
      const at = await open(), part = scene.conversation(id), handout = at.boards.handouts.of(at.session_id).find(one => one.part_id === id);
      if (!part) throw refusal.missing();
      if (!handout || part.handed_on !== at.board) throw refusal.scope();
      return { ...at, part, handout };
    };
    /** One that another tool on this computer does, which is no conversation here. */
    const inTool = async (id: string) => {
      const { session_id } = now();
      if (!outside || !session_id) return undefined;
      const { boards } = await boardsOf(scene);
      await boards.handouts.load(session_id);
      const handout = boards.handouts.of(session_id).find(one => one.part_id === id);
      return isOutside(handout) ? handout : undefined;
    };
    const saidSince = (handout: AgentHandout, begins?: "begins") => untold(scene, now(), handout, { id: handout.part_id, session_id: null, to: handout.role ?? undefined }, begins);
    const viewOutside = (at: { readonly board: string; readonly session_id: string }, id: string, nodes?: readonly AgentBoardCell[]) => outside!.view({ ...at, project_id: now().space }, id, nodes);
    /** A part that may be told more now, and all that has to hold as it is. */
    const goingOn = async (id: string, signal?: AbortSignal, permit?: AgentHandoutPermit) => {
      const at = await own(id), { boards, board, part, handout } = at, from = now(), holdParent = await scene.holdParent(from, signal);
      if (part.taken_back) throw refusal.takenBack();
      if (part.archived) throw refusal.archived();
      const steps = partSteps(await boards.read(board), handout.node_id), unstarted = unstartedOf(handout, steps);
      if (unstarted && !unstarted.before) throw refusal[unstarted.state]();
      if (stopped(part, steps)) throw refusal.stopped();
      // What the person let go there this once they let for as long as it takes; what they let for good, only while they do.
      const leave = part.taken && (permit ?? { plugin_id: part.taken.plugin_id, once: handout.let_once === true }), holds = leave && await holdPermit(scene, from, leave);
      const assertParent = () => { holdParent(); holds?.(); }, permission = await permissionOf(scene, part, assertParent);
      const assertCurrent = () => { assertParent(); permission.assertCurrent(); permission.assertSettled?.(); if (scene.conversation(id)?.taken_back) throw refusal.takenBack(); };
      if (openSteps(steps).some(step => step.session_id !== part.session_id)) throw refusal.elsewhere();
      return { ...at, from, steps, leave, assertCurrent };
    };
    /** The round the part itself is at work in, if one is under way, and the step of it that is open. `theirs`: the round there is the person's own business. */
    const atWork = async (part: DispatchConversation, steps: readonly AgentBoardCell[]): Promise<{ run?: AgentRunRef; node_id?: string; theirs?: true }> => {
      const { adapter, boards } = await boardsOf(scene), step = openSteps(steps).find(one => !personsOwn(one) && one.session_id === part.session_id), at = step ? { node_id: step.node_id } : {};
      const latest = part.session_id ? (await adapter.readSession({ runtime_id: "prologue", session_id: part.session_id })).latest_run : undefined;
      if (!latest || agentRoundOver(latest)) return at;
      await boards.handouts.load(part.session_id!);
      // While the part waits for something of its own, theirs can stand on its very step (`theirOwn`).
      if (theirOwn(boards, part.session_id!, latest.ref.run_id) || !step && openSteps(steps).some(personsOwn)) return { ...at, theirs: true };
      return step ? { ...at, run: latest.ref } : at;
    };
    const view = async (part: DispatchConversation, handout: Pick<AgentHandout, "node_id" | "unstarted">, nodes: readonly AgentBoardCell[]): Promise<AgentDelegatedWork> => {
      const state = await scene.state(part), question = state === "waiting-input" || state === "needs-check" ? await returns.question(now(), part) : undefined;
      const steps = partSteps(nodes, handout.node_id), [active] = openSteps(steps), unstarted = unstartedOf(handout, steps), step = active ?? unstarted?.before ?? lastEnded(steps);
      // The run may settle during this read. The text and receipt must describe the same attempt.
      const reply = await partReply(scene, part, step?.attempt_run), facts = await scene.facts?.(part), writes = reply?.over ? await writesOf(scene, part) : [];
      return { work_id: part.id, title: part.title, state: (unstarted?.before ? undefined : unstarted?.state) ?? (!active && step?.attempt_run && !reply ? "needs-check" : standsAs(state, handout, steps)),
        ...(reply?.over ? { result_run_id: reply.run_id } : {}),
        ...(question ? { information: question.information } : {}), ...(reply?.text ? { reply: reply.text } : {}), ...(writes.length ? { writes } : {}),
        follow_ups: followUps(steps), ...facts?.shown, ...(reply?.over && facts?.review ? { review: facts.review } : {}), ...(part.taken_back ? { taken_back: true } : {}) };
    };
    const tools: AgentDelegation = {
      ...(scene.facts ? { itemized: true as const } : {}),
      ...(scene.takers || outside ? { permit: async (input, signal) => {
        if ("work_id" in input) {
          const held = await inTool(input.work_id);
          if (held) {
            const { boards, board } = await open(), steps = partSteps(await boards.read(board), held.node_id);
            // One that will not be sent on anyway is refused without asking them.
            return openSteps(steps).length || lastEnded(steps)?.ended_by_person !== undefined ? undefined : outside!.permitAgain(scene, now(), held, input.text, await saidSince(held, "begins"), signal);
          }
          if (!scene.conversation(input.work_id)) return undefined;
          const { boards, board, part, handout } = await own(input.work_id);
          // One that will not be sent on anyway is refused without asking them.
          return part.taken && !part.archived && !part.taken_back && !stopped(part, partSteps(await boards.read(board), handout.node_id)) ? permitAgain(scene, now(), { ...part, taken: part.taken }, handout, input.text, await untold(scene, now(), handout, part, "begins"), signal, chosen !== undefined) : undefined;
        }
        fits(input);
        const from = now(), tool = await outside?.named(from.space, input.role), role = tool ? undefined : await roleNamed(scene, from, input.role);
        // Without a step to wait on, nothing would be handed out: the person is not asked first.
        const { boards, board, session_id } = await open();
        if (!boards.standing(board, session_id)) throw refusal.step();
        if (tool) { const { role: named, ...given } = input; return outside!.permit(scene, from, tool, given, await scene.original?.(from, named, "begins"), signal); }
        const { ref, title, works } = role!;
        if (!works || ref.kind !== "plugin") return undefined;
        const { role: _role, ...given } = input, original = await scene.original?.(from, works.plugin_id, "begins");
        if (chosen) return permitChosen(scene, from, works, chosen, ref.role_id, original);
        return permitFor(scene, from, works, { ...given, ...(original ? { original } : {}) }, { id: ref.role_id, title }, signal);
      } } : {}),
      start: async (input, signal) => {
        fits(input);
        const { adapter, boards, board, session_id } = await open(), from = now(), holdParent = await scene.holdParent(from, signal), tool = await outside?.named(from.space, input.role);
        if (tool) {
          // Nothing is started without the person's yes, and it is looked at once more right before (C-09).
          if (input.permit?.tool === undefined) throw refusal.leave();
          const under = boards.standing(board, session_id);
          if (!under) throw refusal.step();
          return outside!.start(scene, from, under, tool, input, input.permit, holdParent, input.call_id);
        }
        // A professional role, when asked for or where every part goes to one: exactly one that can be chosen here now, never a stand-in.
        const role = input.role || scene.members ? await roleNamed(scene, from, input.role ?? "") : undefined;
        // One that works in another plugin goes there with the person's yes and nowhere without it, checked once more right before anything is opened there (C-09).
        const permit = input.permit?.tool === undefined ? input.permit : undefined, there = role?.works && role.ref.kind === "plugin" ? permit && placeOf(role.works, role.ref.role_id, permit) : undefined;
        if (role?.works && !there) throw refusal.leave();
        // Two parts do not change the same folder at once, wherever they are done: the later one waits for its turn. What a time of a line hands out waits for what the one before it did as well.
        const place = there?.workspace_id ?? undefined;
        const alone_in = there && chosen ? place ?? `line/${chosen.line}` : there && role!.works!.roles.some(({ role_id, changes_files }) => role_id === there.role_id && changes_files) ? place : undefined;
        const holds = there && permit ? await holdPermit(scene, from, permit) : undefined, assertCurrent = () => { holdParent(); holds?.(); };
        // A board nobody can read, or no step of the round to wait for it on, takes no part: nothing is opened for one.
        await boards.read(board);
        assertCurrent();
        const under = boards.standing(board, session_id);
        if (!under) throw refusal.step();
        // What the person was shown is what goes; a part that stays here needs nobody's yes, so theirs is read now.
        const original = permit ? permit.original : await scene.original?.(from, there?.plugin_id, "begins");
        const node_id = newPartStep(), { part, instruction_run, scene: kept } = await scene.open(from, { ...input, node_id, as: role, ...(there ? { there } : {}) }, assertCurrent, signal);
        try {
          assertCurrent();
          await starts.assign(from, part, { node_id, part_id: part.id, title: input.title, acceptance: input.acceptance, role: part.role?.id ?? null, ...(original ? { told_inputs: original.said.map(({ input_id }) => input_id) } : {}), ...(instruction_run ? { instruction_run, instruction_session: session_id } : {}), ...(there && permit?.once ? { let_once: true as const } : {}), ...(alone_in ? { alone_in } : {}), ...(input.call_id ? { calls: [{ ...(instruction_run ? { run_id: instruction_run } : {}), call_id: input.call_id, node_id }] } : {}) },
            { node_id, title: part.title, under }, { ...(original ? { original } : {}), brief: input.brief, acceptance: input.acceptance, materials: input.materials ?? [], ...(kept ? { scene: kept } : {}), ...(looks ? { looks } : {}) }, assertCurrent);
        } catch (error) {
          // A part that never started leaves nothing behind, also where the round was stopped meanwhile: that takes back what nobody began, and lets nothing out (C-09).
          if (scene.startOf(part, handoutRequest(node_id)) !== "none") throw error;
          const step = (await boards.read(board)).find(node => node.node_id === node_id);
          if (step?.attempted) throw error;
          if (step?.state === "ready") await inHandoutEffect(adapter, NO_CHECK, () => boards.end({ taskboard_id: board, node_id, note: "Subtask failed to start", if_ready: true }));
          await inHandoutEffect(adapter, NO_CHECK, () => boards.handouts.write(session_id, part.id, () => undefined));
          await scene.discard(part);
          throw error;
        }
        return { ...await view(scene.conversation(part.id) ?? part, { node_id }, await boards.read(board)), ...leftOut(original) };
      },
      ...(scene.readReport ? { readReport: (range, signal) => scene.readReport!(now(), range, signal) } : {}),
      status: async (input, signal) => {
        const { boards, board, session_id } = await open();
        const wanted = (id: string) => !input.work_ids || input.work_ids.includes(id), chosen = () => returns.parts(boards, now()).filter(({ part }) => !part.archived && wanted(part.id));
        const inTools = () => outside ? boards.handouts.of(session_id).filter(isOutside).filter(({ part_id }) => wanted(part_id)) : [];
        const wait = Math.min(MAX_STATUS_WAIT_MS, input.wait_ms ?? 0);
        if (wait > 0 && !signal?.aborted) await new Promise<void>(resolve => {
          const selected = chosen(), tools = inTools();
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer); offBoard(); offPart(); signal?.removeEventListener("abort", finish); resolve();
          };
          const inspect = async (id: string) => {
            const part = scene.conversation(id);
            // A person's in-flight supplement holds auto-continuation, not the active part.
            if (!part || !WAITS_ALONE.includes(await scene.state(part, true))) finish();
          };
          const look = async (snapshot?: readonly AgentBoardCell[]) => {
            const nodes = snapshot ?? await boards.read(board);
            // Yield to the same hand-back as an idle parent, even if another selected part is still working.
            if (!selected.length && !tools.length || tools.some(handout => outside!.state(handout, partSteps(nodes, handout.node_id)) !== "running") || nodes.some(node => node.session_id === session_id && node.continuation?.state === "eligible")
              || selected.some(({ handout }) => !openSteps(partSteps(nodes, handout.node_id)).length)) finish();
          };
          const offBoard = boards.watch(board, nodes => { void look(nodes).catch(finish); });
          const offPart = scene.watch(selected.map(({ part }) => part.id), id => { void inspect(id).catch(finish); });
          const timer = setTimeout(finish, wait);
          signal?.addEventListener("abort", finish, { once: true });
          void look().catch(finish);
          for (const { part } of selected) void inspect(part.id).catch(finish);
        });
        const nodes = await boards.read(board);
        return Promise.all([...chosen().map(({ part, handout }) => view(part, handout, nodes)), ...inTools().map(({ part_id }) => viewOutside({ board, session_id }, part_id, nodes))]);
      },
      ...(scene.decides ? { decides: true } : {}),
      ...(scene.members ? { members: true } : {}),
      inform: async (id, pending, facts, signal) => {
        const from = now(), assertParent = await scene.holdParent(from, signal);
        if (scene.helpers && !scene.conversation(id)) return scene.helpers.inform(from, id, pending, facts, assertParent);
        const { part } = await own(id);
        return returns.supply(from, part, pending, facts, await starts.guard(from, part, assertParent));
      },
      follow_up: async (id, text, signal, given, call_id) => {
        const held = await inTool(id), permit = given?.tool === undefined ? given : undefined;
        if (held) {
          const { boards, board, session_id } = await open(), steps = partSteps(await boards.read(board), held.node_id), under = boards.standing(board, session_id);
          if (openSteps(steps).length) throw await saidSince(held) ? refusal.runningSaid() : refusal.running();
          if (lastEnded(steps)?.ended_by_person) throw refusal.stopped();
          if (!under) throw refusal.step();
          return outside!.follow(scene, now(), under, held, text, given?.tool === undefined ? undefined : given, scene.limits().followUps, await scene.holdParent(now(), signal), call_id);
        }
        if (!scene.conversation(id)) return this.#callBack(now(), id, text, await scene.holdParent(now(), signal));
        const { adapter, boards, board, session_id, part, handout, from, steps, leave, assertCurrent } = await goingOn(id, signal, permit);
        const under = boards.standing(board, session_id), original = permit ? permit.original : await untold(scene, from, handout, part, "begins");
        // One another plugin took may be at something of the person's own there: that is not steered, and nothing begins beside it.
        if (openSteps(steps).length || !part.session_id || part.taken && await openThere(adapter, part.space, part.session_id)) throw scene.tell && await untold(scene, from, handout, part) ? refusal.runningSaid() : refusal.running();
        // What the person asks for, they may ask for as often as they like.
        const { followUps: most } = scene.limits(), used = followUps(steps);
        if (!original && calledBack(steps, handout) >= most) throw refusal.followUps(most);
        if (!under) throw refusal.step();
        // A follow-up is a step of its own beside the part, named after it: an ended step is never reopened. It is waited for too.
        const node_id = steps.length ? `${handout.node_id}.f${used + 1}` : handout.node_id;
        try {
          const called = scene.latestRun(from), run_id = called ? { run_id: called } : {};
          const { unheard: _before, ...kept } = handout;
          await starts.assign(from, part, { ...kept, ...(original ? { ...withSaid(kept, original), unheard: [{ node_id, original }] } : {}), ...(call_id ? { calls: [...handout.calls ?? [], { ...run_id, call_id, node_id }] } : {}), ...(original ? { asked_for: [...handout.asked_for ?? [], node_id] } : {}), ...(leave?.once ? { let_once: true as const } : {}), ...(called ? { called_by: { session_id, run_id: called } } : {}) }, { node_id, under, title: part.title }, { ...(original ? { original } : {}), brief: text, materials: [], ...(looks ? { looks } : {}) }, assertCurrent);
        } catch (error) {
          if (scene.startOf(part, handoutRequest(node_id)) === "none") await inHandoutEffect(adapter, NO_CHECK, () => boards.end({ taskboard_id: board, node_id, note: "Follow-up failed to start", if_ready: true }));
          throw error;
        }
        return { ...await view(scene.conversation(id) ?? part, handout, await boards.read(board)), ...leftOut(original) };
      },
      ...(scene.tell ? { pass_on: async (id, signal, call_id) => {
        const held = await inTool(id);
        if (held) {
          const { boards, board, session_id } = await open(), fresh = await saidSince(held), at = openSteps(partSteps(await boards.read(board), held.node_id));
          if (!fresh) throw refusal.nothingSaid();
          if (!at.length) throw refusal.ended();
          if (!await outside!.add(now(), held, fresh, together, await scene.holdParent(now(), signal))) throw refusal.noRound();
          return { ...await viewOutside({ board, session_id }, id), ...leftOut(fresh) };
        }
        const { adapter, boards, board, session_id, part, handout, from, steps, assertCurrent } = await goingOn(id, signal), fresh = await untold(scene, from, handout, part), by = scene.latestRun(from);
        const keep = (check: () => void, change: (now: AgentHandout) => AgentHandout) => inHandoutEffect(adapter, checked(check), () => boards.handouts.write(session_id, id, now => now && change(now), check));
        const passed = (now: AgentHandout, node_id: string | undefined): Pick<AgentHandout, "calls"> => call_id && node_id ? { calls: [...now.calls ?? [], { ...(by ? { run_id: by } : {}), call_id, node_id }] } : {};
        // It has not begun: what waits for its turn takes them along. One whose turn comes meanwhile is read once this is written (`DispatchStarts`).
        let waits = false;
        if (fresh) await keep(assertCurrent, now => {
          waits = now.pending !== undefined && scene.slots.waiting(id);
          if (!waits) return now;
          const original = together(now.pending!.original, fresh);
          return { ...now, ...withSaid(now, fresh), ...passed(now, now.pending!.node_id), pending: { ...now.pending!, original },
            unheard: [...(now.unheard ?? []).filter(one => one.node_id !== now.pending!.node_id), { node_id: now.pending!.node_id, original }] };
        });
        let left_out = fresh?.left_out ?? [];
        if (!waits) {
          // What was kept for it before is still owed to it.
          const owed = owedNow(handout), all = [...await Promise.all(owed.map(({ original }) => standing(scene, from, original))), ...(fresh ? [fresh] : [])];
          if (!all.length) throw refusal.nothingSaid();
          const { left_out: missing = [], ...original } = all.reduce((before, one) => together(before, one)), { run, node_id, theirs } = await atWork(part, steps);
          const { skills = [], ...now } = original, there = run !== undefined && await scene.tell!(part, now, run, saidOnce(id, now), assertCurrent)
            .then(() => true, error => { if ((error as { code?: unknown } | undefined)?.code === "agent.message_closed") return false; throw error; });
          // It is there, whatever may be done from here on, and whether that round read it is seen as the part is called back. What found no round is kept for it.
          await keep(there ? () => {} : assertCurrent, before => ({ ...before, ...withSaid(before, now), ...(there ? passed(before, node_id) : {}),
            unheard: [...(before.unheard ?? []).filter(one => !owed.some(taken => sameWords(taken, one))), there ? { run_id: run.run_id, original: now } : { original: { ...original, ...(missing.length ? { left_out: missing } : {}) } }] }));
          if (!there) throw node_id || theirs ? refusal.noRound() : refusal.ended();
          left_out = [...missing, ...skills.map(({ title }) => title)];
        }
        return { ...await view(scene.conversation(id) ?? part, handout, await boards.read(board)), ...(left_out.length ? { left_out } : {}) };
      } } : {}),
      stop: async (id, signal) => {
        if (await inTool(id)) {
          const at = await open();
          await outside!.stop(at, id, checked(await scene.holdParent(now(), signal)));
          return viewOutside(at, id);
        }
        const { adapter, boards, board, session_id, part, handout } = await own(id), assertCurrent = await scene.holdParent(now(), signal);
        if (handout.pending) await starts.withdraw(part, checked(assertCurrent));
        assertCurrent();
        const steps = partSteps(await boards.read(board), handout.node_id), at = openSteps(steps).length ? await atWork(part, steps) : {}, step = at.run && at.node_id;
        const say = (control: ReturnType<typeof checked>, change: (stopped: readonly string[]) => readonly string[]) =>
          inHandoutEffect(adapter, control, () => boards.handouts.write(session_id, id, now => now && { ...now, stopped: change(now.stopped ?? []) }, control.assertCurrent));
        // Said before its round is stopped, as the step may end at once and does not say itself who stopped it. Taken back where that round goes on as
        // before: one that took the stop and is not over yet ends by it all the same.
        if (step) await say(checked(assertCurrent), before => [...before, step]);
        try { await scene.stop(part, assertCurrent); } catch (error) {
          const taken = error instanceof ActionError && error.details?.control_accepted === true, now = !step || taken ? undefined : await atWork(part, steps).catch(() => undefined);
          if (now?.run?.run_id === at.run?.run_id && now?.run) await say(NO_CHECK, before => before.filter(one => one !== step));
          throw error;
        }
        return view(scene.conversation(id) ?? part, boards.handouts.of(session_id).find(one => one.part_id === id) ?? handout, await boards.read(board));
      },
    };
    if (!looks && !chosen) return scene.takers || outside ? { ...tools, looking: () => this.tools(parent, { looks: true })!, chosen: to => this.tools(parent, { chosen: to })! } : tools;
    const may = async (to: { readonly role: string | undefined } | { readonly work_id: string }) => {
      const from = now();
      // Another tool is started only for somebody who is there, by a round that may change something: nothing here keeps it to reading.
      if ("role" in to ? toolOfRole(to.role) !== undefined : await inTool(to.work_id)) throw chosen ? notHere.chosen() : notHere.looks();
      if (chosen) { await assertChosen(scene, from, chosen, "role" in to ? to : { part: scene.conversation(to.work_id) }); return; }
      if ("role" in to) { await assertLooks(scene, from, to); return; }
      const part = scene.conversation(to.work_id);
      if (!part) {
        const helper = await this.#helperOf(from, to.work_id);
        if (helper?.child.execution === "read-only") return;
      }
      await assertLooks(scene, from, { part });
    };
    return { ...tools, ...(looks ? { looks } : { chose: true as const }),
      ...(tools.permit ? { permit: async (input, signal) => { await may(input); return tools.permit!(input, signal); } } : {}),
      start: async (input, signal) => { await may({ role: input.role }); return tools.start(input, signal); },
      follow_up: async (id, ...more) => { await may({ work_id: id }); return tools.follow_up(id, ...more); },
      inform: async (id, ...more) => { await may({ work_id: id }); return tools.inform!(id, ...more); },
      ...(tools.pass_on ? { pass_on: async (id, ...more) => { await may({ work_id: id }); return tools.pass_on!(id, ...more); } } : {}),
      stop: async (id, signal) => { await may({ work_id: id }); return tools.stop(id, signal); } };
  }
}

const leftOut = (original: AgentHandoutOriginal | undefined): Pick<AgentDelegatedWork, "left_out"> => original?.left_out ? { left_out: original.left_out } : {};

/** What the part is owed, with what they have said since; what came with both goes once. */
const together = (before: AgentHandoutOriginal | undefined, since: AgentHandoutOriginal): AgentHandoutOriginal => {
  const materials = [...new Map([...before?.materials ?? [], ...since.materials ?? []].map(one => [one.at, one])).values()], skills = [...before?.skills ?? [], ...since.skills ?? []], left_out = [...before?.left_out ?? [], ...since.left_out ?? []];
  return { said: [...before?.said ?? [], ...since.said], ...(materials.length ? { materials } : {}), ...(skills.length ? { skills } : {}), ...(left_out.length ? { left_out } : {}) };
};

type Unheard = NonNullable<AgentHandout["unheard"]>[number];
const sameWords = (a: Unheard, b: Unheard) => a.run_id === b.run_id && a.node_id === b.node_id && a.original.said.map(one => one.input_id).join() === b.original.said.map(one => one.input_id).join();
/** What is kept for the part, or was carried by a start that never came to be; not what one that is still to come, or is being made, carries. */
const owedNow = ({ unheard = [], pending }: AgentHandout) => unheard.filter(one => one.run_id === undefined && (one.node_id === undefined || one.node_id !== pending?.node_id));
const standing = async (scene: DispatchScene, from: DispatchConversation, original: AgentHandoutOriginal) => await scene.stands?.(from, original) ?? original;

/** The same words of the person's are passed on to one part once. */
const saidOnce = (part: string, { said }: AgentHandoutOriginal) => `said-${sha256Json([part, ...said.map(({ input_id }) => input_id)])}`;

const withSaid = ({ told_inputs = [] }: AgentHandout, { said }: AgentHandoutOriginal): Pick<AgentHandout, "told_inputs"> => ({ told_inputs: [...new Set([...told_inputs, ...said.map(({ input_id }) => input_id)])] });

/** What of the person's the part was given and never read: its round was over before, or none began. A round that cannot be told of any more is taken for one that did not read it. */
async function unread(scene: DispatchScene, from: DispatchConversation, { id, session_id }: Pick<DispatchConversation, "id" | "session_id">, { unheard = [] }: AgentHandout): Promise<AgentHandoutOriginal | undefined> {
  if (!unheard.length || !session_id) return undefined;
  const { adapter } = await boardsOf(scene), left: AgentHandoutOriginal[] = [];
  for (const { run_id, original } of unheard) {
    const turns = run_id === undefined ? [] : (await adapter.read({ session_id, run_id }).catch(() => undefined))?.turns ?? [];
    if (!turns.some(({ steer }) => steer?.key === `send.${saidOnce(id, original)}` && steer.state === "read")) left.push(await standing(scene, from, original));
  }
  return left.length ? left.reduce((before, one) => together(before, one)) : undefined;
}

/**
 * What the person said since the part was last given anything of theirs, if they did, with what came with those words. `begins`: the part is to begin a round,
 * and what it was given before without ever reading it goes along with that one, first.
 */
const untold = async (scene: DispatchScene, from: DispatchConversation, handout: AgentHandout, part: Pick<DispatchConversation, "id" | "session_id" | "taken"> & { /** Whom it is with, where that is no plugin. */ readonly to?: string | undefined }, begins?: "begins"): Promise<AgentHandoutOriginal | undefined> => {
  const { told_inputs = [] } = handout, original = await scene.original?.(from, part.to ?? part.taken?.plugin_id, begins), fresh = <T extends { readonly input_id: string }>(rows: readonly T[] = []) => rows.filter(({ input_id }) => !told_inputs.includes(input_id));
  const said = fresh(original?.said), materials = fresh(original?.materials), skills = fresh(original?.skills), left = begins && await unread(scene, from, part, handout);
  // What an earlier message of theirs still owes the part comes with none of these words, so it also goes with what was kept.
  const since = said.length || left && materials.length ? { said, ...(materials.length ? { materials } : {}), ...(skills.length ? { skills } : {}), ...(original?.left_out ? { left_out: original.left_out } : {}) } : undefined;
  return left && since ? together(left, since) : left ?? since;
};

/** What was never begun is taken back whoever may do what now. */
const NO_CHECK = checked(() => {});

/** The person stopped it, or what it waited for: it stays so until they go on with it themselves. */
const stopped = ({ held }: DispatchConversation, steps: readonly AgentBoardCell[]) => held === "stopped" || lastEnded(steps)?.ended_by_person !== undefined;

/** While a part is in one of these there is nothing to say of it yet, one that goes on by itself once something is there included; in any other it waits for its turn or the person, or its outcome is not known. */
const WAITS_ALONE: readonly string[] = ["idle", "running", "waiting", "completed", "failed", "stopped", "cancelled"];
