import type { CharacterTaskSelection } from "@molis-ai/molis-work-contracts/modules/characters";
import type { EntityRef, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";

/** What a workflow is made of: steps in order, each one a thing to do. Shapes and the few rules the page shares with the actions: nothing here needs a runtime. */

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** A value an earlier step handed on: `path` is a dot path in that step's result, `name[]` going through a list; empty, the whole result. */
export interface StepValue { readonly step: string; readonly path: string }
/**
 * Where one blank of a step is filled from: a fixed value (`label` is what the person picked it by, when it is an object's id), an earlier step's
 * result, or words with results written in between.
 */
export type ValueSource = { readonly value: JsonValue; readonly label?: string } | StepValue | { readonly text: readonly (string | StepValue)[] };

interface StepBase { readonly step_id: string }
/** Something a plugin can do: any action it opens to workflows. `subject` is the object the person picked, for showing and opening it. */
export interface AbilityStep extends StepBase {
  readonly type: "ability";
  readonly action: ExactActionReference;
  /** The action's and its provider's names when it was picked, shown while the plugin is off or gone. */
  readonly title: string;
  readonly group: string;
  readonly subject?: EntityRef & { readonly title: string };
  readonly input: Readonly<Record<string, ValueSource>>;
}
/**
 * Done by AI from what earlier steps handed on. `write`: the model writes it at once. `work`: the Assistant or the role does it in a conversation of
 * its own, with its tools. `role` is whose way of working it takes; none, the Assistant's own. Writing hands on `{ title, text }`, and under
 * `parts` each further piece the person asked for by name; work hands on `{ text }`, what the conversation answered.
 */
export interface AiStep extends StepBase {
  readonly type: "ai";
  readonly how: "write" | "work";
  readonly instructions: string;
  readonly uses: readonly StepValue[];
  /** Without `ref` it is only a name: the workflow came from another space, and no role here is called that (118-4). */
  readonly role?: { readonly ref?: CharacterTaskSelection; readonly title: string };
  readonly parts?: readonly { readonly id: string; readonly title: string }[];
}
export const TEST_OPERATORS = ["empty", "not_empty", "equals", "contains", "at_least", "at_most"] as const;
export type TestOperator = (typeof TEST_OPERATORS)[number];
/** What a plain comparison answers. */
export const TEST_ANSWERS = ["yes", "no"] as const;
/** One way on from a judge step: the answers that take it, and what is done on it before the run goes on below the judge step. */
export interface JudgePath { readonly path_id: string; readonly when: readonly string[]; readonly steps: readonly WorkflowStep[] }
/**
 * Decides how the run goes on, by a published judgment rule or by a plain comparison. Either the answers in `pass` let it through (a comparison
 * that holds always does), or `paths` says what each answer leads to. An answer with no way on ends the run; beside `paths`, `otherwise: "show"`
 * stops for the person to look first.
 */
export interface JudgeStep extends StepBase {
  readonly type: "judge";
  readonly uses: readonly StepValue[];
  readonly rule?: ExactActionReference & { readonly title: string };
  readonly pass?: readonly string[];
  readonly test?: { readonly operator: TestOperator; readonly than?: string | number };
  readonly paths?: readonly JudgePath[];
  readonly otherwise?: "show";
}
/** Stops for the person to read, and change, what a step wrote. Its result is `{ text }`, as the person left it. */
export interface ReviewStep extends StepBase { readonly type: "review"; readonly uses: readonly StepValue[] }
/**
 * Does its own steps once for each thing in a list an earlier step handed on (`uses`, one value), one thing after another. Inside,
 * `{ step: <this one>, path: "item.…" }` reads the thing at hand; after it, `done` and `skipped` say how many went which way. What an earlier run
 * did is left out, told by the id the list's action declares (`result_items`), unless `all`. It stands only in the workflow's own list.
 */
export interface EachStep extends StepBase { readonly type: "each"; readonly uses: readonly StepValue[]; readonly all?: true; readonly steps: readonly WorkflowStep[] }
export type WorkflowStep = AbilityStep | AiStep | JudgeStep | ReviewStep | EachStep;

/** When a workflow starts besides the person's own press. Anyone who edits it may write this down; only the person turns it on (`workflows.auto.open`). */
export interface WorkflowStart { readonly time?: RecurrenceTiming; readonly watch?: WatchedObject }
/** An object of a plugin that a workflow starts for when it changes; `title` is what it was called when it was chosen. */
export interface WatchedObject { readonly owner: string; readonly kind: string; readonly id: string; readonly title: string }
/**
 * What started a run that nobody pressed for. A change made by runs of other workflows names them: that is how two that set each other off are told.
 * `taken`: the person took it up once the workflow was off; from then on it goes on as them, and no longer as the workflow.
 */
export type StartedBy = ({ readonly kind: "time"; readonly at: string } | { readonly kind: "change"; readonly at: string; readonly from?: readonly string[] }) & { readonly taken?: true };

export const isStepValue = (source: ValueSource | string): source is StepValue => typeof source === "object" && "step" in source;

export const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** C-05 floor: same-origin internal path only, matching `action-types-meta.ts` (never `//host`, `https:`, `javascript:`, backslashes or control chars). */
export const isInternalHref = (value: unknown): value is string =>
  typeof value === "string" && /^\/(?!\/)/u.test(value) && !/[\\\u0000-\u0020\u007f]/u.test(value);

/** A value as words, where words are wanted: a list of plain values reads as one line of them, anything with parts as its JSON. */
export function asText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every(item => !record(item) && !Array.isArray(item))) return value.map(asText).filter(Boolean).join(", ");
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

