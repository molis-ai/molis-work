import { randomUUID } from "node:crypto";
import type { Runtime } from "@prologue/sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentBoardChange, AgentBoardChangeResult, AgentRunRef, AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { checkOrigin } from "../material-instructions.js";
import { isValidStoryPoints } from "../tool-catalog.js";
import { BOARD_CHANGED, hostNote } from "../run-prompts.js";
import { canonicalLocalId, finished, fullId, stepChain, stepTitle, type OpenPlan } from "./prologue-confirmed-plan.js";
import { ENDED_CELL, type ConversationBoards } from "./prologue-conversation-board.js";
import type { StepFact } from "./prologue-plan-progress.js";
import { planOfCell, type SessionIndexStore } from "./prologue-session-index.js";
import { boardOrder, holdsOthers, hostKept, isWorkRoot, neverStood, openToPerson } from "./prologue-work-graphs.js";

type Board = ReturnType<Runtime["boards"]["get"]>;
type Node = Board["nodes"][number];

/** A word or two the person may leave out: nothing typed is nothing said. */
const said = (value: string | undefined) => value?.trim() || undefined;
/** A report's note in the person's language: the sentence alone, or the one that carries what they said. */
const noted = (alone: string, saying: string, words: string | undefined, plain: string, args: Record<string, string> = {}) => words
  ? tryUiText(saying, { ...args, note: words }) ?? `${plain}: ${words}` : tryUiText(alone, args) ?? plain;

const refused = (message: string, key: string) => agentErrors.plan_step_refused(message, { key });
const started = (message: string, key: string) => agentErrors.board_step_started(message, { key });

/**
 * The person's hand on a conversation's board (115-2A): one way to change a step, whether the AI listed it or a confirmed plan put it
 * there. The step's own state decides; the board is read again before each write, so a change lands on it as it is then (decision 88 D6).
 * Whatever the person changed, the Host itself tells the round running there.
 */
