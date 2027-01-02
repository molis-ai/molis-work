import { MAX_TIMER_MS } from "./timer.js";
import type { ActionDefinition, ActionExecutionContext, ActionHandlerBinding, ExactActionReference, ActionReference, ActionCallContext, ActionView } from "./actions.js";
import { isPositiveSafeInteger, isRecord, type JsonSchema } from "./json.js";
import { TEXT_DATE_STYLES, TEXT_NUMBER_STYLES, type TextArg } from "./ui-surface-types.js";
import type { SkillRef, SkillSelection } from "../services/agent-definitions.js";
import type { SurfacePlace } from "../services/contextual.js";

// ── action-execution.ts ──

/** Provider-owned execution facts. Omitted cost means unknown, never free. */
export interface ActionExecutionPolicy {
  readonly timeout_ms?: number;
  readonly cost?: "none" | "metered" | "unknown";
  /** Accepted invocations per actor + project + installation, over a rolling minute. */
  readonly max_calls_per_minute?: number;
}

export function validActionExecutionPolicy(value: unknown): value is ActionExecutionPolicy {
  if (!isRecord(value)) return false;
  if (Object.keys(value).some(key => !["timeout_ms", "cost", "max_calls_per_minute"].includes(key))) return false;
  return (value.timeout_ms === undefined || (isPositiveSafeInteger(value.timeout_ms) && Number(value.timeout_ms) <= MAX_TIMER_MS))
    && (value.max_calls_per_minute === undefined || isPositiveSafeInteger(value.max_calls_per_minute))
    && (value.cost === undefined || (typeof value.cost === "string" && ["none", "metered", "unknown"].includes(value.cost)));
}

// ── action-input.ts ──

/**
 * Connect a definition and its handler. The Kernel has checked the input against the definition's schema before `handle` runs, so the
 * input is taken as its declared type here and no handler writes an `input as X` of its own.
 */
export function bindActionHandler<I, O>(definition: ActionDefinition<I, O>, run: (input: I, caller: ActionExecutionContext) => O | Promise<O>,
  extra?: Pick<ActionHandlerBinding, "execution" | "availability" | "availability_asks">): ActionHandlerBinding {
  // `extra` first: a value that is not a literal can carry more keys than its type says, and none may rename the action.
  return { ...extra, capability_id: definition.capability_id, handle: (caller, input) => run(input as I, caller) };
}

// Action input types, read from a schema written as a literal. Types only: an author installs
// contracts and the SDK and nothing else. What cannot be read ($ref, conditions without `type`) stays `unknown`, never `any`.
// A tuple without `minItems` is accepted short at run time, so its elements are optional: handlers will drop their own checks on these types.
// `properties` is read before `oneOf` and `anyOf`: keywords at one level must all hold, so the fields alone never claim more than the run-time check.
// A length is fixed only when both bounds are literals: `maxItems: LIMITS.x` with a plain number says nothing about how many there are.
type Simple<T> = T extends "string" ? string : T extends "integer" | "number" ? number : T extends "boolean" ? boolean
  : T extends "null" ? null : T extends "object" ? Record<string, unknown> : T extends "array" ? unknown[] : unknown;
type Expand<T> = T extends object ? { [K in keyof T]: T[K] } & {} : T;
type Prop<P, R extends readonly string[]> = Expand<{ readonly [K in keyof P & R[number]]: InferActionInput<P[K]> }
  & { readonly [K in Exclude<keyof P, R[number]>]?: InferActionInput<P[K]> }>;
// A schema typed only as the whole `JsonSchema` union (a parameter, not a literal) cannot be read: it stays `unknown` like the cases above,
// because reading it branch by branch would recurse through `items` and `properties` without end.
export type InferActionInput<S> =
  [JsonSchema] extends [S] ? unknown
  : S extends { readonly const: infer C } ? C
  : S extends { readonly enum: readonly (infer E)[] } ? E
  : S extends { readonly type: "object"; readonly properties: infer P } ? Prop<P, S extends { readonly required: infer R extends readonly string[] } ? (string extends R[number] ? readonly [] : R) : readonly []>
  : S extends { readonly oneOf: readonly (infer U)[] } ? (U extends unknown ? InferActionInput<U> : never)
  : S extends { readonly anyOf: readonly (infer U)[] } ? (U extends unknown ? InferActionInput<U> : never)
  : S extends { readonly type: readonly (infer T)[] } ? (T extends unknown ? InferActionInput<Omit<S, "type"> & { readonly type: T }> : never)
  : S extends { readonly type: "array"; readonly maxItems: 0 } ? []
  : S extends { readonly type: "array"; readonly items: infer I extends readonly unknown[] } ? OptionalFrom<{ -readonly [K in keyof I]: InferActionInput<I[K]> }, S extends { readonly minItems: infer N extends number } ? N : 0>
  : S extends { readonly type: "array"; readonly minItems: infer N extends number; readonly maxItems: infer M extends number; readonly items: infer I } ? (number extends N ? InferActionInput<I>[] : number extends M ? InferActionInput<I>[] : N extends M ? RepeatTuple<InferActionInput<I>, N> : InferActionInput<I>[])
  : S extends { readonly type: "array"; readonly items: infer I } ? InferActionInput<I>[]
  : S extends { readonly type: "object"; readonly additionalProperties: infer A } ? (A extends object ? Readonly<Record<string, InferActionInput<A>>> : Readonly<Record<string, unknown>>)
  : S extends { readonly type: infer T } ? (string extends T ? unknown : Simple<T>)
  : unknown;