/** The value at a path of a step's result; `undefined` when the result has none there. `rows[].email` is the `email` of every row that has one. */
export function valueAt(result: unknown, path: string): unknown {
  if (!path) return result;
  const [head, ...rest] = path.split(".");
  const list = head!.endsWith("[]"), name = list ? head!.slice(0, -2) : head!;
  const found = name === "" ? result : record(result) && Object.hasOwn(result, name) ? result[name] : undefined;
  if (!list) return rest.length ? valueAt(found, rest.join(".")) : found;
  if (!Array.isArray(found)) return undefined;
  return rest.length ? found.map(item => valueAt(item, rest.join("."))).filter(item => item !== undefined && item !== null) : found;
}

/**
 * Why the platform or this plugin keeps a step from being done with nobody there: the words ask for the person's press, and nothing went wrong. Their
 * press does it as them (C-11).
 */
export const asksForPress = ({ problem }: { readonly problem?: object }): boolean => !!problem && "key" in problem && PRESS_KEYS.includes(problem.key as string);
const PRESS_KEYS: readonly string[] = ["workflows.work.press", "workflows.error.action-absent", "workbench.unattended.error.narrow", "workbench.unattended.error.unread", "workbench.unattended.error.apart", "workbench.unattended.error.beyond"];
/** A field that only tells things apart, by how it is named: `id`, `form_id`. */
export const namesOnly = (path: string): boolean => /(?:^|[._])id$/u.test(path.replaceAll("[]", ""));
/** What tells one thing in a list from the others; nothing when a part of that is missing. */
export const itemIdOf = (paths: string | readonly string[], value: unknown): string => {
  const parts = [paths].flat().map(path => asText(valueAt(value, path)));
  return parts.length === 1 ? parts[0]! : parts.every(Boolean) ? JSON.stringify(parts) : "";
};

export type ValueType = "text" | "number" | "boolean" | "list" | "object";

/** What an AI, review or judge step hands on. */
export const OWN_VALUES: Record<Exclude<WorkflowStep["type"], "ability">, readonly { readonly path: string; readonly key: string; readonly type: ValueType }[]> = {
  // Writing also hands on its title, and each piece asked for by name (`AiStep.parts`).
  ai: [{ path: "text", key: "workflows.value.text", type: "text" }],
  review: [{ path: "text", key: "workflows.value.text", type: "text" }],
  judge: [{ path: "choice", key: "workflows.value.choice", type: "text" }],
  each: [{ path: "done", key: "workflows.value.done", type: "number" }, { path: "skipped", key: "workflows.value.skipped", type: "number" }],
};

/**
 * `running`: it goes on by itself. `waiting`: only the person can move it on (a send to nod to, something to read). `checking`: a step changed or
 * sent something and nobody said whether it happened. `held`: a step could not be done; the person tries again after fixing it. `ended`: a
 * judge step let it go no further, which is a result, not a failure. `stopped`: the person stopped it, or chose not to send.
 */
export const RUN_STATES = ["running", "waiting", "checking", "held", "done", "ended", "stopped"] as const;
export type RunState = (typeof RUN_STATES)[number];
export const OPEN_RUN_STATES: readonly RunState[] = ["running", "waiting", "checking", "held"];
