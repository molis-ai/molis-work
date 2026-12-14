import type { AgentPendingQuestion, AgentQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";

/**
 * A question that closed before it was answered (it expired, or the Host restarted while it waited), asked again
 * (specs/ai-interaction-experience D5): the person presses 「请 AI 重新问」 and a new round starts, carrying what they had
 * written on the card. The Assistant and Coding both build that round's material here, from the closed question the run
 * still holds and the draft the surface kept, so the model sees one form wherever the question was asked.
 *
 * The event names the request without impersonating a personal statement. The Agent Host selects the registered
 * re-ask rule from the typed start option. Only recognized fields of the saved card travel, in full, as untrusted data.
 */
export const QUESTION_REASK = Object.freeze({
  task: JSON.stringify({ source: "reask" }),
  title: "Unsubmitted answer draft",
});

const words = (value: unknown): string => typeof value === "string" ? value.trim() : "";

/** One question's draft, in words: what the person picked or wrote, or nothing. */
function draftOf(item: AgentQuestion, draft: Record<string, unknown>) {
  const field = `${({ text: "t", number: "n", date: "d", datetime: "w", reference: "r" } as Record<string, string>)[item.type] ?? "q"}${item.index}`;
  const value = draft[field];
  if (field.startsWith("q")) {
    const held = value && typeof value === "object" && !Array.isArray(value) ? value as { picked?: unknown; other?: unknown } : { picked: value };
    const picked = (Array.isArray(held.picked) ? held.picked : typeof held.picked === "string" ? [held.picked] : []).map(Number);
    const labels = item.options.filter(option => picked.includes(option.index)).map(option => option.label);
    return { selected: labels, other: words(held.other) };
  }
  if (item.type === "number") return { value: words(value), unit: item.unit };
  if (item.type === "datetime") {
    const { date, time } = (value && typeof value === "object" ? value : {}) as { date?: unknown; time?: unknown };
    return [words(date), words(time)].filter(Boolean).join(" ");
  }
  if (item.type === "reference") return (Array.isArray(value) ? value : []).map(ref => words((ref as { label?: unknown })?.label)).filter(Boolean);
  return words(value);
}

/** The material a re-asked round carries: the closed question and the person's draft, marked as a draft and as data. */
export function questionDraftMaterial(question: AgentPendingQuestion, draft: unknown): { title: string; text: string } {
  const held = draft && typeof draft === "object" && !Array.isArray(draft) ? draft as Record<string, unknown> : {};
  const answers = question.questions?.length
    ? question.questions.map(item => ({ question: item.prompt, answer: draftOf(item, held) }))
    : [{ question: question.prompt, answer: words(held.text) || (Array.isArray(held.pick) ? held.pick.map(words).filter(Boolean) : words(held.pick)) }];
  return { title: QUESTION_REASK.title, text: JSON.stringify({
    source: "question-draft", question: question.prompt, status: question.unavailable_code ?? question.unavailable_reason,
    submitted: false, confirmed: false, answers,
  }) };
}
