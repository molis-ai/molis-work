import type { InteractionQuestionView } from "../platform/ui-surface-types.js";

/** The kinds of question. A question that names no type is a choice question. */
/** The identifier syntax accepted by the Agent runtime (QUESTION_ID_PATTERN). */
export const AGENT_QUESTION_ID_PATTERN = "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$";
export const AGENT_QUESTION_TYPES = ["choice", "text", "number", "date", "datetime", "reference"] as const;
export type AgentQuestionType = (typeof AGENT_QUESTION_TYPES)[number];

/** One option of a choice question. Frozen when the question is prepared; an answer names it by `index`. */
export interface AgentQuestionOption {
  index: number;
  label: string;
  /** How this option differs from the others. The reason for a recommendation is written here. */
  description?: string;
  /** The asker recommends this option. A recommendation is not a pick: it counts only when the person picks it. */
  recommended?: boolean;
}

/** An object from the Host's own directory. Whether it exists and may be used is the Host's to check, not the asker's. */
export interface AgentQuestionReference {
  kind: string;
  id: string;
  label: string;
}

/** A question as Molis shows it. */
export interface AgentQuestion {
  /** The question's number within its set; an answer names it by this. */
  index: number;
  /** A stable name the asker uses to read the answer back (`deadline`). Unique within a set. */
  id?: string;
  prompt: string;
  type: AgentQuestionType;
  /** Required unless it says otherwise. An optional question may be answered empty. */
  required: boolean;
  /** Why it is asked, or what a good answer looks like. */
  help?: string;
  /** Choice questions only. */
  options: AgentQuestionOption[];
  /** Choice and reference questions: may more than one be picked. */
  multiple: boolean;
  /** Choice questions: may the person write an answer of their own beside the options. */
  allow_other: boolean;
  /** A starting point for the form only. The answer is what the person submits; an unsent default is no answer. */
  default?: string | number | number[];
  /** Text questions. */
  multiline?: boolean;
  /** Number questions are numbers; date and datetime questions are ISO 8601 strings. */
  min?: number | string;
  max?: number | string;
  /** Number questions: whole numbers only. */
  integer?: boolean;
  /** Number questions: the unit the answer is in, as the asker wrote it ("分钟"). Shown beside the field; the answer is still a plain number. */
  unit?: string;
  /** Reference questions: which kinds of object may be picked, and how many at most when `multiple`. */
  ref_kinds?: string[];
  max_count?: number;
}

/** What a non-choice question is answered with. `null` is an optional question left empty on purpose. */
export type AgentQuestionValue = string | number | readonly AgentQuestionReference[] | null;

/** One answer. Every question is answered exactly once. */
export interface AgentQuestionAnswer {
  question: number;
  /** Choice questions: the numbers of the options picked. */
  indexes?: readonly number[];
  /** Choice questions that allow it: the person's own answer. */
  other?: string;
  /** Every other kind of question. */
  value?: AgentQuestionValue;
}

/**
 * Why one question cannot be answered as given. A closed set the interface turns into a sentence beside the field; it
 * never parses a message. These are the SDK's reasons (`QuestionnaireProblemReason`), spelled the same.
 */
export const AGENT_QUESTION_PROBLEM_REASONS = [
  "unknown-question", "answered-twice", "unanswered", "required", "wrong-shape", "unknown-option", "single-select",
  "duplicate", "other-not-allowed", "not-a-number", "not-an-integer", "too-small", "too-large",
  "bad-date", "too-early", "too-late", "kind-not-allowed", "too-many",
] as const;
/**
 * The Host's own reason beside the SDK's (specs/ai-interaction-experience H3): a picked object is gone, is not the person's
 * to use now, or is of a kind the question does not allow, as its owner says right before the answer would go on.
 */
export const AGENT_QUESTION_HOST_REASONS = ["reference-unavailable"] as const;
export type AgentQuestionProblemReason = (typeof AGENT_QUESTION_PROBLEM_REASONS)[number] | (typeof AGENT_QUESTION_HOST_REASONS)[number];

