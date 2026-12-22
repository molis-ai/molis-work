import { toastFailure } from "../browser-utils.js";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { createContextApi, inHand, type ContextApi, type ContextHost, type InHand, type SelectionOnly, type ShowError, type SideFrame } from "./api.js";
import { createBar, createBus, createLanding, tell, type Bar, type Bus, type Landing } from "./bus.js";
import { isCarryStep, reportCarry, type CarryStep } from "./carry-source.js";
import { createCarrying, loadCarry, type CarryPorts, type Carrying } from "./carry-loader.js";
import { createCards, createChoices, listenToIntake, listenToNew, listenToStarters, type Cards, type Choices } from "./choices.js";
import { listenToSelection, observeObjects, type MakeToolbar } from "./view.js";

type FromPane =
  | { type: "workbench-surface-focus"; focus: SurfaceFocus | null }
  | { type: "workbench-context-action-unhandled"; context_id: string; key: string; detail: InHand }
  | { type: "workbench-context-action-choose"; context_id: string; key: string }
  | { type: "workbench-context-carry"; context_id: string; step: CarryStep }
  | { type: "workbench-context-new"; id: number; plugin_id?: string; intake_id: string; text?: string; rect?: { left: number; top: number; bottom: number } }
  | { type: "workbench-context-assistant" | "workbench-context-dismiss" | "workbench-context-summon"; context_id: string }
  | { type: "workbench-context-hold"; context_id: string; interacting?: boolean; pinned?: string[]; pointed?: string[] };

function carryPorts(api: ContextApi, landing: Landing, cards: Cards, error: ShowError): CarryPorts {
  return {
    async ways(focus, at) {
      const { plan } = await api.candidates({ pane_id: "carry", focus, landing: at });
      return plan.candidates.filter(item => item.origin === "attach" && item.available);
    },
    put: (focus, way, at) => void landing.choose(focus, way, at),
    toAssistant(focus) {
      const { new: _new, ...given } = inHand(focus);
      document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: { ...given, open: false, placed: (undo: () => void) => {
        // The box makes room for what came first: the line that says so then stands clear of it.
        const box = document.querySelector("[data-assistant-island]");
        requestAnimationFrame(() => void Promise.allSettled((box?.getAnimations({ subtree: true }) ?? []).map(one => one.finished))
          .then(() => cards.said(globalThis.t.text("workbench.carry.in-assistant"), undo, "[data-assistant-island]")));
      } } }));
    },
    refused: message => cards.failed(message, ""), failed: error,
  };
}

/** M on the bar: the places a drag could reach from here, as a list (DESIGN: every drag has a keyboard route). */
function listenToCarryKey(bus: Bus, bar: Bar, landing: Landing, ports: CarryPorts) {
  document.addEventListener("keydown", event => {
    const toolbar = event.target instanceof Element ? event.target.closest<HTMLElement>(".mw-ctx") : null, current = bus.current();
    if (!toolbar || !current || event.key.toLowerCase() !== "m" || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing) return;
    event.preventDefault();
    const { screen, ...focus } = current.focus, { left, bottom } = toolbar.getBoundingClientRect(), held = event.target as HTMLElement, at = landing.placeFor(focus);
    void Promise.all([loadCarry(), at ? ports.ways(focus, at.value) : []]).then(([client, ways]) => {
      if (bus.current() !== current) return;
      client.pick(globalThis.t.text("workbench.carry.where"), [
        { title: globalThis.t.text("workbench.carry.assistant"), run: () => { bar.idle(); ports.toAssistant(focus); } },
        ...ways.map(way => ({ title: globalThis.t.text("workbench.carry.way-in", { title: at!.value.object.title || way.provider_title, way: way.title }), hint: way.hint, run: () => ports.put(focus, way, at!) })),
      ], { x: left, y: bottom + 4 }, () => { if (held.isConnected) held.focus({ preventScroll: true }); });
    }).catch(ports.failed);
  });
}

/** What is dragged is what its own document last said is in hand; a step from anywhere else is not this drag. */
function listenToCarry(bus: Bus, bar: Bar, carrying: Carrying) {
  document.addEventListener("molis:context-carry", event => {
    const step = (event as CustomEvent<CarryStep>).detail, current = bus.current();
    if (step.phase !== "start") { carrying.step(step); return; }
    if (!current || !(event.target instanceof Node) || !current.source.element?.contains(event.target)) return;
    const { screen, ...focus } = current.focus;
    bar.idle();
    carrying.start(focus, current.source.element, step);
  });
  reportCarry(step => (bus.current()?.source.element ?? document).dispatchEvent(new CustomEvent<CarryStep>("molis:context-carry", { bubbles: true, detail: step })));
}

function listenToSideViews(sideFrame: SideFrame, bus: Bus, bar: Bar, choices: Choices) {
  window.addEventListener("message", (event: MessageEvent<FromPane>) => {
    // S-30 uses the side panel's one check of both origin and actual sender.
    const frame = sideFrame(event), data = event.data;
    if (!frame) return;
    if (data.type === "workbench-surface-focus") {
      bus.report({ pane: "side", element: frame, frame }, data.focus);
      return;
    }
    if (data.type === "workbench-context-new") {
      const { id, plugin_id, intake_id, text, rect } = data, at = frame.getBoundingClientRect();
      frame.dispatchEvent(new CustomEvent("molis:context-new", { bubbles: true, detail: { plugin_id, intake_id, text,
        ...(rect ? { rect: { left: at.left + rect.left, top: at.top + rect.top, bottom: at.top + rect.bottom } } : {}),
        made: () => tell(frame, { type: "workbench-context-made", id }) } }));
      return;
    }
    const current = bus.current();
    if (current?.source.frame !== frame || data.context_id !== current.focus.context_id) return;
    if (data.type === "workbench-context-carry") {
      if (!isCarryStep(data.step)) return;
      const { step } = data, at = frame.getBoundingClientRect();
      frame.dispatchEvent(new CustomEvent<CarryStep>("molis:context-carry", { bubbles: true, detail: step.phase === "cancel" ? step : { phase: step.phase, x: step.x + at.left, y: step.y + at.top } }));
    }
    else if (data.type === "workbench-context-action-unhandled" && data.detail) choices.unhandled(data.context_id, data.key, data.detail);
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
export function mount(host: ContextHost | SelectionOnly, makeToolbar: MakeToolbar, sideFrame: SideFrame) {
  listenToSelection();
  if ("surfaceOnly" in host) return;
  const api = createContextApi(host.route);
  const known = observeObjects(host.route);
  const error: ShowError = reason => toastFailure(reason, globalThis.t.text("workbench.context-bar.can-t-do-that-right-now-try-again"));
  const landing = createLanding(api, error);
  const bar: Bar = createBar(host, makeToolbar, {
    current: () => bus.current(), choose: key => choices.choose(key), assistant: () => choices.bringToAssistant(),
    dismiss: () => bus.dismiss(), leave: () => bus.leave(), hint: landing.hint,
  });
  const bus = createBus(api, bar, landing, error);
  const cards = createCards(api, landing, error);
  const choices = createChoices(host, api, bus, bar, landing, cards, error);
  listenToIntake(known, cards, error);
  listenToNew(api, cards, error);
  listenToStarters(host.records, api, bus, bar, choices, error);
  const ports = carryPorts(api, landing, cards, error);
  listenToCarry(bus, bar, createCarrying(ports));
  listenToCarryKey(bus, bar, landing, ports);
  listenToSideViews(sideFrame, bus, bar, choices);
  return { current: () => bus.current()?.focus ?? null, plan: () => bar.plan };
}
