import type { ContextualCandidate, ContextualLayoutPlan, SurfaceFocus, SurfaceLanding } from "@molis-ai/molis-work-contracts/services/contextual";
import { type ContextApi, newRequestId } from "./api.js";
import type { Chosen } from "./delivery.js";
import { visible, type ShowError } from "./types.js";

interface Target { element: Element; value: SurfaceLanding }

/** The left editor owns the preview. Only its confirmation can spend the frozen choice. */
export function createLanding(api: ContextApi, error: ShowError) {
  let target: Target | null = null;
  let hinted: readonly string[] = [];

  function available() {
    return target && visible(target.element) && !target.element.closest("[data-side-panel]") ? target : null;
  }

  document.addEventListener("molis:surface-landing", event => {
    const element = event.target instanceof Element ? event.target : null;
    if (element?.closest("[data-side-panel]")) return;
    const detail = (event as CustomEvent<SurfaceLanding | null>).detail;
    if (detail?.object && element) {
      const { screen, ...value } = detail;
      const pane_id = element.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane || value.pane_id || "main";
      target = { element, value: { ...value, pane_id } };
    } else if (target?.element === element) target = null;
  });

  function hint(keys: readonly string[], plan: ContextualLayoutPlan | null) {
    const now = plan ? keys.filter(key => plan.candidates.some(item => item.key === key && item.origin === "attach")) : [];
    if (now.some(key => !hinted.includes(key))) available()?.element.dispatchEvent(new CustomEvent("molis:surface-landing-flash"));
    hinted = now;
  }

  async function choose(focus: SurfaceFocus, candidate: ContextualCandidate) {
    const at = available();
    if (!at) { error(new Error(globalThis.t.text("workbench.context-landing.there-no-place-left-put"))); return; }
    const gone = () => error(new Error(globalThis.t.text("workbench.context-landing.what-open-left-has-changed-choose-where-put")));
    const landing = at.value, key = candidate.key;
    const choice = { pane_id: "main", focus, landing, key };
    try {
      const offer = await api.prepare({ ...choice, request_id: newRequestId() });
      if (available() !== at) { gone(); return; }
      let run: Promise<unknown> | undefined;
      const event = new CustomEvent<Chosen>("molis:assistant-context-action-chosen", { cancelable: true, detail: {
        plugin_id: landing.plugin_id, context_id: focus.context_id, key, offer_id: candidate.offer_id,
        apply: candidate.apply, intent: candidate.intent, title: candidate.title, object: landing.object,
        landing, _surface: at.element, prepare: async () => offer,
        run: control => run ??= api.attach({ ...choice, request_id: newRequestId() }, control),
      } });
      window.dispatchEvent(event);
      const taken = event.detail.handled ? await event.detail.handled : event.defaultPrevented;
      if (!taken) gone();
    } catch (reason) { error(reason); }
  }

  return {
    hint, choose,
    forFocus(focus: SurfaceFocus) {
      const at = focus.place && focus.place !== "main" && available();
      return at ? { landing: at.value } : {};
    },
  };
}

export type Landing = ReturnType<typeof createLanding>;
