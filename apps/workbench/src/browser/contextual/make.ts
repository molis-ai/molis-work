import type { ContextualDraft, ContextualDraftField } from "@molis-ai/molis-work-contracts/services/contextual";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, icon, renderButton, renderSpinner, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readClientPluginDirectory, readClientPluginTitles } from "../../client-directory.js";
import { enablePlugin, spacePlugins } from "../browser-utils.js";
import { newRequestId, type Destination, type DraftAsk, type Drafted, type Target } from "./api.js";
import type { MakeRequest, MadeReport } from "./make-loader.js";
import { MAKE_STYLES } from "./make-styles.js";

/**
 * 「建」 (docs/design/whole-product, 119-1): what will be made from the words in hand, what it needs first and what is missing, then
 * one press. It opens at once on the person's own words, with no model; the person's model then reads them for a better name and what
 * the entry needs, and only fills what they have not touched. Nothing is written before the press.
 */

/** One thing about to be made: its draft, what the fields hold now, and which of them the person wrote in. */
interface Row { draft: ContextualDraft; values: Record<string, string>; touched: Set<string>; keep: boolean; error?: string }

/** Called, it gives escaped HTML; `text` gives the words themselves. */
const uiText = globalThis.t;
const rowOf = (draft: ContextualDraft): Row => ({ draft, values: Object.fromEntries(draft.form.map(field => [field.field, field.value])), touched: new Set(), keep: true });
const incomplete = (row: Row) => row.draft.form.some(field => (field.required || field.state === "missing" && !row.touched.has(field.field)) && !row.values[field.field]?.trim());

/** The draft's input as the fields now stand; a field left empty is left out. */
function inputOf(row: Row): Record<string, unknown> {
  const input: Record<string, unknown> = { ...row.draft.input };
  for (const { field, value } of row.draft.form) {
    const now = row.values[field] ?? "";
    if (now === value) continue;
    if (now.trim()) input[field] = now;
    else delete input[field];
  }
  return input;
}

let closeOpen: (() => void) | undefined;

