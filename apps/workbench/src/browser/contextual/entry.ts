import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { createContextApi } from "./api.js";
import { createBar, type Bar } from "./bar.js";
import { createBus, type Bus } from "./bus.js";
import { createCards } from "./cards.js";
import { createChoices, type Choices } from "./choices.js";
import type { InHand } from "./delivery.js";
import { createLanding } from "./landing.js";
import { observeObjects } from "./naming.js";
import { listenToSelection } from "./selection.js";
import { listenToIntake, listenToStarters } from "./starters.js";
import type { ContextHost, SelectionOnly, ShowError, SideFrame } from "./types.js";
import type { MakeToolbar } from "./view.js";

type FromPane =
  | { type: "workbench-surface-focus"; focus: SurfaceFocus | null }
  | { type: "workbench-context-action-unhandled"; context_id: string; key: string; detail: InHand }
  | { type: "workbench-context-action-choose"; context_id: string; key: string }
  | { type: "workbench-context-assistant" | "workbench-context-dismiss" | "workbench-context-summon"; context_id: string }
  | { type: "workbench-context-hold"; context_id: string; interacting?: boolean; pinned?: string[]; pointed?: string[] };

function listenToSideViews(sideFrame: SideFrame, bus: Bus, bar: Bar, choices: Choices) {
  window.addEventListener("message", (event: MessageEvent<FromPane>) => {
    // S-30 uses the side panel's one check of both origin and actual sender.
    const frame = sideFrame(event), data = event.data;
    if (!frame) return;
    if (data.type === "workbench-surface-focus") {
      bus.report({ pane: "side", element: frame, frame }, data.focus);
      return;
    }
    const current = bus.current();
    if (current?.source.frame !== frame || data.context_id !== current.focus.context_id) return;
    if (data.type === "workbench-context-action-unhandled" && data.detail) choices.unhandled(data.context_id, data.key, data.detail);
    else if (data.type === "workbench-context-action-choose") choices.chooseFrom(data.context_id, data.key);
    else if (data.type === "workbench-context-assistant") choices.bringToAssistant();
    else if (data.type === "workbench-context-dismiss") bus.dismiss();
    else if (data.type === "workbench-context-summon") bar.summon(true);
    else if (data.type === "workbench-context-hold") {
      const pinned = Array.isArray(data.pinned) ? data.pinned.filter(key => typeof key === "string").slice(0, 8) : [];
      bar.hold({ interacting: !!data.interacting, pinned }, Array.isArray(data.pointed) ? data.pointed.slice(0, 16) : []);
    }
  });
}

/** The main workbench owns one bus. Its toolbar and side documents only report gestures. */
function mount(host: ContextHost | SelectionOnly, makeToolbar: MakeToolbar, sideFrame: SideFrame) {
  listenToSelection();
  if ("surfaceOnly" in host) return;
  const api = createContextApi(host.route);
  const known = observeObjects(host.route);
  const error: ShowError = reason => host.showToast((reason as Error)?.message
    || globalThis.t.text("workbench.context-bar.can-t-do-that-right-now-try-again"), true);
  const landing = createLanding(api, error);
  const bar: Bar = createBar(host, makeToolbar, {
    current: () => bus.current(), choose: key => choices.choose(key), assistant: () => choices.bringToAssistant(),
    dismiss: () => bus.dismiss(), leave: () => bus.leave(), hint: landing.hint,
  });
  const bus = createBus(api, bar, landing, error);
  const cards = createCards(api, landing, error);
  const choices = createChoices(host, api, bus, bar, landing, cards, error);
  listenToIntake(known, cards, error);
  listenToStarters(host.records, api, bus, bar, choices, error);
  listenToSideViews(sideFrame, bus, bar, choices);
  return { current: () => bus.current()?.focus ?? null, plan: () => bar.plan };
}

// The shell's initialization script supplies the design-system toolbar and shared side-frame check.
declare global { var molisContextual: { mount: typeof mount } }
globalThis.molisContextual = { mount };
