import { questionAnswer } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentDelegatedWork, AgentRunRef, AgentSessionView, AgentStartExecution, AgentSubagentCommand, AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type AgentAnswerControl, type AgentPendingQuestion, askedForFacts } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentHost, AgentStartAuthority } from "./index.js";
import { sessionSubagentExecution } from "./run-start.js";
import { agentErrors } from "./errors.js";

export function factualQuestion(question: AgentPendingQuestion, session: string) {
  return question.answerable && question.information?.parent_session === session && askedForFacts(question);
}

/** Describe the question as frozen by the child, including whether verbatim free text is allowed. */
export function questionInformation(pending: AgentPendingQuestion): NonNullable<AgentDelegatedWork["information"]> {
  const choices = pending.questions?.flatMap((item, field) => item.type === "choice"
    ? [{ field, labels: item.options.map(option => option.label), allow_other: item.allow_other }] : []);
  return { pending_id: pending.pending_id, prompt: pending.prompt,
    ...(pending.questions && { fields: pending.questions.map(({ prompt, type, min, max, integer, unit }) =>
      ({ prompt, type, min, max, integer, unit })) }),
    ...(choices?.length && { choices }) };
}

/** Compare the signed decimal accepted by the card with the digits actually sent, even for exponential JSON numbers. */
function exactDecimal(fact: string, value: number) {
  // The card has already accepted only a decimal literal and ruled out unsafe or rounded integers.
  if (Number.isInteger(value)) return true;
  const [whole, fraction = ""] = fact.trim().replace(/^[+-]/, "").split(".");
  const digits = whole + fraction;
  const first = digits.search(/[1-9]/);
  const [mantissa, power] = Math.abs(value).toExponential().split("e");
  return whole!.length - first - 1 === Number(power) && digits.slice(first).replace(/0+$/, "") === mantissa!.replace(".", "");
}

/**
 * Whether `text` says `fact` itself, not a slice of another number: 「250」 is not in 「1,250」, nor 「5」 in 「-5」 or 「5.2」. Only
 * a veto (decision 90): a passage it lets through is still the person's words as they stand.
 */
function quoted(text: string, fact: string): boolean {
  for (let at = text.indexOf(fact); at >= 0; at = text.indexOf(fact, at + 1)) {
    const before = text.slice(Math.max(0, at - 2), at), after = text.slice(at + fact.length, at + fact.length + 2);
    const cutStart = /^\d/.test(fact) && /(\d[.,]?|(^|\D)[-−])$/.test(before), cutEnd = /\d$/.test(fact) && /^[.,]?\d/.test(after);
    if (!cutStart && !cutEnd) return true;
  }
  return false;
}

/** What an answer rests on where whoever gives it settled it itself (`AgentDelegation.decides`). */
const DECIDED = "decision";

/** `decides`: what none of the sources says may be settled by whoever answers. */
export function verifiedAnswer(pending: AgentPendingQuestion, facts: readonly string[], sources: readonly { key: string; text: string }[], unsupported: () => Error, decides?: boolean) {
  if (!pending.pending_revision || facts.length !== (pending.questions?.length ?? 1)) throw unsupported();
  const basis = facts.map(fact => {
    const source = fact.trim() && sources.find(item => quoted(item.text, fact));
    if (!source && !(decides && fact.trim())) throw unsupported();
    return source ? source.key : DECIDED;
  });
  const answer = { pending_id: pending.pending_id, pending_revision: pending.pending_revision,
    ...(pending.questions ? { answers: pending.questions.map((field, index) => {
      const fact = facts[index]!;
      if (field.type === "number") {
        // Use the card's decimal parser. A rounded value is not evidence for a different quantity.
        const parsed = questionAnswer({ [`n${field.index}`]: fact });
        const item = parsed && "answers" in parsed && parsed.answers[0];
        if (!item || !("value" in item) || typeof item.value !== "number" || !exactDecimal(fact, item.value)) throw unsupported();
        return { question: field.index, value: item.value };
      }
      if (field.type !== "choice") return { question: field.index, value: fact };
      const matches = field.options.filter(option => option.label === fact);
      if (field.multiple || matches.length > 1) throw unsupported();
      if (matches.length === 1) return { question: field.index, indexes: [matches[0]!.index] };
      // Preserve the literal evidence. Never infer an option from a partial label or a default.
      if (field.allow_other) return { question: field.index, indexes: [], other: fact };
      throw unsupported();
    }) } : { text: facts[0]! }) };
  return { answer, basis };
}

/** One receipt for an answer and, only for a parked child, one for the exact resume.
 * A missing resume receipt cannot prove the already accepted answer was refused. */
export async function deliverSubagentAnswer(child: AgentRunRef, answer: Omit<AgentAnswerControl, "kind"> & { pending_revision: number },
  send: (command: AgentSubagentCommand) => Promise<AgentSubagentRequestResult>, personalRequest?: string): Promise<AgentSubagentRequestResult> {
  const request = personalRequest ?? "supply-" + answer.pending_id;
  const result = await send({ kind: "answer", child_run: child, ...answer, request_id: request });
  if (result.state !== "applied" || result.answer_delivery !== "queued") return result;
  const resumed = await send({ kind: "resume-answer", child_run: child, pending_id: answer.pending_id, pending_revision: answer.pending_revision,
    request_id: "resume-" + request });
  return resumed.state === "applied" ? resumed : { state: "unknown" };
}

const stale = () => agentErrors.collaboration_unknown("Original subtask question is unavailable", { key: "workbench.prologue.error.subtask-changed" });
const unsupported = (decides?: boolean) => agentErrors.answer_invalid(decides ? "The answer does not fit what was asked" : "A fact must come from the original instruction or this assignment",
  { key: "common.error.invalid" }, { reason: decides ? "delegateAnswer" : "delegateFacts" });

export type ChildInformation = NonNullable<Awaited<ReturnType<typeof childInformation>>>;

/** Fixed-tool sessions can answer just the live information requests in their own background wake. `decides`: as `AgentDelegation.decides`.
 * Only expose question data to the model. The Host keeps the receipts and verifies each proposed quote. */
export async function childInformation(host: AgentHost, authority: AgentStartAuthority, session: AgentSessionView,
  parts: readonly AgentSubagentReturn[], decides?: boolean) {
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
    return questions.map(pending => ({ parent, child, id, pending, sources, origin }));
  }))).flat();
  if (!requests.length) return;

  const inform: NonNullable<AgentStartExecution["informChild"]> = async (sender, id, pendingId, facts, signal) => {
    const item = requests.find(q => q.id === id && q.pending.pending_id === pendingId);
    if (!item || sender.session_id !== session_id) throw stale();
    const { parent, child, pending, sources, origin } = item;
    const { answer, basis } = verifiedAnswer(pending, facts, sources, () => unsupported(decides), decides);
    const execution = sessionSubagentExecution(host, authority, session, origin);
    const proof = await execution.childSlot?.(child.session_id);
    if (!proof || proof.reservation !== await port.admission!(parent, child)) throw stale();
    const check = () => {
      signal?.throwIfAborted();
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
    if (result.state === "not-applied" && result.problems) throw unsupported(decides);
    if (result.state === "not-applied") throw stale();
    if (result.state === "unknown") throw agentErrors.collaboration_unknown("Subtask answer delivery needs verification", { key: "workbench.prologue.error.subtask-changed" });
    return { basis };
  };
  return { inform, works: requests.map(q => ({ work_id: q.id, information: questionInformation(q.pending) })) };
}
