import { createHash } from "node:crypto";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, assistantStateUnknown, assistantUnderWay, requiredHandoffFact, type AssistantHandoffChoice, type AssistantHandoffFact, type AssistantHandoffPreview, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { isTerminalAgentPhase, type AgentActionReviewControl, type AgentBoardTask, type AgentBoardTaskState, type AgentHandoffWrite, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { inAssistantWorkEffect, stopOriginalRun } from "./assistant-work-permissions.js";
import { assistantErrors } from "./assistant-errors.js";
import { describeReview, shownInQueue } from "./assistant-present.js";
import type { AssistantService } from "./assistant-service.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { RUNTIME, sessionRef, workPartition } from "./assistant-service-shared.js";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const changed = () => assistantErrors.stale("Review the latest handoff facts", { key: "workbench.handoff.changed" });

// A failed step is still to be done; one the AI put down reads the same here, and the person can leave it out of the handoff.
const OPEN_STEP: ReadonlySet<AgentBoardTaskState> = new Set(["queued", "running", "waiting", "held", "checking", "failed"]);

/**
 * The unfinished steps the AI wrote on this conversation's board and that are still this conversation's to do, however deep they sit.
 * One a person, a sub-task, another conversation or another tool holds is theirs to finish.
 */
export const openSteps = (tasks: readonly AgentBoardTask[]) => tasks.filter(({ title_from, state, holder }) => title_from === "ai" && OPEN_STEP.has(state)
  && (!holder || holder.kind === "role" || holder.kind === "session" && holder.relation === "self")).map(task => task.title);

const busy = () => assistantErrors.busy("The source session has not settled", { key: "workbench.handoff.busy" });

const owner = (work: StoredWork) => ({ actor_id: work.actor_id, project_id: workPartition(work), plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID });

/** The page and the next round read the same SDK outcomes. Only the operation titles belong to Work. */
export async function handoffChecks(work: StoredWork, host: AgentHost) {
  const lifecycle = host.adapter(RUNTIME).sessionLifecycle;
  if (!lifecycle?.readHandoffWrites) throw assistantErrors.unsupported("Cannot read original writes", { key: "common.error.unavailable" });
  const writes = await lifecycle.readHandoffWrites(sessionRef(work), owner(work));
  const checks = work.handoff?.checks;
  if (writes.length !== checks?.length) throw changed();
  return writes.map(({ effect_id, state }, index) => {
    const check = checks[index];
    if (check?.effect_id !== effect_id) throw changed();
    return { title: check.title, state };
  });
}

// If the SDK was busy after withdrawal, retry from the same receipts. They confer no new authority.
function handoffReviews(view: AssistantWorkView) {
  const last = view.rounds.at(-1);
  return [...view.reviews, ...(view.withdrawn_reviews ?? []).filter(row => row.run_id === last?.run_id)]
    .sort((left, right) => left.review_id.localeCompare(right.review_id));
}

/** Use only attributed inputs, answered questions, effects and the unfinished steps of the conversation's board. No generated history digest. */
export function handoffFacts(view: AssistantWorkView, originals: ReadonlySet<string>, unknown: readonly string[], open: readonly string[]): AssistantHandoffFact[] {
  const facts: AssistantHandoffFact[] = [];
  const corrections = new Map<string, AssistantHandoffFact>();
  const put = (kind: AssistantHandoffFact["kind"], text: string) => {
    if (text && !facts.some(item => item.kind === kind && item.text === text)) facts.push({ kind, text });
  };
  for (const item of view.handoff ?? []) {
    if (item.kind === "todo") continue;
    // Only the current conversation's live receipts can require a new decision or check.
    put(item.kind === "approval" || item.kind === "unknown" ? "history" : item.kind, item.text);
  }
  // Corrections point to a specific ledger input. Never reintroduce the amended wording as a separate goal.
  const superseded = new Set<string>();
  for (const round of view.rounds) for (const { steer } of round.turns) {
    if (steer?.about && steer.state !== "withdrawn" && (steer.source === "person" || steer.original?.source === "person"))
      superseded.add(steer.about);
  }
  for (const round of view.rounds) {
    if (originals.has(round.run_id)) put(facts.some(item => item.kind === "request") ? "later" : "request", round.text);
    for (const turn of round.turns) {
      const input = turn.steer;
      if (!input || superseded.has(input.id) || input.state === "withdrawn" || !(input.source === "person" || input.original?.source === "person")) continue;
      const text = input.original?.text ?? turn.text;
      if (input.about) corrections.set(input.about, { kind: "correction", text });
      else put("later", text);
    }
    for (const action of round.activity) {
      if (action.state !== "completed") continue;
      if (action.verb === "file-change") put("file", action.target);
      if (action.verb === "ask" && action.answer) put("decision", action.answer);
    }
  }
  for (const review of handoffReviews(view)) facts.push({ kind: "approval", text: review.summary });
  // Two different writes can have the very same title. Only SDK dispatches need a check.
  for (const text of unknown) facts.push({ kind: "unknown", text });
  // While the latest round carries a correction, the steps on the board can still be the ones it corrects.
  if (!view.rounds.at(-1)?.turns.some(turn => turn.steer?.about && turn.steer.state !== "withdrawn")) for (const step of open) put("todo", step);
  return [...corrections.values(), ...facts];
}

export function selectHandoff(preview: AssistantHandoffPreview, choice: AssistantHandoffChoice) {
  if (choice.revision !== preview.revision) throw changed();
  if (!Array.isArray(choice.omit) || choice.omit.some(i => !Number.isSafeInteger(i) || !preview.facts[i] || requiredHandoffFact(preview.facts[i]!)))
    throw assistantErrors.invalid("Invalid selection of optional facts", { key: "common.error.invalid" });
  const omit = new Set(choice.omit);
  return preview.facts.filter((_, index) => !omit.has(index));
}

function operationTitle(host: AgentHost, view: AssistantWorkView, write: AgentHandoffWrite): string {
  // The original review keeps the provider, action and target even for a finished child run.
  const review = write.review_id && host.reviews.get(write.review_id);
  if (review && review.run?.run_id === write.run_id) {
    const doc = review.document;
    if (doc.kind === "tool-operation") return describeReview(doc).summary;
    if (doc.kind === "mcp") return doc.server + " · " + doc.tool;
    if (doc.kind === "text-edit") return readWorkbenchText("workbench.assistant-process.file-change.bare") + " · " + doc.target_path;
    if (doc.kind === "command") return readWorkbenchText("workbench.assistant-process.command.bare") + " · " + doc.command;
  }
  const action = view.rounds.find(row => row.run_id === write.run_id)?.activity.find(one => one.call_id === write.call_id);
  if (!action?.target) return write.summary;
  if (action.verb === "change") return action.target; // provider and human action title
  const tool = action.verb === "file-change" ? readWorkbenchText("workbench.assistant-process.file-change.bare")
    : action.verb === "command" ? readWorkbenchText("workbench.assistant-process.command.bare") : write.summary;
  return tool === action.target ? tool : tool + " · " + action.target;
}

export interface SessionTransfer {
  readonly checking: boolean;
  withdraw?(host: AgentHost, adapter: AgentRuntimeAdapter, control: AgentActionReviewControl): Promise<StoredWork | undefined>;
  commit(adapter: AgentRuntimeAdapter, control: AgentActionReviewControl, remember: (selection: NonNullable<StoredWork["handoff_preview"]>) => void): Promise<void>;
}

export class AssistantHandoff {
  constructor(private readonly store: AssistantStore, private readonly actor: string, private readonly host: () => Promise<AgentHost>,
    private readonly source: Pick<AssistantService, "read" | "rounds" | "continuations">,
    private readonly archive: (id: string, control: AgentActionReviewControl, transfer?: SessionTransfer) => Promise<unknown>) {}

  private work(id: string, project: string) {
    const work = this.store.get(this.actor, id);
    if (!work.session_id || workPartition(work) !== project || work.executor.kind !== "assistant" || work.reply_target || work.delegated_by)
      throw assistantErrors.scope("Choose an Assistant conversation in this project", { key: "common.error.forbidden" });
    return work;
  }

  async preview(id: string, project: string): Promise<AssistantHandoffPreview> {
    return (await this.snapshot(id, project)).preview;
  }

  private async snapshot(id: string, project: string) {
    const work = this.work(id, project);
    const host = await this.host(), lifecycle = host.adapter(RUNTIME).sessionLifecycle;
    if (!lifecycle?.handoffWrites) throw assistantErrors.unsupported("Session handoff unavailable", { key: "common.error.unavailable" });
    // A late receipt can change both the revision and the positions in omit. Only the SDK's archive permits replay.
    if (work.handoff_preview && !work.archived && (await lifecycle.read(sessionRef(work))).view.state === "archived") {
      return { ...work.handoff_preview, reviews: [], run_id: undefined, writes: undefined };
    }
    const view = await this.source.read(id);
    let before = view.earlier_rounds;
    while (before) {
      const page = await this.source.rounds(id, before);
      view.rounds.unshift(...page.rounds);
      before = page.earlier_rounds;
    }
    const originals = new Set(this.store.rounds(id).filter(row => !row.written_by && !row.opening && !row.handover).map(row => row.run_id));
    const prior = new Map(work.handoff?.checks.map(check => [check.effect_id, check.title]));
    const writes = await lifecycle.handoffWrites(sessionRef(work));
    const checks = writes.map(write => ({ effect_id: write.effect_id, title: prior.get(write.effect_id) ?? operationTitle(host, view, write) }));
    const board = await host.adapter(RUNTIME).conversationBoard?.read(sessionRef(work));
    const facts = handoffFacts(view, originals, checks.map(check => check.title), openSteps(board?.tasks ?? []));
    const state = view.work.state;
    const last = view.rounds.at(-1), children = view.sdk_subtasks;
    const reviews = view.reviews.map(({ review_id, version }) => ({ review_id, version }));
    const step = work.step_gate && work.step_gate.run_id === last?.run_id && reviews.length === 1 && reviews[0]?.review_id === work.step_gate.id;
    const canWithdraw = state === "waiting-review" && last && !last.awaiting_input.length &&
      (step ? last.phase !== "unknown" && isTerminalAgentPhase(last.phase) :
        last.phase === "awaiting-review" && reviews.length > 0 && view.reviews.every(row => row.kind !== "next-step" &&
          row.run_id === last.run_id && row.decisions.reject.available));
    const revision = digest([work.session_id, last?.run_id, facts, writes.map(w => [w.run_id, w.effect_id, w.revision]), handoffReviews(view).map(row => [row.review_id, row.version])]);
    const checking = writes.length > 0;
    const blocked = work.archived || assistantStateUnknown(state) || (assistantUnderWay(state) && !canWithdraw && !(checking && state === "needs-check")) ||
      !!view.queued_inputs?.some(shownInQueue) || !!view.scheduled?.some(item => item.enabled) || !!view.delegated?.some(child => assistantUnderWay(child.state)) ||
      !!children && ("error" in children || children.children.some(child => child.state === "running")) ||
      view.rounds.some(row => row.phase === "unknown" || row.phase === "reconcile-required" && !row.ended_at);
    return { preview: { facts, revision, busy: blocked }, reviews, run_id: last?.run_id, writes, checks };
  }

  async check(id: string, project: string, index: unknown, caller: AgentActionReviewControl) {
    const work = this.work(id, project);
    if (typeof index !== "number" || !Number.isSafeInteger(index) || work.archived) throw changed();
    const check = work.handoff?.checks[index];
    if (!check) throw changed();
    const adapter = (await this.host()).adapter(RUNTIME), lifecycle = adapter.sessionLifecycle;
    if (!lifecycle?.checkHandoffWrite) throw assistantErrors.unsupported("Cannot check original dispatch", { key: "common.error.unavailable" });
    const state = await inAssistantWorkEffect(adapter, caller, () => lifecycle.checkHandoffWrite!(sessionRef(work), owner(work), check.effect_id));
    caller.assertCurrent();
    const current = this.work(id, project), handoff = current.handoff;
    if (!handoff || current.archived || handoff.checks[index]?.effect_id !== check.effect_id) throw changed();
    return { state };
  }

  async start(id: string, project: string, choice: AssistantHandoffChoice, caller: AgentActionReviewControl) {
    const work = this.work(id, project);
    const key = digest([id, choice.revision, choice.omit]);
    let next = this.store.successor(this.actor, id);
    if (next) {
      if (next.handoff?.key !== key || workPartition(next) !== project) throw changed();
      if (!work.archived) await this.archive(id, caller);
      return { work_id: next.work_id };
    }
    const { preview, reviews, run_id, writes, checks } = await this.snapshot(id, project);
    const facts = selectHandoff(preview, choice);
    if (preview.busy) throw busy();
    const title = work.title;
    let revision = work.revision;
    const withdraw: SessionTransfer["withdraw"] = async (host, adapter, control) => {
      if (!adapter.sessionLifecycle?.handoff || !adapter.withEffect) throw assistantErrors.unsupported("Session handoff unavailable", { key: "common.error.unavailable" });
      const fresh = await this.preview(id, project);
      if (fresh.busy || fresh.revision !== preview.revision || !run_id || this.work(id, project).revision !== work.revision) throw changed();
      const note = readWorkbenchText("workbench.handoff.withdrawn");
      if (work.step_gate) {
        await control.beforeEffect();
        if (work.step_gate.path === "continuation") await this.source.continuations.withdraw(work, note, control);
        control.assertCurrent();
        const updated = this.source.continuations.stepGate.withdrawForHandoff(work);
        revision = updated.revision;
        return updated;
      }
      const run = { session_id: work.session_id!, run_id };
      // Denial can wake the model. Hold the original round before delivering any of its decisions.
      await inAssistantWorkEffect(adapter, control, () => adapter.control(run, { kind: "pause" }));
      const results = await host.reviews.respondMany({ actor_id: this.actor, submission_id: key,
        items: reviews.map(row => ({ ...row, decision: "reject", note })) }, {
        withdrawForHandoff: true,
        beforeEffect: async () => { await control.beforeEffect(); },
        assertCurrent: request => {
          control.assertCurrent();
          if (request.project_id !== project || request.run?.session_id !== run.session_id || request.run.run_id !== run_id) throw changed();
        },
      });
      if (results.some(row => !("receipt" in row) || row.receipt.status !== "rejected" || row.receipt.delivery_error || row.receipt.decision_save_error)) throw changed();
      await stopOriginalRun(adapter, run, control);
      return undefined;
    };
    const commit: SessionTransfer["commit"] = async (adapter, control, remember) => {
      const lifecycle = adapter.sessionLifecycle;
      if (!lifecycle?.handoff || !adapter.withEffect) throw assistantErrors.unsupported("Session handoff unavailable", { key: "common.error.unavailable" });
      const current = this.work(id, project);
      if (current.session_id !== work.session_id || current.revision !== revision) throw changed();
      if (writes) {
        const fresh = await this.preview(id, project);
        if (fresh.busy || fresh.revision !== preview.revision) throw changed();
        await control.beforeEffect();
        remember({ preview, checks });
      }
      const session = await adapter.withEffect({ beforeEffect: async () => { await control.beforeEffect(); }, assert_current: control.assertCurrent },
        () => lifecycle.handoff!(sessionRef(work), key, title, writes)).catch(error => {
          if (error?.code === "SESSION_HANDOFF_BUSY") throw busy();
          throw error;
        });
      // Record the SDK's acceptance even if the browser disconnects. A retry uses the same permanent successor.
      if (session.checkFirst.length !== checks.length || session.checkFirst.some((id, i) => id !== checks[i]?.effect_id)) throw changed();
      next = this.store.create({ actor_id: this.actor, title, origin: null, scope: work.scope.project_id,
        character: work.character, ask_each_step: work.ask_each_step,
        project_ref: work.project_ref, scope_title: work.scope_title, work_item_id: work.work_item_id,
        handoff: { source: id, key, session_id: session.session_id, facts: facts.filter(item => item.kind !== "unknown"), checks } });
    };
    await this.archive(id, caller, { commit, checking: checks.length > 0, ...(reviews.length ? { withdraw } : {}) });
    if (!next) throw changed();
    return { work_id: (next as StoredWork).work_id };
  }
}
