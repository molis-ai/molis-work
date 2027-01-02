import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { AgentBoardCell, AgentConversationBoardPort, AgentHandout, AgentHandoutPending, AgentOutsideHolder, AgentOutsidePart } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentActionReviewControl, AgentDelegatedWork, AgentHandoutInput, AgentHandoutOriginal, AgentRunRef, AgentRuntimeAdapter, AgentToolPermit } from "@molis-ai/molis-work-contracts/services/agent-host";
import { savedRefusal, savedRefusalWords } from "../adapters/prologue-refusals.js";
import { agentErrors } from "../errors.js";
import type { AgentHost } from "../index.js";
import { mayHandWork } from "../review-decisions.js";
import { OUTSIDE_TASK } from "../run-prompts.js";
import { within } from "../within.js";
import { ask, doneWhen, folderFor, maySend, refusal } from "./hand-over.js";
import { boardsOf, calledBack, calledBy, checked, followUps, handoutChanged, inHandoutEffect, lastEnded, newPartStep, openSteps, partSteps, unsent, WAITS_FOR_PARTS } from "./parts.js";
import type { DispatchConversation, DispatchScene, OutsideEnd, OutsideTool, OutsideTools } from "./port.js";
import { outsideRole, toolOfRole } from "./roles.js";
import type { DispatchSlots } from "./slots.js";

/**
 * Parts of an Agent's work that another AI tool on this computer does (115-12, S-agent-handover): the same yes of the person's, the same step on the
 * giver's board and the same way back as for a part another plugin takes. The part is a session of that tool's which was made for it, so there is
 * no conversation of it here and nothing of the runtime ever stands on its step: what the tool does is started, followed and ended by this alone,
 * for the whole Home and whether or not the plugin that handed it out is up. Only a session this made is ever told more or stopped from here.
 */

type OutsideHandout = AgentHandout & { readonly outside: AgentOutsidePart };
type Boards = AgentConversationBoardPort;

export interface OutsidePorts {
  readonly host: () => Promise<AgentHost>;
  readonly tools: OutsideTools;
  readonly slots: () => DispatchSlots;
  /** Whether that plugin's AI may work in the project now. */
  mayWork(plugin: { readonly plugin_id: string; readonly project_id: string }): boolean;
  readonly failures: { failed(key: string, error: unknown): void; worked(key: string): void };
}

/** One that a tool of this computer does, of all a conversation handed out. */
export const isOutside = (handout: AgentHandout | undefined): handout is OutsideHandout => handout?.outside !== undefined;

/** The conversation a part was handed out in, as a round of it or the record of it says. */
interface Giver { readonly session_id: string; readonly board: string; readonly project_id: string; readonly plugin_id: string; readonly actor_id: string }

/** A run of a tool that is under way for a part. */
interface Live {
  readonly giver: string;
  readonly node_id: string;
  session_key?: string;
  /** Somebody ended it. `person`: they did; without, whoever handed it out, or its step was ended elsewhere. */
  stopped?: { readonly person?: string };
  readonly over: Promise<void>;
}

/** What became of a part and was not told to whoever handed it out. */
export interface OutsideBack { readonly handout: OutsideHandout; readonly step: AgentBoardCell; readonly state: string; check(): void }

/** How long whoever stops one waits for the tool to be gone before they are told how it stands. */
const STOPS_WITHIN_MS = 10_000;

export class OutsideParts {
  readonly #live = new Map<string, Live>();
  readonly #watched = new Map<string, () => void>();
  readonly #scenes = new Set<DispatchScene>();
  readonly #off: () => void;
  #offNetwork: (() => void) | undefined;
  #closed = false;

  constructor(private readonly ports: OutsidePorts) {
    this.#off = ports.tools.watch(session_key => { void this.#moved(session_key).catch(error => { ports.failures.failed(session_key, error); }); });
  }

