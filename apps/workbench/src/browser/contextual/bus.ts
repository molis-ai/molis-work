import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { ContextApi } from "./api.js";
import type { Bar } from "./bar.js";
import { createCandidates } from "./candidates.js";
import type { Landing } from "./landing.js";
import { rank } from "./ranking.js";
import { visible, type ActiveFocus, type ShowError, type Source } from "./types.js";

/** The top document assigns the pane and place. A plugin's own place or side tab is never authoritative. */
function located(focus: SurfaceFocus, element: Element | null): SurfaceFocus {
  const cell = element?.closest<HTMLElement>("[data-side-panel] [data-side-body]");
  return { ...focus, place: cell ? "side" : element?.closest("[data-assistant-island]") ? "assistant" : "main",
    side_tab: cell?.dataset.sideBody };
}

export function createBus(api: ContextApi, bar: Bar, landing: Landing, error: ShowError) {
  const candidates = createCandidates(api, bar, landing);
  let current: ActiveFocus | null = null;
  let pending: ReturnType<typeof rank> | undefined;
  let watching: ReturnType<typeof setInterval> | undefined;
  let clearWhenLeft = false;

  function cancel() {
    pending?.cancel();
    pending = undefined;
  }

  /* Writing in a page, the frame around it recedes until the pointer or the focus comes to a part of it
     (docs/design/whole-product, `.quiet`). It starts with the first words written in a page and lasts while that page keeps the
     focus, pauses included; the focus going anywhere else, another pane's page too, ends it. */
  let writingIn: Element | null = null;
  const endWriting = () => {
    if (!writingIn) return;
    writingIn = null;
    document.body.removeAttribute("data-writing");
  };
  const quiet = () => {
    const at = document.activeElement;
    const page = at?.tagName === "IFRAME" && at.closest("[data-plugin-stage]") ? at : null;
    const editing = current?.focus.activity === "editing" && current.focus.place === "main";
    const from = current?.source.element;
    if (!page || page !== writingIn || !editing || !from?.contains(page)) {
      endWriting();
    }
    if (page && !writingIn && editing && from?.contains(page)) {
      writingIn = page;
      document.body.setAttribute("data-writing", "");
    }
  };
  document.addEventListener("focusin", quiet);
  // Leaving for something that takes no focus (a blank part of the frame) moves the focus to the page's body: no focusin says so.
  document.addEventListener("focusout", () => setTimeout(quiet));
  window.addEventListener("blur", () => {
    // Entering a same-page iframe fires `blur` on the top window while `document.hasFocus()` remains true; leaving the window drops it.
    if (typeof document.hasFocus === "function" && document.hasFocus()) quiet();
    else endWriting();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) endWriting();
  });

  function clear() {
    const leaving = current;
    current = null;
    clearWhenLeft = false;
    clearInterval(watching);
    watching = undefined;
    cancel();
    if (leaving) void api.cancel(leaving.source.pane);
    bar.idle();
    quiet();
  }

  function report(source: Source, detail: SurfaceFocus | null) {
    const before = current;
    const samePane = before?.source.pane === source.pane;
    if (!detail) {
      // A late clear from a different surface cannot release this one's selection.
      if (!samePane || (before.source.element && source.element && before.source.element !== source.element)) return;
      if (bar.interacting()) clearWhenLeft = true;
      else clear();
      return;
    }
    if (!detail.context_id || !detail.object || !Array.isArray(detail.targets)) return;
    clearWhenLeft = false;
    const focus = located(detail, source.element);
    if (samePane && before.focus.context_id === focus.context_id && before.source.element === source.element) {
      before.focus = focus;
      bar.reanchor();
      quiet();
      return;
    }

    cancel();
    const active = { source, focus, at: Date.now() };
    current = active;
    if (!source.element) {
      clearInterval(watching);
      watching = undefined;
    } else {
      watching ??= setInterval(() => { if (current?.source.element && !visible(current.source.element)) clear(); }, 800);
    }

    // Leave the existing row steady during consecutive keystrokes on the same object.
    const writing = focus.activity === "editing" && before?.focus.activity === "editing" && before.focus.object.id === focus.object.id;
    if (!writing && bar.plan && (bar.plan.context_id !== focus.context_id || before?.source.element !== source.element)) bar.idle();
    pending = rank(candidates, active, bar, error);
    quiet();
  }

  function dismiss() {
    if (current) candidates.dismiss(current);
    cancel();
    bar.idle();
  }

  document.addEventListener("molis:surface-focus", event => {
    const element = event.target instanceof Element ? event.target : null;
    const detail = (event as CustomEvent<SurfaceFocus | null>).detail;
    const pane = element?.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane || "main";
    report({ pane, element, frame: null }, detail && typeof detail === "object" ? detail : null);
  });
  document.addEventListener("molis-work:place-changed", clear);
  window.addEventListener("pagehide", clear);
  return {
    report, dismiss,
    current: () => current,
    leave() { if (clearWhenLeft && !bar.interacting()) clear(); },
    flush() { pending?.flush(); },
    remember: candidates.remember,
  };
}

export type Bus = ReturnType<typeof createBus>;
