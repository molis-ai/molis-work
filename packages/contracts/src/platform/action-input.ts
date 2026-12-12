import type { ActionDefinition, ActionExecutionContext, ActionHandlerBinding, ActionSchema } from "./actions.js";
import type { JsonSchema } from "./json.js";

/**
 * Connect a definition and its handler. The Kernel has checked the input against the definition's schema before `handle` runs, so the
 * input is taken as its declared type here and no handler writes an `input as X` of its own.
 */
export function bindActionHandler<I, O>(definition: ActionDefinition<I, O>, run: (input: I, caller: ActionExecutionContext) => O | Promise<O>,
  extra?: Pick<ActionHandlerBinding, "execution" | "availability" | "owner_only">): ActionHandlerBinding {
  // `extra` first: a value that is not a literal can carry more keys than its type says, and none may rename the action.
  return { ...extra, capability_id: definition.capability_id, handle: (caller, input) => run(input as I, caller) };
}

// Action input types, read from a schema written as a literal (specs/action-input-contracts §4.2). Types only: an author installs
// contracts and the SDK and nothing else (§4.1). What cannot be read ($ref, conditions without `type`) stays `unknown`, never `any`.
// A tuple without `minItems` is accepted short at run time, so its elements are optional: handlers will drop their own checks on these types.
// `properties` is read before `oneOf` and `anyOf`: keywords at one level must all hold, so the fields alone never claim more than the run-time check (§4.2).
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

// `inputSchemaFor` holds a handwritten public interface and its schema to one shape (§4.3). A bare `I extends InferActionInput<S>` reports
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
      ? [DeepExcess<InferActionInput<S>, I>] extends [never] ? unknown : "schema 有接口没写的键"
      : "接口有 schema 不认识的键"
    : "接口比 schema 宽"
  : "schema 比接口松";
/** A public interface and its schema are two facts, so the compiler holds them together. Returns `ActionSchema`: the literal stays out of `.d.ts`. */
export const inputSchemaFor = <I>() => <const S extends ActionSchema>(schema: S & InputMatches<I, S>): ActionSchema => schema;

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
