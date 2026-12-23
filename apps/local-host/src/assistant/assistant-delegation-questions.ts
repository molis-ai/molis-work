import { factualQuestion, questionInformation, verifiedAnswer } from "@molis-ai/molis-work-service-agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { DelegationPorts } from "./assistant-delegation.js";
import type { StoredRound, StoredWork } from "./assistant-store.js";
import { assistantErrors, delegationError } from "./assistant-errors.js";
import { RUNTIME, workPartition } from "./assistant-service-shared.js";

const stale = () => assistantErrors.stale("Original assignment or question changed", { key: "workbench.assistant.error.question-changed" });
/** What a round keeps to say this question was handed to it, beside the endings (`StoredRound.delivered_delegations`). */
export const questionReceipt = (question: { readonly pending_id: string }) => "question:" + question.pending_id;
/** Everything the work's rounds were handed. Only a receipt says so: a question can come between a round's start and its materials. */
export const handedTo = (rounds: readonly StoredRound[]) => new Set(rounds.flatMap(round => round.delivered_delegations ?? []));
export const unsupportedFact = () => delegationError("scope", "delegateFacts", "Use an exact fact from the assignment or ask the person for the missing information", { key: "common.error.forbidden" });

/** Only retrieve a question from the run that is still waiting on this assignment. */
export async function delegatedQuestion(ports: DelegationPorts, host: AgentHost, parent: StoredWork, child: StoredWork) {
  if (!parent.session_id || child.executor.kind !== "assistant" || child.archived || child.delegated_by?.taken_back_at
    || child.delegated_by?.taskboard_id !== parent.taskboard_id || workPartition(child) !== workPartition(parent)) return;
  const latest = await ports.latestRun(host, child);
  if (!latest?.awaiting_input.length) return;
  const run = await host.adapter(RUNTIME).read(latest.ref);
  const pending = run.awaiting_input.find(question => factualQuestion(question, parent.session_id!));
  if (!pending?.information) return;
  return { run, pending, information: questionInformation(pending) };
}

/** Data already entrusted to this part, and the original instruction.
 * A model may choose a passage, but cannot introduce a new source, an approval, or a reference to another project. */
function evidence(ports: DelegationPorts, parent: StoredWork, child: StoredWork) {
  const sources: Array<{ key: string; text: string }> = [];
  for (const round of ports.store.rounds(parent.work_id)) {
    if (round.written_by || round.run_id !== child.delegated_by?.instruction_run) continue;
    sources.push({ key: "instruction/" + round.run_id, text: round.text });
  }
  for (const round of ports.store.rounds(child.work_id)) {
    if (round.written_by !== "assistant") continue;
    sources.push({ key: "brief/" + round.run_id, text: round.text });
    for (const item of round.materials) if (item.kind === "text" && item.text) {
      sources.push({ key: "material/" + round.run_id + "/" + item.material_id, text: item.text });
    }
  }
  return sources;
}

export async function supplyFacts(ports: DelegationPorts, host: AgentHost, parent: StoredWork, child: StoredWork,
  pendingId: string, facts: readonly string[], guard: () => void) {
  const original = await delegatedQuestion(ports, host, parent, child);
  const sender = await ports.latestRun(host, parent);
  if (!original || original.pending.pending_id !== pendingId || !sender || sender.phase !== "running" || !ports.answer) throw stale();
  const { run, pending } = original;
  const sources = evidence(ports, parent, child);
  const { basis, answer } = verifiedAnswer(pending, facts, sources, unsupportedFact);
  const assertBeforeStart = () => {
    guard();
    if (ports.store.rounds(parent.work_id).at(-1)?.run_id !== sender.ref.run_id
      || ports.store.rounds(child.work_id).at(-1)?.run_id !== run.ref.run_id) throw stale();
  };
  assertBeforeStart();
  const input = { run_id: run.ref.run_id, ...answer };
  await ports.answer(child.work_id, input, { assertBeforeStart }, undefined, { run: sender.ref, basis: [...new Set(basis)].join(",") });
  return { basis };
}
