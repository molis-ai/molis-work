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
  { app, bar, frame, arrival, firstRun }: Frame,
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
  function paintBar(parts: Step["bar"], animate: boolean) {
    for (const slot of Object.keys(barSlot) as (keyof Step["bar"])[]) {
      const html = parts[slot] || "",
        element = bar.querySelector(barSlot[slot])!;
      if (barCache[slot] === html) continue;
      const had = barCache[slot] !== undefined;
      barCache[slot] = html;
      element.innerHTML = html;
      if (had && animate)
        [...element.children].forEach((child, i) =>
          arrival.arrive(
            child,
            [
              { opacity: 0, transform: "translateY(6px)" },
              { opacity: 1, transform: "none" },
            ],
            { duration: 250, delay: i * 30 },
          ),
        );
    }
    bar.dataset.bar = firstRun && page.introStep ? "welcome" : "onboard";
  }
  // A journey step leaves by fading back (130ms) and the next one slides in from its direction (420ms). Still mode paints the end.
  let paintGeneration = 0;
  const render: Render = (focus, part) => {
    const token = ++paintGeneration;
    app.setAttribute("aria-busy", String(page.busy));
    const model = view(),
      moved = lastView !== null && model.view !== lastView,
      index = stepIndex(model.step),
      wasOpening = lastView === "opening";
    frame.dataset.screen = model.kind;
    if (model.view === "opening" && wasOpening) {
      paintBar(model.bar, false);
      return;
    }
    // Language changes translate the welcome question and its bar in place. A late paint of this step keeps those nodes.
    if (model.kind === "welcome" && model.view === lastView) return;
    const forward = index >= lastIndex;
    const paint = () => {
      if (token !== paintGeneration) return;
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
      paintBar(model.bar, true);
      app.querySelectorAll<HTMLInputElement>(".mw-check[data-mixed]").forEach((box) => {
        box.indeterminate = true;
      });
      const content = app.firstElementChild;
      if (content && moved)
        arrival.arrive(
          content,
          [
            { opacity: 0, transform: "translateX(" + (forward ? 22 : -22) + "px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 420 },
        );
      lastView = model.view;
      lastIndex = index;
      if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
      else if (moved) document.getElementById("ob-title")?.focus({ preventScroll: true });
      else if (activeId) document.getElementById(activeId)?.focus({ preventScroll: true });
      if (model.view === "opening" && !wasOpening) startOpening();
    };
    const leaving = moved && part !== "right" ? app.firstElementChild : null;
    const leave =
      leaving &&
      arrival.arrive(
        leaving,
        [
          { opacity: 1, transform: "none" },
          { opacity: 0, transform: "translateX(" + (forward ? -22 : 22) + "px)" },
        ],
        { duration: 130, fill: "forwards" },
      );
    if (leave) {
      leave.finished.then(paint).catch(paint);
      return;
    }
    paint();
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