type OptionalFrom<T extends readonly unknown[], Min extends number, Head extends unknown[] = []> =
  Head["length"] extends Min ? [...Head, ...Partial<T>] : T extends readonly [infer F, ...infer R] ? OptionalFrom<R, Min, [...Head, F]> : Head;
type RepeatTuple<T, N extends number, Acc extends unknown[] = []> =
  Acc["length"] extends N ? Acc : Acc["length"] extends 8 ? T[] : RepeatTuple<T, N, [...Acc, T]>;

// `inputSchemaFor` holds a handwritten public interface and its schema to one shape. A bare `I extends InferActionInput<S>` reports
// read-only arrays and open objects that are not wrong, so the strict direction is computed from the schema's side: the schema, not the
// interface, decides how deep it goes (an interface-driven recursion hits TS2589 on `ArtifactVersionRecord`). Assignability cannot see an
// extra key, so keys are walked separately, both ways, position by position through tuples, stopping at a union branch.
type StrictTarget<T> = unknown extends T ? T
  : string extends keyof T ? (unknown extends T[keyof T] ? object : { readonly [K in keyof T]: StrictTarget<T[K]> })
  : { readonly [K in keyof T]: StrictTarget<T[K]> };
type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;
type DeepExcess<I, T> =
  unknown extends T ? never
  : true extends IsUnion<NonNullable<T>> ? never
  : NonNullable<I> extends readonly unknown[] ? (NonNullable<T> extends readonly unknown[] ? ElementExcess<NonNullable<I>, NonNullable<T>> : never)
  : NonNullable<I> extends object ? (NonNullable<T> extends object
      ? (string extends keyof NonNullable<I> ? never : string extends keyof NonNullable<T> ? (unknown extends NonNullable<T>[string & keyof NonNullable<T>] ? keyof NonNullable<I> : never)
        : Exclude<keyof NonNullable<I>, keyof NonNullable<T>> | { [K in keyof NonNullable<I> & keyof NonNullable<T>]-?: DeepExcess<NonNullable<I>[K], NonNullable<T>[K]> }[keyof NonNullable<I> & keyof NonNullable<T>])
      : never)
  : never;
type ElementExcess<I extends readonly unknown[], T extends readonly unknown[]> = { [K in keyof I]-?: K extends keyof T ? DeepExcess<I[K], T[K]> : never }[number];
type InputMatches<I, S> = [InferActionInput<S>] extends [I]
  ? [I] extends [StrictTarget<InferActionInput<S>>]
    ? [DeepExcess<I, InferActionInput<S>>] extends [never]
      ? [DeepExcess<InferActionInput<S>, I>] extends [never] ? unknown : "the schema has keys the interface does not"
      : "the interface has keys the schema does not know"
    : "the interface is wider than the schema"
  : "the schema is looser than the interface";
/** A public interface and its schema are two facts, so the compiler holds them together. Returns `ActionSchema`: the literal stays out of `.d.ts`. */
export const inputSchemaFor = <I>() => <const S extends ActionSchema>(schema: S & InputMatches<I, S>): ActionSchema => schema;

/** The same action, saying what of the person's own content its answer tells of (`tells_of`). */
export const tellsOf = <I, O>(definition: ActionDefinition<I, O>, ...permissions: readonly string[]): ActionDefinition<I, O> => {
  const said = definition.action.tells_of ?? [];
  return permissions.every(permission => said.includes(permission)) ? definition : { ...definition, action: { ...definition.action, tells_of: [...new Set([...said, ...permissions])] } };
};

type AllKeys<U> = U extends unknown ? keyof U : never;
type ValueOf<U, K extends PropertyKey> = U extends unknown ? (K extends keyof U ? U[K] : never) : never;
type IsRequired<U, K extends PropertyKey> = [U] extends [U extends unknown ? (K extends keyof U ? (Pick<U, K> extends Required<Pick<U, K>> ? U : never) : never) : never] ? true : false;
/**
 * A discriminated union flattened to the one object its flat schema describes, written at the definition so it shows there: keys and field
 * types stay checked, which fields may appear together stays with the handler. For objects and unions of objects only. A plain object comes
 * back the same apart from `readonly`. An array, tuple or scalar does not come back as itself. `X | null` drops the `null` and makes every key
 * optional, which loosens the definition.
 */
export type FlatUnion<U> = Expand<{ [K in AllKeys<U> as IsRequired<U, K> extends true ? K : never]: ValueOf<U, K> }
  & { [K in AllKeys<U> as IsRequired<U, K> extends true ? never : K]?: Exclude<ValueOf<U, K>, undefined> }>;

/** The same fields with every array read-only too: what a store takes from callers that hold the value read-only. */
export type DeepReadonly<T> = { readonly [K in keyof T]: DeepReadonly<T[K]> };

