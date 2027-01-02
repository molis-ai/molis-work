import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { btn, spokenBy, type Attributes } from "../../onboarding-parts.js";
import { renderAssistantFace } from "../../assistant-face.js";
import { pageAssistant } from "../assistant-shown.js";
import type { ArrivalMotion } from "../arrival/chooser.js";
export { esc };
export * from "../../onboarding-parts.js";

export const say = (key: string, values?: Record<string, string | number>): string => globalThis.t.text(key, values);
export const costNote = () => `<p class="ob-quiet">${esc(say("workbench.scene.cost"))}</p>`;
export const size = (bytes: number) =>
  bytes < 1000 ? Math.max(1, Math.round(bytes)) + " B"
    : bytes < 1_000_000 ? Math.max(1, Math.round(bytes / 1000)) + " KB"
      : bytes < 1e9 ? (bytes / 1_000_000).toFixed(1) + " MB" : (bytes / 1e9).toFixed(1) + " GB";
export const spoken = (heading: string, sub = "", body = "") => spokenBy(say("workbench.arrange.assistant"), heading, sub, body, renderAssistantFace(pageAssistant()));

/* ───────── The frame: one stage and one bar, whose contents change ───────── */
export type StepId = "language" | "appearance" | "meet" | "ask" | "materials" | "model" | "talk" | "plan";
const stepName = (id: StepId): string => ({
  language: say("workbench.arrange.step.language"), appearance: say("workbench.arrange.step.appearance"), meet: say("workbench.arrange.step.meet"), ask: say("workbench.arrange.step.ask"), materials: say("workbench.arrange.step.materials"),
  model: say("workbench.arrange.step.model"), talk: say("workbench.arrange.step.talk"), plan: say("workbench.arrange.step.plan"),
})[id];

export interface Step {
  /** Which of the eight this is; none for the opening and for a page that could not be read. */
  id: StepId | null;
  /** Names the drawn state; the same view again is painted in place, another one turns the page. */
  view: string;
  left: string;
  right?: string;
  /** The right side only shows what the choices make, so a narrow page leaves it out. */
  deco?: boolean;
  /** Whole-stage content instead of the two sides (the opening). */
  whole?: string;
  back?: boolean;
  /** The person is busy on the right: the left stands back until they are done. */
  still?: boolean;
  actions?: string;
}
export const primary = (label: string, action: string, o: { disabled?: boolean; attrs?: Attributes } = {}) =>
  btn({ variant: "primary", size: "lg", label, key: "↵", cls: "ob-continue", disabled: o.disabled, attrs: { "data-action": action, "aria-keyshortcuts": "Enter", ...o.attrs } });
export const secondary = (label: string, action: string, o: { attrs?: Attributes } = {}) => btn({ size: "lg", label, attrs: { "data-action": action, ...o.attrs } });

export interface Frame { frame: HTMLElement; app: HTMLElement; bar: HTMLElement; arrival: ArrivalMotion }
export interface Track { ids: readonly StepId[]; needed(id: StepId): boolean }

/** Where the round is: a short line per step. One this round does not need is shorter, so the row says why the count jumps. */
function track({ ids, needed }: Track, current: StepId) {
  const at = ids.indexOf(current);
  return `<ol class="mw-steps" data-slot="steps" aria-label="${esc(say("workbench.arrange.step-n", { n: at + 1, name: stepName(current) }))}">${ids.map((id, index) => {
    const skipped = index < at && !needed(id);
    return `<li${index === at ? ' aria-current="step"' : ""} class="${skipped ? "is-skipped" : index < at ? "is-done" : ""}" title="${esc(skipped ? say("workbench.arrange.step-skipped", { name: stepName(id) }) : stepName(id))}"><span></span></li>`;
  }).join("")}</ol>`;
}

const field = (node: Node): node is HTMLInputElement | HTMLTextAreaElement => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
/** Set by the page's own scripts on what was drawn, not by the drawing: a panel's place, whether its button is open. */
const LIVE = new Set(["style", "aria-expanded"]);
const alike = (now: Node, next: Node) => now.nodeType === next.nodeType && (!(now instanceof Element && next instanceof Element)
  || now.nodeName === next.nodeName && now.id === next.id && now.classList[0] === next.classList[0]);

