import type { ContextualDraft, ContextualDraftField } from "@molis-ai/molis-work-contracts/services/contextual";
import { escapeHtml, icon, isCalendarDate, renderButton, renderSpinner, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { newRequestId, type Destination, type Found, type Target } from "./api.js";
import type { Wrote } from "./make-loader.js";

/** The creation panel's look, taken up when its program loads (docs/design/whole-product `mkp`). */
export const MAKE_STYLES = `
  .mw-make { position: fixed; z-index: 60; box-sizing: border-box; display: flex; flex-direction: column; max-block-size: min(560px, calc(100dvh - 24px)); padding: 12px; border-radius: var(--r-sheet); background: var(--paper); box-shadow: var(--lift-3); color: var(--ink); font-size: 14px; animation: mw-make-in var(--dur-arrive) var(--ease-quint); }
  .mw-make:focus { outline: 0; }
  @keyframes mw-make-in { from { opacity: 0; transform: translateY(4px); } }
  .mw-make__where { display: flex; align-items: center; gap: 8px; margin-block-end: 10px; }
  .mw-make__where .mw-toggle-group { min-inline-size: 0; overflow: hidden; }
  .mw-make__where .mw-toggle { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-make__where .mw-select-picker, .mw-make__where .mw-select { flex: 1; min-inline-size: 72px; }
  .mw-make__body { display: grid; gap: 8px; min-block-size: 0; padding: 2px; margin: -2px; overflow: auto; overscroll-behavior: contain; }
  .mw-make__lead, .mw-make__say { inline-size: 100%; box-sizing: border-box; min-block-size: 40px; font-size: 15px; }
  .mw-make h3 { margin: 6px 2px 0; color: var(--muted); font-size: 12px; font-weight: 500; }
  .mw-make__need { display: grid; grid-template-columns: 16px minmax(72px, auto) minmax(0, 1fr); align-items: center; column-gap: 8px; min-block-size: 36px; padding-inline: 2px; }
  .mw-make__need > label { color: var(--ink-soft); }
  .mw-make__need[data-state="missing"] > label { color: var(--amber); }
  .mw-make__need > .mw-input, .mw-make__need > .mw-date-wrap { justify-self: end; inline-size: min(100%, 190px); }
  .mw-make__need > small { grid-column: 2 / -1; color: var(--muted); font-size: 12px; }
  .mw-make__items { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 8px; }
  .mw-make__item { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; row-gap: 6px; align-items: center; }
  .mw-make__item > input[type="checkbox"] { margin: 0; accent-color: var(--action); }
  .mw-make__item > .mw-input:not(:has(+ time)) { grid-column: 2 / -1; }
  .mw-make__item > .mw-make__need { padding-inline-end: 0; }
  .mw-make__item > time { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .mw-make__item > :is(.mw-make__note, .mw-make__need) { grid-column: 2 / -1; }
  .mw-make__note { display: flex; align-items: center; gap: 8px; margin: 0; padding-inline: 2px; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
  .mw-make__note > span:not([class]) { flex: 1; min-inline-size: 0; }
  .mw-make__note[data-tone="error"] { color: var(--ink); }
  .mw-make__note[data-tone="error"] strong { color: var(--red); font-weight: 600; }
  .mw-make__wait { display: grid; gap: 10px; padding-block: 12px; }
  .mw-make__wait > :last-child { inline-size: 62%; }
  .mw-make__off { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-radius: var(--r-card); background: var(--surface-soft); }
  .mw-make__off > span { flex: 1; min-inline-size: 0; }
  .mw-make__targets { display: grid; min-block-size: 44px; }
  .mw-make__targets .mw-menu__item { display: flex; gap: 12px; inline-size: 100%; text-align: start; }
  .mw-make__targets .mw-menu__item > span { flex: 1; min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mw-make__targets .mw-menu__item > small { flex: none; color: var(--muted); }
  .mw-make > footer { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-block-start: 12px; }
  .mw-make > footer:empty { display: none; }
  @media (pointer: coarse), (max-width: 760px) { .mw-make .mw-btn, .mw-make .mw-toggle { min-block-size: var(--compact-h); } .mw-make .mw-input { min-block-size: 44px; } .mw-make .mw-input, .mw-make__lead { font-size: 16px; } }
  @media (prefers-reduced-motion: reduce) { .mw-make { animation: none; } }
`;

/** One thing about to be made: its draft, what the fields hold now, and which of them the person wrote in. `sent` is the input last tried;
 *  `moved` is the field standing in for words written in another entry's first field, until the person writes in it here. */
export interface MakeRow {
  draft: ContextualDraft;
  values: Record<string, string>;
  touched: Set<string>;
  names: Record<string, string>;
  keep: boolean;
  error?: string;
  sent?: string;
  moved?: string;
}

/** Looking an object up by name, to add the words to or to fill a field with. */
export interface MakeSeek {
  readonly label: string;
  readonly hint: string;
  query: string;
  found?: Found;
  ask(query: string, signal: AbortSignal): Promise<Found>;
  take(target: Target): void;
}

export interface OffPluginEntry {
  readonly plugin: string;
  readonly intake: string;
  readonly name: string;
}

export interface MakeViewSnapshot {
  readonly focus: boolean;
  readonly page: boolean;
  readonly choice: string;
  readonly said: string;
  readonly rows: readonly MakeRow[];
  readonly several: boolean;
  readonly moveMade?: number;
  readonly drafting: boolean;
  readonly destinations: readonly Destination[];
  readonly off: readonly OffPluginEntry[];
  readonly chosenOff: OffPluginEntry | undefined;
  readonly fallback: ContextualDraft["fallback"];
  readonly failure: string;
  readonly saving: boolean;
  readonly seek: MakeSeek | undefined;
}

/** Called, it gives escaped HTML; `text` gives the words themselves. */
const uiText = globalThis.t;

/** A date the field cannot show starts empty, with what the model gave beside it. */
export const unshown = (item: ContextualDraftField) => item.kind === "date" && item.value !== "" &&
  // A native date field starts at year 1, even when the action accepts year zero.
  (!isCalendarDate(item.value) || item.value.startsWith("0000-"));
export const rowOf = (draft: ContextualDraft): MakeRow => ({
  draft,
  values: Object.fromEntries(draft.form.map(item => [item.field, unshown(item) ? "" : item.value])),
  touched: new Set(),
  names: {},
  keep: true,
});
/** Still to give or to fix: empty where it may not be, or a value the action does not take and the person has not changed. */
export const lacking = (row: MakeRow, item: ContextualDraftField) =>
  row.values[item.field]?.trim() ? item.state === "missing" && !row.touched.has(item.field) : item.required === true;
export const incomplete = (row: MakeRow) => row.draft.form.some(item => lacking(row, item));
export const wordsOf = (row: MakeRow) => { const lead = row.draft.form[0]; return lead ? row.values[lead.field] ?? "" : ""; };

/** What the person wrote themselves, to take along when the words go somewhere else. */
export function wroteIn(row: MakeRow): Wrote {
  const lead = row.draft.form[0]?.field;
  return {
    fields: Object.fromEntries([...row.touched].filter(name => name !== row.moved).map(name => [name, row.values[name] ?? ""])),
    ...(lead && row.touched.has(lead) ? { lead: row.values[lead] ?? "" } : {}),
  };
}
/** What was written before stays with what is written now, so going to another entry and back loses nothing. */
export const also = (before: Wrote | undefined, now: Wrote): Wrote => ({ ...before, ...now, fields: { ...before?.fields, ...now.fields } });

export function bringIn(wrote: Wrote, row: MakeRow): void {
  const lead = row.draft.form[0]?.field, put = (name: string, value: string) => { row.values[name] = value; row.touched.add(name); };
  for (const { field, kind } of row.draft.form) if (kind !== "object" && wrote.fields[field] !== undefined) put(field, wrote.fields[field]);
  if (lead && wrote.lead !== undefined && !row.touched.has(lead)) { put(lead, wrote.lead); row.moved = lead; }
}

/** The model's reading of a row, with everything the person wrote in it. What they wrote in stays on the page even where the model asks for other fields. */
export function reread(before: MakeRow, draft: ContextualDraft, wrote: Wrote | undefined): MakeRow {
  const after = rowOf(draft), own = [...before.touched].filter(name => name !== before.moved);
  if (wrote) bringIn(wrote, after);
  for (const name of own) { after.values[name] = before.values[name]!; after.touched.add(name); }
  const stays = before.draft.form.filter(({ field }) => own.includes(field) && !draft.form.some(item => item.field === field)).map(item => ({ ...item, value: String(draft.input[item.field] ?? "") }));
  const first = stays.filter(item => item.field === before.draft.form[0]!.field);
  if (stays.length) after.draft = { ...draft, form: [...first, ...draft.form, ...stays.filter(item => !first.includes(item))] };
  after.names = before.names;
  // A try whose answer may have been lost keeps its request, so the same words are not made twice.
  if (before.sent !== undefined && "request_id" in before.draft.input) {
    after.sent = before.sent;
    after.draft = { ...after.draft, input: { ...after.draft.input, request_id: before.draft.input.request_id } };
  }
  return after;
}

/** The draft's input as the fields now stand; a field left empty is left out. */
function inputOf(row: MakeRow): Record<string, unknown> {
  const input: Record<string, unknown> = { ...row.draft.input };
  for (const { field, value } of row.draft.form) {
    const now = row.values[field] ?? "";
    if (now === value) continue;
    if (now.trim()) input[field] = now;
    else delete input[field];
  }
  return input;
}

/** The input to send. Words changed since a try whose answer may have been lost are a new request: the old one would give back what it made. */
export function sending(row: MakeRow): Record<string, unknown> {
  let input = inputOf(row);
  if (row.sent !== undefined && row.sent !== JSON.stringify(input) && "request_id" in input) {
    const request_id = newRequestId();
    row.draft = { ...row.draft, input: { ...row.draft.input, request_id } };
    input = { ...input, request_id };
  }
  row.sent = JSON.stringify(input);
  return input;
}

const button = (act: string, label: string, variant: "primary" | "secondary" | "ghost" = "ghost", extra: { disabled?: boolean } = {}) =>
  renderButton({ label, variant, size: "sm", ...extra, attrs: { "data-make": act } });
const note = (words: string, tone = "") => `<p class="mw-make__note"${tone ? ` data-tone="${tone}" role="alert"` : ""}>${words}</p>`;

/** The mark before a need, and the words under it, for what its field holds now. */
function standing(row: MakeRow, item: ContextualDraftField) {
  const filled = Boolean(row.values[item.field]?.trim()), state = lacking(row, item) ? "missing" as const : filled ? "ready" as const : "blank" as const;
  const under = filled || row.touched.has(item.field) || !unshown(item) ? filled ? "" : item.blank ?? "" : item.value;
  return {
    state,
    under: under && `<small>${escapeHtml(under)}</small>`,
    ring: renderStateRing({
      state: state === "missing" ? "waiting" : state === "ready" ? "done" : "idle",
      label: uiText.text(state === "missing" ? "workbench.make.need-missing" : state === "ready" ? "workbench.make.need-ready" : "workbench.make.need-blank"),
    }),
  };
}

/** The same, in place while the person is in the field: a field being written in is not drawn again. */
export function restandNeed(control: Element, row: MakeRow, item: ContextualDraftField): void {
  const need = control.closest<HTMLElement>(".mw-make__need");
  if (!need) return;
  const { state, ring, under } = standing(row, item);
  need.dataset.state = state;
  need.firstElementChild!.outerHTML = ring;
  need.querySelector("small")?.remove();
  need.insertAdjacentHTML("beforeend", under);
}

function fieldMarkup(row: MakeRow, at: number, item: ContextualDraftField, lead: boolean): string {
  const value = row.values[item.field] ?? "";
  const id = `mw-make-${at}-${item.field}`, attrs = `id="${id}" data-row="${at}" data-field="${escapeHtml(item.field)}"`;
  if (lead) return item.kind === "text"
    ? `<textarea class="mw-textarea mw-make__lead" ${attrs} rows="3" data-fit aria-label="${escapeHtml(item.label)}">${escapeHtml(value)}</textarea>`
    : `<input class="mw-input mw-make__lead" ${attrs} aria-label="${escapeHtml(item.label)}" value="${escapeHtml(value)}">`;
  const control = item.kind === "object"
    ? `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-make="pick" ${attrs}>${value ? escapeHtml(row.names[item.field] ?? value) : uiText("workbench.make.pick")}</button>`
    : `<input class="mw-input" ${attrs} type="${item.kind === "date" ? 'date" data-mw-date="' : "text"}" value="${escapeHtml(value)}">`;
  const { state, ring, under } = standing(row, item);
  return `<div class="mw-make__need" data-state="${state}">${ring}<label for="${id}">${escapeHtml(item.label)}</label>${control}${under}</div>`;
}

function renderOne(row: MakeRow): string {
  const [lead, ...needs] = row.draft.form;
  return `${lead ? fieldMarkup(row, 0, lead, true) : ""}${needs.length ? `<h3>${uiText("workbench.make.needs")}</h3>${needs.map(item => fieldMarkup(row, 0, item, false)).join("")}` : ""}${row.error ? note(escapeHtml(row.error), "error") : ""}`;
}

function renderMany(rows: readonly MakeRow[], heading: string): string {
  const needsInput = (item: ContextualDraftField) => item.state === "missing" || unshown(item);
  return `<h3>${heading}</h3><div class="mw-make__items">${rows.map((row, at) => {
    const [lead, ...needs] = row.draft.form, date = needs.find(item => item.kind === "date" && !needsInput(item) && row.values[item.field]);
    return `<div class="mw-make__item"><input type="checkbox" data-row="${at}" data-keep${row.keep ? " checked" : ""} aria-label="${uiText("workbench.make.include")}">${
      lead ? `<input class="mw-input" data-row="${at}" data-field="${escapeHtml(lead.field)}" aria-label="${escapeHtml(lead.label)}" value="${escapeHtml(row.values[lead.field] ?? "")}">` : ""}${
      date ? `<time>${escapeHtml(globalThis.format.date(row.values[date.field]!, "date"))}</time>` : ""}${
      // What the draft lacks or got wrong stays here once filled in, so it can be corrected.
      needs.filter(needsInput).map(item => fieldMarkup(row, at, item, false)).join("")}${row.error ? note(escapeHtml(row.error), "error") : ""}</div>`;
  }).join("")}</div>`;
}

function renderWhere(view: MakeViewSnapshot): string {
  const { focus, destinations, off, choice, chosenOff } = view;
  if (!focus || destinations.length + off.length < 2) return "";
  const at = choice, current = destinations.find(item => item.key === at);
  // The same plugin can take the words two ways: the button's own words then tell them apart.
  const name = (item: Destination) => destinations.filter(other => other.plugin_title === item.plugin_title).length > 1 ? item.title : item.plugin_title;
  const near = destinations.slice(0, 3);
  if (current && !near.includes(current)) near[near.length - 1] = current;
  const rest = destinations.filter(item => !near.includes(item));
  return `<div class="mw-make__where"><div class="mw-toggle-group" role="group" aria-label="${uiText("workbench.make.where")}">${near.map(item =>
    `<button class="mw-toggle${item.key === at && !chosenOff ? " is-current" : ""}" type="button" data-make="to" data-key="${escapeHtml(item.key)}" aria-pressed="${item.key === at && !chosenOff}" title="${escapeHtml(item.title)}">${escapeHtml(name(item))}</button>`).join("")}</div>${
    rest.length || off.length ? `<select class="mw-select" data-make-rest aria-label="${uiText("workbench.make.elsewhere")}"><option value="">${chosenOff ? escapeHtml(chosenOff.name) : uiText("workbench.make.elsewhere")}</option>${
      rest.map(item => `<option value="${escapeHtml(item.key)}">${escapeHtml(name(item))}</option>`).join("")}${
      off.length ? `<optgroup label="${uiText("workbench.jot.off-group")}">${off.map(item => `<option value="off:${escapeHtml(item.plugin)}">${escapeHtml(item.name)}</option>`).join("")}</optgroup>` : ""}</select>` : ""}</div>`;
}

function renderStatus(view: MakeViewSnapshot): string {
  const { failure, drafting, rows, fallback } = view;
  if (failure) return note(escapeHtml(failure), "error");
  if (drafting && rows.length) return note(`${renderSpinner()}<span>${uiText("workbench.make.drafting")}</span>`);
  if (!fallback || !rows.length) return "";
  return fallback.reason === "unconfigured" ? note(`<span>${uiText("workbench.make.no-model")}</span>${button("models", uiText.text("workbench.make.choose-model"))}`)
    : note(`<span><strong>${uiText("workbench.make.not-drafted")}</strong> ${uiText("workbench.make.words-kept")}</span>${button("again", uiText.text("workbench.make.again"))}`, "error");
}

function renderBody(view: MakeViewSnapshot): string {
  const { seek, chosenOff, saving, failure, page, said, rows, drafting } = view;
  if (seek) return `<label class="mw-input-group">${icon("search")}<input class="mw-input" type="search" data-make-find placeholder="${escapeHtml(seek.label)}" aria-label="${escapeHtml(seek.label)}" value="${escapeHtml(seek.query)}"></label><div class="mw-make__targets" data-make-targets></div>`;
  if (chosenOff) return `<div class="mw-make__off"><span>${uiText("workbench.make.off", { plugin: chosenOff.name })}</span>${button("turn-on", uiText.text("workbench.make.turn-on"), "secondary", { disabled: saving })}</div>${failure ? note(escapeHtml(failure), "error") : ""}`;
  const write = page ? `<input class="mw-input mw-make__say" data-make-say aria-label="${uiText("workbench.make.say")}" placeholder="${uiText("workbench.make.say")}" value="${escapeHtml(said)}">` : "";
  if (!rows.length) return write + (drafting ? `<div class="mw-make__wait" aria-busy="true" aria-label="${uiText("workbench.make.drafting")}"><span class="mw-skeleton"></span><span class="mw-skeleton"></span></div>`
    : failure ? note(escapeHtml(failure), "error") : "");
  const partial = view.moveMade !== undefined && !saving ? uiText("workbench.make.move-progress", { made: view.moveMade, left: rows.length }) : "";
  const fields = rows.length > 1 || !rows[0]!.keep
    ? renderMany(rows, partial || uiText("workbench.make.found-n", { n: rows.length }))
    : (partial && note(partial)) + renderOne(rows[0]!);
  return write + fields + renderStatus(view);
}

export function renderMakeFoot(view: MakeViewSnapshot): string {
  const { seek, chosenOff, rows, page, said, drafting, failure, destinations, choice, fallback, saving, several, focus } = view;
  if (seek) return button("back", uiText.text("workbench.make.back"));
  if (chosenOff) return "";
  if (!rows.length) return page ? `${button("draft", uiText.text("workbench.make.draft"), "primary", { disabled: !said.trim() || drafting })}` : failure ? button("again", uiText.text("workbench.make.again")) : "";
  const chosen = rows.filter(row => row.keep), current = destinations.find(item => item.key === choice);
  // While the model is still reading, a press makes it from the words as they are; so does one after it could not.
  const plain = rows.every(row => row.draft.basis !== "model") && (drafting || Boolean(fallback));
  const retry = view.moveMade !== undefined;
  const label = rows.length > 1
    ? uiText.text(retry ? "workbench.make.retry-n" : "workbench.make.make-n", { n: chosen.length })
    : uiText.text(retry ? "workbench.make.again" : plain ? "workbench.make.make-plain" : "workbench.make.make");
  return `${button("make", label, "primary", { disabled: saving || !chosen.length || chosen.some(incomplete) })}${
    several ? button("one", uiText.text("workbench.make.as-one")) : Boolean(current?.multiple || rows[0]?.draft.multiple) ? button("split", uiText.text("workbench.make.split")) : ""}${
    focus && !several ? button("attach", uiText.text("workbench.make.attach")) : ""}`;
}

/** Keep the cost beside the controls even when a long list of drafts scrolls. */
function draftNote(view: MakeViewSnapshot): string {
  if (view.seek || view.saving || view.fallback?.reason === "unconfigured") return "";
  if (view.focus) return note(uiText("workbench.make.selection-cost"));
  return view.page && (!view.rows.length || view.fallback || view.several || view.rows[0]?.draft.multiple)
    ? note(uiText("workbench.make.say-hint")) : "";
}

export function renderMakePanelHtml(view: MakeViewSnapshot): string {
  return `${view.seek ? "" : renderWhere(view)}<div class="mw-make__body">${renderBody(view)}</div>${draftNote(view)}<footer>${renderMakeFoot(view)}</footer>`;
}

export function renderSeekTargets(panel: HTMLElement, seek: MakeSeek | undefined, failure: string): void {
  const box = panel.querySelector("[data-make-targets]");
  if (!box || !seek) return;
  const { found, query, hint } = seek;
  box.innerHTML = failure ? note(escapeHtml(failure), "error") : !query.trim() ? hint && note(escapeHtml(hint)) : !found ? "" : found.targets.length ? found.targets.map((target, at) =>
    `<button class="mw-menu__item" type="button" data-make="take" data-at="${at}"><span>${escapeHtml(target.title)}</span><small>${escapeHtml(target.plugin_title)}</small></button>`).join("") : note(found.indexing ? uiText("workbench.make.find-indexing") : uiText("workbench.make.find-none"));
}

/** Beside what it came from, inside the window, below it unless only above has the room. */
export function placeMakePanel(panel: HTMLElement, rect: () => { left: number; top: number; bottom: number } | null | undefined): void {
  const at = rect(), edge = 12, width = Math.min(380, innerWidth - edge * 2);
  panel.style.width = width + "px";
  const height = panel.offsetHeight, left = at ? at.left : (innerWidth - width) / 2;
  const below = at ? at.bottom + 8 : edge, above = at ? at.top - 8 - height : edge;
  const top = below + height <= innerHeight - edge || above < edge ? below : above;
  panel.style.left = Math.max(edge, Math.min(left, innerWidth - width - edge)) + "px";
  panel.style.top = Math.max(edge, Math.min(top, innerHeight - height - edge)) + "px";
}