// ── action-named-skills.ts ──

// The two Host-written call context fields that carry Skills the person named (specs/archive/capability-pack/contract-design.md §2.3); the
// fields themselves, and who writes them, are on `ActionCallContext.named_skills` and `skill_round`. Re-exported by `platform/actions`.

/** Skills the person named, bound to the one action call the Host delivered them to. */
export interface ActionNamedSkills {
  /** The installation and the exact own action the Host bound them to; any other call never sees them. */
  readonly install_id: string;
  readonly action: ExactActionReference;
  /** `page`: the installation's own page named them in the route's envelope; `host`: the Host's delegation call handed them on. */
  readonly from: "page" | "host";
  /** Each plugin UUID and Skill ID carries the installation snapshot selected for this call. */
  readonly refs: readonly SkillSelection[];
}

/** Who a round's Skill reads are for (`ActionCallContext.skill_round`). */
export interface ActionSkillRound {
  /** Host only. Bind a successful read to its exact selection and settings when the current tool must deliver it in pages.
   * The check neither invokes another action nor grants access. It never goes to a plugin or a model. */
  readonly hold_read?: (assertCurrent: () => void) => void;
  /**
   * Who the round's Skill reads are for: `assistant`, a plugin's declared scene (its Manifest's `memory_scene`), or `agent` for a plugin Agent
   * round with none (BL-b44-coding-scene-enum). Omitted on the person's own protected settings preview (`audience: "user"`), which
   * sees every Skill in one snapshot without listing first.
   */
  readonly consumer?: string;
  /** The round's frozen list of Skills the person named for this message. */
  readonly named: readonly SkillSelection[];
  /**
   * The Skills of the role, character and active scene, frozen at the start of a round with automatic Skills enabled. The round
   * reads one of its own choice whatever its default state, within `auto_chars`; one the person turned off is `off`.
   */
  readonly assembled?: readonly SkillRef[];
  /** `local`: a local Agent engine runs the round, so a `native_only` Skill may be read. */
  readonly engine?: "builtin" | "local";
  /**
   * The round these reads belong to, as its owner numbers it. Only a call that carries it is a round's own pick: the catalog adds up
   * the `auto` Skills the person did not name against `auto_chars` (from the first that does not fit, every new one is `over_limit`)
   * and records each as used. A read
   * without it (the freeze of the named list, the person's preview) counts and records nothing.
   */
  readonly round?: string;
  /**
   * The text budget, in code points, of the `auto` Skill bodies this round reads of its own choice: `skillAutoChars` of the round's
   * model context window, written by the round's own client once the model is frozen (user decision D-15), counted on the body as
   * the model receives it. Absent on a round that carries `round`: the round reads no `auto` Skill of its own choice (fail closed);
   * the ones the person named are not counted and still open.
   */
  readonly auto_chars?: number;
  /** `false`: the person asked for this round without automatic Skills, so an `auto` Skill outside `named` is `not_named`. */
  readonly auto?: false;
}

// ── action-offers.ts ──

export const SUBJECT_OFFERS_INPUT_TYPE = "molis.subject-offers.input.v1";
export const SUBJECT_OFFERS_OUTPUT_TYPE = "molis.subject-offers.output.v1";
export interface SubjectOffersInput { subject: ActionSubject; request_id: string }
export interface SubjectActionOffer { offer_id: string; title: string; action: ActionReference; input: unknown }
/** A rule may select this declared offer; only the original query prepares its current business input. */
export interface SubjectOfferChoice {
  readonly offer_id: string;
  readonly title: string;
  readonly action: Pick<ActionReference, "capability_id">;
  /** Omit to use the query's kinds; otherwise a nonempty subset of them. */
  readonly subject_kinds?: readonly string[];
  /** Offered only while the thing in hand is in one of these places; omitted, anywhere. */
  readonly places?: readonly SurfacePlace[];
}
const offerId = { type: "string", minLength: 1 } as const;
export const ACTION_SUBJECT_SCHEMA = { type: "object", properties: { kind: offerId, id: offerId }, required: ["kind", "id"] } as const;
export const ACTION_REFERENCE_SCHEMA = { type: "object", properties: { capability_id: offerId, provider_id: offerId }, required: ["capability_id"] } as const;
export const SUBJECT_OFFERS_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, request_id: offerId }, required: ["subject", "request_id"] } as const;
export const SUBJECT_OFFER_SCHEMA = { type: "object", properties: { offer_id: offerId, title: offerId, action: ACTION_REFERENCE_SCHEMA, input: {} }, required: ["offer_id", "title", "action", "input"] } as const;
export const SUBJECT_OFFERS_OUTPUT_SCHEMA = { type: "object", properties: { offers: { type: "array", items: SUBJECT_OFFER_SCHEMA } }, required: ["offers"] };
export function defineSubjectOffersAction(capabilityId: string, kinds: string[], title: string, permissions: string[], choices?: readonly SubjectOfferChoice[]): ActionDefinition<SubjectOffersInput, { offers: SubjectActionOffer[] }> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "Prepare complete arguments for this provider’s actual actions on the current item. This does not execute the actions.", kind: "query", effect: "read", scope: "project", scheduling: "concurrent",
    permissions, audiences: ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: kinds,
    ...(choices ? { subject_offer_choices: choices } : {}),
    input_type: SUBJECT_OFFERS_INPUT_TYPE, output_type: SUBJECT_OFFERS_OUTPUT_TYPE, input_schema: inputSchemaFor<SubjectOffersInput>()(SUBJECT_OFFERS_INPUT_SCHEMA), output_schema: SUBJECT_OFFERS_OUTPUT_SCHEMA } };
}