function open(request: MakeRequest): void {
  closeOpen?.();
  const { api, from } = request, focus = "focus" in from ? from.focus : undefined, page = "focus" in from ? undefined : from;
  const lifetime = new AbortController(), { signal } = lifetime;
  const panel = document.createElement("section");
  panel.className = "mw-make";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", uiText.text("workbench.make.label"));
  const space = document.body.dataset.projectId ?? "";

  // Which entry makes it: the bar's choice, or one named by its owner's id.
  let choice = "focus" in from ? from.key : "", named = page && { intake_id: page.intake_id, plugin_id: page.plugin_id };
  let said = page?.text ?? "", rows: Row[] = [], several = false, drafting: AbortController | undefined;
  let destinations: Destination[] = [], off: { plugin: string; intake: string; name: string }[] = [], chosenOff: typeof off[number] | undefined;
  let fallback: ContextualDraft["fallback"], failure = "", saving = false, attaching: { query: string; targets?: Target[] } | undefined;

  const close = (back: "selection" | "focus" | false = "selection") => {
    if (signal.aborted) return;
    drafting?.abort(); lifetime.abort(); panel.remove(); closeOpen = undefined;
    if (back) request.back(back === "selection");
  };
  closeOpen = () => close(false);
  const say = (error: unknown) => { failure = molisWorkRequest.text(error); };

  /* ---- drafting ---- */

  const ask = (extra: Partial<DraftAsk>, id: string): DraftAsk => ({ request_id: id, ...(choice ? { key: choice } : named), ...(several ? { several: true } : {}), ...extra,
    ...(focus ? { focus, ..."landing" in from && from.landing ? { landing: from.landing } : {} } : { said }) }) as DraftAsk;
  const drafts = (out: Drafted) => out.items ?? [out];

  /** The model's reading joins what is on the page: only fields the person has not written in change, and nothing once they press. */
  function join(out: Drafted) {
    fallback = out.fallback;
    const next = drafts(out);
    if (fallback || saving) return;
    if (several || rows.length !== 1) {
      if (rows.every(row => row.keep && !row.touched.size)) rows = next.map(rowOf);
      return;
    }
    const before = rows[0]!, after = rowOf(next[0]!);
    for (const name of before.touched) { after.values[name] = before.values[name]!; after.touched.add(name); }
    rows = [after];
  }

  async function draft() {
    drafting?.abort();
    const turn = drafting = new AbortController(), id = newRequestId();
    rows = []; fallback = undefined; failure = ""; draw();
    try {
      // Both start now. The person's own words are there at once; what the model says comes on top of them.
      const written = api.draft(ask({ as_written: true }, id), turn.signal), read = api.draft(ask({ complete: true }, id), turn.signal);
      read.catch(() => undefined);
      const first = await written;
      if (turn.signal.aborted) return;
      rows = drafts(first).map(rowOf);
      if (first.destinations) destinations = first.destinations;
      draw(); aim();
      join(await read);
    } catch (error) {
      if (turn.signal.aborted) return;
      say(error);
    }
    if (turn.signal.aborted) return;
    drafting = undefined;
    draw();
  }

  /* ---- making ---- */

  async function make() {
    const chosen = rows.filter(row => row.keep);
    if (saving || !chosen.length || chosen.some(incomplete)) return;
    saving = true; drafting?.abort(); drafting = undefined; failure = ""; draw();
    try {
      const { made } = await api.make(chosen[0]!.draft, chosen.map(inputOf));
      const left = chosen.filter((row, index) => { row.error = made[index]?.error; return row.error; });
      const ready = made.filter(one => !one.error);
      if (ready.length) {
        for (const token of request.instead ?? []) await api.undo(token).catch(() => undefined);
        const one = chosen[made.indexOf(ready[0]!)]!, name = one.draft.form[0];
        report({ title: ready.length > 1 ? uiText.text("workbench.make.made-n", { n: ready.length }) : uiText.text("workbench.context-bus.done-verb", { verb: one.draft.title }),
          detail: ready.length > 1 ? one.draft.provider_title : name ? one.values[name.field] ?? "" : "", made: ready });
      }
      // The ones that were refused stay, with their words and why; the made ones are not asked for again.
      if (left.length) { rows = left; saving = false; draw(); return; }
      close("focus");
    } catch (error) { saving = false; say(error); draw(); }
  }

  function report(what: Omit<MadeReport, "elsewhere">) {
    const tokens = what.made.flatMap(one => one.undo_token ?? []);
    const again = "focus" in from && destinations.length > 1 && tokens.length === what.made.length;
    request.done({ ...what, ...(again ? { elsewhere: () => open({ ...request, instead: tokens }) } : {}) });
  }

  async function put(target: Target) {
    if (saving || !focus) return;
    saving = true; failure = ""; draw();
    try {
      const made = await api.put(focus, target);
      request.done({ title: uiText.text("workbench.context-bus.done-verb", { verb: target.verb }), detail: target.title, made: [made] });
      close("focus");
    } catch (error) { saving = false; say(error); draw(); }
  }

  let finding: AbortController | undefined, findTimer: ReturnType<typeof setTimeout> | undefined;
  function find(query: string) {
    clearTimeout(findTimer); finding?.abort();
    if (!attaching || !focus) return;
    attaching.query = query;
    if (!query.trim()) { attaching.targets = undefined; list(); return; }
    findTimer = setTimeout(() => {
      const turn = finding = new AbortController();
      api.find(focus, query.trim(), turn.signal).then(({ targets }) => { if (attaching && !turn.signal.aborted) { attaching.targets = targets; failure = ""; list(); } },
        error => { if (!turn.signal.aborted) { say(error); list(); } });
    }, 180);
  }

  /* ---- drawing ---- */

  const button = (act: string, label: string, variant: "primary" | "secondary" | "ghost" = "ghost", extra: { disabled?: boolean } = {}) =>
    renderButton({ label, variant, size: "sm", ...extra, attrs: { "data-make": act } });
  const note = (words: string, tone = "") => `<p class="mw-make__note"${tone ? ` data-tone="${tone}" role="alert"` : ""}>${words}</p>`;

  function field(row: Row, at: number, item: ContextualDraftField, lead: boolean): string {
    const value = row.values[item.field] ?? "", missing = !value.trim() && (item.required || item.state === "missing");
    const id = `mw-make-${at}-${item.field}`, attrs = `id="${id}" data-row="${at}" data-field="${escapeHtml(item.field)}"`;
    if (lead) return item.kind === "text"
      ? `<textarea class="mw-textarea mw-make__lead" ${attrs} rows="3" data-fit aria-label="${escapeHtml(item.label)}">${escapeHtml(value)}</textarea>`
      : `<input class="mw-input mw-make__lead" ${attrs} aria-label="${escapeHtml(item.label)}" value="${escapeHtml(value)}">`;
    const control = `<input class="mw-input" ${attrs} type="${item.kind === "date" ? 'date" data-mw-date="' : "text"}" value="${escapeHtml(value)}">`;
    const ring = renderStateRing({ state: missing ? "waiting" : value.trim() ? "done" : "idle", label: uiText.text(missing ? "workbench.make.need-missing" : value.trim() ? "workbench.make.need-ready" : "workbench.make.need-blank") });
    return `<div class="mw-make__need" data-state="${missing ? "missing" : value.trim() ? "ready" : "blank"}">${ring}<label for="${id}">${escapeHtml(item.label)}</label>${control}${
      !value.trim() && item.blank ? `<small>${escapeHtml(item.blank)}</small>` : ""}</div>`;
  }

  function one(row: Row): string {
    const [lead, ...needs] = row.draft.form;
    return `${lead ? field(row, 0, lead, true) : ""}${needs.length ? `<h3>${uiText("workbench.make.needs")}</h3>${needs.map(item => field(row, 0, item, false)).join("")}` : ""}${row.error ? note(escapeHtml(row.error), "error") : ""}`;
  }

  function many(): string {
    return `<h3>${uiText("workbench.make.found-n", { n: rows.length })}</h3><div class="mw-make__items">${rows.map((row, at) => {
      const [lead, ...needs] = row.draft.form, date = needs.find(item => item.kind === "date" && row.values[item.field]);
      return `<div class="mw-make__item"><input type="checkbox" data-row="${at}" data-keep${row.keep ? " checked" : ""} aria-label="${uiText("workbench.make.include")}">${
        lead ? `<input class="mw-input" data-row="${at}" data-field="${escapeHtml(lead.field)}" aria-label="${escapeHtml(lead.label)}" value="${escapeHtml(row.values[lead.field] ?? "")}">` : ""}${
        date ? `<time>${escapeHtml(globalThis.format.date(row.values[date.field]!, "date"))}</time>` : ""}${row.error ? note(escapeHtml(row.error), "error") : ""}</div>`;
    }).join("")}</div>`;
  }

  function where(): string {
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

  function status(): string {
    if (failure) return note(escapeHtml(failure), "error");
    if (drafting && rows.length) return note(`${renderSpinner()}<span>${uiText("workbench.make.drafting")}</span>`);
    if (!fallback || !rows.length) return "";
    return fallback.reason === "unconfigured" ? note(`<span>${uiText("workbench.make.no-model")}</span>${button("models", uiText.text("workbench.make.choose-model"))}`)
      : note(`<span><strong>${uiText("workbench.make.not-drafted")}</strong> ${uiText("workbench.make.words-kept")}</span>${button("again", uiText.text("workbench.make.again"))}`, "error");
  }

  function body(): string {
    if (attaching) return `<label class="mw-input-group">${icon("search")}<input class="mw-input" type="search" data-make-find placeholder="${uiText("workbench.make.find")}" aria-label="${uiText("workbench.make.find")}" value="${escapeHtml(attaching.query)}"></label><div class="mw-make__targets" data-make-targets></div>`;
    if (chosenOff) return `<div class="mw-make__off"><span>${uiText("workbench.make.off", { plugin: chosenOff.name })}</span>${button("turn-on", uiText.text("workbench.make.turn-on"), "secondary", { disabled: saving })}</div>${failure ? note(escapeHtml(failure), "error") : ""}`;
    const write = page ? `<input class="mw-input mw-make__say" data-make-say aria-label="${uiText("workbench.make.say")}" placeholder="${uiText("workbench.make.say")}" value="${escapeHtml(said)}">` : "";
    if (!rows.length) return write + (drafting ? `<div class="mw-make__wait" aria-busy="true" aria-label="${uiText("workbench.make.drafting")}"><span class="mw-skeleton"></span><span class="mw-skeleton"></span></div>`
      : failure ? note(escapeHtml(failure), "error") : page ? note(uiText("workbench.make.say-hint")) : "");
    return write + (rows.length > 1 ? many() : one(rows[0]!)) + status();
  }

  function foot(): string {
    if (attaching) return button("back", uiText.text("workbench.make.back"));
    if (chosenOff) return "";
    if (!rows.length) return page ? `${button("draft", uiText.text("workbench.make.draft"), "primary", { disabled: !said.trim() || !!drafting })}` : failure ? button("again", uiText.text("workbench.make.again")) : "";
    const chosen = rows.filter(row => row.keep), current = destinations.find(item => item.key === choice);
    // While the model is still reading, a press makes it from the words as they are; so does one after it could not.
    const plain = rows.every(row => row.draft.basis !== "model") && (!!drafting || !!fallback);
    const label = rows.length > 1 ? uiText.text("workbench.make.make-n", { n: chosen.length }) : uiText.text(plain ? "workbench.make.make-plain" : "workbench.make.make");
    return `${button("make", label, "primary", { disabled: saving || !chosen.length || chosen.some(incomplete) })}${
      several ? button("one", uiText.text("workbench.make.as-one")) : current?.multiple || page && rows[0]!.draft.kept.includes("\n") ? button("split", uiText.text("workbench.make.split")) : ""}${
      focus && !several ? button("attach", uiText.text("workbench.make.attach")) : ""}`;
  }

  function list() {
    const box = panel.querySelector("[data-make-targets]");
    if (!box || !attaching) return;
    const { targets, query } = attaching;
    box.innerHTML = failure ? note(escapeHtml(failure), "error") : !query.trim() ? note(uiText("workbench.make.find-hint")) : !targets ? "" : targets.length ? targets.map((target, at) =>
      `<button class="mw-menu__item" type="button" data-make="put" data-at="${at}"><span>${escapeHtml(target.title)}</span><small>${escapeHtml(target.plugin_title)}</small></button>`).join("") : note(uiText("workbench.make.find-none"));
  }

  /** Redrawn whole; the field in use keeps its caret and what was typed is in `rows` already. */
  function draw() {
    const active = panel.contains(document.activeElement) ? document.activeElement as HTMLInputElement : null;
    const at = active?.dataset.field !== undefined ? `[data-row="${active.dataset.row}"][data-field="${CSS.escape(active.dataset.field)}"]`
      : active?.matches("[data-make-say]") ? "[data-make-say]" : active?.matches("[data-make-find]") ? "[data-make-find]" : active?.dataset.make ? `[data-make="${active.dataset.make}"]` : "";
    const caret = active && "selectionStart" in active && active.type !== "date" ? [active.selectionStart, active.selectionEnd] as const : undefined;
    panel.innerHTML = `${attaching ? "" : where()}<div class="mw-make__body">${body()}</div><footer>${foot()}</footer>`;
    panel.setAttribute("aria-busy", String(saving));
    window.molisEnhanceDateInputs?.(panel);
    list();
    if (active) {
      const next = (at && panel.querySelector<HTMLInputElement>(at)) || panel.querySelector<HTMLInputElement>("input, textarea, button:not(:disabled)");
      next?.focus({ preventScroll: true });
      if (next && caret && next.matches(at || "*")) try { next.setSelectionRange(caret[0], caret[1]); } catch { /* A date field has no caret. */ }
    }
    place();
  }

  /** Beside what it came from, inside the window, below it unless only above has the room. */
  function place() {
    const at = request.rect(), edge = 12, width = Math.min(380, innerWidth - edge * 2);
    panel.style.width = width + "px";
    const height = panel.offsetHeight, left = at ? at.left : (innerWidth - width) / 2;
    const below = at ? at.bottom + 8 : edge, above = at ? at.top - 8 - height : edge;
    const top = below + height <= innerHeight - edge || above < edge ? below : above;
    panel.style.left = Math.max(edge, Math.min(left, innerWidth - width - edge)) + "px";
    panel.style.top = Math.max(edge, Math.min(top, innerHeight - height - edge)) + "px";
  }

  /** A touch keyboard would cover what was just opened: there the person taps the field they want. */
  function aim() {
    if (panel.contains(document.activeElement) || matchMedia("(pointer: coarse)").matches) return;
    panel.querySelector<HTMLElement>("[data-make-say], .mw-make__lead, [data-make=make]")?.focus({ preventScroll: true });
  }

  /* ---- the person's hands ---- */

  const acts: Record<string, (control: HTMLElement) => void> = {
    make: () => void make(),
    again: () => void draft(),
    draft: () => void draft(),
    split: () => { several = true; void draft(); },
    one: () => { several = false; void draft(); },
    attach: () => { attaching = { query: "" }; failure = ""; draw(); panel.querySelector<HTMLElement>("[data-make-find]")?.focus(); },
    back: () => { attaching = undefined; failure = ""; draw(); aim(); },
    to: control => go(control.dataset.key!),
    put: control => { const target = attaching?.targets?.[Number(control.dataset.at)]; if (target) void put(target); },
    models: () => { close(false); document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: "/settings/models" } })); },
    "turn-on": () => void turnOn(),
  };

  function go(key: string, owner?: typeof named) { choice = key; named = owner; several = false; chosenOff = undefined; void draft(); }

  async function turnOn() {
    const place = chosenOff;
    if (!place || saving) return;
    saving = true; failure = ""; draw();
    try {
      await enablePlugin(space, place.plugin);
      off = off.filter(item => item !== place); saving = false;
      go("", { intake_id: place.intake, plugin_id: place.plugin });
    } catch (error) { saving = false; say(error); draw(); }
  }

  panel.addEventListener("click", event => {
    const control = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-make]") : null;
    if (control && !(control as HTMLButtonElement).disabled) acts[control.dataset.make!]?.(control);
  }, { signal });
  panel.addEventListener("input", event => {
    const control = event.target as HTMLInputElement;
    if (control.matches("[data-make-find]")) { find(control.value); return; }
    if (control.matches("[data-make-say]")) {
      said = control.value;
      if (rows.length || drafting || failure) { drafting?.abort(); drafting = undefined; rows = []; failure = ""; fallback = undefined; draw(); }
      else panel.querySelector<HTMLButtonElement>("[data-make=draft]")!.disabled = !said.trim();
      return;
    }
    const row = rows[Number(control.dataset.row)];
    if (!row) return;
    if (control.dataset.keep !== undefined) row.keep = control.checked;
    else if (control.dataset.field) { row.values[control.dataset.field] = control.value; row.touched.add(control.dataset.field); }
    panel.querySelector("footer")!.innerHTML = foot();
  }, { signal });
  panel.addEventListener("change", event => {
    const control = event.target as HTMLInputElement | HTMLSelectElement;
    if (control.type === "date") { draw(); return; }
    if (!control.matches("[data-make-rest]") || !control.value) return;
    if (!control.value.startsWith("off:")) { go(control.value); return; }
    chosenOff = off.find(item => "off:" + item.plugin === control.value);
    drafting?.abort(); drafting = undefined; rows = []; failure = ""; draw();
  }, { signal });
  const ime = createImeGuard();
  panel.addEventListener("compositionstart", () => ime.start(), { signal });
  panel.addEventListener("compositionend", event => ime.ended(event.timeStamp), { signal });
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (attaching) acts.back!(panel); else close(); return; }
    const control = event.target as HTMLElement;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const items = [...panel.querySelectorAll<HTMLElement>("[data-make-find], [data-make=put]")], at = items.indexOf(control);
      if (at >= 0) { event.preventDefault(); items[Math.max(0, Math.min(items.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]!.focus(); }
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || ime.isActive(event) || !control.matches("input:not([type=checkbox])")) return;
    event.preventDefault();
    if (control.matches("[data-make-say]") && !rows.length) { if (said.trim()) void draft(); }
    else if (control.matches("[data-make-find]")) panel.querySelector<HTMLElement>("[data-make=put]")?.focus();
    else void make();
  }, { signal });
  // A press elsewhere puts it away without taking the focus back from where the person went.
  document.addEventListener("pointerdown", event => { if (!saving && !event.composedPath().includes(panel) && !(event.target instanceof Element && event.target.closest(".mw-menu, .mw-calendar"))) close(false); }, { signal, capture: true });
  window.addEventListener("blur", () => setTimeout(() => { if (!saving && document.activeElement?.tagName === "IFRAME") close(false); }), { signal });
  addEventListener("resize", place, { signal });
  document.addEventListener("scroll", event => { if (!(event.target instanceof Node && panel.contains(event.target))) place(); }, { signal, capture: true });
  document.addEventListener("molis-work:place-changed", () => close(false), { signal });

  document.body.append(panel);
  if (page && !said.trim()) { draw(); aim(); }
  else void draft();
  if (focus && space) void spacePlugins(space, signal).then(member => {
    if (!member) return;
    const on = new Set(member.plugins), names = readClientPluginTitles(document);
    off = readClientPluginDirectory(document).flatMap(({ id, sentence_intake: intake }) => intake && !on.has(id) ? [{ plugin: id, intake, name: names[id] ?? id }] : []);
    if (off.length && !signal.aborted) draw();
  }).catch(() => undefined);
}

document.adoptedStyleSheets = [...document.adoptedStyleSheets, (() => { const sheet = new CSSStyleSheet(); sheet.replaceSync(MAKE_STYLES); return sheet; })()];
globalThis.molisWorkMake = { open };
