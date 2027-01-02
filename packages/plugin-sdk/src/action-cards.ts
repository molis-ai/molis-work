import { isRecord } from "./json-value.js";
import { actionFieldChild, actionFieldInput, actionFieldLabel, actionFieldOptions, actionFieldValue, exactBoundActionView, type ActionFieldTextReader, type ActionFieldWords, type EffectClass, type ActionReference, type ActionSubjectContext, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { ACTION_ERROR_TEXT_KEYS, isSharedRefusalTextKey, presentActionResult, type ActionResultPresentation } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionOffer } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantCard, AssistantCardChoice } from "@molis-ai/molis-work-contracts/services/assistant";
import { type OwnedTextRef, type TextArg, type TextDateStyle, type TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { isExactAction, actionReferenceOf } from "./actions.js";
import { actionErrorBody, actionErrorKind, isAbortError, type ActionErrorBody, errorCode } from "./errors.js";
import { providerTextOwner, WORKBENCH_TEXT_OWNER } from "./ui/text-lookup.js";
import { textArgs, tryOwnedTextRef, type TextOwner } from "./ui/text-lookup.js";
import { recurrenceValueText } from "./ui/recurrence-text.js";
import { tryUiText, UI_TEXT_UNAVAILABLE } from "./ui/text.js";
import { PLATFORM_TEXT_OWNER } from "./ui/text-lookup.js";

/**
 * Action cards (specs/ai-interaction-experience H2, D26): a suggestion the person runs with one click, exactly as shown,
 * or dismisses. These are the rules every keeper of cards runs by, kept once: the Assistant keeps its cards, Coding keeps
 * its own, each behind the two ports below. Nothing here stores anything or calls anything but the ports.
 */
export type ActionCardStatus = "ready" | "needs-input" | "running" | "done" | "failed" | "unknown" | "stale" | "dismissed";

export interface ActionCard {
  card_id: string;
  revision: number;
  title: string;
  summary: string;
  provider: string;
  capability_title: string;
  effect: EffectClass;
  reference: ExactActionReference;
  input: unknown;
  input_schema: Record<string, unknown>;
  /** The plugin whose dictionary the schema's own field names (`title_text`) are read from. */
  text_owner?: TextOwner;
  editable: string[];
  missing: Array<{ field: string; question: string }>;
  status: ActionCardStatus;
  /** A refusal keeps its code and names its words in outcome. Only a successful result can provide literal text. */
  failure_code?: string;
  outcome?: OwnedTextRef;
  /** The successful call's declared, bounded presentation; never the raw result. */
  presentation?: ActionResultPresentation;
  /** Set when the person clicked; the one execution this card may have. */
  request_id?: string;
  /** The run started work still going on (`ActionCardPorts.started`): the card stays `running` until its keeper settles it. */
  started_work?: true;
  /** The object the card would change, as it was when suggested; a card whose object moved on is no longer offered. */
  target?: { kind: string; id: string; revision: string; title: string };
  /** Choices its preparer gave editable top-level fields: only these values can run (`AssistantPreparedCard.choices`). */
  choices?: Record<string, AssistantCardChoice[]>;
  created_at: string;
  updated_at: string;
}

/** Where cards are kept. `update` writes only when the card is still at `expected`, and throws otherwise: that is the claim. */
export interface CardStore<Card extends ActionCard = ActionCard> {
  update(card: Card, expected: number, patch: Partial<ActionCard>): Card;
}

/** What a card runs with: the actions offered to its keeper now, checked and invoked as dispatch does. */
export interface CardAuthority {
  discover(): Promise<readonly ActionView[]>;
  /** Point-lookup of one action without listing the full directory. */
  discoverOne?(reference: ActionReference): Promise<ActionView | undefined>;
  /**
   * Throws when `input` is not what the action takes; runs nothing. Answers the input as dispatch hands it to the action (a field its
   * schema does not declare dropped, batch 113 W1-b), so the card shows and runs only that; nothing keeps the input as it came.
   */
  check(view: ActionView, input: unknown): unknown;
  invoke(reference: ExactActionReference, input: unknown): Promise<unknown>;
}

/** Why a card refused, for its keeper to name in its own error codes. */
export type ActionCardRefusal = "revoked" | "invalid" | "conflict";

export interface ActionCardPorts<Card extends ActionCard = ActionCard> {
  readonly store: CardStore<Card>;
  /** Resolved only when a card is about to run; it may itself refuse (nothing to run with here). */
  authority(): Promise<CardAuthority>;
  /** The object as its owner reads it now; `"missing"` when it is gone. */
  readSubject(subject: { kind: string; id: string }): Promise<ActionSubjectContext | "missing" | null>;
  now(): Date;
  /** IANA zone the person works in, so a card's "today" is theirs. */
  readonly timeZone?: string;
  /** The keeper's trusted project scope, never a value from the card input or output. */
  readonly projectId?: string;
  refuse(reason: ActionCardRefusal, message: string): Error;
  /** Told after the action returned; true when it started work still going on (the card then shows it running). */
  started?(view: ActionView, output: unknown, card: Card): Promise<boolean>;
}

type Schema = { type?: unknown; oneOf?: unknown; anyOf?: unknown; properties?: Record<string, Schema> };
const plainObject = (value: unknown): value is Record<string, unknown> => isRecord(value) && (value as { type?: unknown }).type !== "doc";
const allowsNull = (declared: unknown): boolean => {
  if (!declared || typeof declared !== "object") return false;
  const schema = declared as Schema;
  if (schema.type === "null" || Array.isArray(schema.type) && schema.type.includes("null")) return true;
  return ([schema.oneOf, schema.anyOf].find(Array.isArray) as unknown[] | undefined)?.some(allowsNull) ?? false;
};
function isTextField(schema?: Schema): boolean {
  if (!schema) return false;
  if (schema.type === "string") return true;
  if (Array.isArray(schema.type)) return schema.type.includes("string") && schema.type.every(type => type === "string" || type === "null");
  const choices = [schema.oneOf, schema.anyOf].find(Array.isArray) as Schema[] | undefined;
  return Boolean(choices?.some(isTextField) && choices.every(option => option.type === "null" || isTextField(option)));
}

const subjectKeys = (kind: string) => [`${kind.replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase()}_id`, "subject_id", "id"];

/**
 * The one object a suggested change is about, when its action names a single kind and its input points at one:
 * `<kind>_id`, `subject_id` or `id` (the convention for change actions on an existing object).
 */
export function cardSubject(view: Pick<ActionView, "action" | "operation">, input: unknown): { kind: string; id: string } | null {
  if (view.operation !== "command" || view.action.subject_kinds.length !== 1 || !isRecord(input)) return null;
  const kind = view.action.subject_kinds[0]!, record = input as Record<string, unknown>;
  for (const key of subjectKeys(kind)) {
    const value = record[key];
    if (typeof value === "string" && value) return { kind, id: value };
  }
  return null;
}

const isTargetField = (card: ActionCard, key: string, value: unknown) =>
  !!card.target && value === card.target.id && subjectKeys(card.target.kind).includes(key);

const isArrayField = (declared: Schema | undefined) => declared?.type === "array";

/**
 * The values a prepared field holds, as the list its choices are checked against: an array field's items, any other's one value.
 * Anything that is not a string list, or a string, is not a choice.
 */
function picked(declared: Schema | undefined, value: unknown): string[] | null {
  if (isArrayField(declared)) return Array.isArray(value) && value.every(item => typeof item === "string") ? value as string[] : null;
  return typeof value === "string" ? [value] : null;
}

/**
 * Check the choices for each editable top-level field and require its prepared values to be among those choices.
 */
function checkedChoices(offer: { input: unknown; editable?: readonly string[]; choices?: Record<string, AssistantCardChoice[]> }, schema: Schema, refuse: ActionCardPorts["refuse"]): Record<string, AssistantCardChoice[]> {
  const entries = Object.entries(offer.choices ?? {});
  const text = (value: unknown) => typeof value === "string" && value.trim() !== "";
  const out: Record<string, AssistantCardChoice[]> = {};
  for (const [key, list] of entries) {
    if (key.includes(".") || !offer.editable?.includes(key) || !Array.isArray(list) || !list.length
      || list.some(choice => !choice || !text(choice.value) || !text(choice.label) || choice.description !== undefined && !text(choice.description))
      || new Set(list.map(choice => choice.value)).size !== list.length) throw refuse("invalid", `Invalid choices for field ${key}`);
    const values = new Set(list.map(choice => choice.value));
    const held = plainObject(offer.input) ? offer.input[key] : undefined;
    const now = held === undefined ? [] : picked(schema.properties?.[key], held);
    if (!now || now.some(value => !values.has(value))) throw refuse("invalid", `Prepared value outside choices for field ${key}`);
    out[key] = list.map(choice => ({ value: choice.value, label: choice.label.trim(), ...(choice.description ? { description: choice.description.trim() } : {}) }));
  }
  return out;
}

/**
 * A suggestion checked against the actions offered now and made a card: the exact capability it names, its input valid
 * unless fields are still missing, and the object it would change as that object reads now. Nothing runs.
 */
export async function draftActionCard(cardId: string, offer: AgentActionOffer & { readonly choices?: Record<string, AssistantCardChoice[]> }, views: readonly ActionView[],
  ports: Pick<ActionCardPorts, "readSubject" | "now" | "refuse"> & Pick<CardAuthority, "check">): Promise<ActionCard> {
  const view = views.find(row => isExactAction(row, offer.reference));
  if (!view || !view.availability.available) throw ports.refuse("revoked", "Suggested action unavailable");
  const offered = cardSubject(view, offer.input);
  const missing = (offer.missing ?? []).filter(item => item.field && item.question && !(offered && plainObject(offer.input)
    && subjectKeys(offered.kind).includes(item.field) && offer.input[item.field] === offered.id));
  const choices = offer.choices === undefined ? undefined : checkedChoices(offer, view.action.input_schema as Schema, ports.refuse);
  const checked = missing.length ? undefined : await ports.check(view, offer.input);
  const input = checked === undefined ? offer.input : checked;
  const at = ports.now().toISOString(), owner = providerTextOwner(view.provider);
  const card: ActionCard = { card_id: cardId, revision: 1, title: offer.title, summary: offer.summary, provider: view.provider.title, capability_title: view.action.title,
    effect: view.action.effect, reference: actionReferenceOf(view),
    input: structuredClone(input), input_schema: view.action.input_schema as Record<string, unknown>,
    ...(owner ? { text_owner: owner } : {}), editable: [...new Set(offer.editable ?? [])], missing,
    status: missing.length ? "needs-input" : "ready", ...(choices ? { choices } : {}), created_at: at, updated_at: at };
  const subject = cardSubject(view, input);
  if (offered && subject?.id !== offered.id) throw ports.refuse("invalid", "Card validation changed the offered object");
  // Coding can identify the object from the command even though it has no reader for a revision or title.
  if (subject && plainObject(input)) {
    const identifies = (key: string) => subjectKeys(subject.kind).includes(key) && input[key] === subject.id;
    card.editable = card.editable.filter(key => !identifies(key));
  }
  const read = subject ? await ports.readSubject(subject) : null;
  if (subject && read && read !== "missing") card.target = { ...subject, revision: read.revision, title: read.title || subject.id };
  return card;
}

/**
 * A card's outcome is kept and drawn later, maybe in another language: the platform's sentence by key with the raw values as
 * arguments (a date as a date, never formatted here), or the owner's own words as they came.
 */
const said = (key: string, ...args: TextArg[]): OwnedTextRef => ({ owner: PLATFORM_TEXT_OWNER, key, ...(args.length ? { args } : {}) });
const textArg = (name: string, text: string): TextArg => ({ name, kind: "text", text });
const dateArg = (name: string, at: string, style: TextDateStyle, zone?: string): TextArg => ({ name, kind: "date", at, style, ...(zone ? { time_zone: zone } : {}) });
const ownWords = (text: string): OwnedTextRef => ({ literal: text });

/** A result in a line the person can read: what was made or changed, by its name; never the whole payload. */
function summarizeResult(result: unknown): OwnedTextRef | null {
  const named = (value: unknown): string | null => {
    if (!value || typeof value !== "object") return null;
    const row = value as Record<string, unknown>;
    for (const key of ["title", "name", "display_name"]) if (typeof row[key] === "string" && row[key]) return row[key] as string;
    for (const key of ["item", "document", "record", "result", "created", "updated"]) { const inner = named(row[key]); if (inner) return inner; }
    return null;
  };
  if (typeof result === "string") return result ? ownWords(result) : { owner: PLATFORM_TEXT_OWNER, key: "common.presentation.done" };
  const name = named(result);
  return name ? { owner: PLATFORM_TEXT_OWNER, key: "common.punctuation.quoted", args: [textArg("value", name)] } : null;
}

/** Why a card is no longer what the person would mean by it: a moment or a day it names has passed. */
function outdated(card: ActionCard, input: unknown, ports: Pick<ActionCardPorts, "now" | "timeZone">): OwnedTextRef | null {
  const zone = ports.timeZone;
  const day = (at: Date) => new Intl.DateTimeFormat("en-CA", { ...(zone ? { timeZone: zone } : {}), year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  const now = ports.now(), today = day(now), prepared = day(new Date(card.created_at));
  const properties = ((card.input_schema as Schema).properties ?? {}) as Record<string, Schema>;
  const expired = (schema: Schema | undefined, value: unknown) => {
    if (typeof value !== "string" || !value) return null;
    const kind = actionFieldInput(schema);
    if (kind === "datetime" && Date.parse(value) < now.getTime()) return said("common.action-card.time-passed", dateArg("time", value, "datetime", zone));
    if (kind === "date" && value < today && value >= prepared) return said("common.action-card.date-passed", dateArg("date", value, "date"));
    return null;
  };
  for (const [key, value] of Object.entries(plainObject(input) ? input : {})) {
    const reason = expired(properties[key], value);
    if (reason) return reason;
    if (plainObject(value)) {
      for (const [child, item] of Object.entries(value)) {
        const nested = expired(actionFieldChild(properties[key], child), item);
        if (nested) return nested;
      }
    }
  }
  return null;
}

/** Why the object a card would change is no longer the one it was suggested for: deleted, or changed by hand since. */
async function targetMoved(card: ActionCard, ports: Pick<ActionCardPorts, "readSubject">, refuse?: ActionCardPorts["refuse"]): Promise<OwnedTextRef | null> {
  if (!card.target) return null;
  const now = await ports.readSubject(card.target);
  if (now === "missing") return said("common.action-card.target-deleted", textArg("title", card.target.title));
  // A read outage is not a deletion. Leave the card in place on refresh, but never act on an unverified target.
  if (!now && refuse) throw refuse("revoked", "Card target cannot be verified");
  if (now && (now.subject.kind !== card.target.kind || now.subject.id !== card.target.id || now.revision !== card.target.revision)) return said("common.action-card.target-changed", textArg("title", card.target.title));
  return null;
}

/** Names that would reach an object's prototype rather than a field of it. */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/**
 * The card's input with the person's changes to its editable or missing fields, each value as its schema takes it. A key names a
 * top-level field or one field inside it (`parent.child`), the depth the card shows; nothing deeper, and never a prototype's name.
 */
function preparedInput(card: ActionCard, values: Record<string, string>, refuse: ActionCardPorts["refuse"]): unknown {
  const allowed = new Set([...card.editable, ...card.missing.map(item => item.field)]);
  const permitted = (key: string) => {
    const parts = key.split(".");
    if (parts.length > 2 || parts.some(part => !part || PROTOTYPE_KEYS.has(part))) return false;
    return allowed.has(key) || parts.length === 2 && allowed.has(parts[0]!);
  };
  const prepared = structuredClone(card.input);
  if (!Object.keys(values).length) return prepared;
  if (!plainObject(prepared)) throw refuse("invalid", "Card has no editable fields");
  for (const [key, raw] of Object.entries(values)) {
    if (!permitted(key) || isTargetField(card, key, prepared[key])) throw refuse("invalid", `Card field ${key} is not editable`);
    const [head, child] = key.split(".") as [string, string | undefined];
    const properties = (card.input_schema as Schema).properties;
    const schema = child ? actionFieldChild(properties?.[head], child) : properties?.[head];
    let value: unknown = raw;
    const listed = !child ? card.choices?.[head] : undefined;
    // A field with prepared choices takes only them: an array field the picked ones (none picked is an empty list), any other one.
    if (listed) {
      let parsed: unknown = raw;
      if (isArrayField(schema)) { try { parsed = raw === "" ? [] : raw.startsWith("[") ? JSON.parse(raw) : [raw]; } catch { parsed = null; } }
      const values = picked(schema, parsed);
      if (!values || values.some(item => !listed.some(choice => choice.value === item)) || new Set(values).size !== values.length) throw refuse("invalid", `Invalid choice for field ${key}`);
      prepared[key] = parsed;
      continue;
    }
    // A day or a moment the person cleared, on a field that may be empty, is "none".
    if (raw === "" && actionFieldInput(schema) && allowsNull(schema)) value = null;
    else if (!isTextField(schema) ) { try { value = JSON.parse(raw); } catch { value = raw; } }
    if (child) {
      if (prepared[head] === undefined && schema && card.missing.some(item => item.field === key)) prepared[head] = {};
      const parent = prepared[head];
      if (!plainObject(parent)) throw refuse("invalid", `Missing parent for card field ${key}`);
      parent[child] = value;
    } else prepared[key] = value;
  }
  return prepared;
}

const CANCELLED_OR_REVOKED_CODES: ReadonlySet<string> = new Set(["actions.cancelled", "actions.forbidden", "actions.unauthenticated", "actions.plugin_disabled", "actions.stopped"]);

/**
 * Whether `error` stopped the call because the caller was cancelled, disconnected, revoked, or stopped.
 * Such a call must not write a further business record (e.g. `status: "failed"`), and must propagate instead.
 */
function isCancelledOrRevoked(error: unknown): boolean {
  if (isAbortError(error)) return true;
  if (error && typeof error === "object") {
    const code = errorCode(error);
    if (typeof code === "string" && CANCELLED_OR_REVOKED_CODES.has(code)) return true;
  }
  const kind = actionErrorKind(error);
  return kind === "cancelled" || kind === "forbidden";
}

/** Bind the words to the provider that answered. A plugin cannot supply a platform-only sentence. */
function refusalWords({ text_key, text_args }: Pick<ActionErrorBody, "text_key" | "text_args">, view: ActionView): OwnedTextRef | null {
  if (!text_key) return null;
  const shared = isSharedRefusalTextKey(text_key);
  if (view.provider.kind !== "system" && !shared && text_key.startsWith("common.")) return null;
  const owner = view.provider.kind === "system" || shared ? WORKBENCH_TEXT_OWNER : providerTextOwner(view.provider);
  return owner && tryOwnedTextRef({ key: text_key, ...(text_args && { args: textArgs(text_args) }) }, owner);
}

/** How a run that threw reads, by the failure's next step and kind alone, never by its wording (specs/ai-interaction-experience D26). One whose next step is to look at the result may have been done (W2-18-CARD-UNKNOWN-01). */
function settled(error: unknown, view: ActionView): Partial<ActionCard> {
  const failure = actionErrorBody(error), kind = actionErrorKind(error);
  const failure_code = failure.code, words = refusalWords(failure, view);
  if (failure.recovery === "check_result") return { status: "unknown", failure_code, outcome: words ?? said("common.action-card.unknown") };
  // The data moved on since the suggestion: say so, and let the person ask for a fresh one; never re-aim it quietly.
  if (kind === "conflict") return { status: "stale", failure_code, outcome: words ?? said("common.action-card.data-changed") };
  return { status: "failed", failure_code, outcome: words ?? said(ACTION_ERROR_TEXT_KEYS[kind]) };
}

/**
 * The runs in flight in this process, by the claim's `request_id`. A Home has one executing process, and a plugin's cards run and
 * are read in its one extension process, so a card claimed `running` whose run is not here ended without a result: cancelled,
 * revoked, or the process stopped. Nothing more was written for it (C-09); it reads as `unknown` (`actionCardStatus`).
 */
const RUNS = new Set<string>();

/** Whether a run is in flight in this process under `key`: a card's claim, or a keeper's own (Work Brief's next step). */
export function actionCardRunInFlight(key: string): boolean {
  return RUNS.has(key);
}

/** Runs `run` as in flight under `key` until it settles; a key already in flight is the caller's to refuse before. */
export async function trackActionCardRun<T>(key: string, run: () => Promise<T>): Promise<T> {
  RUNS.add(key);
  try { return await run(); } finally { RUNS.delete(key); }
}

/**
 * How a kept card reads now. A `running` card that nothing in this process runs any more, and that did not hand on to work still
 * going on, is `unknown`: its outcome was never confirmed, so it is not offered again as a plain retry. Reading rewrites nothing.
 */
export function actionCardStatus(card: Pick<ActionCard, "status" | "request_id" | "started_work">): ActionCardStatus {
  return card.status === "running" && !card.started_work && !(card.request_id && RUNS.has(card.request_id)) ? "unknown" : card.status;
}

/**
 * The person clicked the card at `revision`: run exactly what it shows, with their changes to its editable or missing
 * fields (`values`, the strings its input takes). The card is claimed first, so a second click, another tab or a retry
 * after a restart cannot run it again; a card that went stale, or whose capability is no longer offered, does not run.
 */
export async function runActionCard<Card extends ActionCard>(card: Card, input: { revision: number; values: Record<string, string> }, ports: ActionCardPorts<Card>): Promise<Card> {
  if (!["ready", "needs-input", "failed"].includes(card.status)) return card;
  if (!Number.isSafeInteger(input.revision) || input.revision < 1 || card.revision !== input.revision) throw ports.refuse("conflict", "Suggestion revision changed");
  const prepared = preparedInput(card, input.values, ports.refuse);
  const moved = outdated(card, prepared, ports) ?? await targetMoved(card, ports, ports.refuse);
  if (moved) return ports.store.update(card, card.revision, { status: "stale", outcome: moved, failure_code: undefined });
  for (const { field } of card.missing) {
    const [key, child] = field.split(".");
    const parent = plainObject(prepared) && key && Object.hasOwn(prepared, key) ? prepared[key] : undefined;
    const value = child === undefined ? parent : plainObject(parent) && Object.hasOwn(parent, child) ? parent[child] : undefined;
    if (value === undefined || value === null || value === "") throw ports.refuse("invalid", "Required card answers are missing");
  }
  const authority = await ports.authority();
  const view = await exactBoundActionView(authority, card.reference);
  // The card runs what it shows or not at all: never another capability, version or provider.
  if (!view || !view.availability.available) {
    const blocked = view && !view.availability.available ? view.availability : undefined;
    return ports.store.update(card, card.revision, { status: "stale", failure_code: blocked?.code ?? "actions.missing",
      outcome: (view && blocked && refusalWords(blocked, view)) ?? said("common.action-card.unavailable") });
  }
  let checked: unknown;
  try { checked = await authority.check(view, prepared); }
  catch (error) {
    if (isCancelledOrRevoked(error)) throw error;
    throw ports.refuse("invalid", "Card input failed validation");
  }
  const runs = checked === undefined ? prepared : checked;
  const original = card.target ?? cardSubject(view, card.input);
  if (original) {
    const target = cardSubject(view, runs);
    if (!target || target.kind !== original.kind || target.id !== original.id) throw ports.refuse("invalid", "Card target changed");
  }
  // In flight from before the claim is written, so no read meets a claim with nothing running it.
  const requestId = globalThis.crypto.randomUUID();
  return trackActionCardRun(requestId, async () => {
    let claimed = ports.store.update(card, card.revision, { status: "running", request_id: requestId, started_work: undefined, input: runs, missing: [], outcome: undefined, failure_code: undefined, presentation: undefined });
    let result: unknown;
    try {
      result = await authority.invoke(claimed.reference, runs);
    } catch (error) {
      // Cancelled or revoked: nothing more is written (C-09); the claim reads as `unknown` once this run has ended.
      if (isCancelledOrRevoked(error)) throw error;
      return ports.store.update(claimed, claimed.revision, settled(error, view));
    }
    const presentation = presentActionResult(view.action.result_view, result, ports.projectId);
    const outcome = presentation?.summary_text
      ? presentation.summary_text
      : presentation?.summary ? ownWords(presentation.summary) : summarizeResult(result);
    // Background work it started: the card shows it running, then how it ended.
    let started: boolean | undefined;
    try { started = await ports.started?.(view, result, claimed); }
    catch (error) {
      // The call has already returned. Losing the receipt cannot turn it into a success or a retry.
      if (isCancelledOrRevoked(error)) throw error;
      return ports.store.update(claimed, claimed.revision, { status: "unknown", outcome: said("common.action-card.unknown") });
    }
    if (started) return ports.store.update(claimed, claimed.revision, { status: "running", started_work: true, outcome: said("common.action-card.started") });
    claimed = ports.store.update(claimed, claimed.revision, { status: "done", ...(outcome ? { outcome } : {}), ...(presentation ? { presentation } : {}) });
    return claimed;
  });
}

/**
 * A card the person put away. One that could still run, failed, went stale, or whose outcome was never confirmed (`unknown`,
 * once the person has checked at the owner's) can be; one running now cannot.
 */
export function dismissActionCard<Card extends ActionCard>(card: Card, store: CardStore<Card>): Card {
  if (!["ready", "needs-input", "failed", "stale", "unknown"].includes(actionCardStatus(card))) return card;
  return store.update(card, card.revision, { status: "dismissed" });
}

/** A suggestion whose moment has passed, or about an object changed by hand since, is not offered any more. */
export async function sweepActionCard<Card extends ActionCard>(card: Card, ports: Pick<ActionCardPorts<Card>, "store" | "readSubject" | "now" | "timeZone">): Promise<Card> {
  if (card.status !== "ready" && card.status !== "needs-input") return card;
  const moved = outdated(card, card.input, ports) ?? (card.target ? await targetMoved(card, ports) : null);
  if (!moved) return card;
  try { return ports.store.update(card, card.revision, { status: "stale", outcome: moved, failure_code: undefined }); } catch { return card; /* Clicked meanwhile: that click decides. */ }
}

type SchemaProperties = Record<string, ActionFieldWords & { properties?: SchemaProperties; type?: unknown }>;
/**
 * A field with declared choices is shown by its label and edited by picking one; a day or a moment is picked too. The raw
 * value is what runs.
 */
const choices = (declared: unknown, value: unknown, readText: ActionFieldTextReader, readTitle: (title: TextRef) => string | undefined) => {
  const raw = typeof value === "string" ? { raw: value } : {};
  const options = actionFieldOptions(declared, readText, readTitle);
  if (options) return { options, ...raw };
  const input = actionFieldInput(declared);
  return input ? { input, ...raw } : {};
};

/**
 * A card as the person reads it (specs/ai-interaction-experience H2), whoever keeps it: its input field by field, labelled from the
 * action's input schema; a field with declared choices by its label, a day or a moment to be picked, the raw value being what runs; the
 * object it acts on by its title. Pass this `AssistantCard` to `services.interaction.card` for the localized view.
 */
export function actionCardView(card: ActionCard & { readonly run_id?: string | null; readonly from?: AssistantCard["from"]; readonly source_object?: AssistantCard["source_object"]; readonly on_card?: string }, reader?: ActionFieldTextReader): AssistantCard {
  const readText: ActionFieldTextReader = reader ?? tryUiText;
  const readTitle = (title: TextRef) => { const own = card.text_owner && tryOwnedTextRef(title, card.text_owner); return own ? "literal" in own ? own.literal : tryUiText(own.key) : undefined; };
  const labelOf = (key: string, declared: SchemaProperties[string] | undefined) => actionFieldLabel(key, declared, readText, readTitle);
  // What would be emptied is said in words: a blank beside a name, or no line at all, would leave the person agreeing to something they were not told.
  const empties = (value: unknown) => value === null || value === "" || Array.isArray(value) && !value.length;
  const valueOf = (key: string, value: unknown, declared: unknown) => empties(value) ? readText("common.action-field.left-empty") || "Empty" : actionFieldValue(key, value, declared, readText, readTitle);
  const properties = (card.input_schema.properties ?? {}) as SchemaProperties;
  const input = plainObject(card.input) ? card.input : null;
  const missingField = (key: string) => card.missing.some(item => item.field === key);
  const fields: AssistantCard["fields"] = [];
  if (input || card.missing.length) {
    const missing = card.missing.map(item => item.field.split("."));
    for (const key of new Set([...(input ? Object.keys(input) : []), ...missing.map(([head]) => head!)])) {
      const value = input?.[key];
      const target = isTargetField(card, key, value) ? card.target : undefined;
      if (target) { fields.push({ key, label: labelOf(key, properties[key]), value: target.title, editable: false }); continue; }
      const editable = card.editable.includes(key) || missingField(key);
      // One level of nesting is shown field by field, the way the person reads it; the parent's permission carries down. A repeat rule is one thing.
      const repeats = recurrenceValueText(properties[key], value);
      if (repeats !== null) { fields.push({ key, label: labelOf(key, properties[key]), value: repeats, editable: false }); continue; }
      const needed = missing.flatMap(([head, child]) => head === key && child ? [child] : []);
      if (plainObject(value) || needed.length) {
        const parent = plainObject(value) ? value : {};
        for (const child of new Set([...Object.keys(parent), ...needed])) {
          const inner = parent[child], required = needed.includes(child);
          if (inner === undefined && !required) continue;
          const declared = actionFieldChild(properties[key], child);
          const open = required || inner !== null && (editable || card.editable.includes(`${key}.${child}`));
          fields.push({ key: `${key}.${child}`, label: labelOf(child, declared), value: inner === undefined || open && empties(inner) ? "" : recurrenceValueText(declared, inner) ?? valueOf(child, inner, declared), editable: open,
            ...choices(declared, inner, readText, readTitle) });
        }
        continue;
      }
      const listed = card.choices?.[key];
      if (listed) {
        const declared = properties[key] as Schema | undefined, now = picked(declared, value) ?? [];
        const labels = now.map(item => listed.find(choice => choice.value === item)?.label ?? item);
        fields.push({ key, label: labelOf(key, properties[key]), value: valueOf(key, labels, declared), editable, options: listed.map(choice => ({ ...choice })),
          ...(isArrayField(declared) ? { multiple: true, raw: JSON.stringify(now) } : now[0] !== undefined ? { raw: now[0] } : {}) });
        continue;
      }
      fields.push({ key, label: labelOf(key, properties[key]), value: value === undefined || editable && empties(value) ? "" : valueOf(key, value, properties[key]), editable, ...choices(properties[key], value, readText, readTitle) });
    }
  } else fields.push({ key: "", label: readText("common.action-field.content") || UI_TEXT_UNAVAILABLE, value: actionFieldValue("", card.input, undefined, readText), editable: false });
  return { card_id: card.card_id, revision: card.revision, run_id: card.run_id ?? null, title: card.title, summary: card.summary, provider: card.provider,
    capability_title: card.capability_title, capability_id: card.reference.capability_id, provider_id: card.reference.provider_id, effect: card.effect, fields, missing: card.missing, status: actionCardStatus(card),
    ...(card.outcome ? { outcome: card.outcome } : {}), ...(card.presentation ? { presentation: card.presentation } : {}), ...(card.from ? { from: { ...card.from } } : {}), ...(card.source_object ? { source_object: { ...card.source_object } } : {}), ...(card.on_card ? { on_card: card.on_card } : {}),
    created_at: card.created_at, updated_at: card.updated_at };
}
