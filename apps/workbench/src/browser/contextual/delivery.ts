import type { ContextActionChosen, ContextualCandidate, SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { type ContextApi, newRequestId } from "./api.js";

export type Chosen = ContextActionChosen & { _surface?: Element };

export function selectionMaterial(focus: SurfaceFocus, label: string) {
  return {
    title: label + (focus.object.title ? " · " + focus.object.title : ""),
    text: focus.selection_text ?? focus.targets.map(target => target.text).join("\n\n"),
  };
}

export function inHand(focus: SurfaceFocus) {
  return {
    new: true, source: { surface: focus.plugin_id, title: focus.object.title || "" }, object: focus.object,
    materials: [selectionMaterial(focus, globalThis.t.text("workbench.context-actions.selection"))],
  };
}
export type InHand = ReturnType<typeof inHand>;

export function openAssistant(detail: (InHand & { open?: false }) | { work_id: string }) {
  document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail }));
}

/** The owning page decides whether to take the choice. Only its bridge supplies the page header. */
export async function deliver(api: ContextApi, pane_id: "main" | "pane", focus: SurfaceFocus, candidate: ContextualCandidate, target?: Element | null) {
  const request_id = newRequestId();
  const event = new CustomEvent<Chosen>("molis:assistant-context-action-chosen", { cancelable: true, detail: {
    plugin_id: focus.plugin_id, context_id: focus.context_id, key: candidate.key, offer_id: candidate.offer_id,
    apply: candidate.apply, intent: candidate.intent, title: candidate.title, object: focus.object,
    ...(candidate.scope ? { scope: candidate.scope } : {}), ...(target ? { _surface: target } : {}),
    prepare: control => api.prepare({ pane_id, focus, key: candidate.key, request_id }, control),
  } });
  window.dispatchEvent(event);
  const taken = event.detail.handled ? await event.detail.handled : event.defaultPrevented;
  return taken ? null : inHand(focus);
}
