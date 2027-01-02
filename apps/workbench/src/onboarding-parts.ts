import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The parts of the onboarding round (118-2), for its page and for the component board: the design system's own controls with the round's
 * layout, and the few parts only a round has (a sentence with words to press, ticks where things are being set up, the workbench in
 * miniature). They read no words: whoever draws them brings their own. Their look is `ONBOARDING_PART_STYLES`.
 */
export type Attributes = Record<string, string | number | boolean | null | undefined>;
export interface Control { label: string; attrs?: Attributes; icon?: string; cls?: string; disabled?: boolean; size?: "sm" | "lg"; variant?: "primary" | "secondary" | "ghost" | "link"; key?: string }

export const glyph = (name: string) => '<svg aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';

export const attrs = (map: Attributes = {}) =>
  Object.entries(map).map(([name, value]) => value === undefined || value === null || value === false ? "" : value === true ? " " + name : ` ${name}="${esc(value)}"`).join("");

/* ───────── The design system's parts, drawn in the browser with the classes of `primitives/*.ts` ───────── */
export const btn = (o: Control) =>
  `<button type="button" class="mw-btn mw-btn--${o.variant ?? "secondary"}${o.size ? " mw-btn--" + o.size : ""}${o.cls ? " " + o.cls : ""}" data-slot="button"${o.disabled ? " disabled" : ""}${attrs(o.attrs)}>${
    o.icon ? glyph(o.icon) : ""}<span data-slot="button-label">${esc(o.label)}</span>${o.key ? `<kbd class="mw-btn__key" aria-hidden="true">${esc(o.key)}</kbd>` : ""}</button>`;

/** One option of a question. `on` says it is chosen; several can be when the question allows it. A `start` is no choice: pressing it goes on. */
export const pick = (o: { label: string; on: boolean; icon?: string; small?: boolean; start?: boolean; attrs: Attributes }) =>
  `<button type="button" class="mw-choice ob-pick${o.small ? " is-small" : ""}${o.start ? " is-start" : ""}" data-slot="choice" aria-pressed="${o.on}"${attrs(o.attrs)}><span class="mw-choice__label">${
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
export const spokenBy = (who: string, heading: string, sub = "", body = "", mark = glyph("sparkles")) =>
  `<div class="ob-spoken"><div class="ob-who">${mark}<span>${esc(who)}</span></div><h1 id="ob-title" tabindex="-1">${heading}</h1>${sub ? `<p class="ob-sub">${esc(sub)}</p>` : ""}${body}</div>`;
export const thinking = icons.running;
/** What the person said before this step, in their own words. */
export const saidBefore = (items: readonly string[]) => items.length ? `<div class="ob-said">${items.map(item => `<p>${item}</p>`).join("")}</div>` : "";
export const errorLine = (text: string) => text ? `<p class="cx-error" role="alert">${esc(text)}</p>` : "";
export const sideCard = (heading: string, body: string, cls = "") => `<section class="ob-side${cls ? " " + cls : ""}"><h2>${esc(heading)}</h2>${body}</section>`;

/** The workbench in miniature. What is set up lights up part by part: `lit` parts are done, all of them when it is absent. */
export function miniWorkbench(o: { tabs?: readonly string[]; title?: string; rows?: readonly { icon: string; text?: string }[]; roles?: readonly string[]; input?: string; lit?: number; ready?: boolean } = {}) {
  const dim = (part: number) => o.lit === undefined || o.lit >= part ? "" : " is-dim";
  const rows = o.rows ?? [{ icon: "target" }, { icon: "rss" }, { icon: "note" }];
  return `<div class="ob-mini${o.ready ? " is-ready" : ""}" aria-hidden="true"><div class="ob-mini-surface">${
    o.tabs?.length ? `<div class="ob-mini-tabs${dim(1)}">${o.tabs.map(tab => `<span>${esc(tab)}</span>`).join("")}</div>` : o.title ? "" : '<div class="ob-mini-tabs"><b></b><b></b><b></b></div>'}${
    o.title ? `<strong class="ob-mini-name">${esc(o.title)}</strong>` : '<b class="ob-mini-title"></b>'}${
    rows.map(({ icon, text }, at) => `<div class="ob-mini-row${dim(3)}"><i>${glyph(icon)}</i><span>${text ? `<em>${esc(text)}</em>` : `<b style="width:${[62, 48, 70][at % 3]}%"></b><s style="width:${[40, 58, 36][at % 3]}%"></s>`}</span></div>`).join("")}${
    o.roles?.length ? `<div class="ob-mini-roles${dim(2)}">${o.roles.map(role => `<span>${glyph("user")}${esc(role)}</span>`).join("")}</div>` : ""
  }</div><div class="ob-mini-bar"><span class="ob-mini-dock"><i></i><i class="is-on"></i><i></i></span><span class="ob-mini-composer${dim(4)}"><i></i>${o.input ? `<small>${esc(o.input)}</small>` : "<em></em>"}</span><span class="ob-mini-avatar"></span></div>${
    o.ready ? `<span class="ob-mini-done">${glyph("check")}</span>` : ""}</div>`;
}
