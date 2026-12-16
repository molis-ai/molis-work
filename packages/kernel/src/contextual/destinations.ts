import { createHash } from "node:crypto";
import { isIrreversible, isSubjectReader, takesSelectedText, type ActionAvailability, type ActionView, type EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ContextualCandidate, SurfaceFocus, SurfaceLanding, SurfacePlace } from "@molis-ai/molis-work-contracts/services/contextual";

/**
 * Where the thing in hand can be put (context-program §3.3, §3.4): the commands that declare `intake` (create an Item) or
 * `attach` (add to the object open on the left), read from one authorized directory snapshot like every other candidate.
 * Nothing here knows a plugin: a destination exists because a provider declared it, and goes when the provider is disabled.
 */

/** How many destinations go to the judgment; the rest of the budget is for the actions on the thing itself. */
export const MAX_JUDGED_DESTINATIONS = 8;

export const isDestination = (candidate: Pick<ContextualCandidate, "origin">): boolean => candidate.origin === "intake" || candidate.origin === "attach";

/** Fixed identity that fits Jev's 64-character option key; the words and the landing are not identity. */
function destinationKey(kind: "intake" | "attach", view: ActionView, id: string): string {
  return `${kind}.` + createHash("sha256").update(JSON.stringify([view.provider.provider_id, view.capability_id, id])).digest("hex").slice(0, 57);
}

const placeOf = (focus: SurfaceFocus): SurfacePlace => focus.place ?? "main";
const ownerOf = (view: ActionView) => view.provider.plugin_id ?? view.provider.provider_id;

/** Keep a refusal's words with the candidate, without copying arbitrary provider fields onto it. */
export function candidateAvailability(state: ActionAvailability, effect: EffectClass): ActionAvailability {
  if (!state.available) {
    return { available: false, code: state.code, reason: state.reason, ...(state.kind && { kind: state.kind }),
      ...(state.text_key && { text_key: state.text_key }), ...(state.text_args && { text_args: state.text_args }) };
  }
  return isIrreversible(effect)
    ? { available: false, code: "actions.unavailable", reason: "Irreversible actions cannot be suggested", text_key: "workbench.kernel.error.irreversible" }
    : { available: true };
}

function candidateOf(kind: "intake" | "attach", view: ActionView, declared: { title: string; verb: string; describe: string; effect?: "creates" | "proposes"; multiple?: boolean }, id: string, own: boolean, position?: SurfaceLanding["position"]): ContextualCandidate {
  const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  return { key: destinationKey(kind, view, id), offer_id: id, title: declared.verb, intent: "capture", apply: "record", hint: declared.describe,
    source: reference, action: reference, provider_title: view.provider.title, ...candidateAvailability(view.availability, view.action.effect),
    origin: kind, ...(position ? { position } : {}), ...(declared.effect === "proposes" || declared.multiple ? { always_card: true as const } : {}), ...(own ? { own: true as const } : {}) };
}

/**
 * The destinations for what is in hand. A creation entry fits anything the person has in hand (not the bare page). An append
 * needs the thing to be somewhere other than the left, a landing on the left that is one of the provider's own kinds, and a
 * position the declaration accepts: a declaration without positions is for the landing being the object itself.
 */
export function destinationCandidates(directory: readonly ActionView[], focus: SurfaceFocus, landing?: SurfaceLanding | null): ContextualCandidate[] {
  if (focus.granularity === "page") return [];
  const place = placeOf(focus);
  const here = (places?: readonly SurfacePlace[]) => !places || places.includes(place);
  return directory.flatMap(view => {
    const { intake, attach } = view.action;
    const found: ContextualCandidate[] = [];
    const own = ownerOf(view) === focus.plugin_id;
    if (intake && takesSelectedText(intake) && here(intake.places)) found.push(candidateOf("intake", view, intake, intake.intake_id, own));
    if (attach && place !== "main" && landing && landing.object.kind === attach.item_kind && landing.plugin_id === ownerOf(view) && here(attach.places)
      && (attach.positions ? landing.position !== "object" && attach.positions.includes(landing.position) : landing.position === "object")) {
      found.push(candidateOf("attach", view, attach, attach.attach_id, false, landing.position));
    }
    return found;
  });
}

/** The object kinds whose readers sit at Home scope: a person's own space, whose content never goes to a judgment (spec §4.2). */
export function privateObjectKinds(directory: readonly ActionView[]): ReadonlySet<string> {
  return new Set(directory.filter(view => view.action.scope === "home" && isSubjectReader(view.action)).flatMap(view => view.action.subject_kinds));
}