// ── action-result.ts ──

/**
 * Shared platform presentation keys an action result view may name for its summary (Decision 97):
 * resolved in the viewer's language when the result is shown, instead of freezing registration locale.
 */
export const ACTION_RESULT_SUMMARY_KEYS = [
  "common.presentation.done",
  "workbench.action-result.arrangement-tidy-opened",
  "workbench.action-result.arrangement-setup-ready",
  "workbench.action-result.guidance-saved",
  "workbench.action-result.guidance-updated",
  "workbench.action-result.guidance-proposed",
  "workbench.action-result.automation-applied",
  "workbench.action-result.automation-undone",
  "workbench.action-result.connector-setup-prepared",
  "workbench.action-result.connector-cli-prepared",
  "workbench.action-result.connector-local-prepared",
] as const;
export type ActionResultSummaryKey = (typeof ACTION_RESULT_SUMMARY_KEYS)[number];
/** Either an allowlisted shared workbench summary key or a plugin/system-owned TextRef resolved in its owner's dictionary. */
export type ActionResultSummaryRef =
  | { readonly owner: "workbench"; readonly key: ActionResultSummaryKey; readonly args?: readonly TextArg[] }
  | { readonly owner: string; readonly key: string; readonly args?: readonly TextArg[] };
const RESULT_SUMMARY_KEYS: ReadonlySet<string> = /* @__PURE__ */ new Set(ACTION_RESULT_SUMMARY_KEYS);

/**
 * Shared platform presentation keys an action result view may name for its link label (Decision 97):
 * resolved in the viewer's language when the result is shown, instead of freezing registration locale.
 */
export const ACTION_RESULT_LINK_KEYS = [
  "workbench.automation-adoption.open-kit",
  "workbench.action-result.open-tidy",
  "workbench.action-result.review-setup",
  "workbench.action-result.view-guidance",
  "workbench.action-result.continue-setup",
] as const;
export type ActionResultLinkKey = (typeof ACTION_RESULT_LINK_KEYS)[number];
/** Either an allowlisted shared workbench link label key or a plugin/system-owned TextRef resolved in its owner's dictionary. */
export type ActionResultLinkRef =
  | { readonly owner: "workbench"; readonly key: ActionResultLinkKey; readonly args?: readonly TextArg[] }
  | { readonly owner: string; readonly key: string; readonly args?: readonly TextArg[] };
const RESULT_LINK_KEYS: ReadonlySet<string> = /* @__PURE__ */ new Set(ACTION_RESULT_LINK_KEYS);

/** Trusted ownership boundary used to reject cross-plugin or prefix spoofing on `summary_text` and `link.label_text`. */
export interface ActionResultOwnerScope {
  /** Trusted owner ID of the producing provider (plugin UUID, `system.<area>`, or `"workbench"`). */
  readonly owner?: string;
  /** Trusted first key segment declared by the producing provider (e.g. `ui.locales.text_prefix`). */
  readonly prefix?: string;
}

/** Provider-owned presentation of a successful return, separate from the business output contract. */
export interface ActionResultView {
  readonly summary: string;
  /** Optional shared platform presentation key resolved in the viewer's current locale at display time. */
  readonly summary_text?: ActionResultSummaryRef;
  /** JSON Pointers into the original output. Only scalar values become visible text. */
  readonly title_pointer?: string;
  readonly text_pointer?: string;
  /**
   * The JSON Pointer to the model's `truncated` flag in the output (`PluginModelResult.truncated`): where the result is shown, the
   * platform adds its one sentence that the answer stopped at the model's output limit, so a cut-short structured answer is not read as
   * a format error (104-1b).
   */
  readonly truncated_pointer?: string;
  /** A same-origin product destination. Placeholders are {project_id} or {/output/pointer}. */
  readonly link?: {
    readonly label: string;
    /** Optional shared platform presentation key resolved in the viewer's current locale at display time. */
    readonly label_text?: ActionResultLinkRef;
    readonly href_template: string;
    /** Used when the trusted call has no project. Only output pointers are available here. */
    readonly home_href_template?: string;
  };
  /**
   * A connection the person still has to finish (specs/assistant-service-connections/spec.md §13.5 C5): the JSON Pointer to the
   * authorization's id in the output. Where the result is shown, the platform draws its connection card for that authorization,
   * chosen by this declaration and never by the action's id; `link` stays the way there for a place that draws no card. The card
   * reads and cancels the authorization only as whoever prepared it (the same person, project and runtime session, the Host's
   * `requireConnectorInitiator`): an id from anyone else's request draws no card and cancels nothing, and an expired one falls back to `link`.
   */
  readonly pending_connection?: { readonly authorization_pointer: string };
}

