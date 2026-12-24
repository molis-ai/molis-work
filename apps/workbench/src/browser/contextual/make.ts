import type { ContextualDraft, ContextualDraftField } from "@molis-ai/molis-work-contracts/services/contextual";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, icon, renderButton, renderSpinner, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readClientPluginDirectory, readClientPluginTitles } from "../../client-directory.js";
import { enablePlugin, spacePlugins } from "../browser-utils.js";
import { newRequestId, type Destination, type DraftAsk, type Drafted, type Found, type Target } from "./api.js";
import type { MakeRequest, MadeReport, Wrote } from "./make-loader.js";
import { MAKE_STYLES } from "./make-styles.js";

/**
 * 「建」 (docs/design/whole-product, 119-1): what will be made from the words in hand, what it needs first and what is missing, then
 * one press. It opens at once on the person's own words, with no model; the person's model then reads them for a better name and what
 * the entry needs, and only fills what they have not touched. Nothing is written before the press.
 */

/** One thing about to be made: its draft, what the fields hold now, and which of them the person wrote in. `sent` is the input last tried;
 *  `moved` is the field standing in for words written in another entry's first field, until the person writes in it here. */
interface Row { draft: ContextualDraft; values: Record<string, string>; touched: Set<string>; names: Record<string, string>; keep: boolean; error?: string; sent?: string; moved?: string }
/** Looking an object up by name, to add the words to or to fill a field with. */
interface Seek { readonly label: string; readonly hint: string; query: string; found?: Found; ask(query: string, signal: AbortSignal): Promise<Found>; take(target: Target): void }

/** Called, it gives escaped HTML; `text` gives the words themselves. */
const uiText = globalThis.t;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
/** A date the field cannot show starts empty, with what the model gave beside it. */
const unshown = (item: ContextualDraftField) => item.kind === "date" && item.value !== "" && !DAY.test(item.value);
const rowOf = (draft: ContextualDraft): Row => ({ draft, values: Object.fromEntries(draft.form.map(item => [item.field, unshown(item) ? "" : item.value])), touched: new Set(), names: {}, keep: true });
/** Still to give or to fix: empty where it may not be, or a value the action does not take and the person has not changed. */
const lacking = (row: Row, item: ContextualDraftField) => row.values[item.field]?.trim() ? item.state === "missing" && !row.touched.has(item.field) : item.required === true;
const incomplete = (row: Row) => row.draft.form.some(item => lacking(row, item));