/** One problem, tied to its question so the interface can mark that field and leave the others as they are. */
export interface AgentQuestionProblem {
  question: number;
  id?: string;
  reason: AgentQuestionProblemReason;
}

/** One answer-control's wire shape: the answer to one pending question, closing it. */
export interface AgentAnswerControl {
  kind: "answer";
  pending_id: string;
  pending_revision?: number;
  /** A free-text pending (no questionnaire) is answered with text. */
  text?: string;
  /** A questionnaire is answered question by question, each exactly once. */
  answers?: ReadonlyArray<AgentQuestionAnswer>;
}

/**
 * What the person wrote on a question card themselves, word for word. Never an option they picked, a date, a number or an object: those words are the
 * asker's. `input_id`: the same whichever round was given it, and however often one had to start again. `at_ms`: when the Host took the answer.
 */
export interface AgentSaidAnswer { input_id: string; question: number; text: string; at_ms: number }

/** Of an answer, what was written rather than picked: a text question's words, and an answer of one's own beside the options. */
export function writtenAnswers(questions: readonly { readonly index: number; readonly type?: string }[], answer: Pick<AgentAnswerControl, "text" | "answers">): Pick<AgentSaidAnswer, "question" | "text">[] {
  if (answer.text !== undefined) return answer.text.trim() ? [{ question: 0, text: answer.text }] : [];
  return (answer.answers ?? []).flatMap(({ question, other, value }) => {
    const type = questions.find(one => one.index === question)?.type ?? "choice", words = type === "choice" ? other : type === "text" ? value : undefined;
    return typeof words === "string" && words.trim() ? [{ question, text: words }] : [];
  });
}

/**
 * Of an answer, the options picked on a choice question, as the person read them. An object, a date or a number is no option, and one the asker had
 * picked beforehand is not the person's pick: they may have sent the card without looking at it.
 */
export function pickedOptions(questions: readonly { readonly index: number; readonly type?: string; readonly default?: unknown; readonly options?: readonly Pick<AgentQuestionOption, "index" | "label">[] }[], answer: Pick<AgentAnswerControl, "answers">): { question: number; label: string }[] {
  return (answer.answers ?? []).flatMap(({ question, indexes }) => {
    const asked = questions.find(one => one.index === question), preset = [asked?.default].flat();
    return (asked?.type ?? "choice") === "choice" ? (indexes ?? []).filter(index => !preset.includes(index)).flatMap(index => asked?.options?.filter(one => one.index === index).map(({ label }) => ({ question, label })) ?? []) : [];
  });
}

/** What a plugin page sends the Host as the person's words on one card, which the Host holds the answer against. Each answer stands apart: run together, one could be told as two. */
export const answerWords = (written: readonly Pick<AgentSaidAnswer, "text">[]): string => written.map(one => one.text).join("\u001e");

/** All the person wrote on question cards that one round was given. An answer to an earlier round counts once the model had it, as a supplement does. */
export const saidAnswersIn = (view: { readonly activity: readonly { readonly said?: readonly AgentSaidAnswer[] }[]; readonly turns: readonly { readonly said?: readonly AgentSaidAnswer[]; readonly steer?: { readonly state: string } }[] }): AgentSaidAnswer[] =>
  [...view.activity, ...view.turns.filter(({ steer }) => steer && ["applied", "read"].includes(steer.state))].flatMap(({ said }) => said ?? []);

/**
 * All the options the person picked on question cards that one round was given. They are the asker's words, which the person agreed to: enough for what
 * only needs their choice, and never what they said (`saidAnswersIn`).
 */
export const pickedOptionsIn = (view: { readonly activity: readonly { readonly picked?: readonly string[] }[]; readonly turns: readonly { readonly picked?: readonly string[]; readonly steer?: { readonly state: string } }[] }): string[] =>
  [...view.activity, ...view.turns.filter(({ steer }) => steer && ["applied", "read"].includes(steer.state))].flatMap(({ picked }) => picked ?? []);