/**
 * Brings what stands on the page to what should stand there, piece by piece. The field a person is writing in is never touched, not even for
 * an input method that is still composing, and open panels, the scroll position and the focus stay where they are.
 */
function patch(now: Element, next: Element): void {
  for (const { name, value } of [...next.attributes]) if (now.getAttribute(name) !== value) now.setAttribute(name, value);
  for (const { name } of [...now.attributes]) if (!next.hasAttribute(name) && !LIVE.has(name)) now.removeAttribute(name);
  const writing = now === document.activeElement && now.matches("input, textarea, [contenteditable]");
  if (now instanceof HTMLInputElement && now.type === "checkbox") { now.checked = next.hasAttribute("checked"); return; }
  if (field(now)) { const { value } = next as typeof now; if (!writing && now.value !== value) now.value = value; return; }
  if (!writing) patchInside(now, next);
}
function patchInside(now: Element, next: Element): void {
  let at = now.firstChild;
  for (const wanted of [...next.childNodes]) {
    let kept: ChildNode | null = at;
    if (wanted instanceof Element && wanted.id) while (kept && !alike(kept, wanted)) kept = kept.nextSibling;
    if (!kept || !alike(kept, wanted)) { now.insertBefore(wanted, at); continue; }
    while (at !== kept) { const gone: ChildNode = at!; at = gone.nextSibling; gone.remove(); }
    if (kept instanceof Element) patch(kept, wanted as Element); else if (kept.nodeValue !== wanted.nodeValue) kept.nodeValue = wanted.nodeValue;
    at = kept.nextSibling;
  }
  while (at) { const gone: ChildNode = at; at = gone.nextSibling; gone.remove(); }
}

export function createStage({ app, bar: barElement, frame }: Frame, steps: Track, step: () => Step, busy: () => boolean, painted: (step: Step) => void) {
  let last: Step | null = null, barHtml = "", stageHtml = "";
  const place = (selector: string, html: string) => { barElement.querySelector(selector)!.innerHTML = html; };
  return function render(focus?: string) {
    const next = step(), moved = !!last && last.view !== next.view;
    app.setAttribute("aria-busy", String(busy()));
    frame.dataset.screen = next.view === "opening" ? "opening" : "onboard";
    const backward = !!last?.id && !!next.id && steps.ids.indexOf(next.id) < steps.ids.indexOf(last.id);
    const start = (next.back ? btn({ variant: "ghost", size: "lg", icon: "back", label: say("workbench.arrange.back"), cls: "arrival-back", attrs: { "data-action": "back", "aria-label": say("workbench.arrange.back") } }) : "") + (next.id ? track(steps, next.id) : "");
    const footer = start + "\0" + (next.actions ?? "");
    if (footer !== barHtml) { barHtml = footer; place(".bar-start", start); place(".bar-end", next.actions ?? ""); }
    const html = next.whole ?? `<div class="stage-single"><div class="stage-sheet welcome onboard${next.right ? "" : " is-single"}" data-ob-view="${next.view}"><section class="welcome-q ob-left" data-scroll${next.still ? " inert" : ""}>${next.left}</section>${
      next.right ? `<div class="welcome-scene${next.deco ? " is-deco" : ""}"><section class="ob-right" data-scroll>${next.right}</section></div>` : ""}</div></div>`;
    last = next;
    if (html === stageHtml) { if (focus) document.getElementById(focus)?.focus({ preventScroll: true }); return; }
    stageHtml = html;
    if (moved) app.innerHTML = html;
    else { const drawn = document.createElement("div"); drawn.innerHTML = html; patchInside(app, drawn); }
    if (moved) window.molisCraft?.turn(app.firstElementChild, backward);
    if (focus || moved) document.getElementById(focus ?? "ob-title")?.focus({ preventScroll: true });
    painted(next);
  };
}
export type Render = ReturnType<typeof createStage>;
