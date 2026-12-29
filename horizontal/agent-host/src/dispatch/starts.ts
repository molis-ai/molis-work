import type { AgentBoardCell, AgentConversationBoardPort, AgentHandout, AgentHandoutPending, AgentUnstartedReason } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentActionReviewControl, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { savedRefusal } from "../adapters/prologue-refusals.js";
import { agentErrors } from "../errors.js";
import { assertLooks, holdPermit } from "./hand-over.js";
import { assertAssignedRole, dispatchRole } from "./roles.js";
import { boardsOf, checked, handoutChanged as changed, handoutOf, handoutRequest, inHandoutEffect, openSteps, partSteps, permissionOf, personsOwn, theirOwn, WAITS_FOR_PARTS } from "./parts.js";
import type { DispatchConversation, DispatchInput, DispatchScene } from "./port.js";

/** A guard reads the record in the tick it writes in: the conversation it is kept with is loaded first. */
async function parentBoards(scene: DispatchScene, parent: DispatchConversation) {
  const at = await boardsOf(scene);
  if (parent.session_id) await at.boards.handouts.load(parent.session_id);
  return at;
}

/** Check the assignment again at each asynchronous boundary. Reading the person's own answer only needs the giver's grant. */
export async function handoutPermits(scene: DispatchScene, parent: DispatchConversation, part: DispatchConversation,
  { also, renewed, giverOnly }: { also?: () => void; renewed?: string; giverOnly?: boolean } = {}) {
  const issuer = await scene.permission(parent), recipient = giverOnly ? undefined : await permissionOf(scene, part);
  const { boards } = await parentBoards(scene, parent);
  const check = (purpose?: "stop-record") => {
    // Only the runtime's personal stop receipt may outlive a stopped execution grant.
    // Stopping a whole work also ends the issuer. The original caller still checks separately.
    if (purpose === "stop-record") {
      if (!recipient?.stoppedByPerson()) throw changed();
      if (!issuer.stoppedByPerson()) { issuer.assertCurrent(); issuer.assertSettled?.(); }
    } else { also?.(); for (const one of [issuer, recipient]) { one?.assertCurrent(); one?.assertSettled?.(); } }
    const current = scene.conversation(part.id), origin = scene.conversation(parent.id), handout = handoutOf(boards, origin, part);
    if (scene.slots.closed || !origin || !current || !handout || origin.archived || current.archived || current.taken_back || origin.session_id !== parent.session_id
      || current.handed_on !== origin.board || part.session_id && part.session_id !== current.session_id || origin.space !== current.space
      || handout.parent_version !== issuer.version || recipient && (renewed ?? handout.child_version) !== recipient.version) throw changed();
  };
  check();
  return check;
}

/** A part that waits for its turn is already assigned on the board. Its record holds just the input nobody has taken up yet. */
export class DispatchStarts {
  constructor(private readonly scene: DispatchScene) {}

  private get slots() { return this.scene.slots; }
  private update(boards: AgentConversationBoardPort, parent: DispatchConversation, part: DispatchConversation, change: (now: AgentHandout) => AgentHandout, check?: () => void) {
    return boards.handouts.write(parent.session_id!, part.id, now => now && change(now), check);
  }
  /** Its input is nobody's to send any more. `unstarted`: nothing of it ran, and why. */
  private drop(boards: AgentConversationBoardPort, parent: DispatchConversation, part: DispatchConversation, check?: () => void, unstarted?: AgentHandout["unstarted"]) {
    return this.update(boards, parent, part, ({ pending: _over, ...rest }) => ({ ...rest, ...(unstarted ? { unstarted } : {}) }), check);
  }
  /** A round has what the start on that step carried, and nothing else of what the part is owed (`AgentHandout.unheard`). */
  private async took(boards: AgentConversationBoardPort, parent: DispatchConversation, part: DispatchConversation, node_id: string, check?: () => void) {
    await this.update(boards, parent, part, ({ pending: _taken, unheard = [], ...rest }) => { const left = unheard.filter(one => one.node_id !== node_id); return { ...rest, ...(left.length ? { unheard: left } : {}) }; }, check);
  }

