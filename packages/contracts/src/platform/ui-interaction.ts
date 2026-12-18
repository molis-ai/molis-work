import type { StateRingState } from "./ui-state-rings.js";

/** A card's public data. Only the browser renderer chooses elements, hooks and attributes. */
export type InteractionTone = "waiting" | "progress" | "done" | "failed" | "quiet";
export interface InteractionBadge { label: string; tone: InteractionTone; /** null for descriptions that do not express a state (such as an effect). */ state?: StateRingState | null }
/** A button or an internal destination. The caller identifies a control by its id or presses the named result. */
export interface InteractionAction {
  id: string;
  label: string;
  variant?: "primary" | "secondary" | "ghost";
  type?: "button" | "submit";
  disabled?: boolean;
  /** An internal destination; navigation does not dispatch an interaction action. */
  href?: string;
  press?: string;
  return_setup?: string;
}
export interface InteractionOption { value: string; label: string; description?: string; recommended?: boolean; selected?: boolean; disabled?: boolean }
/** An object a reference field holds or offers: `value` is the caller's own name for it, read back as the answer. */
export interface InteractionReference { value: string; label: string; meta?: string }
/** What the person reads around a reference search; each has a default. `found` takes `{n}`, `remove` is followed by the label. */
export interface InteractionReferenceLabels { remove?: string; empty?: string; failed?: string; full?: string; found?: string }
/** Months the date control's calendar may show, rendered with the design system's own calendar. */
export interface InteractionCalendar { months: Array<{ year: number; month: number }>; today?: string; label?: string }
export type InteractionControl =
  | { kind: "choice"; options: InteractionOption[]; multiple?: boolean; recommendedLabel?: string;
      /** A free "other" answer beside the options (the SDK's `allowOther`). Its text is the person's, never an option. */
      other?: { label: string; value: string; placeholder?: string } }
  | { kind: "text"; value: string; multiline?: boolean; placeholder?: string }
  | { kind: "number"; value: string; unit?: string; step?: number; min?: number; max?: number; integer?: boolean; placeholder?: string; stepLabels?: [string, string] }
  | { kind: "date"; value: string; weekday?: string; placeholder?: string; calendar?: InteractionCalendar; calendarLabel?: string }
  | { kind: "datetime"; date: string; time: string; zone: string; weekday?: string; calendar?: InteractionCalendar; calendarLabel?: string; dateLabel?: string; timeLabel?: string }
  /** Objects found by name as the person types: the shared client asks the host's `references(source, query)`, so the card never
   * lists candidates of its own. `source` is the caller's, handed back untouched; `max` caps a multiple pick. */
  | { kind: "reference"; source: string; picked: InteractionReference[]; multiple?: boolean; max?: number; placeholder?: string; labels?: InteractionReferenceLabels };
export interface InteractionField {
  /** The question's stable name; ids and hooks derive from it. */
  id: string;
  label: string;
  control: InteractionControl;
  /** Fields are required unless they say otherwise; an optional one is marked with `optionalLabel`. */
  optional?: boolean;
  hint?: string;
  error?: string;
  /** Shown beside the label when a background update changed an untouched value. */
  refreshed?: string;
  /** A question the field raises before it changes, e.g. a duration stated in the notes. */
  notice?: { text: string; actions: InteractionAction[] };
}
/** Where a card's facts come from, for a person who wants to check: rows the caller derives from its own records
 * (a request key, the earlier input a pending question is about, a call number). Shown folded under the card. */
export interface InteractionEvidence { label: string; rows: Array<[string, string]> }
export interface InteractionQuestionView {
  /** Scopes element ids; unique on the page. */
  id: string;
  kicker: string;
  state?: StateRingState;
  title: string;
  badge?: InteractionBadge;
  /** The earlier input this question is about, in the caller's words. */
  about?: string;
  /** The object and version the question was prepared against; `changed` marks a version that moved since. */
  target?: { prefix: string; label: string; version?: string; changed?: boolean };
  evidence?: InteractionEvidence;
  collapse?: InteractionAction;
  banner?: { text: string; tone: InteractionTone; actions: InteractionAction[] };
  intro?: string;
  fields: InteractionField[];
  /** When present the answer was received: the summary shows and the form stays in the page, hidden, so a live
   * client can reopen it with the draft intact. */
  answered?: { rows: Array<[string, string]>; actions?: InteractionAction[] };
  footer: { note: string; error?: boolean; keys?: string; actions: InteractionAction[] };
  optionalLabel?: string;
  /** The button that empties an optional single choice; it shows only while one is picked. */
  clearLabel?: string;
}
export interface InteractionOperationView {
  id: string;
  kicker: string;
  state?: StateRingState;
  title: string;
  badge?: InteractionBadge;
  target: { prefix: string; label: string; version?: string; changed?: boolean };
  about?: string;
  evidence?: InteractionEvidence;
  impact?: string;
  /** Values the person may still change before it runs (the card's own client reads them like a questionnaire's). */
  fields?: InteractionField[];
  optionalLabel?: string;
  clearLabel?: string;
  actions?: InteractionAction[];
  preview?: { title: string; rows: Array<[string, string]>; note?: string; actions?: InteractionAction[] };
  status?: { text: string; tone?: "failed" | "waiting"; busy?: boolean };
  recovery?: InteractionAction[];
  /** `note`: one sentence the platform adds about the result itself, such as an answer cut short at the model's output limit. */
  result?: { title: string; body: string; note?: string; actions?: InteractionAction[]; details?: { title: string; body: string } };
}

/**
 * One step beside a composer: a view of an existing record, never an execution by itself (§15.6). `waiting` marks a step
 * that waits on the person (an amber dot); `waitingLabel` is what a screen reader hears for it, in the caller's words.
 */
export interface InteractionNextStep { id: string; label: string; source: string; primary?: boolean; busy?: boolean; disabled?: boolean; waiting?: boolean; waitingLabel?: string }

export interface InteractionStepRow {
  label: string;
  steps: InteractionNextStep[];
}
