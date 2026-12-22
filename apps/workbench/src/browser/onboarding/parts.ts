import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ArrivalMotion } from "../arrival/chooser.js";
export { esc };

export type Attributes = Record<string, string | number | boolean | null | undefined>;
interface Control { label: string; attrs?: Attributes; icon?: string; cls?: string; disabled?: boolean; size?: "sm" | "lg"; variant?: "primary" | "secondary" | "ghost" | "link"; key?: string }

export const say = (key: string, values?: Record<string, string | number>): string => globalThis.t.text(key, values);
export const glyph = (name: string) => '<svg aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
export const size = (bytes: number) =>
  bytes < 1000 ? Math.max(1, Math.round(bytes)) + " B"
    : bytes < 1_000_000 ? Math.max(1, Math.round(bytes / 1000)) + " KB"
      : bytes < 1e9 ? (bytes / 1_000_000).toFixed(1) + " MB" : (bytes / 1e9).toFixed(1) + " GB";

export const attrs = (map: Attributes = {}) =>
  Object.entries(map).map(([name, value]) => value === undefined || value === null || value === false ? "" : value === true ? " " + name : ` ${name}="${esc(value)}"`).join("");

/* ───────── The design system's parts, drawn in the browser with the classes of `primitives/*.ts` ───────── */
export const btn = (o: Control) =>
  `<button type="button" class="mw-btn mw-btn--${o.variant ?? "secondary"}${o.size ? " mw-btn--" + o.size : ""}${o.cls ? " " + o.cls : ""}" data-slot="button"${o.disabled ? " disabled" : ""}${attrs(o.attrs)}>${
    o.icon ? glyph(o.icon) : ""}<span data-slot="button-label">${esc(o.label)}</span>${o.key ? `<kbd class="mw-btn__key" aria-hidden="true">${esc(o.key)}</kbd>` : ""}</button>`;

/** One option of a question. `on` says it is chosen; several can be when the question allows it. */
export const pick = (o: { label: string; on: boolean; icon?: string; small?: boolean; attrs: Attributes }) =>
  `<button type="button" class="mw-choice ob-pick${o.small ? " is-small" : ""}" data-slot="choice" aria-pressed="${o.on}"${attrs(o.attrs)}><span class="mw-choice__label">${
    o.icon ? glyph(o.icon) : ""}${esc(o.label)}</span><span class="mw-choice__check" aria-hidden="true">${glyph("check")}</span></button>`;
export const picks = (label: string, items: readonly string[]) => `<div class="ob-picks" role="group" aria-label="${esc(label)}">${items.join("")}</div>`;

/** A thing the person brought or a plugin that opens. With `remove`, it can be taken out where it stands. */
export const chip = (o: { label: string; html?: string; icon?: string; remove?: { label: string; attrs: Attributes }; cls?: string }) =>
  `<span class="mw-badge mw-badge--neutral mw-badge--chip ob-chip${o.cls ? " " + o.cls : ""}">${o.icon ? glyph(o.icon) : ""}<span>${o.html ?? esc(o.label)}</span>${
    o.remove ? `<button type="button" aria-label="${esc(o.remove.label)}"${attrs(o.remove.attrs)}>${glyph("x")}</button>` : ""}</span>`;

/** Words in a sentence the person can change by pressing them, and words they can write over. */
export const token = (label: string, attributes: Attributes) => `<button type="button" class="ob-token"${attrs(attributes)}>${esc(label)}</button>`;
export const editable = (id: string, text: string, label: string) =>
  `<span class="ob-token is-editable" id="${id}" role="textbox" contenteditable="plaintext-only" spellcheck="false" tabindex="0" aria-label="${esc(label)}">${esc(text)}</span>`;

const icons = { waiting: "", running: '<span class="mw-spinner" data-slot="spinner" aria-hidden="true"></span>', done: glyph("status-done"), failed: glyph("circle-alert") };
export type Tick = { label: string; state: keyof typeof icons; words: string };
export const ticks = (items: readonly Tick[]) =>
  `<ul class="ob-ticks" aria-live="polite">${items.map(({ label, state, words }) => `<li data-state="${state}"><i aria-hidden="true">${icons[state]}</i><span>${esc(label)}</span><span class="mw-sr-only">${esc(words)}</span></li>`).join("")}</ul>`;

export const bar = (done: number, total: number, label: string) =>
  `<div class="mw-progress" data-slot="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${Math.min(done, total)}" aria-label="${esc(label)}"><span style="width:${
    total ? Math.min(100, (done / total) * 100) : 0}%"></span></div>`;

/** A small panel over the button it opens from (`ANCHORED_MENU_CLIENT_SCRIPT` places it). */
export const layer = (id: string, label: string, body: string, cls = "") => `<div class="mw-menu mw-anchored-menu ob-layer${cls ? " " + cls : ""}" id="${id}" popover="auto" aria-label="${esc(label)}">${body}</div>`;
export const layerRow = (o: { icon?: string; label: string; note?: string; attrs: Attributes; checked?: boolean }) =>
  `<button type="button" class="mw-menu__item ob-layer__row"${o.checked === undefined ? "" : ` role="checkbox" aria-checked="${o.checked}"`}${attrs(o.attrs)}>${
    o.checked === undefined ? glyph(o.icon ?? "arrow") : `<i class="ob-layer__check" aria-hidden="true">${o.checked ? glyph("check") : ""}</i>`}<span>${esc(o.label)}${o.note ? `<small>${esc(o.note)}</small>` : ""}</span></button>`;