  /** The check a round of a part runs under. Only an explicit new send of the person's may use their fresh permission of the part, never a queued or resumed round. */
  async guardRound(part: DispatchConversation, requested: boolean) {
    const parent = this.scene.parentOf(part);
    if (!parent) throw changed();
    const next = requested ? await permissionOf(this.scene, part) : undefined;
    const check = await this.guard(parent, part, () => next?.assertCurrent(), next?.version);
    return { check, accepted: async () => {
      const { boards } = await parentBoards(this.scene, parent);
      if (next && next.version !== handoutOf(boards, parent, part)?.child_version) await this.update(boards, parent, part, now => ({ ...now, child_version: next.version }), check);
    } };
  }

  /** A part does the work as the role it was handed to, on the two permissions it was handed out under. In another plugin it works as that plugin has it, which its own standing answers for. */
  async guard(parent: DispatchConversation, part: DispatchConversation, also?: () => void, renewed?: string) {
    const check = await handoutPermits(this.scene, parent, part, { also, renewed });
    if (part.role && !part.taken) assertAssignedRole(await this.scene.roles?.(parent) ?? null, part.role);
    return check;
  }

  /** The part is on the board and waited for before anything of it runs: it starts at once when there is room, or keeps its input until there is. */
  async assign(parent: DispatchConversation, part: DispatchConversation, handout: Omit<AgentHandout, "parent_version" | "child_version" | "pending">, step: { readonly node_id: string; readonly title: string; /** The step of the parent's round that hands it out, and waits for it. */ readonly under: string },
    input: DispatchInput, assertCurrent: () => void): Promise<void> {
    const { scene } = this, issuer = await scene.permission(parent);
    const checkParent = () => { assertCurrent(); issuer.assertCurrent(); };
    checkParent();
    const recipient = await permissionOf(scene, part, checkParent);
    const check = () => { checkParent(); recipient.assertCurrent(); recipient.assertSettled?.(); };
    check();
    const { adapter, boards } = await parentBoards(this.scene, parent), effect = checked(check);
    if (!parent.session_id || !parent.board) throw changed();
    await inHandoutEffect(adapter, effect, () => boards.handouts.write(parent.session_id!, part.id,
      () => ({ ...handout, parent_version: issuer.version, child_version: recipient.version }), check));
    part = part.session_id ? part : await scene.session(part, check);
    if (!part.session_id) throw changed();
    const at = { taskboard_id: parent.board, node_id: step.node_id };
    await inHandoutEffect(adapter, effect, () => boards.add({ ...at, under: step.under, session_id: part.session_id!, title: step.title, wait_reason: WAITS_FOR_PARTS }));
    this.keepAlone(boards, parent.board, handout);
    if (this.slots.reserve(part.id)) {
      try { await scene.start(part, input, handoutRequest(step.node_id), check); }
      catch (error) { this.slots.forget(part.id); throw error; }
      if (handout.unheard) await this.took(boards, parent, part, step.node_id);
      return;
    }
    const cell = (await boards.read(parent.board)).find(node => node.node_id === step.node_id);
    check();
    if (!cell || cell.state !== "ready" || cell.attempted || cell.session_id !== part.session_id || cell.generation === undefined) throw changed();
    const pending: AgentHandoutPending = { ...input, node_id: step.node_id, generation: cell.generation, accepted_at: new Date().toISOString(), parent_session: parent.session_id };
    await inHandoutEffect(adapter, effect, () => this.update(boards, parent, part, now => ({ ...now, pending }), check));
    this.enqueue(part.id, pending);
  }