/** The provider-selected snapshot saved with the original execution, never regenerated from a newer provider. */
export interface ActionResultPresentation {
  readonly summary: string;
  readonly summary_text?: ActionResultSummaryRef;
  readonly title?: string;
  readonly text?: string;
  /** Only `true` at `truncated_pointer` sets it. */
  readonly truncated?: true;
  readonly link?: { readonly label: string; readonly label_text?: ActionResultLinkRef; readonly href: string };
  /** The authorization the card reads its state from and cancels; only a string of letters, digits and `-`, at most 100 characters. */
  readonly pending_connection?: { readonly authorization_id: string };
}

const nonemptyText = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const pointer = (value: unknown): value is string => typeof value === "string" && (value === "" || value.startsWith("/")) && !/~(?![01])/u.test(value);
const internal = (value: string): boolean => /^\/(?!\/)/u.test(value) && !/[\\\u0000-\u0020\u007f]/u.test(value);
const TOKEN = /\{([^{}]+)\}/gu;
const RESULT_PLUGIN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const RESULT_SYSTEM_OWNER = /^system\.[a-z0-9][a-z0-9-]*$/u;
const RESULT_STABLE_KEY = /^[a-z0-9][a-z0-9-]*(?:\.[a-z][a-z0-9_-]*){1,4}$/u;
const TEXT_ARG_DATE_STYLES: ReadonlySet<string> = /* @__PURE__ */ new Set(TEXT_DATE_STYLES);
const TEXT_ARG_NUMBER_STYLES: ReadonlySet<string> = /* @__PURE__ */ new Set(TEXT_NUMBER_STYLES);

function validTextArg(value: unknown): value is TextArg {
  if (!isRecord(value) || !nonemptyText(value.name) || typeof value.kind !== "string") return false;
  const keys = Object.keys(value);
  if (value.kind === "text") return keys.every(k => k === "name" || k === "kind" || k === "text") && typeof value.text === "string";
  if (value.kind === "number") return keys.every(k => k === "name" || k === "kind" || k === "number" || k === "style")
    && typeof value.number === "number" && Number.isFinite(value.number)
    && (value.style === undefined || (typeof value.style === "string" && TEXT_ARG_NUMBER_STYLES.has(value.style)));
  if (value.kind === "date") return keys.every(k => k === "name" || k === "kind" || k === "at" || k === "style" || k === "time_zone")
    && typeof value.at === "string" && typeof value.style === "string" && TEXT_ARG_DATE_STYLES.has(value.style)
    && (value.time_zone === undefined || nonemptyText(value.time_zone));
  if (value.kind === "list") return keys.every(k => k === "name" || k === "kind" || k === "items")
    && Array.isArray(value.items) && value.items.every(item => typeof item === "string");
  return false;
}

function validTextArgs(value: unknown): value is readonly TextArg[] {
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  for (const arg of value) {
    if (!validTextArg(arg) || seen.has(arg.name)) return false;
    seen.add(arg.name);
  }
  return true;
}

/** Derives the trusted `ActionResultOwnerScope` from a provider descriptor so plugins cannot spoof another owner's dictionary. */
export function actionResultOwnerScope(
  provider?: { readonly kind?: string; readonly provider_id?: string; readonly plugin_id?: string; readonly text_prefix?: string },
): ActionResultOwnerScope | undefined {
  if (!provider) return undefined;
  if (provider.kind === "plugin") {
    const owner = provider.plugin_id
      ?? (provider.provider_id && (RESULT_PLUGIN_UUID.test(provider.provider_id) || RESULT_SYSTEM_OWNER.test(provider.provider_id))
        ? provider.provider_id : "workbench");
    const prefix = provider.text_prefix ?? (RESULT_SYSTEM_OWNER.test(owner) ? owner.slice("system.".length) : undefined);
    return { owner, ...(prefix ? { prefix } : {}) };
  }
  if (provider.kind === "system") {
    if (provider.provider_id && RESULT_SYSTEM_OWNER.test(provider.provider_id)) {
      return { owner: provider.provider_id, prefix: provider.provider_id.slice("system.".length) };
    }
    return { owner: "workbench" };
  }
  return { owner: "workbench" };
}

function validResultRef(value: unknown, allowed: ReadonlySet<string>, scope?: ActionResultOwnerScope): boolean {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (!keys.every(k => k === "owner" || k === "key" || k === "args")) return false;
  if (typeof value.owner !== "string" || typeof value.key !== "string") return false;
  if (value.args !== undefined && !validTextArgs(value.args)) return false;
  if (value.owner === "workbench") return allowed.has(value.key);
  const isUuid = RESULT_PLUGIN_UUID.test(value.owner);
  const isSystem = RESULT_SYSTEM_OWNER.test(value.owner);
  if (!isUuid && !isSystem) return false;
  if (!RESULT_STABLE_KEY.test(value.key)) return false;
  const prefix = value.key.slice(0, value.key.indexOf("."));
  if (scope?.prefix !== prefix && (prefix === "common" || prefix === "workbench")) return false;
  if (isSystem && scope?.prefix === undefined && prefix !== value.owner.slice("system.".length)) return false;
  if (scope?.owner !== undefined && value.owner !== scope.owner) return false;
  if (scope?.prefix !== undefined && prefix !== scope.prefix) return false;
  return true;
}

