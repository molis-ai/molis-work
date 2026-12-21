import { questionAnswer } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentDelegatedWork, AgentRunRef, AgentSubagentCommand, AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentAnswerControl, AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";

export function factualQuestion(question: AgentPendingQuestion, session: string) {
  return question.answerable && question.information?.parent_session === session
    && (question.kind === "text" || question.questions?.every(field => ["text", "number", "date", "datetime"].includes(field.type)
      || (field.type === "choice" && !field.multiple && field.options.length > 0)));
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

export function verifiedAnswer(pending: AgentPendingQuestion, facts: readonly string[], sources: readonly { key: string; text: string }[], unsupported: () => Error) {
  if (!pending.pending_revision || facts.length !== (pending.questions?.length ?? 1)) throw unsupported();
  const basis = facts.map(fact => {
    const source = fact.trim() && sources.find(item => item.text.includes(fact));
    if (!source) throw unsupported();
    return source.key;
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
