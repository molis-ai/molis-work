import type { ArrivalMotion } from "../arrival/motion.js";
import { split, type Steps } from "./parts.js";
import type { Selection, Page } from "./state.js";
import type { Render, Step } from "./types.js";

export interface Frame {
  frame: HTMLElement;
  app: HTMLElement;
  bar: HTMLElement;
  arrival: ArrivalMotion;
  firstRun: boolean;
}
export function createStage(
  { app, bar, frame, firstRun }: Frame,
  selection: Selection,
  page: Page,
  { stepIndex }: Steps,
  view: () => Step,
  startOpening: () => void,
) {
  /** The parts that depend on the stage only: the left (the question) and the right (what the choices make). */
  const stageHtml = (model: Step) => model.html || split(model.view, model.left, model.right, model.rightCls);

  /* ───────── Drawing: the stage is replaced, the bar's blocks are changed one by one ───────── */
  let lastView: string | null = null,
    lastIndex = -1;
  const barCache: Partial<Step["bar"]> = {};
  const barSlot = { start: ".bar-start", center: ".bar-center", end: ".bar-end" };
  function paintBar(parts: Step["bar"]) {
    for (const slot of Object.keys(barSlot) as (keyof Step["bar"])[]) {
      const html = parts[slot] || "",
        element = bar.querySelector(barSlot[slot])!;
      if (barCache[slot] === html) continue;
      barCache[slot] = html;
      element.innerHTML = html;
    }
    bar.dataset.bar = firstRun && page.introStep ? "welcome" : "onboard";
  }
  const render: Render = (focus, part) => {
    app.setAttribute("aria-busy", String(page.busy));
    const model = view(),
      moved = lastView !== null && model.view !== lastView,
      index = stepIndex(model.step),
      wasOpening = lastView === "opening";
    frame.dataset.screen = model.kind;
    if (model.view === "opening" && wasOpening) {
      paintBar(model.bar);
      return;
    }
    // Language changes translate the welcome question and its bar in place. A late paint of this step keeps those nodes.
    if (model.kind === "welcome" && model.view === lastView) return;
    const keep = !moved ? [...app.querySelectorAll<HTMLElement>("[data-scroll]")].map((node) => node.scrollTop) : [];
    const activeId = document.activeElement && app.contains(document.activeElement) ? document.activeElement.id : "";
    if (part === "right" && !moved && model.right !== undefined && app.querySelector(".ob-right"))
      app.querySelector(".ob-right")!.innerHTML = model.right;
    else {
      app.innerHTML = stageHtml(model);
      if (keep.length)
        [...app.querySelectorAll<HTMLElement>("[data-scroll]")].forEach((node, i) => {
          if (keep[i]) node.scrollTop = keep[i];
        });
    }
    const modelError = app.querySelector("[data-ob-model-failure]");
    if (modelError && model.modelFailure)
      molisWorkRequest.show(modelError, model.modelFailure.error, globalThis.t.text("workbench.onboarding-model-slide.model-settings-operation-failed"));
    if (page.error && typeof page.error === "object")
      app.querySelectorAll(".cx-error").forEach((node) => molisWorkRequest.show(node, page.error));
    if (!selection.journey && page.loadError && typeof page.loadError === "object")
      molisWorkRequest.show(app.querySelector(".mw-empty p")!, page.loadError);
    const right = app.querySelector(".ob-right");
    if (right) right.classList.toggle("is-empty", Boolean(model.rightCls));
    app.querySelectorAll<HTMLElement>("[data-scroll]").forEach((pane) => {
      if (!pane.querySelector("a[href], button, input, select, textarea, summary, [tabindex]")) {
        pane.tabIndex = 0;
        pane.setAttribute("role", "region");
        pane.setAttribute("aria-label", globalThis.t.text("workbench.context-onboarding.details"));
      }
    });
    paintBar(model.bar);
    app.querySelectorAll<HTMLInputElement>(".mw-check[data-mixed]").forEach((box) => {
      box.indeterminate = true;
    });
    if (moved) window.molisCraft?.turn(app.firstElementChild, index < lastIndex);
    lastView = model.view;
    lastIndex = index;
    if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
    else if (moved) document.getElementById("ob-title")?.focus({ preventScroll: true });
    else if (activeId) document.getElementById(activeId)?.focus({ preventScroll: true });
    if (model.view === "opening" && !wasOpening) startOpening();
  };

  return {
    render,
    get lastView() {
      return lastView;
    },
    resumeOpening() {
      lastView = frame.dataset.screen = "opening";
    },
  };
}