/** Accepts either an allowlisted workbench summary key or a valid plugin/system-owned TextRef matching `scope` when given. */
export function validActionResultSummaryRef(value: unknown, scope?: ActionResultOwnerScope): value is ActionResultSummaryRef {
  return validResultRef(value, RESULT_SUMMARY_KEYS, scope);
}

/** Accepts either an allowlisted workbench link label key or a valid plugin/system-owned TextRef matching `scope` when given. */
export function validActionResultLinkRef(value: unknown, scope?: ActionResultOwnerScope): value is ActionResultLinkRef {
  return validResultRef(value, RESULT_LINK_KEYS, scope);
}

function validTemplate(value: unknown, allowProject: boolean): boolean {
  if (!nonemptyText(value) || !internal(value)) return false;
  return [...value.matchAll(TOKEN)].every(([, token]) => (allowProject && token === "project_id") || pointer(token))
    && !/[{}]/u.test(value.replace(TOKEN, "value"));
}

export function validActionResultView(value: unknown, scope?: ActionResultOwnerScope): value is ActionResultView {
  if (!isRecord(value) || !nonemptyText(value.summary)
    || (value.summary_text !== undefined && !validActionResultSummaryRef(value.summary_text, scope))
    || (value.title_pointer !== undefined && !pointer(value.title_pointer))
    || (value.text_pointer !== undefined && !pointer(value.text_pointer))
    || (value.truncated_pointer !== undefined && !pointer(value.truncated_pointer))
    || (value.pending_connection !== undefined && !(isRecord(value.pending_connection) && pointer(value.pending_connection.authorization_pointer)
      && value.pending_connection.authorization_pointer !== ""))) return false;
  if (value.link === undefined) return true;
  return isRecord(value.link) && nonemptyText(value.link.label)
    && (value.link.label_text === undefined || validActionResultLinkRef(value.link.label_text, scope))
    && validTemplate(value.link.href_template, true)
    && (value.link.home_href_template === undefined || validTemplate(value.link.home_href_template, false));
}

