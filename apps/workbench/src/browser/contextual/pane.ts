import type { ContextualCandidate, SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { barAsking, CARRY_EDGE_EVENT, putAgain, type CarryDetail, type DroppedFiles } from "./carry-source.js";
import { createContextApi, deliver, type PaneHost, type SelectionOnly } from "./api.js";
import { anchorFor, coarse, listenToSelection, observeObjects, type MakeToolbar, type ToolbarView } from "./view.js";

export type ToPane =
  | { type: "workbench-context-view"; op: "idle" }
  | { type: "workbench-context-view"; op: "render"; view: ToolbarView; summon?: boolean }
  | { type: "workbench-context-action-chosen"; context_id: string; candidate: ContextualCandidate }
  | { type: "workbench-context-made"; id: number }
  | { type: "workbench-context-edge" };

/** A side tool draws its own toolbar. Its parent owns the plan and checks the frame before taking a choice. */
export function mount(host: PaneHost | SelectionOnly, makeToolbar: MakeToolbar) {
  listenToSelection();
  if ("surfaceOnly" in host) return;
  observeObjects(host.route);
  if (window.parent === window || !document.body.matches("[data-side-view]")) return;
  const api = createContextApi(host.route);
  let shown: SurfaceFocus | null = null;
  const say = (message: { type: string; key?: string; pointed?: string[]; x?: number; y?: number }) => {
    if (shown) parent.postMessage({ ...message, context_id: shown.context_id }, location.origin);
  };
  const toolbar = makeToolbar({
    translate: host.translate, inset: { top: 0, bottom: 0 }, width: () => innerWidth,
    choose: key => say({ type: "workbench-context-action-choose", key }),
    assistant: () => say({ type: "workbench-context-assistant" }),
    dismiss: () => say({ type: "workbench-context-dismiss" }),
    hold: state => say({ type: "workbench-context-hold", ...state, pointed: toolbar.pointed() }),
    settled: () => say({ type: "workbench-context-hold" }),
  });

  document.addEventListener("molis:surface-focus", event => {
    const detail = (event as CustomEvent<SurfaceFocus | null>).detail;
    shown = detail && typeof detail === "object" ? detail : null;
    const { screen, ...plain } = shown ?? {};
    parent.postMessage({ type: "workbench-surface-focus", focus: shown ? plain : null }, location.origin);
    if (shown) toolbar.place();
    else toolbar.hide();
  });
  document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key === "." && toolbar.hidden() && shown?.activity === "editing") {
      event.preventDefault();
      say({ type: "workbench-context-summon" });
    }
    const bar = barAsking(event);
    if (!bar || !shown) return;
    event.preventDefault();
    const { left: x, bottom: y } = bar.getBoundingClientRect();
    say({ type: "workbench-context-places", x, y });
  });
  // 「说一句就建」 in a side tool: its panel opens in the page around, which has the room and the result card.
  const asked = new Map<number, () => void>();
  let last = 0;
  document.addEventListener("molis:context-new", event => {
    const { made, plugin_id, intake_id, text, rect } = (event as CustomEvent<{ made?: () => void; plugin_id?: string; intake_id: string; text?: string; rect?: object }>).detail;
    if (made) asked.set(++last, made);
    parent.postMessage({ type: "workbench-context-new", id: last, plugin_id, intake_id, text, rect }, location.origin);
  });
  window.addEventListener("message", (event: MessageEvent<ToPane>) => {
    if (!host.paneMessages.fromParent(event)) return;
    const data = event.data;
    if (data.type === "workbench-context-made") {
      asked.get(data.id)?.();
      asked.delete(data.id);
      return;
    }
    if (data.type === "workbench-context-edge") { from?.dispatchEvent(new CustomEvent(CARRY_EDGE_EVENT)); return; }
    if (data.type === "workbench-context-view") {
      if (data.op === "idle") toolbar.hide();
      else if (shown && data.view && data.view.context_id === shown.context_id) {
        toolbar.show({ ...data.view, touch: coarse(), anchor: anchorFor(() => shown) });
        if (data.summon) toolbar.focus();
      }
      return;
    }
    if (data.type !== "workbench-context-action-chosen" || !shown || !data.candidate || data.context_id !== shown.context_id) return;
    const focus = shown;
    void deliver(api, "pane", focus, data.candidate).then(fallback => {
      if (fallback) parent.postMessage({ type: "workbench-context-action-unhandled", context_id: focus.context_id,
        key: data.candidate.key, detail: fallback }, location.origin);
    });
  });
  // What is dragged here is in a plugin's page inside this one, whose adapter has checked the press and says where the pointer is in this
  // window. How it goes on and ends is said also when what was in hand has changed since.
  let carried: string | null = null, from: EventTarget | null = null;
  const carry = (step: CarryDetail) => {
    if (step.phase === "put") { parent.postMessage({ type: "workbench-context-put", plugin: step.item?.plugin, put: putAgain(step) }, location.origin); return; }
    if (step.phase === "start") carried = shown?.context_id ?? "";
    if (carried === null) return;
    parent.postMessage({ type: "workbench-context-carry", context_id: carried, step }, location.origin);
    if (step.phase !== "start" && step.phase !== "move") carried = from = null;
  };
  document.addEventListener("molis:context-carry", event => {
    const step = (event as CustomEvent<CarryDetail>).detail;
    if (step.phase === "start") from = event.target;
    carry(step);
  });
  window.addEventListener("pagehide", () => carry({ phase: "cancel" }));
  // And files from another app that are over the page in here, or were let go where it has no use for them.
  document.addEventListener("molis:files", event => parent.postMessage({ type: "workbench-context-files", dropped: (event as CustomEvent<DroppedFiles | null>).detail }, location.origin));
  window.addEventListener("pagehide", () => parent.postMessage({ type: "workbench-surface-focus", focus: null }, location.origin));
  return null;
}
