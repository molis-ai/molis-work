import { declaredUndo, SELF_RUNNING_OUTPUT_TYPE, type ActionCallContext, type ActionClient, type ActionReference, type ActionView, type SelfRunning, type SelfRunningCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineErrors, type AutomaticReadResult, type AutomaticResumeRequest, type AutomaticRow, type AutomaticStopRequest, type AutomaticStopResult, type MainlineIssue } from "@molis-ai/molis-work-contracts/services/mainline";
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
  if (heldUntil === null || item.next_at === null || item.next_at >= heldUntil) return item;
  return { ...item, next_at: "rule" in item.when ? nextRecurrenceTimes(item.when.rule, Date.parse(heldUntil) - 1)[0]?.at ?? null : heldUntil };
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
  const items = answers.flatMap(answer => answer.items).sort((a, b) => rank(a) - rank(b) || compareCodeUnits(a.next_at ?? "", b.next_at ?? "") || compareCodeUnits(a.title, b.title) || compareCodeUnits(a.id, b.id));
  return { items, issues: answers.flatMap(answer => answer.issues), held_until: heldUntil };
}

/** Who keeps the work, as it is there now, among all that is. */
async function sourceOf(caller: ActionCallContext, client: ActionClient, asked: Required<ActionReference>): Promise<{ views: readonly ActionView[]; source: Required<ActionReference> }> {
  const views = await client.discover(caller), view = views.find(candidate => isSource(candidate) && sameActionReference(asked, actionReferenceOf(candidate)));
  if (!view?.availability.available) throw mainlineErrors.source_changed("The source of this work is unavailable", { key: "workbench.mainline.error.source-changed" });
  return { views, source: actionReferenceOf(view) };
}
const run = (caller: ActionCallContext, client: ActionClient, source: Required<ActionReference>, capability_id: string, input: unknown): Promise<unknown> => client.invoke({ ...caller, validate_authority: async reference => {
  await caller.validate_authority?.(reference);
  await caller.validate_authority?.(source);
} }, { capability_id, provider_id: source.provider_id }, input);

/** The owner is asked again: only the stop it still offers for this one is run, and only one of its own actions. */
export async function stopAutomatic(caller: ActionCallContext, client: ActionClient, request: AutomaticStopRequest): Promise<AutomaticStopResult> {
  const { views, source } = await sourceOf(caller, client, request.source), stop = (await itemsOf(caller, client, source)).find(item => item.id === request.id)?.stop;
  if (!stop || (stop.action.provider_id ?? source.provider_id) !== source.provider_id) throw mainlineErrors.task_changed("This no longer runs by itself, or its owner stops it", { key: "workbench.mainline.error.task-changed" });
  const output = await run(caller, client, source, stop.action.capability_id, stop.input), view = views.find(({ capability_id, provider }) => capability_id === stop.action.capability_id && provider.provider_id === source.provider_id), undo = view && declaredUndo(view, output);
  // An undo its owner keeps for its own page is not offered from here.
  const offered = undo && views.some(({ capability_id, provider, action, availability }) => capability_id === undo.reference.capability_id && provider.provider_id === source.provider_id && availability.available && action.audiences.includes(caller.audience));
  return { stopped: true, ...(offered ? { back: { capability_id: undo.reference.capability_id, input: undo.input } } : {}) };
}

/** Takes such a stop back. Nothing but what an action of that owner declares as its undo is run so. */
export async function resumeAutomatic(caller: ActionCallContext, client: ActionClient, { source: asked, back }: AutomaticResumeRequest): Promise<{ resumed: true }> {
  const { views, source } = await sourceOf(caller, client, asked);
  if (!views.some(({ provider, action }) => provider.provider_id === source.provider_id && action.undo?.capability_id === back.capability_id)) throw mainlineErrors.task_changed("Nothing there is taken back that way", { key: "workbench.mainline.error.task-changed" });
  await run(caller, client, source, back.capability_id, back.input);
  return { resumed: true };
}