function valueAt(result: unknown, path: string): unknown {
  let value = result;
  for (const part of path === "" ? [] : path.slice(1).split("/")) {
    const key = part.replace(/~1/gu, "/").replace(/~0/gu, "~");
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function scalarAt(result: unknown, path: string): string | undefined {
  const value = valueAt(result, path);
  return typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) ? String(value) : undefined;
}

function presentLink(link: NonNullable<ActionResultView["link"]>, result: unknown, projectId?: string, scope?: ActionResultOwnerScope): ActionResultPresentation["link"] {
  const template = projectId === undefined ? link.home_href_template ?? link.href_template : link.href_template;
  let complete = true;
  const href = template.replace(TOKEN, (_match, token: string) => {
    const value = token === "project_id" ? projectId : scalarAt(result, token);
    if (!value || value === "." || value === "..") { complete = false; return ""; }
    // A malformed surrogate in provider text must not invalidate its successful operation.
    try { return encodeURIComponent(value); } catch { complete = false; return ""; }
  });
  if (complete && internal(href)) {
    return { label: link.label, ...(validActionResultLinkRef(link.label_text, scope) ? { label_text: link.label_text } : {}), href };
  }
}

/** Rendering cannot fail an already completed business call or expose unselected output fields. */
export function presentActionResult(view: ActionResultView | undefined, result: unknown, projectId?: string, scope?: ActionResultOwnerScope): ActionResultPresentation | undefined {
  if (!view) return undefined;
  const title = view.title_pointer === undefined ? undefined : scalarAt(result, view.title_pointer);
  const text = view.text_pointer === undefined ? undefined : scalarAt(result, view.text_pointer);
  const link = view.link && presentLink(view.link, result, projectId, scope);
  return { summary: view.summary, ...(validActionResultSummaryRef(view.summary_text, scope) ? { summary_text: view.summary_text } : {}),
    ...(title ? { title } : {}),
    ...(text ? { text } : {}), ...(view.truncated_pointer !== undefined && valueAt(result, view.truncated_pointer) === true ? { truncated: true as const } : {}),
    ...(link ? { link } : {}),
    ...pendingConnection(view, result) };
}

function pendingConnection(view: ActionResultView, result: unknown): Pick<ActionResultPresentation, "pending_connection"> {
  // Only a string: a boolean or a number at the pointer is not an authorization id, even though `scalarAt` would print it.
  const id = view.pending_connection && valueAt(result, view.pending_connection.authorization_pointer);
  return typeof id === "string" && /^[A-Za-z0-9-]{1,100}$/u.test(id) ? { pending_connection: { authorization_id: id } } : {};
}

// ── action-schema.ts ──

/** JSON Schema is preserved at the boundary; providers must not invent output guarantees. */
export type ActionSchema = Readonly<Record<string, unknown>>;

/** Only visit schema positions. A property named title, literal values, defaults and examples are business data. */
export function actionSchemaForModel(schema: ActionSchema): ActionSchema {
  const result = structuredClone(schema);
  function visit(value: unknown): void {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const node = value as Record<string, unknown>;
    delete node.title;
    delete node.title_text;
    delete node.$comment;
    for (const key of ["properties", "patternProperties", "dependentSchemas", "dependencies", "$defs", "definitions"]) {
      const children = node[key];
      if (children && typeof children === "object") Object.values(children).forEach(visit);
    }
    for (const key of ["items", "prefixItems", "additionalItems", "unevaluatedItems", "additionalProperties", "unevaluatedProperties",
      "propertyNames", "contentSchema", "contains", "oneOf", "allOf", "anyOf", "not", "if", "then", "else"]) visit(node[key]);
  }
  visit(result);
  return result;
}

// ── action-source.ts ──

/** Where a delegated call came from, one hop (BL-803); part of `ActionCallContext`. */
export interface ActionDelegationSource {
  /** Host-only proof that this delegation began at a direct person entry. Independent of the immediately preceding action. */
  readonly delegated_from_person?: true;
  /**
   * The one action the delegating plugin's handler was running when it made this call: the exact reference the dispatcher resolved for
   * that handler, with `direct_person_entry` when the Runtime saw it entered as the person's own call. Set only by the Host's action
   * directory (S-43), from the Runtime's scope of that running handler, never from what a caller carried in. The target reads it to tell
   * where a delegated call came from (Goals takes a Feed promotion as the person's only from Feed's real promote entered by the person).
   * It grants nothing and narrows nothing. Never business input.
   */
  readonly delegated_action?: Readonly<ExactActionReference & { readonly direct_person_entry?: true }>;
}

/** Carries an entry proven by the dispatcher or by the running plugin's scope through later delegations. */
export function delegationPersonEntry(caller: ActionCallContext, directEntry: boolean): true | undefined {
  return caller.principal?.kind === "human" && caller.judgment_use === undefined
    && (directEntry || (caller.delegated_by !== undefined && caller.delegated_from_person === true)) ? true : undefined;
}

/** Whether a plugin handler's call entered it as the person's own (BL-803); part of `ActionExecutionContext`. */
export interface ActionPersonEntry {
  /**
   * Set by the Plugin Runtime on the context a plugin handler is given: audience `user`, not delegated, not a judgment's own call, and no plugin
   * action or job of any plugin running around it. The person's request a plugin's route forwards to its own action counts; a
   * plugin's action calling its own other action does not. Absent when not proven. Never business input, and copying it onto another
   * caller proves nothing: only the Runtime's scope is read.
   *
   * Not a second principal. `principal` says who calls and `isDirectHuman` says it is the person with no plugin handing it in and no scene
   * running it; this says no plugin code ran around the call. They differ when the person's click on a plugin's action makes that action
   * call another of the plugin's own: there `isDirectHuman` still holds (S-73) and this mark is absent. What must know the person entered
   * here themselves (Goals' Feed promotion, S-99; Feed's `by_person`; the shelf's local pages) reads this, never `isDirectHuman` alone.
   */
  readonly direct_person_entry?: true;
}

// ── action-subject.ts ──

/** What an object is called everywhere: the kind its owner declares and the owner's own id for it. */
export interface ActionSubject { kind: string; id: string }

/**
 * One object of any plugin, for whoever keeps it outside its owner (a workflow step, a hand-over). `owner` is the plugin's `plugin_uuid`, or the
 * `provider_id` of a system provider: never an installation's id, so the reference still names the object after its plugin is reinstalled.
 * It grants nothing; every read and change goes through the owner's own actions with the caller's authority.
 */
export interface EntityRef extends ActionSubject { owner: string }

// ── action-undo.ts ──

/**
 * The value at a dot path (`run.jobId`), or undefined. Manifest declarations that read an action's output name their field this
 * way (`undo.input`, `background_job.id`); this is the one reading of them. A JSON Pointer (`/a/b`) is `valueAt` in action-result.
 */
export function actionDotPathValue(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, key) => node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined, value);
}

/** The owner's own undo command for one finished command, with the input read from its output. */
export interface DeclaredUndo {
  readonly reference: ActionReference & { readonly provider_id: string };
  readonly input: Record<string, unknown>;
}

/**
 * The call that takes a finished command back, as the command declared it (`undo`): its owner's own undo command, with the
 * input read from this command's output. Null when the command declares none, or its output does not say what to undo:
 * nothing is offered rather than an undo that might hit something else. Whoever offers 「撤销」 for a finished command uses it.
 */
export function declaredUndo(view: ActionView, output: unknown): DeclaredUndo | null {
  const undo = view.action.undo;
  if (!undo || view.operation !== "command") return null;
  const input: Record<string, unknown> = {};
  for (const [field, path] of Object.entries(undo.input)) {
    const value = actionDotPathValue(output, Array.isArray(path) ? path[0]! : path as string);
    if (value === undefined || value === null || value === "") return null;
    input[field] = Array.isArray(path) ? [value] : value;
  }
  return { reference: { capability_id: undo.capability_id, provider_id: view.provider.provider_id }, input };
}