  /** The Host closes: the service that runs the tools ends them, and what was under way is seen to as the Host next starts (`attach`). */
  close(): void {
    this.#closed = true;
    this.#off();
    this.#offNetwork?.();
    for (const off of this.#watched.values()) off();
    this.#watched.clear();
  }

  /** The conversations of a plugin that is up, or of the Assistant: what they gave along is asked about once more before a part begins. */
  joins(scene: DispatchScene): () => void {
    this.#scenes.add(scene);
    return () => { this.#scenes.delete(scene); };
  }
  #changed({ session_id, plugin_id }: Giver): void { for (const scene of this.#scenes) if (scene.plugin_id === plugin_id) scene.outsideMoved?.(session_id); }

  list(space: string): Promise<readonly OutsideTool[]> { return this.ports.tools.list(space); }

  /** The tool a role names, as it can be handed work now; undefined for a role that is none. */
  async named(space: string, role: string | undefined): Promise<OutsideTool | undefined> {
    const tool = toolOfRole(role);
    if (tool === undefined) return undefined;
    const found = (await this.list(space)).find(one => one.tool === tool);
    if (!found?.folders.length) throw refusal.toolGone(found?.title ?? externalTool(tool)?.display_name ?? tool);
    return found;
  }

  /** The person's yes, on the card that says all that goes there: nothing is asked that they already said. */
  async permit(scene: DispatchScene, from: DispatchConversation, to: OutsideTool, { folder, ...given }: AgentHandoutInput & { readonly folder?: string }, original: AgentHandoutOriginal | undefined, signal?: AbortSignal): Promise<AgentToolPermit> {
    await this.#online(from.session_id!, to.title);
    const goes = original && withoutSkills(original), place = await folderFor(scene, from, to, folder), allowed = (await maySend(scene, from, to))();
    const permit = { role: outsideRole(to.tool), tool: to.tool, ...(goes ? { original: goes } : {}) };
    if (allowed && !place.asks) return { ...permit, workspace_id: place.folder!, once: false };
    const answer = await ask(scene, from, to, { ...given, done: doneWhen(given), ...(goes ? { original: goes } : {}) }, place, allowed, signal);
    return { ...permit, workspace_id: answer.folder ?? place.folder!, once: !allowed && !answer.lasting };
  }

  /** One that is there is asked to do more: the yes it went out with holds for it, a lasting one only as long as it stands. */
  async permitAgain(scene: DispatchScene, from: DispatchConversation, handout: OutsideHandout, text: string, original: AgentHandoutOriginal | undefined, signal?: AbortSignal): Promise<AgentToolPermit> {
    const { tool, title, workspace_id } = handout.outside, goes = original && withoutSkills(original);
    await this.#online(from.session_id!, title);
    const permit = { role: outsideRole(tool), tool, workspace_id, ...(goes ? { original: goes } : {}) };
    if (handout.let_once) return { ...permit, once: true };
    const to = (await this.named(from.space, outsideRole(tool)))!;
    if ((await maySend(scene, from, to))()) return { ...permit, once: false };
    const answer = await ask(scene, from, to, { title: handout.title, brief: text, ...(goes ? { original: goes } : {}) }, { folder: workspace_id }, false, signal);
    return { ...permit, once: !answer.lasting };
  }

  /** Puts the part on the board under the step that waits for it, and into the line. It begins once nobody else is at work in its folder. */
  async start(scene: DispatchScene, from: DispatchConversation, under: string, to: OutsideTool, input: AgentHandoutInput, permit: AgentToolPermit, assertCurrent: () => void, call_id?: string): Promise<AgentDelegatedWork> {
    const { adapter, boards } = await this.#boards(), giver = await this.#handingOut(boards, from), issuer = await scene.permission(from);
    if (permit.tool !== to.tool || !to.folders.some(folder => folder.workspace_id === permit.workspace_id)) throw refusal.folder();
    const may = await this.#may(giver, { tool: to.tool, title: to.title, workspace_id: permit.workspace_id }, permit.once), check = () => { assertCurrent(); issuer.assertCurrent(); issuer.assertSettled?.(); may(); };
    const node_id = newPartStep(), part_id = `x-${randomUUID().slice(0, 12)}`, run_id = scene.latestRun(from), { original } = permit;
    const handout: OutsideHandout = { node_id, part_id, title: input.title, acceptance: input.acceptance, role: permit.role, outside: { tool: to.tool, title: to.title, workspace_id: permit.workspace_id, since: new Date().toISOString() }, alone_in: permit.workspace_id,
      parent_version: issuer.version, child_version: "", ...(run_id ? { instruction_run: run_id, instruction_session: giver.session_id } : {}), ...(original ? { told_inputs: original.said.map(({ input_id }) => input_id) } : {}), ...(permit.once ? { let_once: true as const } : {}),
      ...(call_id ? { calls: [{ ...(run_id ? { run_id } : {}), call_id, node_id }] } : {}) };
    await this.#place(giver, handout, { node_id, under, title: input.title }, { ...(original ? { original } : {}), brief: input.brief, acceptance: doneWhen(input), materials: input.materials ?? [], scene: { giver: from.id } }, check, { adapter, boards });
    return { ...await this.view(giver, part_id), ...left(original) };
  }

  /** Its next turn in the session it has, once the one before is over. `most`: how often it may be called back without the person asking. */
  async follow(scene: DispatchScene, from: DispatchConversation, under: string, handout: OutsideHandout, text: string, permit: AgentToolPermit | undefined, most: number, assertCurrent: () => void, call_id?: string): Promise<AgentDelegatedWork> {
    const { adapter, boards } = await this.#boards(), giver = await this.#handingOut(boards, from), issuer = await scene.permission(from), steps = partSteps(await boards.read(giver.board), handout.node_id), used = followUps(steps), original = permit?.original;
    if (!original && calledBack(steps, handout) >= most) throw refusal.followUps(most);
    const once = permit?.once ?? handout.let_once === true, may = await this.#may(giver, handout.outside, once), check = () => { assertCurrent(); issuer.assertCurrent(); issuer.assertSettled?.(); may(); };
    const node_id = `${handout.node_id}.f${used + 1}`, run_id = scene.latestRun(from), told = original?.said.map(({ input_id }) => input_id) ?? [];
    await this.#place(giver, { ...handout, parent_version: issuer.version, ...(told.length ? { told_inputs: [...new Set([...handout.told_inputs ?? [], ...told])], asked_for: [...handout.asked_for ?? [], node_id] } : {}), ...(once ? { let_once: true as const } : {}),
      ...(call_id ? { calls: [...handout.calls ?? [], { ...(run_id ? { run_id } : {}), call_id, node_id }] } : {}), ...(run_id ? { called_by: { session_id: giver.session_id, run_id } } : {}) },
      { node_id, under, title: handout.title }, { ...(original ? { original } : {}), brief: text, materials: [], scene: { giver: from.id } }, check, { adapter, boards });
    return { ...await this.view(giver, handout.part_id), ...left(original) };
  }