/** What the person wrote themselves, to take along when the words go somewhere else. */
function wroteIn(row: Row): Wrote {
  const lead = row.draft.form[0]?.field;
  return { fields: Object.fromEntries([...row.touched].filter(name => name !== row.moved).map(name => [name, row.values[name] ?? ""])), ...(lead && row.touched.has(lead) ? { lead: row.values[lead] ?? "" } : {}) };
}
/** What was written before stays with what is written now, so going to another entry and back loses nothing. */
const also = (before: Wrote | undefined, now: Wrote): Wrote => ({ ...before, ...now, fields: { ...before?.fields, ...now.fields } });
function bringIn(wrote: Wrote, row: Row): void {
  const lead = row.draft.form[0]?.field, put = (name: string, value: string) => { row.values[name] = value; row.touched.add(name); };
  for (const { field, kind } of row.draft.form) if (kind !== "object" && wrote.fields[field] !== undefined) put(field, wrote.fields[field]);
  if (lead && wrote.lead !== undefined && !row.touched.has(lead)) { put(lead, wrote.lead); row.moved = lead; }
}
/** The model's reading of a row, with everything the person wrote in it. What they wrote in stays on the page even where the model asks for other fields. */
function reread(before: Row, draft: ContextualDraft, wrote: Wrote | undefined): Row {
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

/** The input to send. Words changed since a try whose answer may have been lost are a new request: the old one would give back what it made. */
function sending(row: Row): Record<string, unknown> {
  let input = inputOf(row);
  if (row.sent !== undefined && row.sent !== JSON.stringify(input) && "request_id" in input) {
    const request_id = newRequestId();
    row.draft = { ...row.draft, input: { ...row.draft.input, request_id } };
    input = { ...input, request_id };
  }
  row.sent = JSON.stringify(input);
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
  panel.tabIndex = -1;
  panel.setAttribute("aria-label", uiText.text("workbench.make.label"));
  const space = document.body.dataset.projectId ?? "";

  // Which entry makes it: the bar's choice, or one named by its owner's id.
  let choice = "focus" in from ? from.key : "", named = page && { intake_id: page.intake_id, plugin_id: page.plugin_id };
  let said = page?.text ?? "", rows: Row[] = [], several = false, drafting: AbortController | undefined, read: Drafted | undefined;
  let destinations: Destination[] = [], off: { plugin: string; intake: string; name: string }[] = [], chosenOff: typeof off[number] | undefined;
  let fallback: ContextualDraft["fallback"], failure = "", saving = false, seek: Seek | undefined;
  // `mine`: the person has changed something here since the words were last read, so an answer that splits them comes too late.
  let wrote = request.wrote, made = false, mine = false;

  const close = (back: "selection" | "focus" | false = "selection") => {
    if (signal.aborted) return;
    stop(); clearTimeout(findTimer); finding?.abort(); lifetime.abort(); panel.remove(); closeOpen = undefined;
    // One being saved answers for itself when it comes back.
    if (!made && !saving) request.unused?.();
    request.back(back);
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
    if (fallback) return;
    if (rows.length === 1 && next.length === 1) rows = [reread(rows[0]!, next[0]!, wrote)];
    else if (!mine) rows = next.map(rowOf);
  }

  const stop = () => { drafting?.abort(); drafting = read = undefined; };
  function begin(): AbortController {
    stop();
    fallback = undefined; failure = "";
    return drafting = new AbortController();
  }

  /** What the model makes of the words. It joins the page when the page can show it, so a press makes only what was on it. */
  async function hear(turn: AbortController, answer: Promise<Drafted>) {
    try {
      const out = await answer;
      if (turn.signal.aborted) return;
      read = out;
    } catch (error) {
      if (turn.signal.aborted) return;
      say(error); drafting = undefined;
    }
    drawLater();
  }

  /** Asks the model once more; everything on the page stays. */
  function again() {
    if (!rows.length) { void draft(); return; }
    // What was written in the one row goes along, so an answer that splits it is welcome; several keep what was changed in them.
    if (rows.length === 1) { wrote = also(wrote, wroteIn(rows[0]!)); mine = false; }
    const turn = begin();
    draw();
    void hear(turn, api.draft(ask({ complete: true }, newRequestId()), turn.signal));
  }

  async function draft() {
    if (rows.length === 1) wrote = also(wrote, wroteIn(rows[0]!));
    const turn = begin(), id = newRequestId();
    rows = []; mine = false; draw();
    try {
      // Both start now. The person's own words are there at once; what the model says comes on top of them.
      const written = api.draft(ask({ as_written: true }, id), turn.signal), answer = api.draft(ask({ complete: true }, id), turn.signal);
      answer.catch(() => undefined);
      const first = await written;
      if (turn.signal.aborted) return;
      rows = drafts(first).map(rowOf);
      if (wrote && rows.length === 1) bringIn(wrote, rows[0]!);
      if (first.destinations) destinations = first.destinations;
      // One named by its owner's id (a plugin just turned on) is a choice like the others from here on.
      if (!choice && first.key) choice = first.key;
      draw(); aim();
      await hear(turn, answer);
    } catch (error) {
      if (turn.signal.aborted) return;
      say(error);
      drafting = undefined;
      draw();
    }
  }

  /* ---- making ---- */

  async function make() {
    const chosen = rows.filter(row => row.keep);
    if (saving || !chosen.length || chosen.some(incomplete)) return;
    saving = true; stop(); failure = ""; draw();
    try {
      const { made: out } = await api.make(chosen[0]!.draft, chosen.map(sending));
      const left = chosen.filter((row, index) => { row.error = out[index]?.error; return row.error; });
      const ready = out.filter(one => !one.error);
      if (ready.length) {
        made = true;
        // 「改放到」: what it replaces goes now. One changed since stays with its owner, and the card says so.
        let stays = false;
        for (const token of request.instead ?? []) await api.undo(token).catch(() => { stays = true; });
        const one = chosen[out.indexOf(ready[0]!)]!, words = ready.length > 1 ? one.draft.provider_title : wordsOf(one);
        report({ title: ready.length > 1 ? uiText.text("workbench.make.made-n", { n: ready.length }) : uiText.text("workbench.context-bus.done-verb", { verb: one.draft.title }),
          detail: [words, stays ? uiText.text("workbench.make.first-stays") : ""].filter(Boolean).join(" · "), made: ready }, ready.length !== 1 ? undefined : several ? wroteIn(one) : also(wrote, wroteIn(one)));
      }
      saving = false;
      if (!left.length) { close("focus"); return; }
      // The ones that were refused stay, with their words and why; the made ones are not asked for again.
      rows = left;
      // Reading the words again would list the made ones once more.
      if (ready.length) fallback = undefined;
      if (signal.aborted) unmade(left, left[0]!.error!); else draw();
    } catch (error) {
      saving = false;
      if (signal.aborted) { if (!made) request.unused?.(); unmade(chosen, error); return; }
      say(error); draw();
    }
  }

  const wordsOf = (row: Row) => { const lead = row.draft.form[0]; return lead ? row.values[lead.field] ?? "" : ""; };
  /** The panel is gone (the person went to another page while it was saving): a card says what was not made, in their words. */
  const unmade = (left: readonly Row[], why: unknown) => request.failed(uiText.text("workbench.make.not-made", { what: globalThis.listArg(left.map(wordsOf).filter(Boolean)) }), why);

  function report(what: Omit<MadeReport, "elsewhere">, written?: Wrote) {
    const tokens = what.made.flatMap(one => one.undo_token ?? []);
    const movable = "focus" in from && destinations.length > 1 && tokens.length === what.made.length;
    request.done({ ...what, ...(movable ? { elsewhere: unused => open({ ...request, from: { ...from, key: choice || from.key }, instead: tokens, unused, wrote: written }) } : {}) });
  }

  async function put(target: Target) {
    if (saving || !focus) return;
    saving = true; failure = ""; draw();
    try {
      const added = await api.put(focus, target);
      made = true;
      // 「改放到」: what it replaces goes now. One changed since stays with its owner, and the card says so.
      let stays = false;
      for (const token of request.instead ?? []) await api.undo(token).catch(() => { stays = true; });
      saving = false;
      request.done({ title: uiText.text("workbench.context-bus.done-verb", { verb: target.verb }),
        detail: [target.title, stays ? uiText.text("workbench.make.first-stays") : ""].filter(Boolean).join(" · "), made: [added] });
      close("focus");
    } catch (error) {
      saving = false;
      if (signal.aborted) { if (!made) request.unused?.(); request.failed(uiText.text("workbench.make.not-made", { what: target.title }), error); return; }
      say(error); draw();
    }
  }

  let finding: AbortController | undefined, findTimer: ReturnType<typeof setTimeout> | undefined;
  function find(query: string) {
    clearTimeout(findTimer); finding?.abort();
    const now = seek;
    if (!now) return;
    now.query = query;
    if (!query.trim()) { now.found = undefined; failure = ""; list(); return; }
    const turn = finding = new AbortController(), current = () => seek === now && !turn.signal.aborted && !signal.aborted;
    const search = () => void now.ask(query.trim(), turn.signal).then(found => {
      if (!current()) return;
      now.found = found; failure = ""; list();
      // The project's search is still being built: the same name is looked for again until it can answer.
      if (found.indexing && !found.targets.length) findTimer = setTimeout(search, 1_000);
    }, error => { if (current()) { say(error); list(); } });
    findTimer = setTimeout(search, 180);
  }
  function look(next: Seek) {
    seek = next; failure = ""; draw();
    panel.querySelector<HTMLElement>("[data-make-find]")?.focus();
  }

  /** A field that takes another object: found by name, never typed as an id. */
  function pick(at: number, item: ContextualDraftField) {
    look({ label: uiText.text("workbench.make.find-any"), hint: "", query: "", ask: (query, stop) => api.references([item.item_kind!], query, stop), take(target) {
      // The model may have answered meanwhile: the row that stands there now.
      const row = rows[at];
      if (row) { row.values[item.field] = target.subject.id; row.names[item.field] = target.title; row.touched.add(item.field); mine = true; }
      seek = undefined; draw(); aim();
    } });
  }

  /* ---- drawing ---- */

  const button = (act: string, label: string, variant: "primary" | "secondary" | "ghost" = "ghost", extra: { disabled?: boolean } = {}) =>
    renderButton({ label, variant, size: "sm", ...extra, attrs: { "data-make": act } });
  const note = (words: string, tone = "") => `<p class="mw-make__note"${tone ? ` data-tone="${tone}" role="alert"` : ""}>${words}</p>`;

  /** The mark before a need, and the words under it, for what its field holds now. */
  function standing(row: Row, item: ContextualDraftField) {
    const filled = Boolean(row.values[item.field]?.trim()), state = lacking(row, item) ? "missing" as const : filled ? "ready" as const : "blank" as const;
    const under = filled || row.touched.has(item.field) || !unshown(item) ? filled ? "" : item.blank ?? "" : item.value;
    return { state, under: under && `<small>${escapeHtml(under)}</small>`, ring: renderStateRing({ state: state === "missing" ? "waiting" : state === "ready" ? "done" : "idle",
      label: uiText.text(state === "missing" ? "workbench.make.need-missing" : state === "ready" ? "workbench.make.need-ready" : "workbench.make.need-blank") }) };
  }
  /** The same, in place while the person is in the field: a field being written in is not drawn again. */
  function restand(control: Element, row: Row, item: ContextualDraftField) {
    const need = control.closest<HTMLElement>(".mw-make__need");
    if (!need) return;
    const { state, ring, under } = standing(row, item);
    need.dataset.state = state;
    need.firstElementChild!.outerHTML = ring;
    need.querySelector("small")?.remove();
    need.insertAdjacentHTML("beforeend", under);
  }

  function field(row: Row, at: number, item: ContextualDraftField, lead: boolean): string {
    const value = row.values[item.field] ?? "";
    const id = `mw-make-${at}-${item.field}`, attrs = `id="${id}" data-row="${at}" data-field="${escapeHtml(item.field)}"`;
    if (lead) return item.kind === "text"
      ? `<textarea class="mw-textarea mw-make__lead" ${attrs} rows="3" data-fit aria-label="${escapeHtml(item.label)}">${escapeHtml(value)}</textarea>`
      : `<input class="mw-input mw-make__lead" ${attrs} aria-label="${escapeHtml(item.label)}" value="${escapeHtml(value)}">`;
    const control = item.kind === "object" ? `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-make="pick" ${attrs}>${value ? escapeHtml(row.names[item.field] ?? value) : uiText("workbench.make.pick")}</button>`
      : `<input class="mw-input" ${attrs} type="${item.kind === "date" ? 'date" data-mw-date="' : "text"}" value="${escapeHtml(value)}">`;
    const { state, ring, under } = standing(row, item);
    return `<div class="mw-make__need" data-state="${state}">${ring}<label for="${id}">${escapeHtml(item.label)}</label>${control}${under}</div>`;
  }

  function one(row: Row): string {
    const [lead, ...needs] = row.draft.form;
    return `${lead ? field(row, 0, lead, true) : ""}${needs.length ? `<h3>${uiText("workbench.make.needs")}</h3>${needs.map(item => field(row, 0, item, false)).join("")}` : ""}${row.error ? note(escapeHtml(row.error), "error") : ""}`;
  }

  function many(): string {
    return `<h3>${uiText("workbench.make.found-n", { n: rows.length })}</h3><div class="mw-make__items">${rows.map((row, at) => {
      const [lead, ...needs] = row.draft.form, date = needs.find(item => item.kind === "date" && item.state !== "missing" && row.values[item.field]);
      return `<div class="mw-make__item"><input type="checkbox" data-row="${at}" data-keep${row.keep ? " checked" : ""} aria-label="${uiText("workbench.make.include")}">${
        lead ? `<input class="mw-input" data-row="${at}" data-field="${escapeHtml(lead.field)}" aria-label="${escapeHtml(lead.label)}" value="${escapeHtml(row.values[lead.field] ?? "")}">` : ""}${
        date ? `<time>${escapeHtml(globalThis.format.date(row.values[date.field]!, "date"))}</time>` : ""}${
        // What the draft lacks or got wrong stays here once filled in, so it can be corrected.
        needs.filter(item => item.state === "missing").map(item => field(row, at, item, false)).join("")}${row.error ? note(escapeHtml(row.error), "error") : ""}</div>`;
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
    if (seek) return `<label class="mw-input-group">${icon("search")}<input class="mw-input" type="search" data-make-find placeholder="${escapeHtml(seek.label)}" aria-label="${escapeHtml(seek.label)}" value="${escapeHtml(seek.query)}"></label><div class="mw-make__targets" data-make-targets></div>`;
    if (chosenOff) return `<div class="mw-make__off"><span>${uiText("workbench.make.off", { plugin: chosenOff.name })}</span>${button("turn-on", uiText.text("workbench.make.turn-on"), "secondary", { disabled: saving })}</div>${failure ? note(escapeHtml(failure), "error") : ""}`;
    const write = page ? `<input class="mw-input mw-make__say" data-make-say aria-label="${uiText("workbench.make.say")}" placeholder="${uiText("workbench.make.say")}" value="${escapeHtml(said)}">` : "";
    if (!rows.length) return write + (drafting ? `<div class="mw-make__wait" aria-busy="true" aria-label="${uiText("workbench.make.drafting")}"><span class="mw-skeleton"></span><span class="mw-skeleton"></span></div>`
      : failure ? note(escapeHtml(failure), "error") : page ? note(uiText("workbench.make.say-hint")) : "");
    return write + (rows.length > 1 ? many() : one(rows[0]!)) + status();
  }

  function foot(): string {
    if (seek) return button("back", uiText.text("workbench.make.back"));
    if (chosenOff) return "";
    if (!rows.length) return page ? `${button("draft", uiText.text("workbench.make.draft"), "primary", { disabled: !said.trim() || !!drafting })}` : failure ? button("again", uiText.text("workbench.make.again")) : "";
    const chosen = rows.filter(row => row.keep), current = destinations.find(item => item.key === choice);
    // While the model is still reading, a press makes it from the words as they are; so does one after it could not.
    const plain = rows.every(row => row.draft.basis !== "model") && (!!drafting || !!fallback);
    const label = rows.length > 1 ? uiText.text("workbench.make.make-n", { n: chosen.length }) : uiText.text(plain ? "workbench.make.make-plain" : "workbench.make.make");
    return `${button("make", label, "primary", { disabled: saving || !chosen.length || chosen.some(incomplete) })}${
      several ? button("one", uiText.text("workbench.make.as-one")) : Boolean(current?.multiple || rows[0]?.draft.multiple) ? button("split", uiText.text("workbench.make.split")) : ""}${
      focus && !several ? button("attach", uiText.text("workbench.make.attach")) : ""}`;
  }

  function list() {
    const box = panel.querySelector("[data-make-targets]");
    if (!box || !seek) return;
    const { found, query, hint } = seek;
    box.innerHTML = failure ? note(escapeHtml(failure), "error") : !query.trim() ? hint && note(escapeHtml(hint)) : !found ? "" : found.targets.length ? found.targets.map((target, at) =>
      `<button class="mw-menu__item" type="button" data-make="take" data-at="${at}"><span>${escapeHtml(target.title)}</span><small>${escapeHtml(target.plugin_title)}</small></button>`).join("") : note(found.indexing ? uiText("workbench.make.find-indexing") : uiText("workbench.make.find-none"));
  }

  const ime = createImeGuard();
  let pressing = false, owed = false, parked = "";
  /** Not under the person's hands: words being composed, or a press on its way to a button. */
  const settle = () => setTimeout(() => { if (owed && !signal.aborted) draw(); });

  /** For news the person did not ask for just now: a date half typed has no value to keep, so it waits until they leave the field. */
  function drawLater() {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.type === "date" && panel.contains(active)) owed = true;
    else draw();
  }

  /** Redrawn whole; the field in use keeps its caret and what was typed is in `rows` already. */
  function draw() {
    if (ime.active() || pressing) { owed = true; return; }
    owed = false;
    if (read) { const out = read; drafting = read = undefined; join(out); }
    const active = panel.contains(document.activeElement) ? document.activeElement as HTMLInputElement : null;
    const at = active?.dataset.field !== undefined ? `[data-row="${active.dataset.row}"][data-field="${CSS.escape(active.dataset.field)}"]`
      : active?.matches("[data-make-say]") ? "[data-make-say]" : active?.matches("[data-make-find]") ? "[data-make-find]" : active?.dataset.make ? `[data-make="${active.dataset.make}"]${active.dataset.key ? `[data-key="${CSS.escape(active.dataset.key)}"]` : ""}` : saving ? "" : parked;
    if (saving) parked = at || parked;
    const caret = active && "selectionStart" in active && active.type !== "date" ? [active.selectionStart, active.selectionEnd] as const : undefined;
    panel.innerHTML = `${seek ? "" : where()}<div class="mw-make__body">${body()}</div><footer>${foot()}</footer>`;
    panel.setAttribute("aria-busy", String(saving));
    window.molisEnhanceDateInputs?.(panel);
    list();
    // What is being saved is what was pressed: nothing on the page changes under it.
    if (saving) { for (const control of panel.querySelectorAll<HTMLInputElement>("input, textarea, select, button")) control.disabled = true; }
    else if (active || at) {
      const next = at ? panel.querySelector<HTMLInputElement>(at) : null;
      // Gone for now (the fields are being fetched): the panel holds the focus until what was in use is back.
      parked = next ? "" : at;
      (next ?? panel).focus({ preventScroll: true });
      if (next && caret) try { next.setSelectionRange(caret[0], caret[1]); } catch { /* A date field has no caret. */ }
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
    if (panel !== document.activeElement && panel.contains(document.activeElement) || matchMedia("(pointer: coarse)").matches) return;
    panel.querySelector<HTMLElement>("[data-make-say], .mw-make__lead, [data-make=make]")?.focus({ preventScroll: true });
  }

  /* ---- the person's hands ---- */

  const acts: Record<string, (control: HTMLElement) => void> = {
    make: () => void make(),
    again,
    draft: () => void draft(),
    split: () => { several = true; void draft(); },
    one: () => { several = false; void draft(); },
    attach: () => look({ label: uiText.text("workbench.make.find"), hint: uiText.text("workbench.make.find-hint"), query: "",
      ask: (query, stop) => api.find(focus!, query, stop), take: target => void put(target) }),
    pick: control => { const at = Number(control.dataset.row), item = rows[at]?.draft.form.find(entry => entry.field === control.dataset.field); if (item) pick(at, item); },
    back: () => { seek = undefined; failure = ""; draw(); aim(); },
    to: control => go(control.dataset.key!),
    take: control => { const target = seek?.found?.targets[Number(control.dataset.at)]; if (target) seek!.take(target); },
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

  panel.addEventListener("pointerdown", () => { pressing = true; }, { signal });
  for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, () => { setTimeout(() => { pressing = false; }); settle(); }, { signal });
  panel.addEventListener("click", () => { pressing = false; }, { signal, capture: true });
  panel.addEventListener("click", event => {
    if (saving) return;
    const control = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-make]") : null;
    if (control && !(control as HTMLButtonElement).disabled) acts[control.dataset.make!]?.(control);
  }, { signal });
  panel.addEventListener("input", event => {
    const control = event.target as HTMLInputElement;
    if (control.matches("[data-make-find]")) { find(control.value); return; }
    if (control.matches("[data-make-say]")) {
      said = control.value; wrote = undefined;
      if (rows.length || drafting || failure) { stop(); rows = []; failure = ""; fallback = undefined; draw(); }
      else for (const start of panel.querySelectorAll<HTMLButtonElement>("[data-make=draft]")) start.disabled = !said.trim();
      return;
    }
    const row = rows[Number(control.dataset.row)];
    if (!row) return;
    mine = true;
    if (control.dataset.keep !== undefined) row.keep = control.checked;
    else if (control.dataset.field) { row.values[control.dataset.field] = control.value; row.touched.add(control.dataset.field); if (row.moved === control.dataset.field) row.moved = undefined; restand(control, row, row.draft.form.find(item => item.field === control.dataset.field)!); }
    panel.querySelector("footer")!.innerHTML = foot();
  }, { signal });
  panel.addEventListener("change", event => {
    const control = event.target as HTMLInputElement | HTMLSelectElement;
    if (saving || !control.matches("[data-make-rest]") || !control.value) return;
    if (!control.value.startsWith("off:")) { go(control.value); return; }
    chosenOff = off.find(item => "off:" + item.plugin === control.value);
    if (rows.length === 1) wrote = also(wrote, wroteIn(rows[0]!));
    stop(); rows = []; failure = ""; draw();
  }, { signal });
  panel.addEventListener("focusout", settle, { signal });
  panel.addEventListener("compositionstart", () => ime.start(), { signal });
  panel.addEventListener("compositionend", event => { ime.ended(event.timeStamp); settle(); }, { signal });
  panel.addEventListener("keydown", event => {
    // A key that belongs to the words being composed (Enter, Escape, arrows in the candidate list) is not for the panel.
    if (ime.isActive(event)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (saving) return; if (seek) acts.back!(panel); else close(); return; }
    const control = event.target as HTMLElement;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const items = [...panel.querySelectorAll<HTMLElement>("[data-make-find], [data-make=take]")], at = items.indexOf(control);
      if (at >= 0) { event.preventDefault(); items[Math.max(0, Math.min(items.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]!.focus(); }
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || !control.matches("input:not([type=checkbox])")) return;
    event.preventDefault();
    if (control.matches("[data-make-say]") && !rows.length) { if (said.trim()) void draft(); }
    else if (control.matches("[data-make-find]")) panel.querySelector<HTMLElement>("[data-make=take]")?.focus();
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
    if (off.length && !signal.aborted) drawLater();
  }).catch(() => undefined);
}

document.adoptedStyleSheets = [...document.adoptedStyleSheets, (() => { const sheet = new CSSStyleSheet(); sheet.replaceSync(MAKE_STYLES); return sheet; })()];
globalThis.molisWorkMake = { open };
