import type { AgentRunView } from "./agent-host-run-view.js";

type Turn = AgentRunView["turns"][number];
type Step = AgentRunView["activity"][number];

/**
 * A published view and everything in it is read-only. Host and page subscribers share entries. Freeze only the new parts
 * of each publication; an unchanged tail or field is already frozen.
 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

export function freezeAgentRunView(view: AgentRunView): AgentRunView {
  return deepFreeze(view);
}

/** The tail of a list from its first entry that is not the same as before: everything before `from` is kept as it was. */
export interface AgentRunListTail<T> {
  readonly from: number;
  readonly entries: readonly T[];
}

/**
 * One frame of a followed round (91-2). The first frame is the whole view. Each later frame carries only what changed since the frame
 * before it: the fields whose value changed, the fields that went away, and for the turn and step lists the tail from the first entry
 * that changed. A published view never changes an entry in place, so an unchanged entry is the same object. `end` says the round has
 * ended and nothing more will come; a stream that stops without it was cut (the page's access, its account, or the connection).
 */
export type AgentRunStreamFrame =
  | { readonly type: "view"; readonly view: AgentRunView }
  | {
    readonly type: "patch";
    readonly fields?: Partial<AgentRunView>;
    readonly removed?: readonly (keyof AgentRunView)[];
    readonly turns?: AgentRunListTail<Turn>;
    readonly activity?: AgentRunListTail<Step>;
  }
  | { readonly type: "end" };

const LISTS = new Set<keyof AgentRunView>(["turns", "activity"]);

function tail<T>(before: readonly T[], after: readonly T[]): AgentRunListTail<T> | undefined {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  return from === before.length && from === after.length ? undefined : { from, entries: after.slice(from) };
}

/** What changed from `before` to `after`, both published views of the same round; nothing when they are the same. */
export function agentRunPatch(before: AgentRunView, after: AgentRunView): AgentRunStreamFrame | undefined {
  const fields: Record<string, unknown> = {}, removed: (keyof AgentRunView)[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof AgentRunView>) {
    if (LISTS.has(key) || before[key] === after[key]) continue;
    if (after[key] !== undefined) fields[key] = after[key];
    else removed.push(key);
  }
  const turns = tail(before.turns, after.turns), activity = tail(before.activity, after.activity);
  if (!turns && !activity && !removed.length && !Object.keys(fields).length) return undefined;
  return { type: "patch", ...(Object.keys(fields).length ? { fields: fields as Partial<AgentRunView> } : {}), ...(removed.length ? { removed } : {}),
    ...(turns ? { turns } : {}), ...(activity ? { activity } : {}) };
}

/** The view after `frame`: a `view` frame replaces it, a `patch` applies to it, and `end` leaves it as it is. */
export function applyAgentRunFrame(view: AgentRunView | undefined, frame: AgentRunStreamFrame): AgentRunView | undefined {
  if (frame.type === "view") return frame.view;
  if (frame.type === "end" || !view) return view;
  const next: AgentRunView = {
    ...view,
    ...frame.fields,
    ...(frame.turns ? { turns: [...view.turns.slice(0, frame.turns.from), ...frame.turns.entries] } : {}),
    ...(frame.activity ? { activity: [...view.activity.slice(0, frame.activity.from), ...frame.activity.entries] } : {}),
  };
  for (const key of frame.removed ?? []) Reflect.deleteProperty(next, key);
  return next;
}