/** R8 protocol catalog: states the runtime can report for an unavailable question. */
export const AGENT_QUESTION_UNAVAILABLE_CODES = ["loading", "unreadable", "closed", "offline"] as const;
export const AGENT_QUESTION_UNAVAILABLE_KEYS = {
  loading: "common.agent.question.loading",
  unreadable: "common.agent.question.unreadable",
  closed: "common.agent.question.closed",
  offline: "common.agent.question.offline",
} as const satisfies Record<typeof AGENT_QUESTION_UNAVAILABLE_CODES[number], string>;

/**
 * A question the Run stopped on and is waiting for a person to answer.
 *
 * Options are what the Runtime offered. An empty list means free text only — never a hidden default, because
 * answering on the user's behalf is the one thing a question surface must not do.
 */
export interface AgentPendingQuestion {
  /** Set only by the execution owner for an information request to the assigning session. */
  information?: { parent_session: string; asked_at: string };
  pending_id: string;
  pending_revision?: number;
  /** Position of the original waiting event among this Run's visible entries. */
  sequence?: number;
  /** The Runtime's own category, e.g. a plan choice or a clarification. */
  kind: string;
  /** The question as the Runtime phrased it. Shown as-is. */
  prompt: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  /** Whether a written answer is accepted alongside, or instead of, the options. */
  allows_free_text: boolean;
  /** Frozen questionnaire read from its execution owner, never reconstructed from prose. */
  questions?: ReadonlyArray<AgentQuestion>;
  answerable?: boolean;
  /**
   * The round stopped at a restart while this question was open, and it can still be answered: the answer ends that round and
   * waits in the session for its next round, which whoever answered opens. Absent: the round, if it is answerable, takes the
   * answer itself.
   */
  parked?: true;
  /** The owner's explanation when a plugin supplies its own question. */
  unavailable_reason?: string;
  unavailable_code?: typeof AGENT_QUESTION_UNAVAILABLE_CODES[number];
}

/** The phase a round has while its question takes an answer: pure Q&A never enters reconcile-required, even when parked at a restart. */
export const answerablePhase = (_question: Pick<AgentPendingQuestion, "parked">) => "awaiting-input" as const;

/**
 * What a plugin action that asks the person first, without an Agent run, answers instead of its result
 * (specs/ai-interaction-experience S1): `{ status: "needs_input", interaction }`; it is called again with the answer. The plugin
 * keeps what it asked and checks the answer against it. On any plugin route the Host supplies the shared question
 * view (`view`), and a refusal whose `details.problems` are `AgentQuestionProblem`s gets each field's line in the reader's
 * language (`details.errors`, keyed `q<index>`). Choice questions only, until every card draws the other types.
 */
export interface InteractionRequest {
  interaction_id: string;
  /** Why it asks, in one sentence: the card's title. */
  why: string;
  questions: AgentQuestion[];
  /** What answering leads to, in the plugin's words: the card's footer line. */
  note?: string;
  /** Localized question data for the SDK browser renderer. */
  view?: InteractionQuestionView;
}
export interface InteractionRequestResult { status: "needs_input"; interaction: InteractionRequest }

/**
 * 「请 AI 重新问」 (specs/ai-interaction-experience D5): which closed question a new round asks again. The page names only the
 * question; the Host reads it from the run, takes the draft it kept for it, and writes the round's words itself.
 */
export interface AgentQuestionReask {
  run_id: string;
  pending_id: string;
}

/** Whether whoever handed the work out may answer this at all: a missing fact, given as one plain value for each field. The rest is the person's. */
export const askedForFacts = ({ kind, questions }: Pick<AgentPendingQuestion, "kind" | "questions">) => kind === "text" || !!questions?.every(field =>
  ["text", "number", "date", "datetime"].includes(field.type) || (field.type === "choice" && !field.multiple && field.options.length > 0));
