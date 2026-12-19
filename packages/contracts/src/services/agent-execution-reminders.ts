/**
 * The platform's execution reminders (62-4B-1f): short notes the Host appends at the tail of a running round's conversation, through
 * the same supplement channel the Host's other notes take, each from a structured fact the Host recorded itself (a write receipt, a
 * size, a count), never from reading the task or a file's words (decision 90). They are marked as the platform's, never the person's,
 * and nothing is computed or written for a round once it is stopping. Each one can be switched off on its own.
 *
 * - `scope`: a turn wrote in a package or module outside those the current step has written in so far.
 * - `macro`: a turn changed the project's structure: a new package or module, or the dependency names a `package.json` lists.
 * - `repeat_notice`: the runtime's own note on repeated failures or text (`config.agent.repeatNotice`). The platform adds no second
 *   one; this switch is the runtime's setting, fixed when the Home starts its runtime, so a change takes effect at the next start.
 * - `living_document`: a file the round keeps growing only by appending (its earlier bytes unchanged) on `appends` turns in a row (a
 *   turn that writes it several times counts once, by what it left), and at least `min_bytes` long, is pointed out once; the count
 *   starts again after that or after a turn that left it any other way.
 *
 * One setting for every Agent of the person's Home, read once when a round starts and recorded with the round
 * (`AgentFrozenStart.execution_reminders`).
 */
export const AGENT_EXECUTION_REMINDERS_SETTING = "agent.execution_reminders";

// A type, not an interface: a stored setting's value is JSON, and only a type takes the JSON index signature.
export type AgentExecutionReminders = {
  readonly scope: boolean;
  readonly macro: boolean;
  readonly repeat_notice: boolean;
  readonly living_document: { readonly enabled: boolean; readonly appends: number; readonly min_bytes: number };
};

export const DEFAULT_AGENT_EXECUTION_REMINDERS: AgentExecutionReminders = {
  scope: true,
  macro: true,
  repeat_notice: true,
  living_document: { enabled: true, appends: 3, min_bytes: 8192 },
};

export const AGENT_EXECUTION_REMINDERS_SCHEMA = {
  type: "object", additionalProperties: false, required: ["scope", "macro", "repeat_notice", "living_document"] as string[],
  properties: {
    scope: { type: "boolean" },
    macro: { type: "boolean" },
    repeat_notice: { type: "boolean" },
    living_document: { type: "object", additionalProperties: false, required: ["enabled", "appends", "min_bytes"] as string[], properties: {
      enabled: { type: "boolean" },
      appends: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      min_bytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    } },
  },
} as const;

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const exactly = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const count = (value: unknown, minimum: number) => typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;

export function isAgentExecutionReminders(value: unknown): value is AgentExecutionReminders {
  if (!record(value) || !exactly(value, AGENT_EXECUTION_REMINDERS_SCHEMA.required) || [value.scope, value.macro, value.repeat_notice].some(flag => typeof flag !== "boolean")) return false;
  const living = value.living_document;
  return record(living) && exactly(living, AGENT_EXECUTION_REMINDERS_SCHEMA.properties.living_document.required)
    && typeof living.enabled === "boolean" && count(living.appends, 1) && count(living.min_bytes, 0);
}

/**
 * Which reminder a round was given and the facts it was given it on, for a page to say so in the person's words. Only the Host's
 * own record: the wording the model read is never read back.
 */
export type AgentExecutionReminderFacts =
  | { readonly kind: "living-document"; readonly path: string; readonly bytes: number; readonly appends: number }
  /** Modules are directories in the round's folder that hold a package manifest (`.` is the folder itself). */
  | { readonly kind: "scope"; readonly step_modules: readonly string[]; readonly new_modules: readonly string[] }
  | { readonly kind: "macro"; readonly changes: readonly AgentStructureChange[] };

/**
 * One change to the project's structure a turn made, read from a manifest it wrote, each manifest parsed by its own format only: a
 * manifest of any listed kind that did not exist before (a new package or module), or a `package.json` whose dependency lists gained
 * or lost names, with those added whose version points inside the workspace or at a local folder (`workspace:`, `file:`, `link:`).
 * The dependencies of other kinds of manifest are not parsed.
 */
export type AgentStructureChange =
  | { readonly path: string; readonly change: "new-module" }
  | { readonly path: string; readonly change: "dependencies"; readonly added: readonly string[]; readonly removed: readonly string[]; readonly local: readonly string[] };

export type AgentExecutionReminderKind = AgentExecutionReminderFacts["kind"];
