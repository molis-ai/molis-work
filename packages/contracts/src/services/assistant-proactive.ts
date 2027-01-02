import type { ActionSchema, ActionSubject } from "../platform/actions.js";
import { isPositiveSafeInteger, isRecord, type JsonSchema } from "../platform/json.js";
import type { SkillSelection } from "./agent-definitions.js";

/**
 * Proactive help (117-5, decision 141; 117-7, decision 161): the Assistant looks a project over when the person opens it and again once changes there settle, reads only, and says at most a few things.
 * What the person chose about it. What it said and when it looked are the Assistant's own records.
 */
export interface AssistantProactive {
  readonly enabled: boolean;
  /** How many things it may say in one day, over every project together. */
  readonly daily_suggestions: number;
  /** Tokens it may use in one day, counting what is read at full price and what is written. None: no limit. */
  readonly daily_tokens: number | null;
  /** Whether a new suggestion speaks up above the composer once, or only waits in the list. */
  readonly speak_up: boolean;
}

export const ASSISTANT_PROACTIVE_SETTING = "assistant.proactive";
/** R8 product preset (decision 141): off until the person turns it on, three things a day, no limit on use. */
export const DEFAULT_ASSISTANT_PROACTIVE: AssistantProactive = { enabled: false, daily_suggestions: 3, daily_tokens: null, speak_up: true };