/** What one change did, as text before and after it: one entry for each thing it changed. */
export interface ActionChangeText { changes: Array<{ name: string; before: string; after: string }> }
export const ACTION_CHANGE_TEXT_SCHEMA = { type: "object", required: ["changes"], additionalProperties: false, properties: { changes: { type: "array", items: {
  type: "object", required: ["name", "before", "after"], additionalProperties: false, properties: { name: { type: "string" }, before: { type: "string" }, after: { type: "string" } } } } } } as const;

/** The owner's own query for what one finished command changed, with the input read from its output. */
export interface DeclaredChangeView extends DeclaredUndo { readonly places?: number }

/** Null when the command declares none, or its output does not say what to read: nothing is offered then. */
export function declaredChangeView(view: Pick<ActionView, "action" | "operation" | "provider">, output: unknown): DeclaredChangeView | null {
  const shown = view.action.change_view;
  if (!shown || view.operation !== "command") return null;
  const input: Record<string, unknown> = {};
  for (const [field, path] of Object.entries(shown.input)) {
    const value = actionDotPathValue(output, path);
    if (value === undefined || value === null || value === "") return null;
    input[field] = value;
  }
  const places = shown.places === undefined ? undefined : actionDotPathValue(output, shown.places);
  return { reference: { capability_id: shown.capability_id, provider_id: view.provider.provider_id }, input, ...(typeof places === "number" && Number.isSafeInteger(places) && places > 0 ? { places } : {}) };
}

// ── action-usages.ts ──

/**
 * Where an action, or anything of a plugin, is actually used. Each owner of saved references (workflow steps, Character scopes,
 * client grants, the home…) answers for its own records; the Host finds these reporters by type, never by a list.
 */
export const ACTION_USAGES_INPUT_TYPE = "molis.action-usages.input.v1";
export const ACTION_USAGES_OUTPUT_TYPE = "molis.action-usages.output.v1";
/** Exactly one of the two: one action, or everything of one plugin, by its `plugin_uuid`. */
export interface ActionUsagesInput { action?: ActionReference; plugin_id?: string }
/** One thing of a plugin a place uses: an action, a view, a declared block (`presentation.blocks`), objects of a kind, a role, a Skill. `id` is the plugin's own. */
export interface ActionUsagePart { kind: (typeof ACTION_USAGE_PART_KINDS)[number]; id: string }
const ACTION_USAGE_PART_KINDS = ["action", "view", "block", "object", "role", "skill"] as const;
export interface ActionUsage {
  /** Stable within the reporter, e.g. a workflow and step. */
  usage_id: string;
  /** What uses it, in the owner's words: 流程「周报」第 2 步. */
  title: string;
  /** How it is used there, e.g. which fields are filled from what. */
  detail?: string;
  /** Whether that place would call it now (a disabled Character or revoked grant is still listed). */
  enabled: boolean;
  /** Same-origin path to the place, when it has one. */
  href?: string;
  /** What it uses there, so a version that leaves something out finds who minds. Left out, it is about the plugin as a whole. */
  uses?: ActionUsagePart[];
}
const text = { type: "string", minLength: 1 } as const;
export const ACTION_USAGE_SCHEMA = { type: "object", properties: { usage_id: text, title: text, detail: { type: "string" }, enabled: { type: "boolean" },
  uses: { type: "array", minItems: 1, items: { type: "object", properties: { kind: { enum: ACTION_USAGE_PART_KINDS }, id: text }, required: ["kind", "id"] } },
  href: { type: "string", pattern: "^/(?![/\\\\])[^\\u0000-\\u0020\\u007f]*$" } }, required: ["usage_id", "title", "enabled"] };
export const ACTION_USAGES_INPUT_SCHEMA = { type: "object", properties: { action: ACTION_REFERENCE_SCHEMA, plugin_id: text }, oneOf: [{ required: ["action"] }, { required: ["plugin_id"] }] } as const;
export const ACTION_USAGES_OUTPUT_SCHEMA = { type: "object", properties: { usages: { type: "array", items: ACTION_USAGE_SCHEMA } }, required: ["usages"] };

export function defineActionUsagesAction(capabilityId: string, title: string, permissions: string[], scope: "project" | "home" = "project"): ActionDefinition<ActionUsagesInput, { usages: ActionUsage[] }> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "List this provider's saved references to the specified capability, or to anything of the specified plugin, without invoking it.", kind: "query", effect: "read", scope, scheduling: "concurrent",
    permissions, audiences: ["user", "agent", "mcp", "plugin"], subject_kinds: [],
    input_type: ACTION_USAGES_INPUT_TYPE, output_type: ACTION_USAGES_OUTPUT_TYPE, input_schema: inputSchemaFor<ActionUsagesInput>()(ACTION_USAGES_INPUT_SCHEMA), output_schema: ACTION_USAGES_OUTPUT_SCHEMA } };
}

/** A saved reference is what was asked about: any action of the plugin; or this action, by its capability, and its provider too when both sides name one. */
export function referencesAction(saved: Pick<ActionReference, "capability_id" | "provider_id">, { action, plugin_id }: ActionUsagesInput): boolean {
  return action ? saved.capability_id === action.capability_id && (!saved.provider_id || !action.provider_id || saved.provider_id === action.provider_id)
    : saved.provider_id === plugin_id;
}