  readonly #kept = new Map<string, () => void>();
  /**
   * A part that has to be alone where it works (`alone_in`) is, until the board says that its step is over, whatever became of it. A step the person
   * goes on with there themselves is theirs and keeps nobody out. The board outlives the plugin that handed the part out, and so does this. `there`: it
   * was begun before that plugin, or the Host, started.
   */
  keepAlone(boards: AgentConversationBoardPort, board: string, { part_id, node_id, alone_in }: Pick<AgentHandout, "part_id" | "node_id" | "alone_in">, there = false): void {
    if (alone_in === undefined) return;
    this.slots.alone(part_id, alone_in, there);
    if (this.#kept.has(part_id)) return;
    const over = () => { off(); this.#kept.delete(part_id); this.slots.leave(part_id); };
    const look = (nodes: readonly AgentBoardCell[]) => { if (this.#kept.has(part_id) && !openSteps(partSteps(nodes, node_id)).some(step => !personsOwn(step))) over(); };
    // A board that is gone, or cannot be read, keeps nobody waiting for good.
    const off = boards.watch(board, nodes => { if (nodes) look(nodes); else boards.read(board).then(look, over); });
    this.#kept.set(part_id, off);
  }

  /** After a restart: receipts are read even with no room at all. Only a step that never started needs a place. */
  async recover(parentSession: string, id: string, pending: AgentHandoutPending) {
    if (this.slots.closed || this.slots.reserved(id) || this.slots.waiting(id)) return;
    try {
      const part = this.scene.conversation(id), parent = part && this.scene.parentOf(part);
      if (!part || !parent?.board || parent.session_id !== parentSession) throw changed();
      const { boards } = await parentBoards(this.scene, parent), step = (await boards.read(parent.board)).find(node => node.node_id === pending.node_id);
      if (this.slots.closed || this.slots.reserved(id) || this.slots.waiting(id)) return;
      const sent = this.scene.startOf(part, handoutRequest(pending.node_id), step?.attempt_run);
      // The process died between the round and this input's removal. The round keeps the input: only the ordinary recovery of a
      // run applies from here, wherever a restart put the step.
      if (sent === "this") { await this.took(boards, parent, part, pending.node_id); return; }
      if (step && !step.attempted && !openSteps([step]).length) { await this.drop(boards, parent, part); return; }
      if (!step || step.generation !== pending.generation || step.session_id !== part.session_id || step.attempted || sent !== "none" || step.state !== "ready") throw changed();
      this.enqueue(id, pending);
    } catch (error) {
      if (!this.slots.closed) this.scene.failures.failed(id, error);
    }
  }

  /**
   * After a restart: what was handed out, or called back, just as the Host went down, so that nothing of it ran and nobody has it to start. That it did not
   * begin is all there is to say: whoever handed it out is told, and hands it out again if it is still wanted.
   */
  async neverBegan(parent: DispatchConversation, part: DispatchConversation, handout: AgentHandout) {
    if (handout.pending || !parent.board || !part.session_id || this.slots.closed || this.slots.reserved(part.id) || this.slots.waiting(part.id)) return;
    const { adapter, boards } = await parentBoards(this.scene, parent);
    await boards.handouts.load(part.session_id);
    const steps = partSteps(await boards.read(parent.board), handout.node_id), step = openSteps(steps).find(one => one.state === "ready" && !one.attempted && one.session_id === part.session_id && !personsOwn(one));
    // A round of it that is on no step yet: what became of that one is the runtime's to say.
    const last = boards.handouts.session(part.session_id)?.rounds.at(-1)?.run_id;
    if (!step || last !== undefined && !steps.some(one => one.attempt_run === last) && !theirOwn(boards, part.session_id)) return;
    const guard = await handoutPermits(this.scene, parent, part);
    await this.unstarted(adapter, boards, parent, part, step.node_id, agentErrors.handout_state("The app closed before it began", { key: "workbench.agent-host.error.handout-not-started" }), guard, guard);
  }

  /** It ends without a round: why is written down before its step ends, as the conversation goes on then and is told so. `after`: what still holds once its input is gone. */
  private async unstarted(adapter: AgentRuntimeAdapter, boards: AgentConversationBoardPort, parent: DispatchConversation, part: DispatchConversation, node_id: string, why: unknown, check: () => void, after: () => void) {
    const { words: _theirs, ...failure } = savedRefusal(why), effect = checked(check), at = { taskboard_id: parent.board!, node_id };
    await inHandoutEffect(adapter, effect, () => this.update(boards, parent, part, now => ({ ...now, unstarted: { node_id, failure: failure satisfies AgentUnstartedReason } }), check));
    await inHandoutEffect(adapter, effect, () => boards.end({ ...at, note: "Assignment could not start", if_ready: true, outcome: true }));
    await inHandoutEffect(adapter, checked(after), () => boards.goOn(at.taskboard_id, node_id, after));
  }

  private enqueue(id: string, pending: AgentHandoutPending) {
    this.slots.wait(id, { owner: this, accepted: Date.parse(pending.accepted_at), grant: () => {
      void this.launch(id, pending).then(() => this.scene.failures.worked(id), error => {
        this.slots.forget(id);
        if (!this.slots.closed) this.scene.failures.failed(id, error);
      });
    } });
  }

  private async launch(id: string, pending: AgentHandoutPending) {
    const { scene } = this, { node_id, generation, parent_session } = pending, request = handoutRequest(node_id);
    if (this.slots.closed) return;
    const part = scene.conversation(id), parent = part && scene.parentOf(part);
    if (!part || !parent?.board || parent.session_id !== parent_session) { this.slots.forget(id); return; }
    const { adapter, boards } = await parentBoards(this.scene, parent);
    // Its input as it is now that its turn has come: read after whatever is still being written of it, which may be what the person said meanwhile (`pass_on`).
    await this.update(boards, parent, part, now => now);
    const handout = handoutOf(boards, parent, part);
    if (this.slots.closed) return;
    const input = handout?.pending;
    if (!handout || input?.node_id !== node_id) { this.slots.forget(id); return; }
    const read = async () => (await boards.read(parent.board!)).find(node => node.node_id === node_id);
    const step = await read(), held = await scene.holdParent(parent), guard = await handoutPermits(scene, parent, part, { also: held, giverOnly: part.taken !== undefined });
    const check = () => {
      const current = scene.conversation(id);
      if ((current?.role?.id ?? null) !== handout.role || handoutOf(boards, parent, part)?.pending?.node_id !== node_id) throw changed();
      guard();
    };
    check();
    if (!step || step.session_id !== part.session_id || step.generation !== generation) throw changed();
    const effect = checked(check);
    // A committed round may outlive the process that was about to clear the input.
    // Require the original step's attempt and its own Send/round, even with a lost receipt.
    const sent = scene.startOf(part, request, step.attempt_run);
    if (step.attempted || sent !== "none") {
      if (sent !== "this") throw changed();
      await inHandoutEffect(adapter, effect, () => this.took(boards, parent, part, node_id, check));
      this.slots.forget(id);
      return;
    }
    if (step.state !== "ready") throw changed();
    try {
      if (part.taken) {
        // It has not gone while it waited for its turn: the person's yes, whether that plugin still takes it, and for a round that may change nothing whether it only
        // looks there, are looked at now. A no ends it here.
        if (input.looks) await assertLooks(scene, parent, { part });
        const may = await holdPermit(scene, parent, { plugin_id: part.taken.plugin_id, once: handout.let_once === true }), there = await handoutPermits(scene, parent, part, { also: held });
        await scene.start(part, input, request, () => { check(); may(); there(); });
      } else {
        if (part.role) {
          const catalog = await scene.roles?.(parent) ?? null;
          dispatchRole(catalog, part.role.id); assertAssignedRole(catalog, part.role);
        }
        await scene.start(part, input, request, check);
      }
    } catch (error) {
      // A revoked authority cannot close the step or send a fresh notice. An uncertain dispatch cannot be repeated.
      check();
      if (scene.startOf(part, request) !== "none") throw error;
      const ready = await read();
      if (!ready || ready.state !== "ready" || ready.attempted || ready.session_id !== part.session_id || ready.generation !== generation) throw changed();
      // The conversation goes on past this input's removal, so only on the permissions it was handed out under.
      await this.unstarted(adapter, boards, parent, part, node_id, error, check, guard);
      check();
      // Only called back so, it stands as it did before.
      if (node_id === handout.node_id) await scene.hold(part);
      await this.drop(boards, parent, part);
      scene.blocked(part, error, request);
      this.slots.forget(id);
      return;
    }
    // The round has the input now. A stop that came in meanwhile ends that run like any other.
    await this.took(boards, parent, part, node_id);
  }

  /**
   * The person stops a part that has not started, or the conversation that handed it out does (`by: "conversation"`). One that may have started
   * is never refused a stop: the caller stops its run, if there is one, and that run frees its own place.
   */
  async withdraw(part: DispatchConversation, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, by: "person" | "conversation" = "person") {
    const parent = this.scene.parentOf(part);
    if (!parent?.board) return;
    const { adapter, boards } = await parentBoards(this.scene, parent), handout = handoutOf(boards, parent, part), pending = handout?.pending;
    if (!pending) return;
    const at = { taskboard_id: parent.board, node_id: pending.node_id }, step = (await boards.read(parent.board)).find(node => node.node_id === pending.node_id);
    const untouched = step && !step.attempted && step.session_id === part.session_id && step.generation === pending.generation
      && this.scene.startOf(part, handoutRequest(pending.node_id)) === "none";
    if (untouched) await inHandoutEffect(adapter, control, () => boards.end({ ...at, if_ready: true, note: "Cancelled before execution" }));
    control.assertCurrent();
    if (untouched) this.slots.forget(part.id);
    if (by === "person" || pending.node_id === handout!.node_id) await this.scene.hold(part);
    // Its input is dropped all the same, so nothing can send it a second time.
    await this.drop(boards, parent, part, undefined, untouched && by === "conversation" ? { node_id: pending.node_id } : undefined);
  }
}