export function createBoardChanges(deps: {
  readonly runtime: Runtime;
  readonly index: Pick<SessionIndexStore, "read">;
  readonly boards: ConversationBoards;
  /** The plan of this conversation at that revision, as its latest round left it; none for a revision this session never ran. */
  readonly planAt: (session: string, revision: number) => Promise<OpenPlan | undefined>;
  readonly record: (run: AgentRunRef, entry: () => { stepId: string; fact: StepFact }) => Promise<void>;
  /** The Host's note to the round running in this conversation; false when none runs. */
  readonly tell: (session: string, text: string) => Promise<boolean>;
}) {
  const { runtime, index, boards } = deps;
  return async (session: string, change: AgentBoardChange, actor: string, turns: () => readonly AgentTurnView[]): Promise<AgentBoardChangeResult> => {
    const saved = await index.read(session);
    if (!saved || (await runtime.sessions.open(saved.ref))?.state !== "active") throw agentErrors.session_unknown("Conversation is not open", { key: "workbench.agent-host.error.session-missing" });
    const ref = await boards.open(session), person = { kind: "human" as const, id: actor }, conversation = saved.conversation ?? session;
    const board = () => runtime.boards.get(ref), at = () => ({ ref, expectedVersion: board().version });
    const mine = new Set([session]);
    for (const { assignee } of board().nodes) if (assignee?.kind === "session" && !mine.has(assignee.id)
      && (await index.read(assignee.id).catch(() => undefined))?.conversation === conversation) mine.add(assignee.id);

    const cell = (id: string) => board().nodes.find(node => node.id === id);
    const planOf = async (id: string) => { const prefix = planOfCell(id); return prefix ? deps.planAt(session, Number(prefix.slice("plan-".length))) : undefined; };
    /** A step by its id on the board. A plan's step that was run again is its latest cell. */
    const find = (id: string, plan: OpenPlan | undefined): Node => {
      const key = plan && canonicalLocalId(plan.place, id), found = key ? stepChain(board(), plan.place, key).at(-1) : cell(id);
      if (!found || isWorkRoot(found, session)) throw agentErrors.plan_step_unknown("Step not found", { key: "workbench.agent-host.error.step-missing" });
      return found;
    };
    const plan = "node" in change ? await planOf(change.node) : undefined;
    const target = "node" in change ? find(change.node, plan) : undefined;
    let node = target?.id ?? "";
    const key = target && plan && canonicalLocalId(plan.place, target.id);
    const unsettled = target?.state === "needs-reconciliation" || Boolean(key && plan!.unknown.has(key));
    const elsewhere = () => refused("Step is worked on elsewhere", "workbench.agent-host.error.step-elsewhere");
    /** A session whose steps are the person's to settle from here: this conversation's, and for a plan's step the sub-task that had it. */
    const ours = (id: string) => mine.has(id) || Boolean(key) && runtime.subagents.list().some(child => child.session.id === id && mine.has(child.parentSession.id));
    if (target && (hostKept(target, session, ref.id) || target.assignee?.kind === "session" && !ours(target.assignee.id))) throw elsewhere();
    const fact = async (entry: StepFact, of = key, on = plan) => { if (of && on) await deps.record(on.run, () => ({ stepId: of, fact: entry })); };

    const report = async (id: string, note: string, to?: Node["state"], atMs = Date.now()) => {
      await runtime.boards.report({ ...at(), nodeId: id, by: undefined, human: person, override: true, note, atMs, ...(to ? { to } : {}) });
    };
    /** Every order changed so far, the last first, with what it was. */
    const moved: Array<readonly [string, readonly string[]]> = [];
    /** What a step waits for, as it can be waited for: a list lets go of what ended long ago, and a step whose words were changed stands under its new ones. */
    const standing = (id: string, dep: string): string[] => {
      const there = cell(dep), by = there?.state === "cancelled" && board().nodes.find(one => one.from?.board === ref.id && one.from.node === dep && !neverStood(board(), one));
      return !there || by && by.id === id ? [] : by ? standing(id, by.id) : [dep];
    };
    /** The board refuses when anything was written meanwhile on what a step waits for: the AI going on with the step before it, say. Tried again on the board as it is then, while `open` says so. */
    const retrying = async (write: () => Promise<unknown>, open: () => boolean = () => true) => {
      for (let left = 3; ; left--) {
        try { return await write(); }
        catch (error) { if ((error as { code?: unknown }).code !== "TASKBOARD_CONFLICT" || !left || !open()) throw error; }
      }
    };
    const rewire = async (id: string, dependsOn: readonly string[]) => {
      const was = cell(id)!.dependsOn, next = () => [...new Set(dependsOn.flatMap(dep => standing(id, dep)))];
      if (JSON.stringify(was) === JSON.stringify(next())) return;
      await retrying(() => runtime.boards.rewire({ ...at(), nodeId: id, dependsOn: next() }), () => ["not-started", "ready"].includes(cell(id)!.state));
      moved.unshift([id, was]);
    };
    /** What still waits for a step to be done before it. */
    const waiting = (id: string) => board().nodes.filter(node => node.dependsOn.includes(id) && (node.state === "not-started" || node.state === "ready")).map(node => node.id);
    /** What waited for one step waits for these instead. */
    const pass = async (from: string, to: readonly string[], those = waiting(from)) => {
      for (const id of those) await rewire(id, cell(id)!.dependsOn.flatMap(dep => dep === from ? to : [dep]));
    };
    const holding = () => refused("Step holds other steps", "workbench.agent-host.error.step-holds-others");
    /** Only a step nobody has begun is changed. Why this one is not, is said; the page offers a new step where it has begun. */
    const unbegun = () => {
      const now = cell(node)!;
      if (unsettled) throw refused("Settle this step's unknown outcome first", "workbench.agent-host.error.step-unsettled");
      // A failed step's sub-task is over: with the failure put aside, nobody is at it.
      if (openToPerson(board(), now, session, target!.state === "failed" ? ours : id => mine.has(id))) return;
      if (ENDED_CELL.includes(now.state)) throw started("Step has ended", "workbench.agent-host.error.step-ended");
      if (now.assignee?.kind === "session" && !mine.has(now.assignee.id)) throw elsewhere();
      if (holdsOthers(board(), node)) throw holding();
      throw started("Step is under way", "workbench.agent-host.error.step-running");
    };
    /**
     * Writes that hold only while nobody has begun the step. A round may take it up between the look and the write: the board refuses then,
     * what was already moved goes back, and the step is looked at again, which says why it can no longer be changed.
     */
    const whileUnbegun = async (write: (expectedVersion: number) => Promise<unknown>) => {
      for (let left = 3; ; left--) {
        unbegun();
        moved.length = 0;
        try { await write(board().version); return; }
        catch (error) {
          for (const [id, was] of [...moved]) await rewire(id, was).catch(() => undefined);
          if ((error as { code?: unknown }).code !== "TASKBOARD_CONFLICT" || !left) throw error;
        }
      }
    };
    /** Off the list. What waited for it goes on waiting until it is passed on. */
    const cancel = async (note: string) => {
      if (target!.state === "failed") {
        if (holdsOthers(board(), node)) throw holding();
        await runtime.boards.retry({ ...at(), nodeId: node, note, atMs: Date.now(), human: person });
      }
      await whileUnbegun(expectedVersion => runtime.boards.report({ ref, expectedVersion, nodeId: node, by: undefined, human: person, override: true, note, atMs: Date.now(), to: "cancelled" }));
    };
    const takeOff = async (note: string) => { await cancel(note); await pass(node, target!.dependsOn); };
    /** A step of the person's: in the plan it stands in while that goes on, else on the board alone. */
    const stand = async (title: string, step: Omit<Parameters<Runtime["boards"]["add"]>[0]["nodes"][number], "id" | "title">, within: OpenPlan | undefined) => {
      // The next number no step of the person's has had in this plan, also one the list has let go of since.
      const had = within ? [...board().nodes.map(node => canonicalLocalId(within.place, node.id)), ...Object.keys(within.facts ?? {})].map(one => Number(/^user-(\d+)$/u.exec(one ?? "")?.[1] ?? 0)) : [];
      const local = within && `user-${Math.max(0, ...had) + 1}`;
      const id = within ? fullId(within.place, local!) : `user-${randomUUID().slice(0, 12)}`;
      await retrying(() => runtime.boards.add({ ...at(), nodes: [{ id, title, ...step }] }));
      return { id, local };
    };
    const authored = (acceptance?: string): StepFact => ({ kind: "insert", at_ms: Date.now(), insertion: { ...(acceptance ? { acceptance } : {}), author: { kind: "person", actor_id: actor } } });
    const planned = () => {
      if (!plan || !key) throw refused("Step is not in a confirmed plan", "workbench.agent-host.error.step-not-planned");
      if (finished(board(), plan.place, plan.facts, plan.unknown)) throw refused("Plan has ended", "workbench.agent-host.error.step-ended");
      return { plan, key };
    };
    const words = (title: string) => { const text = title.trim(); if (!text) throw agentErrors.plan_input_invalid("Step has no words", { key: "workbench.agent-host.error.step-title" }); return text; };

    switch (change.kind) {
      case "add": {
        const title = words(change.title), root = board().nodes.find(one => isWorkRoot(one, session));
        // It goes last: after the last thing on the list that is still to be done. One that holds others never ends by a report of its own,
        // so what waits for it waits for its last open steps.
        const open = (one: Node): Node[] => { const held = board().nodes.filter(child => child.parent === one.id && child.state !== "cancelled"); return held.length ? held.flatMap(open) : ENDED_CELL.includes(one.state) ? [] : [one]; };
        const last = boardOrder(board()).filter(one => (!one.parent || one.parent === root?.id) && !hostKept(one, session, ref.id)).map(open).filter(steps => steps.length).at(-1) ?? [];
        const around = last[0] && await planOf(last[0].id), within = around && !finished(board(), around.place, around.facts, around.unknown) ? around : undefined;
        // Right before the board takes the step: the supplement may have been taken back while this waited.
        if (change.origin !== undefined) checkOrigin(change.origin, turns());
        const made = await stand(title, { dependsOn: last.filter(one => !last.some(other => other.dependsOn.includes(one.id))).map(one => one.id), ...(root ? { parent: root.id } : {}), onFailure: "block-for-human", assignee: saved.ref,
          ...(change.origin === undefined ? {} : { origins: [{ session, input: change.origin }] }) }, within);
        node = made.id;
        await fact(authored(), made.local, within);
        break;
      }
      case "rename": {
        unbegun();
        const title = words(change.title), before = target!, confirmed = plan?.place.plan.steps.find(step => step.id === key), facts = key ? plan!.facts?.[key] : undefined;
        if (title === (plan ? stepTitle(before, plan.place) : before.title)) return { node, told: false };
        // The new one is there first: the list never runs out of steps meanwhile, which would let on whoever waits for this conversation, and
        // nothing written is lost whatever happens in between. It waits for the old one too, so nobody begins it before that is off.
        const made = await stand(title, { dependsOn: [...before.dependsOn, before.id], ...(before.parent ? { parent: before.parent } : {}), onFailure: before.onFailure, ...(before.assignee ? { assignee: before.assignee } : {}),
          ...(before.origins?.length ? { origins: before.origins } : {}), from: { board: ref.id, node: before.id } }, plan);
        try { await cancel(tryUiText("workbench.agent-host.plan.reworded", { title }) ?? `User reworded this step: ${title}`); }
        catch (error) { await report(made.id, tryUiText("workbench.agent-host.plan.removed") ?? "User took this step off", "cancelled").catch(() => undefined); throw error; }
        await pass(before.id, [made.id], waiting(before.id).filter(id => id !== made.id));
        await rewire(made.id, before.dependsOn);
        await fact({ kind: "remove-scope", at_ms: Date.now() });
        // Only its words changed: what counts as done, and what it was estimated at, stay.
        const acceptance = confirmed?.acceptance ?? facts?.find(one => one.kind === "insert")?.insertion.acceptance;
        const estimate = facts?.filter(one => one.kind === "estimate").at(-1) ?? (confirmed?.story_points === undefined ? undefined : { story_points: confirmed.story_points, reason: confirmed.estimate_reason, source: confirmed.estimate_source ?? "agent" as const });
        await fact(authored(acceptance), made.local);
        if (estimate) await fact({ kind: "estimate", at_ms: Date.now(), story_points: estimate.story_points, ...(estimate.reason ? { reason: estimate.reason } : {}), ...(estimate.source ? { source: estimate.source } : {}) }, made.local);
        if (acceptance) await report(made.id, tryUiText("workbench.agent-host.plan.acceptance", { acceptance }) ?? `Acceptance criteria: ${acceptance}`);
        node = made.id;
        break;
      }
      case "remove": {
        if (target!.state !== "failed" || unsettled) unbegun();
        await takeOff(target!.state === "failed"
          ? noted("workbench.agent-host.plan.removed-failed", "workbench.agent-host.plan.removed-failed-reason", said(change.reason), "User took this failed step off")
          : noted("workbench.agent-host.plan.removed", "workbench.agent-host.plan.removed-reason", said(change.reason), "User took this step off"));
        await fact({ kind: "remove-scope", at_ms: Date.now() });
        break;
      }
      case "order": {
        const first = change.after === null ? undefined : find(change.after, await planOf(change.after));
        await whileUnbegun(async () => {
          if (!first) return rewire(node, []);
          if (["failed", "cancelled"].includes(cell(first.id)!.state)) throw refused("The step to wait for did not succeed", "workbench.agent-host.error.step-never-comes");
          const above = (id: string | undefined): boolean => id !== undefined && (id === first.id || above(cell(id)?.parent));
          if (above(node)) throw refused("Step cannot wait for itself or for what holds it", "workbench.agent-host.error.step-dependencies");
          const before = (id: string, seen = new Set<string>()): boolean => id === node || !seen.has(id) && Boolean(seen.add(id)) && (cell(id)?.dependsOn ?? []).some(dep => before(dep, seen));
          // One that comes before the other today leaves its place first, and what waited for the other now waits for it too.
          const swaps = before(first.id), behind = swaps ? waiting(first.id) : [];
          if (swaps) await pass(node, cell(node)!.dependsOn);
          await rewire(node, [first.id]);
          if (swaps) await pass(first.id, [node], behind.filter(id => id !== node));
        });
        await report(node, first ? tryUiText("workbench.agent-host.plan.waits-for", { title: first.title }) ?? `User: this step comes after "${first.title}"`
          : tryUiText("workbench.agent-host.plan.waits-for-nothing") ?? "User: this step waits for nothing");
        break;
      }
      case "assign": {
        const to = change.to === "me" ? person : saved.ref;
        await whileUnbegun(async expectedVersion => {
          const holder = cell(node)!.assignee;
          if (holder?.kind === to.kind && holder.id === to.id) throw change.to === "me" ? refused("Step already assigned to the person", "workbench.agent-host.error.step-mine") : refused("Step already assigned to this conversation", "workbench.agent-host.error.step-owned");
          await runtime.boards.handOver({ ref, expectedVersion, nodeId: node, from: holder, to, human: person, atMs: Date.now(), note: change.to === "me"
            ? tryUiText("workbench.agent-host.plan.assigned-to-me") ?? "User reassigned this step to themselves"
            : tryUiText("workbench.agent-host.plan.returned-to-session") ?? "User returned this step to this session" });
        });
        break;
      }
      case "resolve": {
        if (target!.assignee?.kind !== "human" || target!.assignee.id !== actor) throw refused("Only the step assignee can report its result", "workbench.agent-host.error.step-claim");
        if (target!.state === "not-started") throw refused("Step prerequisites are incomplete", "workbench.agent-host.error.step-waiting");
        if (ENDED_CELL.includes(target!.state)) throw refused("Cannot report a result on a finished step", "workbench.agent-host.error.step-ended");
        const handling = tryUiText("workbench.agent-host.plan.user-handling") ?? "User started handling";
        if (target!.state === "blocked") await report(node, handling, "ready");
        if (cell(node)!.state === "ready") await report(node, handling, "running");
        await report(node, change.state === "succeeded" ? noted("workbench.agent-host.plan.user-completed", "workbench.agent-host.plan.user-completed-note", said(change.note), "User completed this step") : noted("workbench.agent-host.plan.user-failed", "workbench.agent-host.plan.user-failed-note", said(change.note), "User marked this step failed"), change.state);
        break;
      }
      case "unblock": {
        if (target!.state !== "blocked") throw refused("Step is not blocked", "workbench.agent-host.error.step-not-blocked");
        const note = said(change.note), at_ms = Date.now();
        await report(node, noted("workbench.agent-host.plan.user-decision", "workbench.agent-host.plan.user-decision-note", note, "User decided this step goes on"), "ready", at_ms);
        await fact({ kind: "unblock", at_ms, note: note ?? "", reported: true });
        break;
      }
      case "skip": {
        const reason = said(change.reason), at_ms = Date.now();
        if (target!.state === "failed") {
          const behind = waiting(node);
          if (!behind[0]) throw refused("No dependent step follows the failed step", "workbench.agent-host.error.step-no-next");
          await report(behind[0], noted("workbench.agent-host.plan.bypassed-failed", "workbench.agent-host.plan.bypassed-failed-reason", reason, `User chose to go on past failed step "${target!.title}"`, { title: target!.title }), undefined, at_ms);
          await pass(node, target!.dependsOn, behind);
        } else {
          unbegun();
          await takeOff(noted("workbench.agent-host.plan.user-skipped", "workbench.agent-host.plan.user-skipped-reason", reason, "User skipped"));
        }
        await fact({ kind: "skip", at_ms });
        break;
      }
      case "reconcile": {
        if (!unsettled && !plan) throw refused("Step has no unknown outcome", "workbench.agent-host.error.step-settled");
        const settled = await settle(change.action, said(change.note));
        node = settled.node;
        await fact(settled.fact);
        break;
      }
      case "estimate": {
        const of = planned(), { story_points } = change, reason = said(change.reason), at_ms = Date.now();
        if (story_points !== null && !isValidStoryPoints(story_points)) throw agentErrors.plan_input_invalid("Story point estimate must be positive or null", { key: "workbench.agent-host.error.step-estimate" });
        await report(node, story_points === null ? noted("workbench.agent-host.plan.estimate-cleared", "workbench.agent-host.plan.estimate-cleared-reason", reason, "User cleared the estimate") : noted("workbench.agent-host.plan.estimate-set", "workbench.agent-host.plan.estimate-set-reason", reason, `User updated estimate to ${story_points} points`, { points: String(story_points) }), undefined, at_ms);
        await fact({ kind: "estimate", at_ms, story_points, ...(reason ? { reason } : {}) }, of.key);
        break;
      }
      case "progress": {
        const of = planned(), basis = said(change.basis), at_ms = Date.now();
        if (typeof change.progress !== "number" || !(change.progress >= 0 && change.progress <= 1)) throw agentErrors.plan_input_invalid("Step progress must be between zero and one", { key: "workbench.agent-host.error.step-progress" });
        if (ENDED_CELL.includes(target!.state)) throw refused("Cannot update progress on a finished step", "workbench.agent-host.error.step-ended");
        const percent = Math.min(99, Math.round(change.progress * 100));
        await report(node, noted("workbench.agent-host.plan.progress-updated", "workbench.agent-host.plan.progress-updated-note", basis, `Progress update (${percent}%)`, { percent: String(percent) }), undefined, at_ms);
        await fact({ kind: "progress", at_ms, progress: percent / 100, ...(basis ? { basis } : {}) }, of.key);
        break;
      }
    }
    // The person's own words go as they typed them; what a step is and where it stands now is the board's.
    const concerned = [...new Set([node, ...(target ? [target.id] : []), ...(change.kind === "order" && change.after ? [change.after] : [])])].flatMap(id => cell(id) ?? []);
    const told = await deps.tell(session, hostNote(BOARD_CHANGED, { source: "person", board: ref.id, version: board().version, change,
      steps: concerned.map(one => ({ id: one.id, title: one.title, state: one.state, holder: !one.assignee ? "nobody" : one.assignee.kind === "human" ? "person" : one.assignee.kind === "session" && mine.has(one.assignee.id) ? "you" : "another", after: one.dependsOn })) })).catch(() => false);
    return { node, told };

    /**
     * What the person found of a step whose outcome was unknown: it was done, or it runs again. Every report of one decision is made at
     * one moment, and the last of them records it. A plan's step that had succeeded runs again as a new cell behind the old one.
     */
    async function settle(action: "confirm-done" | "rerun", note: string | undefined): Promise<{ node: string; fact: StepFact }> {
      const step = target!, at_ms = Math.max(Date.now(), ((key && plan?.facts?.[key]?.at(-1)?.at_ms) || 0) + 1);
      if (action === "confirm-done") {
        if (step.state === "cancelled" || step.state === "not-started") throw refused("Cannot confirm an unstarted or skipped step", "workbench.agent-host.error.step-not-executed");
        const start = tryUiText("workbench.agent-host.plan.user-checking-start") ?? "User started reviewing";
        if (step.state === "failed") await runtime.boards.retry({ ...at(), nodeId: step.id, note: start, atMs: at_ms, human: person });
        else if (["needs-reconciliation", "blocked", "waiting"].includes(step.state)) await report(step.id, start, "ready", at_ms);
        if (cell(step.id)!.state === "ready") await report(step.id, tryUiText("workbench.agent-host.plan.user-checking") ?? "User reviewing", "running", at_ms);
        const reported = cell(step.id)!.state === "running";
        if (reported) await report(step.id, noted("workbench.agent-host.plan.user-confirmed", "workbench.agent-host.plan.user-confirmed-note", note, "User confirmed this step is done"), "succeeded", at_ms);
        return { node: step.id, fact: { kind: "confirm-done", at_ms, note: note ?? "", reported } };
      }
      if (step.state === "cancelled") throw refused("Cannot directly rerun a skipped step", "workbench.agent-host.error.step-skipped");
      const again = noted("workbench.agent-host.plan.user-rerun", "workbench.agent-host.plan.user-rerun-note", note, "User chose to run this step again"), done = { kind: "rerun" as const, at_ms, note: note ?? "", reported: true };
      if (step.state === "succeeded") {
        const id = fullId(plan!.place, `rerun--${key}--${stepChain(board(), plan!.place, key!).length}`), behind = waiting(step.id);
        await runtime.boards.add({ ...at(), nodes: [{ id, title: stepTitle(step, plan!.place), ...(step.parent ? { parent: step.parent } : {}), dependsOn: [step.id],
          onFailure: "block-for-human", assignee: step.assignee?.kind === "human" ? step.assignee : saved!.ref }] });
        await report(id, again, undefined, at_ms);
        await pass(step.id, [id], behind);
        return { node: id, fact: done };
      }
      if (step.state === "failed") await runtime.boards.retry({ ...at(), nodeId: step.id, note: again, atMs: at_ms, human: person });
      else {
        if (step.state === "running") await report(step.id, tryUiText("workbench.agent-host.plan.marked-rerun") ?? "Marked for rerun", "needs-reconciliation", at_ms);
        await report(step.id, again, ["not-started", "ready"].includes(step.state) ? undefined : "ready", at_ms);
      }
      return { node: step.id, fact: done };
    }
  };
}

export type BoardChanges = ReturnType<typeof createBoardChanges>;