export const assistantProactiveSchema: JsonSchema = {
  type: "object", additionalProperties: false, required: ["enabled", "daily_suggestions", "daily_tokens", "speak_up"],
  properties: {
    enabled: { type: "boolean" },
    daily_suggestions: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    daily_tokens: { anyOf: [{ type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, { type: "null" }] },
    speak_up: { type: "boolean" },
  },
};

export function isAssistantProactive(value: unknown): value is AssistantProactive {
  if (!isRecord(value) || Object.keys(value).length !== 4) return false;
  const { enabled, daily_suggestions, daily_tokens, speak_up } = value;
  return typeof enabled === "boolean" && typeof speak_up === "boolean" && isPositiveSafeInteger(daily_suggestions) && (daily_tokens === null || isPositiveSafeInteger(daily_tokens));
}

/** Why it does not look now, in the order it is asked. */
export const PROACTIVE_HOLDS = ["off", "no_skill", "paused", "held", "left_out", "looking", "looked", "said_enough", "used_enough", "use_unknown", "unchanged", "settling", "unread", "not_worth"] as const;
export type ProactiveHold = (typeof PROACTIVE_HOLDS)[number];
/** What the page is told when it asks whether the project is looked over now. `again_at`: it may be then, if nothing else changes; the page asks once more. */
export interface ProactiveArrival { readonly look: boolean; readonly hold?: ProactiveHold; readonly again_at?: string }

/** Why a look had nothing to say: what tells rightly quiet from missed (decision 161). The model picks one when it hands in an empty list. */
export const PROACTIVE_QUIET = {
  nothing_new: "Nothing that changed or is under way needs a word now.",
  in_hand: "Something would be worth saying, but the person is already on it or has it arranged.",
  too_little: "Something looked off, but the sources here do not settle it.",
} as const;
export type ProactiveQuiet = keyof typeof PROACTIVE_QUIET;

/** The longest one suggestion may be: a sentence that is read at a glance above the composer. */
export const PROACTIVE_WORDS_CHARS = 160;
/** How often something has to have happened before it may be called a habit or a repetition. */
export const PROACTIVE_OCCASIONS = 3;

/** What a look hands in, once. `kind`: one of the Skills it was given; `occasions`: ids of work records. */
export interface ProactiveHandIn {
  readonly suggestions: readonly {
    readonly kind: string; readonly words: string; readonly first_step: string;
    readonly sources: readonly { readonly kind: string; readonly id: string; readonly quote: string }[];
    readonly occasions?: readonly string[]; readonly inferred?: string; readonly unfinished?: string;
  }[];
  readonly quiet?: ProactiveQuiet;
}
const text = { type: "string", minLength: 1 } as const;
/** The hand-in as the model is shown it: the kinds that are on now, as many as the day still has room for, and in the personal space (`elsewhere`) how to name what stands in another project's overview. */
export const proactiveHandInSchema = (kinds: readonly string[], room: number, elsewhere = false): ActionSchema => ({ type: "object", additionalProperties: false, required: ["suggestions"], properties: {
  quiet: { type: "string", enum: Object.keys(PROACTIVE_QUIET), description: `Required when the list is empty, left out otherwise. ${Object.entries(PROACTIVE_QUIET).map(([key, means]) => `${key}: ${means}`).join(" ")}` },
  suggestions: { type: "array", maxItems: room,
  description: "Empty when nothing is worth saying, which is a complete answer.", items: { type: "object", additionalProperties: false, required: ["kind", "words", "sources", "first_step"], properties: {
    kind: { type: "string", enum: [...kinds], description: "The kind it is, from the list you were given. The closest one when none fits exactly." },
    words: { ...text, maxLength: PROACTIVE_WORDS_CHARS, description: "One sentence for the person, in their language: the fact, then what it affects." },
    unfinished: { ...text, description: "Only to remind the person of something they already started from an earlier suggestion and that is not finished: its id in said_before. The button then leads back to that conversation, so first_step is not shown." },
    sources: { type: "array", description: "What it rests on. At least one, unless occasions or unfinished are given.", items: { type: "object", additionalProperties: false, required: ["kind", "id", "quote"], properties: {
      kind: { ...text, description: `The object's kind, as the capability gave it${elsewhere ? ", or the kind of a row of another project's overview (overview.read)" : ""}` }, id: { ...text, description: `The object's id${elsewhere ? ", or the row's row_id" : ""}` }, quote: { ...text, description: `One passage of that object, copied word for word${elsewhere ? "; of a row, its title" : ""}` } } } },
    occasions: { type: "array", items: text, description: `For a habit or a repetition: record_id of each time the person did it themselves, from observation.records.query. At least ${PROACTIVE_OCCASIONS}.` },
    inferred: { ...text, maxLength: PROACTIVE_WORDS_CHARS, description: "What of it you concluded and no source says, in the person's language. Leave it out when nothing is." },
    first_step: { ...text, description: "What you will do first when the person presses Start, in their language. They read it before they press." },
  } } } } });

/** A suggestion as the person is shown it. A source that cannot be read now has no words; one that says something else now took the suggestion with it. */
export interface ProactiveSuggestion {
  readonly suggestion_id: string; readonly project_id: string; readonly said_at: string;
  readonly kind: { readonly skill: SkillSelection; readonly name: string };
  readonly words: string; readonly inferred?: string; readonly first_step: string;
  /** `elsewhere`: it stands in another project, where `surface` opens it. */
  readonly sources: readonly { readonly subject: ActionSubject; readonly title: string; readonly quote?: string; readonly elsewhere?: { readonly project_id: string; readonly title: string; readonly surface: string; readonly at?: string; readonly all_day?: true } }[];
  readonly occasions: readonly { readonly record_id: string; readonly at: string }[];
  /** The person put it off until today; its sources were read again. */
  readonly put_off?: true;
  /** It reminds of something the person started before: that conversation, and how it stands. */
  readonly unfinished?: { readonly work_id: string; readonly title: string; readonly state: "waiting" | "open"; readonly started_at: string };
  /** The previous press has a conversation. The only next step is to open it. */
  readonly resume?: "started" | "unconfirmed";
  /** It has not spoken up above the composer yet. */
  readonly unspoken: boolean;
}

/** The project's own suggestions (specs/automation-recommender §7), one card the person ticks in its conversation: here it counts as one. */
export interface ProactiveProjectOffer { readonly work_id: string; readonly card_id: string; readonly things: readonly string[]; readonly unspoken: boolean }
/** What stands under 「建议」 in one project. */
export interface ProactiveStanding { readonly suggestions: readonly ProactiveSuggestion[]; readonly project?: ProactiveProjectOffer; /** Names what stands: sent back as `known`, the same thing is not read again. */ readonly known: string }

/** One kind it may bring up: a Skill that may be used proactively, with the person's switch for it. */
export interface ProactiveKind { readonly install_id: string; readonly skill_id: string; readonly name: string; readonly description: string; readonly on: boolean }
/** A completed round counts as done only with a verified hand-in, including an empty report. */
export type LookOutcome = "done" | "failed" | "stopped" | "unknown";
/** What came of the last time the Assistant looked at one project today. `quiet`: a look that had nothing to say, and why; `not_worth`: it only glanced at what had changed. */
export interface ProactivePlaceToday { readonly project_id: string; readonly title: string; readonly at: string; readonly said: number; readonly quiet?: ProactiveQuiet | "not_worth"; readonly outcome: LookOutcome | "running" }
/** What the settings page says of today, besides the preference itself. */
export interface ProactiveStatus {
  readonly today: { readonly progress: "running" | LookOutcome | null; readonly projects: number; readonly said: number; /** None when a round did not say what it used. */ readonly tokens: number | null; readonly places: readonly ProactivePlaceToday[] };
  /** What one look has used lately, on average. None before any did say. */
  readonly per_look: number | null;
  readonly paused_until: string | null;
  /** Why it stopped for today, when a limit the person set did it. */
  readonly stopped: "used_enough" | "use_unknown" | null;
  /** Whether there is a model it can look with. */
  readonly model: boolean;
  readonly kinds: readonly ProactiveKind[];
  /** Every project and the personal space, and which of them the person left out. */
  readonly places: readonly { readonly project_id: string; readonly title: string; readonly out: boolean }[];
}

/** What the person does about it in the page, one at a time. */
export type ProactiveChange =
  /** `later`: dismissed for today only. It is back tomorrow if its sources still say the same; `reopen` is the undo of either. */
  | { readonly do: "decline" | "later" | "reopen"; readonly suggestion_id: string }
  /** This suggestion and every later one of its kind; `unmute` is the undo of exactly that. */
  | { readonly do: "mute" | "unmute"; readonly suggestion_id: string }
  /** Which of these this window may say; `card_id`: the project's own suggestions. */
  | { readonly do: "speak"; readonly suggestion_ids: readonly string[]; readonly card_id?: string; readonly surface: string | null }
  | { readonly do: "kind"; readonly install_id: string; readonly skill_id: string; readonly on: boolean }
  | { readonly do: "pause"; readonly on: boolean }
  | { readonly do: "leave-out"; readonly project_id: string; readonly out: boolean };
/** 「开始办」: the conversation it went on in, or that what it rested on no longer holds. `unconfirmed`: nobody can tell whether the model has it; that conversation shows what came of it. */
export type ProactiveStart = { readonly state: "started" | "unconfirmed"; readonly work_id: string } | { readonly state: "gone" };
