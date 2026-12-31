import { agentRoundMessages, agentRoundOver, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter, type AgentSubagentCommand, type AgentSubagentControl, type AgentSubagentConversation, type AgentSubagentRequestResult, type AgentSubagentsCapability, type AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_SESSION_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/sessions";
import { refusalWords, savedRefusalWords } from "../adapters/prologue-refusals.js";
import { theirOwn } from "./parts.js";
import type { DispatchConversation } from "./port.js";
import type { PluginDispatches } from "./plugin-scene.js";

/** How a part stands, in the words its page has for a sub-task. What waits for the person is still under way; what they stopped was cancelled. */
const STATE: Readonly<Record<string, AgentSubagentView["state"]>> = { completed: "completed", failed: "failed", stopped: "cancelled", cancelled: "cancelled", withdrawn: "cancelled", "not-started": "failed", "needs-check": "reconcile-required" };

type OutsidePart = Awaited<ReturnType<NonNullable<PluginDispatches["outside"]>["parts"]>>[number];

type Shown = Pick<AgentSubagentsCapability, "list" | "conversation" | "subscribe" | "command" | "checkRequest">;

/** One that another tool does, where the sub-tasks are: what it was handed and what it said last. What it does in between is on that tool's own page, and only a stop goes there from here. */
function outsideView(parent_run: AgentRunRef, { handout: { part_id, node_id, title, role, outside }, state }: OutsidePart, reply: string | undefined): AgentSubagentView {
  const failed = state === "failed" || state === "not-started" ? outside.failed : undefined;
  return { subagent_id: part_id, parent_run: { ...parent_run }, node_id, role_id: role ?? "", role_name: outside.title, ...(outside.session_key ? { works_in: { title: outside.title, session: { kind: EXTERNAL_SESSION_SUBJECT_KIND, id: outside.session_key } } } : {}), execution: "operate", task: title, continuation_task: { status: "unavailable" }, state: STATE[state] ?? "running",
    ...(state === "queued" ? { queued: true as const } : {}), result: reply ?? null, workspace_path: null, child_run: { session_id: part_id, run_id: node_id }, ...(failed ? { error: savedRefusalWords(failed.reason), error_code: failed.reason.code } : {}) };
}

/**
 * The parts a round handed to roles, shown and answered where the sub-tasks of the runtime are (`agent.subagents.*`): a plugin's page has one
 * list and one conversation for both, and nothing to do for either. `native`: the runtime's own, which is asked about everything else.
 */
export function withParts(native: AgentSubagentsCapability | undefined, adapter: AgentRuntimeAdapter, of: PluginDispatches): Shown {
  const handed = async (run: AgentRunRef) => (await of.parts(run.session_id)).filter(({ handout }) => handout.instruction_run === run.run_id);
  const one = async (run: AgentRunRef, id: string) => (await handed(run)).find(({ part }) => part.id === id);
  const there = (part: DispatchConversation) => adapter.readSession({ runtime_id: "prologue", session_id: part.id });
  /** The part's own rounds. In another plugin the person goes on in the same conversation for themselves, and whoever handed the part out is shown none of that (`theirOwn`). */
  const runs = async (part: DispatchConversation) => {
    const boards = adapter.collaboration?.boards;
    await boards?.handouts.load(part.id);
    return Promise.all((await there(part)).runs.filter(run => !boards || !theirOwn(boards, part.id, run.run_id)).map(run => adapter.read(run)));
  };

  const view = (parent_run: AgentRunRef, { part, handout, state, title, works_in }: Awaited<ReturnType<typeof handed>>[number], rounds: readonly AgentRunView[]): AgentSubagentView => {
    const latest = rounds.at(-1), said = latest?.turns.filter(turn => turn.kind === "assistant" && turn.text.trim()).at(-1), task = rounds[0]?.original_input?.text ?? handout.pending?.brief ?? handout.title;
    return { subagent_id: part.id, parent_run: { ...parent_run }, node_id: handout.node_id, role_id: handout.role ?? latest?.frozen.role_id ?? "", ...(title ? { role_name: title } : {}), ...(works_in ? { works_in } : {}), execution: latest?.frozen.execution ?? "read-only",
      task, continuation_task: { status: "available", text: task }, state: STATE[state] ?? "running", ...(state === "queued" ? { queued: true as const } : {}), result: said?.text ?? null, workspace_path: null,
      // One whose turn has not come is named by the step it waits on, so it can be stopped like any other.
      child_run: latest?.ref ?? { session_id: part.id, run_id: handout.node_id },
      ...(latest ? { activity: latest.activity, usage: latest.usage, host_tools: latest.frozen.host_tools } : {}),
      ...(latest?.stop_reason ? { error: latest.stop_reason } : {}), ...(latest?.error_code ? { error_code: latest.error_code } : {}), ...(latest?.stop_category ? { stop_category: latest.stop_category } : {}), ...(latest?.model_failure ? { model_failure: latest.model_failure } : {}),
      // What it was handed last could not be started: that is what the person is told, not how a round before ended.
      ...(state === "not-started" && handout.unstarted?.failure ? { error: savedRefusalWords(handout.unstarted.failure), error_code: handout.unstarted.failure.code } : {}) };
  };
  const conversation = async (run: AgentRunRef, found: Awaited<ReturnType<typeof handed>>[number]): Promise<AgentSubagentConversation> => {
    const rounds = await runs(found.part), latest = rounds.at(-1);
    return { child: view(run, found, rounds), messages: agentRoundMessages(rounds), phase: latest?.phase ?? "running", questions: latest && !agentRoundOver(latest) ? [...latest.awaiting_input] : [], approvals: await of.approvals(latest?.ref) };
  };
  const { outside } = of, handedOutside = async (run: AgentRunRef) => (await outside?.parts(run.session_id) ?? []).filter(({ handout }) => handout.instruction_run === run.run_id);
  const oneOutside = async (run: AgentRunRef, id: string) => id.startsWith("x-") ? (await handedOutside(run)).find(({ handout }) => handout.part_id === id) : undefined;
  const viewOutside = async (run: AgentRunRef, part: OutsidePart) => outsideView(run, part, (await outside!.viewIn(run.session_id, part.handout.part_id)).reply);
  const result = async (run: AgentRunRef, id: string, request: string): Promise<AgentSubagentRequestResult | undefined> => {
    const found = await one(run, id), started = found && (await runs(found.part)).find(round => round.original_input?.ref.input_id === request);
    return started && { state: "applied", run: started.ref };
  };
  const command = async ({ part }: { part: DispatchConversation }, input: AgentSubagentCommand, control: AgentSubagentControl): Promise<AgentSubagentRequestResult> => {
    const check = () => { control.execution.assertBeforeStart?.(); }, latest = (await runs(part)).at(-1);
    const gone = (key: string): AgentSubagentRequestResult => ({ state: "not-applied", reason: refusalWords(key) });
    await control.execution.beforeStart?.();
    const effect = { beforeEffect: async () => { await control.execution.beforeStart?.(); }, assertCurrent: check };
    if (input.kind === "stop") { await of.stop(part, effect, control.by_person === true); return { state: "applied", run: input.child_run }; }
    if (!latest || latest.ref.run_id !== input.child_run.run_id) return gone("workbench.prologue.error.subtask-changed");
    if (input.kind === "answer") {
      const { request_id: _request, child_run, ...answer } = input;
      try { return { state: "applied", run: await of.answer(part, child_run, answer, check, control.fromParent), answer_delivery: "delivered" }; }
      catch (error) {
        // The question is closed, or this is no answer to it: the person is told which, and nothing was sent.
        if (!(error instanceof ActionError) || !["agent.answer_invalid", "agent.pending_not_open"].includes(error.code)) throw error;
        return { state: "not-applied", reason: refusalWords(error.text_key ?? "common.agent.question.closed"), ...("problems" in error ? { problems: error.problems as never } : {}) };
      }
    }
    if (input.kind === "send") {
      if (agentRoundOver(latest) || !adapter.inputs) return gone("workbench.prologue.error.subtask-ended");
      const receipt = await adapter.inputs.send(latest.ref, { text: input.text, key: input.request_id, require_running: true }, check);
      return { state: "applied", run: latest.ref, input_id: receipt.input_id };
    }
    if (input.kind !== "continue" && input.kind !== "retry") return gone("workbench.prologue.error.budget-unavailable");
    const { latest_run } = await there(part);
    if (latest_run && !agentRoundOver(latest_run)) return gone("workbench.prologue.error.subtask-busy");
    // The person goes on with it, in their own words or with what it was handed.
    return { state: "applied", run: await of.goOnFor(part, { request_id: input.request_id, ...(input.kind === "continue" ? { text: input.text } : {}) }, effect) };
  };
  return {
    list: async run => [...await native?.list(run) ?? [], ...await Promise.all((await handed(run)).map(async found => view(run, found, await runs(found.part)))), ...await Promise.all((await handedOutside(run)).map(part => viewOutside(run, part)))],
    conversation: async (run, id) => {
      const elsewhere = await oneOutside(run, id);
      if (elsewhere) { const child = await viewOutside(run, elsewhere); return { child, messages: [], phase: child.state === "completed" ? "completed" : child.state === "failed" ? "failed" : child.state === "cancelled" ? "cancelled" : "running", questions: [], approvals: [] }; }
      const found = await one(run, id); return found ? conversation(run, found) : native!.conversation!(run, id); },
    async subscribe(run, changed) {
      const off = await native?.subscribe?.(run, changed), ids = new Set((await handed(run)).map(({ part }) => part.id)), leave = of.watch(id => { if (ids.has(id)) changed(); });
      return () => { leave(); off?.(); };
    },
    async command(run, id, input, control) {
      if (await oneOutside(run, id)) {
        if (input.kind !== "stop") return { state: "not-applied", reason: refusalWords("workbench.prologue.error.subtask-changed") };
        await outside!.stop(run, id, { beforeEffect: async () => { await control.execution.beforeStart?.(); }, assertCurrent: () => { control.execution.assertBeforeStart?.(); } }, control.by_person === true ? control.actor_id : undefined);
        return { state: "applied", run: input.child_run };
      }
      const found = await one(run, id);
      if (!found) return native!.command!(run, id, input, control);
      // The same request is done once: a page that lost the answer asks again.
      const key = JSON.stringify([id, input.request_id]), before = of.requests.get(key);
      if (before) return before;
      const doing = result(run, id, input.request_id).then(done => done ?? command(found, input, control));
      of.requests.set(key, doing);
      doing.catch(() => of.requests.delete(key));
      return doing;
    },
    async checkRequest(run, id, request, actor) {
      if (await oneOutside(run, id)) return { state: "unknown" };
      if (!await one(run, id)) return native!.checkRequest!(run, id, request, actor);
      return await of.requests.get(JSON.stringify([id, request])) ?? await result(run, id, request) ?? { state: "unknown" };
    },
  };
}
