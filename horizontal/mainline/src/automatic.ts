import { SELF_RUNNING_OUTPUT_TYPE, type ActionCallContext, type ActionClient, type ActionReference, type ActionView, type SelfRunning, type SelfRunningCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineErrors, type AutomaticReadResult, type AutomaticRow, type AutomaticStopRequest, type MainlineIssue } from "@molis-ai/molis-work-contracts/services/mainline";
import { actionReferenceOf, compareCodeUnits, isProjectReadQuery, nextRecurrenceTimes, sameActionReference } from "@molis-ai/molis-work-plugin-sdk";
import { codeOf, untilCancelled } from "./sources.js";

/** What a project does by itself, asked of everyone who says so. Nothing is stored here; every call asks again, and what a caller may not read is not in it. */
const isSource = (view: ActionView): boolean => view.action.output_type === SELF_RUNNING_OUTPUT_TYPE && isProjectReadQuery(view);

const itemsOf = async (caller: ActionCallContext, client: Pick<ActionClient, "invoke">, source: Required<ActionReference>): Promise<SelfRunning[]> =>
  (await untilCancelled(caller.signal, signal => client.invoke({ ...caller, query_only: true, signal }, source, {})) as SelfRunningCollection).items;

/**
 * An owner says when its rule comes next; while all of it is held back that time is passed over, or waits, as the due registry does with it
 * (`DueRegistry.hold`). It is worked out here once, so that no owner has to know of the hold.
 */
function afterHold(item: SelfRunning, heldUntil: string | null): SelfRunning {
  if (heldUntil === null || item.next_at === null) return item;
  const next = Date.parse(item.next_at), release = Date.parse(heldUntil);
  if (next >= release) return item;
  if ("every_minutes" in item.when) {
    const step = item.when.every_minutes * 60_000;
    const resumed = new Date(next + Math.ceil((release - next) / step) * step);
    return { ...item, next_at: resumed.getUTCFullYear() <= 9999 ? resumed.toISOString() : null };
  }
  return { ...item, next_at: "rule" in item.when ? nextRecurrenceTimes(item.when.rule, release - 1)[0]?.at ?? null : heldUntil };
}

/** `names` gives each source the name the person knows it by; without it, the one it registered under. */
export async function readAutomatic(caller: ActionCallContext, client: ActionClient, heldUntil: string | null, names?: (views: readonly ActionView[]) => ReadonlyMap<ActionView, string>): Promise<AutomaticReadResult> {
  const views = (await client.discover({ ...caller, query_only: true })).filter(isSource), named = names?.(views);
  const answers = await Promise.all(views.map(async (view): Promise<{ items: AutomaticRow[]; issues: MainlineIssue[] }> => {
    const source = actionReferenceOf(view), title = named?.get(view) ?? view.provider.title, issue = (code: string) => ({ items: [], issues: [{ source, title, code }] });
    if (!view.availability.available) return view.availability.code === "actions.plugin_disabled" ? { items: [], issues: [] } : issue(view.availability.code);
    try {
      const { plugin_id, icon } = view.provider, origin = { title, ...(plugin_id ? { plugin_id } : {}), ...(icon ? { icon } : {}) };
      return { items: (await itemsOf(caller, client, source)).map(item => ({ ...afterHold(item, heldUntil), source, origin })), issues: [] };
    } catch (error) {
      caller.signal?.throwIfAborted();
      return issue(codeOf(error));
    }
  }));
  // What waits for the person first, then the soonest, then what waits for a change, then what is off.
  const rank = (row: AutomaticRow) => row.state === "waiting" ? 0 : row.state === "off" ? 3 : row.next_at ? 1 : 2;
  const at = (row: AutomaticRow) => row.next_at ? Date.parse(row.next_at) : -Infinity;
  const items = answers.flatMap(answer => answer.items).sort((a, b) => rank(a) - rank(b) || at(a) - at(b) || compareCodeUnits(a.title, b.title) || compareCodeUnits(a.id, b.id));
  return { items, issues: answers.flatMap(answer => answer.issues), held_until: heldUntil };
}

/** The owner is asked again: only the stop it still offers for this one is run, and only one of its own actions. */
export async function stopAutomatic(caller: ActionCallContext, client: ActionClient, request: AutomaticStopRequest): Promise<{ stopped: true }> {
  const view = (await client.discover(caller)).find(candidate => isSource(candidate) && sameActionReference(request.source, actionReferenceOf(candidate)));
  if (!view?.availability.available) throw mainlineErrors.source_changed("The source of this work is unavailable", { key: "workbench.mainline.error.source-changed" });
  const source = actionReferenceOf(view), stop = (await itemsOf(caller, client, source)).find(item => item.id === request.id)?.stop;
  if (!stop || (stop.action.provider_id ?? source.provider_id) !== source.provider_id) throw mainlineErrors.task_changed("This no longer runs by itself, or its owner stops it", { key: "workbench.mainline.error.task-changed" });
  await client.invoke({ ...caller, validate_authority: async reference => {
    await caller.validate_authority?.(reference);
    await caller.validate_authority?.(source);
  } }, { capability_id: stop.action.capability_id, provider_id: source.provider_id }, stop.input);
  return { stopped: true };
}