  async #place(giver: Giver, handout: OutsideHandout, step: { readonly node_id: string; readonly under: string; readonly title: string }, input: Omit<AgentHandoutPending, "node_id" | "generation" | "accepted_at" | "parent_session">, check: () => void,
    { adapter, boards }: { readonly adapter: AgentRuntimeAdapter; readonly boards: Boards }): Promise<void> {
    const { part_id } = handout, before = boards.handouts.of(giver.session_id).find(one => one.part_id === part_id), accepted_at = new Date().toISOString();
    const pending: AgentHandoutPending = { ...input, node_id: step.node_id, generation: 0, accepted_at, parent_session: giver.session_id }, effect = checked(check);
    await inHandoutEffect(adapter, effect, () => boards.handouts.write(giver.session_id, part_id, () => ({ ...handout, pending }), () => {
      check();
      // Another of the same round's calls was first, and its words wait there.
      if (boards.handouts.of(giver.session_id).some(one => one.part_id === part_id && one.pending)) throw refusal.running();
    }));
    try {
      await inHandoutEffect(adapter, effect, () => boards.add({ taskboard_id: giver.board, node_id: step.node_id, session_id: holderOf(handout), title: step.title, under: step.under, wait_reason: WAITS_FOR_PARTS }));
    } catch (error) {
      // Nothing waits for it, and nothing of it is there: what was handed out before it stays as it was.
      await inHandoutEffect(adapter, checked(() => {}), () => boards.handouts.write(giver.session_id, part_id, () => before));
      throw error;
    }
    this.#inLine(giver, boards, handout, pending);
  }

  #inLine(giver: Giver, boards: Boards, handout: OutsideHandout, { node_id, accepted_at }: AgentHandoutPending): void {
    const slots = this.ports.slots(), { part_id } = handout;
    this.#follow(giver, boards, handout);
    const enter = () => slots.wait(part_id, { owner: this, accepted: Date.parse(accepted_at), grant: () => { void this.#launch(giver, part_id, node_id).then(() => this.ports.failures.worked(part_id), error => {
      slots.forget(part_id);
      if (!this.#closed) this.ports.failures.failed(part_id, error);
    }); } });
    // The turn before was ended elsewhere and the tool is not gone yet: this one is not begun beside it.
    const before = this.#live.get(part_id);
    if (before) void before.over.then(enter); else enter();
  }

  /** Its folder is its own until its step is over, whoever ends that. One whose step somebody else ended works for nobody any more, and is stopped. */
  #follow(giver: Giver, boards: Boards, { part_id, node_id, outside }: OutsideHandout): void {
    const slots = this.ports.slots();
    slots.alone(part_id, outside.workspace_id, { rounds: true });
    if (this.#watched.has(part_id)) return;
    const over = () => {
      off();
      this.#watched.delete(part_id);
      if (slots.waiting(part_id)) {
        slots.forget(part_id);
        void boards.handouts.write(giver.session_id, part_id, held => held?.pending ? unsent(held) : held).catch(error => { this.ports.failures.failed(part_id, error); });
      }
      const live = this.#live.get(part_id);
      if (!live) { slots.leave(part_id); return; }
      // The tool may take a moment to go, and changes files until it has.
      void live.over.then(() => { if (!this.#watched.has(part_id)) slots.leave(part_id); });
      if (!live.stopped) this.#tell(live, {});
    };
    const look = (nodes: readonly AgentBoardCell[]) => { if (this.#watched.has(part_id) && !openSteps(partSteps(nodes, node_id)).length) over(); };
    const off = boards.watch(giver.board, nodes => {
      if (nodes) look(nodes); else boards.read(giver.board).then(look, over);
      this.#changed(giver);
    });
    this.#watched.set(part_id, off);
  }

  /** The tool is told to end its turn, and what that started. */
  #tell(live: Live, stopped: NonNullable<Live["stopped"]>): void {
    live.stopped ??= stopped;
    if (live.session_key) this.ports.tools.stop(live.session_key);
  }

  async #launch(giver: Giver, part_id: string, node_id: string): Promise<void> {
    const { tools } = this.ports, slots = this.ports.slots(), { adapter, boards } = await this.#boards();
    await boards.handouts.load(giver.session_id);
    const now = () => { const found = boards.handouts.of(giver.session_id).find(one => one.part_id === part_id); return isOutside(found) ? found : undefined; }, handout = now(), pending = handout?.pending;
    if (this.#closed || !handout || pending?.node_id !== node_id) { slots.forget(part_id); return; }
    const { outside } = handout, { tool, workspace_id } = outside;
    let resolve!: () => void;
    const over = new Promise<void>(done => { resolve = done; }), live: Live = { giver: giver.session_id, node_id, over, ...(outside.session_key ? { session_key: outside.session_key } : {}) };
    const write = (change: (now: OutsideHandout) => AgentHandout, check?: () => void) => boards.handouts.write(giver.session_id, part_id, held => isOutside(held) ? change(held) : held, check);
    this.#live.set(part_id, live);
    let end: OutsideEnd, began = false;
    try {
      const from = String(pending.scene?.giver ?? ""), scene = [...this.#scenes].find(one => one.plugin_id === giver.plugin_id && one.conversation(from)?.session_id === giver.session_id), parent = scene?.conversation(from), issuer = parent && await scene!.permission(parent);
      const original = pending.original && (parent && await scene!.stands?.(parent, pending.original) || pending.original), may = await this.#may(giver, outside, handout.let_once === true);
      const check = () => {
        may(); issuer?.assertCurrent(); issuer?.assertSettled?.();
        if (this.#closed || live.stopped || !now() || issuer && issuer.version !== handout.parent_version) throw handoutChanged();
      };
      const message = { message_id: randomUUID(), text: outsideText({ ...pending, ...(original ? { original } : {}) }) };
      // Written down before the tool is started or told: whatever happens from here on, this step is never sent a second time.
      await inHandoutEffect(adapter, checked(check), () => write(held => ({ ...unsent(held), outside: { ...held.outside, sent: { ...held.outside.sent, [node_id]: message.message_id } } }), check));
      await inHandoutEffect(adapter, checked(check), () => boards.outside({ taskboard_id: giver.board, node_id, to: "running", note: `Given to ${outside.title}` }));
      began = live.session_key !== undefined;
      const run = live.session_key ? await tools.more(giver.project_id, live.session_key, message, check) : await tools.begin(giver.project_id, { tool, workspace_id }, { ...message, title: handout.title }, async session_key => {
        live.session_key = session_key;
        began = true;
        await write(held => ({ ...held, outside: { ...held.outside, session_key } }));
        await boards.outside({ taskboard_id: giver.board, node_id, to: "running", by: { entry_id: tool, session_key }, note: `${outside.title} began` });
      }, check);
      this.#changed(giver);
      end = await run.over;
    } catch (error) { end = { as: "failed", why: error }; }
    try { await this.#ended(giver, boards, part_id, live, end, began); } finally { slots.forget(part_id); resolve(); }
  }

  /** The step ends as the tool's turn did. Why it did not go on is written down first, as whoever handed it out goes on from the end of the step. */
  async #ended(giver: Giver, boards: Boards, part_id: string, live: Live, end: OutsideEnd, began: boolean): Promise<void> {
    if (this.#closed) return;
    const { node_id, stopped } = live, called_off = stopped !== undefined || end.as === "stopped";
    await this.#settled(giver, boards, part_id, node_id, end.as === "failed" && !stopped ? { why: end.why, began } : undefined);
    this.#live.delete(part_id);
    // One that nobody here stopped was stopped by the person, in its own page or by taking back what lets it be read.
    const person = stopped ? stopped.person : giver.actor_id;
    await boards.outside({ taskboard_id: giver.board, node_id, to: end.as === "done" ? "succeeded" : called_off ? "cancelled" : "failed", note: "The tool's turn is over", ...(called_off && person ? { person } : {}) });
    this.#changed(giver);
  }

  /** Nothing of the step is to be sent any more, and why it did not get done, if it did not, is kept for the person to read. */
  async #settled({ session_id }: Giver, boards: Boards, part_id: string, node_id: string, failed?: { readonly why: unknown; readonly began: boolean }): Promise<void> {
    await boards.handouts.write(session_id, part_id, held => {
      if (!isOutside(held)) return held;
      const now = held.pending?.node_id === node_id ? { ...unsent(held), outside: held.outside } : held;
      if (!failed) return now;
      const { words: _theirs, ...reason } = savedRefusal(failed.why), what = whatFailed(failed.why);
      return { ...now, outside: { ...now.outside, failed: { node_id, reason, ...(what ? { what } : {}), ...(failed.began ? { began: true as const } : {}) } } };
    });
  }

  /** More of the person's own words, for the turn it is at, or for the one that has not begun. Answers whether anything of it could take them. */
  async add(from: DispatchConversation, handout: OutsideHandout, original: AgentHandoutOriginal, together: (before: AgentHandoutOriginal | undefined, since: AgentHandoutOriginal) => AgentHandoutOriginal, assertCurrent: () => void): Promise<boolean> {
    const { adapter, boards } = await this.#boards(), giver = await this.#handingOut(boards, from), { part_id } = handout, goes = withoutSkills(original), told = (held: AgentHandout) => ({ told_inputs: [...new Set([...held.told_inputs ?? [], ...goes.said.map(({ input_id }) => input_id)])] });
    let waits = false;
    await inHandoutEffect(adapter, checked(assertCurrent), () => boards.handouts.write(giver.session_id, part_id, held => {
      waits = held?.pending !== undefined && this.ports.slots().waiting(part_id);
      return waits ? { ...held!, ...told(held!), pending: { ...held!.pending!, original: together(held!.pending!.original, goes) } } : held;
    }, assertCurrent));
    if (waits) return true;
    const live = this.#live.get(part_id);
    if (!live?.session_key || live.stopped) return false;
    const may = await this.#may(giver, handout.outside, handout.let_once === true), at_it = () => this.#live.get(part_id) === live && !live.stopped;
    if (!at_it() || !await this.ports.tools.add(giver.project_id, live.session_key, { message_id: randomUUID(), text: outsideText({ original: goes, brief: "", materials: [] }) }, () => { assertCurrent(); may(); if (!at_it()) throw handoutChanged(); })) return false;
    await boards.handouts.write(giver.session_id, part_id, held => held && { ...held, ...told(held) });
    return true;
  }

  /** Ends what is open of a part: one that waits for its turn is withdrawn, one at work is stopped with what it started. `person`: whose doing it is; without, whoever handed it out. */
  async stop(giver: Pick<Giver, "session_id">, part_id: string, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, person?: string): Promise<void> {
    await (await this.#ending(giver, part_id, control, person))?.();
  }

  /** Answers once the tool was told, with what waits until it is gone, or has had enough time to be. */
  async #ending({ session_id }: Pick<Giver, "session_id">, part_id: string, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, person?: string): Promise<(() => Promise<void>) | undefined> {
    const { adapter, boards } = await this.#boards(), slots = this.ports.slots(), giver = await this.#giver(boards, session_id), handout = boards.handouts.of(session_id).find(one => one.part_id === part_id);
    if (!giver || !isOutside(handout)) return undefined;
    const [open] = openSteps(partSteps(await boards.read(giver.board), handout.node_id));
    if (!open) return undefined;
    const { node_id } = open;
    if (!person) await inHandoutEffect(adapter, control, () => boards.handouts.write(session_id, part_id, held => held && { ...held, stopped: [...held.stopped ?? [], node_id] }, control.assertCurrent));
    await control.beforeEffect(); control.assertCurrent();
    const live = this.#at(part_id, node_id);
    if (live) {
      this.#tell(live, person ? { person } : {});
      return async () => { await within(STOPS_WITHIN_MS, () => live.over).catch(() => undefined); };
    }
    slots.forget(part_id);
    await inHandoutEffect(adapter, control, () => boards.handouts.write(session_id, part_id, held => held && unsent(held)));
    // Nothing of it ran, so its end wakes nothing: whoever withdrew it knows, and the person's stop is told with their next words.
    await inHandoutEffect(adapter, control, () => boards.end({ taskboard_id: giver.board, node_id, note: "Cancelled before it began", ...(person ? { actor_id: person } : {}) }));
    return undefined;
  }

  /** The run of a tool that is under way for that step. */
  #at(part_id: string, node_id: string): Live | undefined { const live = this.#live.get(part_id); return live?.node_id === node_id ? live : undefined; }

  /**
   * All that is open of what one conversation handed to tools (`rounds`: what is for these alone) is told to end. Whoever has more to stop goes on at
   * once: what this answers with waits until the tools are gone.
   */
  async stopAll(session_id: string, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">, person?: string, rounds?: readonly AgentRunRef[]): Promise<() => Promise<void>> {
    const open = (await this.open(session_id)).filter(handout => !rounds || rounds.some(({ run_id }) => run_id === calledBy(handout)?.run_id));
    const gone = await Promise.all(open.map(({ part_id }) => this.#ending({ session_id }, part_id, control, person)));
    return async () => { await Promise.all(gone.map(wait => wait?.())); };
  }

  /** What one conversation handed to tools and is not over. */
  async open(session_id: string): Promise<readonly OutsideHandout[]> {
    const { boards } = await this.#boards(), giver = await this.#giver(boards, session_id), held = boards.handouts.of(session_id).filter(isOutside);
    if (!giver || !held.length) return [];
    const nodes = await boards.read(giver.board);
    return held.filter(({ node_id }) => openSteps(partSteps(nodes, node_id)).length);
  }

  /** What a plugin's AI handed out ends where that may work no more (C-09), whether or not it is up. */
  async endOff(isOff: (plugin: { readonly plugin_id: string; readonly project_id: string }) => boolean): Promise<void> {
    const { boards } = await this.#boards();
    for (const { giver: session_id, handout } of await boards.handouts.outside()) {
      const giver = await this.#giver(boards, session_id);
      if (giver && isOff(giver)) await this.stop(giver, handout.part_id, checked(() => {}), giver.actor_id).catch(error => { this.ports.failures.failed(handout.part_id, error); });
    }
  }

  /** The conversations of a scene are there again after a restart: what one of them handed out and had not begun waits for its turn as before. */
  async takeUp(session_id: string): Promise<void> {
    const { boards } = await this.#boards(), giver = await this.#giver(boards, session_id), waiting = boards.handouts.of(session_id).filter(isOutside).filter(({ pending }) => pending);
    if (!giver || !waiting.length || this.#closed) return;
    const nodes = await boards.read(giver.board);
    for (const handout of waiting) if (nodes.some(({ node_id, state }) => node_id === handout.pending!.node_id && state === "ready")) this.#inLine(giver, boards, handout, handout.pending!);
  }

  /**
   * The Host started. A tool ends with the Host that runs it, so nothing that was under way is any more: by the tool's own record it was through, or it
   * was cut off, and what it changed until then is there.
   */
  async attach(): Promise<void> {
    const { adapter, boards } = await this.#boards();
    if (this.#closed) return;
    // A tool goes online by itself: where the person turns the network off, one at work is stopped like a command that uses it.
    this.#offNetwork ??= adapter.onNetworkClosed?.(async () => {
      await Promise.all([...this.#live].map(async ([part_id, live]) => {
        if (adapter.networkOpen?.(live.giver) !== true) await (await this.#ending({ session_id: live.giver }, part_id, checked(() => {}), (await this.#giver(boards, live.giver))?.actor_id))?.();
      }));
    });
    for (const { giver: session_id, handout } of await boards.handouts.outside()) try {
      const giver = await this.#giver(boards, session_id), [open] = giver ? openSteps(partSteps(await boards.read(giver.board), handout.node_id)) : [];
      if (this.#closed) return;
      if (!giver || !open || this.#live.has(handout.part_id) || handout.pending) continue;
      const message = handout.outside.sent?.[open.node_id], { session_key } = handout.outside;
      const through = session_key !== undefined && message !== undefined && await this.ports.tools.read(giver.project_id, session_key, message, othersOf(handout, open.node_id)).then(({ over }) => over, () => false);
      if (!through) await this.#settled(giver, boards, handout.part_id, open.node_id, { why: agentErrors.handout_state("The app closed while the tool was at work", { key: "workbench.agent-host.error.handout-cut-off", args: { title: handout.outside.title } }), began: session_key !== undefined });
      await boards.outside({ taskboard_id: giver.board, node_id: open.node_id, to: through ? "succeeded" : "failed", note: "Recorded after a restart" });
    } catch (error) { if (!this.#closed) this.ports.failures.failed(handout.part_id, error); }
  }

  /** All of them one conversation handed out, each as it stands, for a page of its own. `problem`: why it did not get done, in the reader's words. */
  async parts(session_id: string): Promise<ReadonlyArray<{ readonly handout: OutsideHandout; readonly steps: readonly AgentBoardCell[]; readonly state: string; readonly problem?: string }>> {
    const { boards } = await this.#boards(), giver = await this.#giver(boards, session_id), held = boards.handouts.of(session_id).filter(isOutside);
    if (!giver || !held.length) return [];
    const nodes = await boards.read(giver.board);
    return held.map(handout => { const steps = partSteps(nodes, handout.node_id); const state = this.state(handout, steps), { failed } = handout.outside; return { handout, steps, state, ...(failed && ["failed", "not-started"].includes(state) ? { problem: savedRefusalWords(failed.reason) } : {}) }; });
  }

  async viewIn(session_id: string, part_id: string): Promise<AgentDelegatedWork> {
    const { boards } = await this.#boards(), giver = await this.#giver(boards, session_id);
    if (!giver) throw handoutChanged();
    return this.view(giver, part_id);
  }

  /** How a part stands for whoever handed it out. */
  async view({ session_id, board, project_id }: Pick<Giver, "session_id" | "board" | "project_id">, part_id: string, nodes?: readonly AgentBoardCell[]): Promise<AgentDelegatedWork> {
    const { boards } = await this.#boards(), handout = boards.handouts.of(session_id).find(one => one.part_id === part_id);
    if (!isOutside(handout)) throw handoutChanged();
    const steps = partSteps(nodes ?? await boards.read(board), handout.node_id), last = openSteps(steps).length ? undefined : lastEnded(steps), state = this.state(handout, steps), said = last && await this.#said(project_id, handout, last.node_id);
    return { work_id: part_id, title: handout.title, state: state === "completed" && !said ? "needs-check" : state, ...(last && (said || state !== "completed") ? { result_run_id: last.node_id } : {}), ...(said?.text ? { reply: said.text } : {}), follow_ups: followUps(steps) };
  }

  /** Where a part stands, in the words every part has. A tool that asks the person something waits for them, on their own card. */
  state({ part_id, stopped = [], outside }: OutsideHandout, steps: readonly AgentBoardCell[]): string {
    const [open] = openSteps(steps), last = open ?? lastEnded(steps), live = open && this.#at(part_id, open.node_id);
    if (open) return !live ? "queued" : live.session_key && this.ports.tools.asks(live.session_key) ? "waiting-review" : "running";
    if (last?.state === "succeeded") return "completed";
    if (last?.state === "failed") return outside.failed?.node_id === last.node_id && !outside.failed.began ? "not-started" : "failed";
    return last && stopped.includes(last.node_id) && !outside.sent?.[last.node_id] ? "withdrawn" : "stopped";
  }

  /** What came of the parts of one conversation and none of its rounds was told (`read`: what they were). `outstanding`: a round of it begins, which is told of what the person stopped as well. */
  async back(session_id: string, board: string, read: ReadonlySet<string>, outstanding: boolean): Promise<OutsideBack[]> {
    const { boards } = await this.#boards(), held = boards.handouts.of(session_id).filter(isOutside);
    if (!held.length) return [];
    const nodes = await boards.read(board);
    return held.flatMap(handout => {
      const steps = partSteps(nodes, handout.node_id), step = openSteps(steps).length ? undefined : lastEnded(steps), state = this.state(handout, steps);
      if (!step || read.has(step.node_id) || handout.stopped?.includes(step.node_id) || state === "stopped" && !outstanding) return [];
      // It is the last that came of it as long as no other turn of it is to be sent.
      return [{ handout, step, state, check: () => { if (boards.handouts.conversationOf(board) !== session_id || !boards.handouts.of(session_id).some(({ part_id, pending }) => part_id === handout.part_id && (!pending || pending.node_id === step.node_id))) throw handoutChanged(); } }];
    });
  }

  /** The same for the round that starts now: what each did, in the tool's own last words. None where its record cannot be read now. */
  async result(space: string, { handout, step, state }: OutsideBack): Promise<{ readonly read: boolean; readonly result: Record<string, unknown> }> {
    const said = state === "stopped" || state === "not-started" ? undefined : await this.#said(space, handout, step.node_id), { failed } = handout.outside, read = state !== "completed" || said !== undefined;
    return { read, result: { work_id: handout.part_id, title: handout.title, state: read ? state : "needs-check", done_by: handout.outside.title, acceptance: handout.acceptance, ...(said?.text ? { delegate_reply: said.text } : {}),
      ...(failed?.node_id === step.node_id && !["completed", "stopped"].includes(state) ? { reason: failed.what ?? failed.reason.code } : {}) } };
  }

  async #said(space: string, handout: OutsideHandout, node_id: string): Promise<{ readonly text?: string } | undefined> {
    const { session_key, sent } = handout.outside, message = sent?.[node_id];
    return session_key && message ? this.ports.tools.read(space, session_key, message, othersOf(handout, node_id)).catch(() => undefined) : undefined;
  }

  /** The tool asks the person something, or goes on: the step says so, and whoever shows the part looks again. */
  async #moved(session_key: string): Promise<void> {
    const [found] = [...this.#live].filter(([, live]) => live.session_key === session_key);
    if (!found || this.#closed) return;
    const [, live] = found, { boards } = await this.#boards(), giver = await this.#giver(boards, live.giver);
    if (!giver) return;
    await boards.outside({ taskboard_id: giver.board, node_id: live.node_id, to: this.ports.tools.asks(session_key) ? "blocked" : "running", note: "Told by the tool" });
    this.#changed(giver);
  }

  async #giver(boards: Boards, session_id: string): Promise<Giver | undefined> {
    await boards.handouts.load(session_id);
    const of = boards.handouts.session(session_id);
    return of?.board ? { session_id, board: of.board, project_id: of.owner.project_id, plugin_id: of.owner.plugin_id, actor_id: of.owner.actor_id } : undefined;
  }

  async #handingOut(boards: Boards, { session_id }: DispatchConversation): Promise<Giver> {
    const giver = session_id ? await this.#giver(boards, session_id) : undefined;
    if (!giver) throw handoutChanged();
    return giver;
  }

  async #boards() { return boardsOf({ host: this.ports.host }); }

  /** A tool goes out by itself, and nothing here can keep it from the network: with that switched off for the conversation, it is not started. */
  async #online(session_id: string, title: string): Promise<() => void> {
    const { adapter, boards } = await this.#boards();
    await boards.handouts.load(session_id);
    const check = () => { if (adapter.networkOpen?.(session_id) !== true) throw agentErrors.handout_scope("The network is off, which another tool would not keep to", { key: "workbench.agent-host.error.handout-offline", args: { title } }, { reason: "delegateOffline" }); };
    check();
    return check;
  }

  /** All that has to hold for the tool to be started, or told more, right before it is (C-09). */
  async #may({ session_id, project_id, plugin_id }: Pick<Giver, "session_id" | "project_id" | "plugin_id">, { tool, title, workspace_id }: Pick<AgentOutsidePart, "tool" | "title" | "workspace_id">, once: boolean): Promise<() => void> {
    const online = await this.#online(session_id, title), standing = await this.ports.tools.standing(project_id, { tool, workspace_id }), { permissions } = (await this.ports.host()).reviews;
    return () => {
      if (!this.ports.mayWork({ plugin_id, project_id })) throw agentErrors.work_ended("The plugin this part is for may not work any more", { key: "workbench.agent-host.error.work-ended" });
      online(); standing();
      if (!once && !mayHandWork(permissions, { project_id, plugin_id }, { tool, title })) throw refusal.withdrawn();
    };
  }
}

/** What kept the tool from it, as the service that runs it says (`ExternalSessionControlFailure`): not signed in, gone, and so on. */
const whatFailed = (why: unknown): string | undefined => why instanceof ActionError && "failure" in why && typeof why.failure === "string" ? why.failure : undefined;

/** The messages that began its other turns. */
const othersOf = ({ outside: { sent = {} } }: OutsideHandout, node_id: string): string[] => Object.entries(sent).flatMap(([node, message]) => node === node_id ? [] : [message]);

/** Who has its step: the session the tool made for it, or, as long as there is none, the part itself. */
const holderOf = ({ part_id, outside: { tool, session_key } }: OutsideHandout): AgentOutsideHolder => session_key ? { entry_id: tool, session_key } : { entry_id: tool, session_key: part_id, waiting: true };

/** A Skill is read by an Agent of Molis's: another tool has none of it, so the person is told that it did not go along. */
const withoutSkills = ({ skills = [], left_out = [], ...rest }: AgentHandoutOriginal): AgentHandoutOriginal => {
  const missing = [...left_out, ...skills.map(({ title }) => title)];
  return { ...rest, ...(missing.length ? { left_out: missing } : {}) };
};
const left = (original: AgentHandoutOriginal | undefined): Pick<AgentDelegatedWork, "left_out"> => original?.left_out ? { left_out: original.left_out } : {};

/** What the tool is told: the person's own words first and unchanged, then what is asked of it, what counts as done and each text that goes along. */
function outsideText({ original, brief, acceptance, materials }: Pick<AgentHandoutPending, "original" | "brief" | "acceptance" | "materials">): string {
  const texts = [...(original?.materials ?? []).flatMap(({ title, text }) => text === undefined ? [] : [{ title, text }]), ...materials];
  return [...(original?.said ?? []).map(({ text }) => text), ...(brief ? [`${OUTSIDE_TASK.body}\n\n${brief}`] : []), ...(acceptance ? [`What counts as done:\n${acceptance}`] : []), ...texts.map(({ title, text }) => `${title}:\n${text}`)].join("\n\n");
}
