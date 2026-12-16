import { ActionError, isSharedRefusalTextKey, isSubjectReader, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PlacedObject, PlacementObjectState } from "@molis-ai/molis-work-contracts/services/placement";
import type { PlacementPorts, PlacementScope } from "./index.js";

type ReadRefusal = { text_key: string; text_args?: ActionError["text_args"] };

export type PlacementRead = { plugin: { plugin_id: string; title: string } | null } & (
  | { state: "ok"; reason: null; context: ActionSubjectContext }
  | { state: Exclude<PlacementObjectState, "ok">; reason: ReadRefusal; context: null }
);

// Placement can carry a reader's shared words, but cannot resolve its private dictionary or show its diagnostic.
function readerWords(refusal: Pick<ActionError, "text_key" | "text_args">, fallback: ReadRefusal): ReadRefusal {
  if (!refusal.text_key || !isSharedRefusalTextKey(refusal.text_key)) return fallback;
  return { text_key: refusal.text_key, text_args: refusal.text_args };
}

/** Adapt the subject owner's answer; only the owner may say the object is missing. */
export async function readPlacementIn(ports: PlacementPorts, object: PlacedObject, projectId: string): Promise<PlacementRead> {
  let scope: PlacementScope;
  try { scope = await ports.scope(projectId); }
  catch (error) {
    if (error instanceof ActionError && error.code === "placement.project_missing")
      return { state: "missing", reason: { text_key: "workbench.subject-reader.containing-project-was-deleted" }, context: null, plugin: null };
    return { state: "unavailable", reason: { text_key: "workbench.subject-reader.can-t-open-its-location-right-now" }, context: null, plugin: null };
  }
  let views: readonly ActionView[];
  try { views = await scope.client.discover(scope.caller); }
  catch { return { state: "unavailable", reason: { text_key: "workbench.subject-reader.cannot-be-read-now" }, context: null, plugin: null }; }
  const readers = views.filter(view => isSubjectReader(view.action) && view.action.subject_kinds.includes(object.kind));
  const reader = readers.find(view => view.availability.available);
  const plugin = readers[0] ? { plugin_id: readers[0].provider.plugin_id ?? readers[0].provider.provider_id, title: readers[0].provider.title } : null;
  if (!reader) {
    const state = readers[0]?.availability;
    const unavailable = { text_key: "workbench.subject-reader.this-plugin-isn-t-enabled-or-doesn" };
    return { state: "unavailable", reason: state && !state.available ? readerWords(state, unavailable) : unavailable, context: null, plugin };
  }
  try {
    const context = await scope.client.invoke(scope.caller, { capability_id: reader.capability_id, provider_id: reader.provider.provider_id }, { subject_id: object.id }) as ActionSubjectContext;
    if (context.title && !ports.surfaceSource) { await ports.beforeEffect?.(); ports.titles.set(object.kind, object.id, context.title); }
    return { state: "ok", reason: null, context, plugin };
  } catch (error) {
    if (error instanceof ActionError && error.code.endsWith(".not_found"))
      return { state: "missing", reason: { text_key: "workbench.subject-reader.the-original-was-deleted" }, context: null, plugin };
    const unavailable = { text_key: "workbench.subject-reader.cannot-be-read-now" };
    return { state: "unavailable", reason: error instanceof ActionError ? readerWords(error, unavailable) : unavailable, context: null, plugin };
  }
}
