import type { AgentSessionView, AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentHost, AgentStartAuthority } from "./index.js";
import { sessionSubagentExecution } from "./subagent-authority.js";
import { deliverSubagentAnswer, factualQuestion, questionInformation, verifiedAnswer } from "./delegation-facts.js";
import { agentErrors } from "./errors.js";

const stale = () => agentErrors.collaboration_unknown("Original subtask question is unavailable", { key: "workbench.prologue.error.subtask-changed" });
const unsupported = () => agentErrors.answer_invalid("A fact must come from the original instruction or this assignment", { key: "common.error.invalid" }, { reason: "delegateFacts" });

/** Fixed-tool sessions can answer just the live information requests in their own background wake.
 * Only expose question data to the model. The Host keeps the receipts and verifies each proposed quote. */
export async function childInformation(host: AgentHost, authority: AgentStartAuthority, session: AgentSessionView,
  parts: readonly AgentSubagentReturn[]) {
  const { session_id, runtime_id } = session.session;
  const adapter = host.adapter(runtime_id), port = adapter.subagents;
  const candidates = port?.questionCandidates?.(session_id);
  if (!candidates?.length || !port?.conversation || !port.command || !port.assertCurrent || !port.admission) return;
  const requests = (await Promise.all(parts.map(async ({ parent_run: parent, child_run: child, subagent_id: id }) => {
    if (parent.session_id !== session_id || !candidates.some(c => c.subagent_id === id && c.parent_run.run_id === parent.run_id)) return [];
    const view = await port.conversation!(parent, id);
    const questions = view.questions.filter(question => factualQuestion(question, session_id));
    if (!questions.length) return [];
    port.assertCurrent!(parent, id, child);
    const origin = await adapter.read(parent);
    const initial = origin.original_input;
    const sources = [
      ...(initial?.written_by === "person" && initial.ref.session_id === session_id
        ? [{ key: "instruction/" + parent.run_id, text: initial.text }] : []),
      { key: "brief/" + child.run_id, text: view.child.task },
    ];
    return questions.map(pending => ({ parent, child, id, pending, sources, frozen: origin.frozen }));
  }))).flat();
  if (!requests.length) return;

  const inform: NonNullable<AgentStartExecution["informChild"]> = async (sender, id, pendingId, facts, signal) => {
    const item = requests.find(q => q.id === id && q.pending.pending_id === pendingId);
    if (!item || sender.session_id !== session_id) throw stale();
    const { parent, child, pending, sources, frozen } = item;
    const { answer, basis } = verifiedAnswer(pending, facts, sources, unsupported);
    const execution = sessionSubagentExecution(host, authority, session, frozen);
    const proof = await execution.childSlot?.(child.session_id);
    if (!proof || proof.reservation !== await port.admission!(parent, child)) throw stale();
    const check = () => {
      signal.throwIfAborted();
      proof.assertCurrent();
      execution.assertBeforeDispatch?.();
    };
    check();
    // The command fence checks this attempt through acceptance. Resuming a parked
    // answer changes both the run and the board generation under the SDK's guard.
    port.assertCurrent!(parent, id, child);
    const control = { actor_id: session.owner.actor_id, execution: { ...execution,
      beforeStart: async () => { const verify = await execution.beforeDispatch?.(); verify?.(); check(); },
      assertBeforeStart: check,
    } };
    const fromParent = { run: sender, basis: [...new Set(basis)].join(",") };
    const result = await deliverSubagentAnswer(child, answer, command =>
      port.command!(parent, id, command, command.kind === "answer" ? { ...control, fromParent } : control));
    if (result.state === "not-applied" && result.problems) throw unsupported();
    if (result.state === "not-applied") throw stale();
    if (result.state === "unknown") throw agentErrors.collaboration_unknown("Subtask answer delivery needs verification", { key: "workbench.prologue.error.subtask-changed" });
    return { basis };
  };
  return { inform, works: requests.map(q => ({ work_id: q.id, information: questionInformation(q.pending) })) };
}