export const layerHead = (text: string) => `<div class="mw-menu__label">${esc(text)}</div>`;
export const opens = (id: string, haspopup = "menu"): Attributes => ({ id: id + "-button", popovertarget: id, "data-anchored-menu": true, "aria-controls": id, "aria-haspopup": haspopup });

/** Every step is the Assistant speaking: who, one sentence in large type, a quieter line, then what the person can do about it. */
export const spoken = (heading: string, sub = "", body = "") =>
  `<div class="ob-spoken"><div class="ob-who">${glyph("sparkles")}<span>${esc(say("workbench.arrange.assistant"))}</span></div><h1 id="ob-title" tabindex="-1">${heading}</h1>${sub ? `<p class="ob-sub">${esc(sub)}</p>` : ""}${body}</div>`;
export const thinking = '<span class="ob-dots" aria-hidden="true"><i></i><i></i><i></i></span>';
/** What the person said before this step, in their own words. */
export const saidBefore = (items: readonly string[]) => items.length ? `<div class="ob-said">${items.map(item => `<p>${item}</p>`).join("")}</div>` : "";
export const errorLine = (text: string) => text ? `<p class="cx-error" role="alert">${esc(text)}</p>` : "";
export const sideCard = (heading: string, body: string, cls = "") => `<section class="ob-side${cls ? " " + cls : ""}"><h2>${esc(heading)}</h2>${body}</section>`;

/** The workbench in miniature. What is set up lights up part by part: `lit` parts are done, all of them when it is absent. */
export function miniWorkbench(o: { tabs?: readonly string[]; title?: string; rows?: readonly { icon: string; text?: string }[]; roles?: readonly string[]; input?: string; lit?: number; ready?: boolean } = {}) {
  const dim = (part: number) => o.lit === undefined || o.lit >= part ? "" : " is-dim";
  const rows = o.rows ?? [{ icon: "target" }, { icon: "rss" }, { icon: "note" }];
  return `<div class="ob-mini${o.ready ? " is-ready" : ""}" aria-hidden="true"><div class="ob-mini-surface">${
    o.tabs?.length ? `<div class="ob-mini-tabs${dim(1)}">${o.tabs.map(tab => `<span>${esc(tab)}</span>`).join("")}</div>` : ""}${
    o.title ? `<strong class="ob-mini-name">${esc(o.title)}</strong>` : '<b class="ob-mini-title"></b>'}${
    rows.map(({ icon, text }, at) => `<div class="ob-mini-row${dim(3)}"><i>${glyph(icon)}</i><span>${text ? `<em>${esc(text)}</em>` : `<b style="width:${[62, 48, 70][at % 3]}%"></b><s style="width:${[40, 58, 36][at % 3]}%"></s>`}</span></div>`).join("")}${
    o.roles?.length ? `<div class="ob-mini-roles${dim(2)}">${o.roles.map(role => `<span>${glyph("user")}${esc(role)}</span>`).join("")}</div>` : ""
  }</div><div class="ob-mini-bar"><span class="ob-mini-dock"><i></i><i class="is-on"></i><i></i></span><span class="ob-mini-composer${dim(4)}"><i></i>${o.input ? `<small>${esc(o.input)}</small>` : "<em></em>"}</span><span class="ob-mini-avatar"></span></div>${
    o.ready ? `<span class="ob-mini-done">${glyph("check")}</span>` : ""}</div>`;
}

/* ───────── The frame: one stage and one bar, whose contents change ───────── */
export type StepId = "language" | "appearance" | "ask" | "materials" | "model" | "talk" | "plan";
const stepName = (id: StepId): string => ({
  language: say("workbench.arrange.step.language"), appearance: say("workbench.arrange.step.appearance"), ask: say("workbench.arrange.step.ask"), materials: say("workbench.arrange.step.materials"),
  model: say("workbench.arrange.step.model"), talk: say("workbench.arrange.step.talk"), plan: say("workbench.arrange.step.plan"),
})[id];

export interface Step {
  /** Which of the seven this is; none for the opening and for a page that could not be read. */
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
    const html = next.whole ?? `<div class="stage-single"><div class="stage-sheet welcome onboard${next.right ? "" : " is-single"}" data-ob-view="${next.view}"><section class="welcome-q ob-left" data-scroll>${next.left}</section>${
      next.right ? `<div class="welcome-scene${next.deco ? " is-deco" : ""}"><section class="ob-right" data-scroll>${next.right}</section></div>` : ""}</div></div>`;
    last = next;
    if (html === stageHtml) { if (focus) document.getElementById(focus)?.focus({ preventScroll: true }); return; }
    stageHtml = html;
    const active = document.activeElement, activeId = active && app.contains(active) ? active.id : "", caret = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement && active.type === "text" ? active.selectionStart : null;
    const scrolled = moved ? [] : [...app.querySelectorAll<HTMLElement>("[data-scroll]")].map(node => node.scrollTop);
    const opened = moved ? "" : app.querySelector<HTMLElement>(".ob-layer:popover-open")?.id ?? "";
    app.innerHTML = html;
    app.querySelectorAll<HTMLElement>("[data-scroll]").forEach((node, at) => { if (scrolled[at]) node.scrollTop = scrolled[at]; });
    if (opened) document.getElementById(opened)?.showPopover();
    if (moved) window.molisCraft?.turn(app.firstElementChild, backward);
    const target = document.getElementById(focus ?? (moved ? "ob-title" : activeId));
    target?.focus({ preventScroll: true });
    if (target && !moved && caret !== null && (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) target.setSelectionRange(caret, caret);
    painted(next);
  };
}
export type Render = ReturnType<typeof createStage>;
