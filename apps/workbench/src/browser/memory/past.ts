import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { CONVERSATION_QUERY_MAX, wordsAt, type ConversationFound, type ConversationPassage, type ConversationReadResult, type ConversationSearchResult, type ConversationSource } from "@molis-ai/molis-work-contracts/services/conversations";
import { afterPress, composing, createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { openSaid, type OpenItem } from "./open-said.js";
import { say } from "./store.js";
import { act, e, segments, shortDay } from "./words.js";
import { toastFailure } from "../browser-utils.js";

/** 「以前的对话」 (116-4): what was said before, here and in outside tools, looked for where it is kept. One column; one opened shows a few lines in place. */
type Part = "molis" | "outside";
const PARTS: readonly Part[] = ["molis", "outside"];
/** `asked`: the button that had it read, which keeps its place and the keyboard while it is. */
interface Looked { found: ConversationFound[]; cursor: string | null; paged?: boolean; sources: ConversationSource[]; reading: boolean; asked?: string; failure?: unknown }
interface Opened { key: string; at: number; read?: ConversationReadResult; failure?: unknown }
const SETTLE_MS = 260, PAGE = 20, BEFORE_CHARS = 14;

const keyOf = (one: ConversationFound) => `${one.outside ? "outside" : one.discussion ? "discussion" : "molis"} ${one.conversation}`;
const path = (what: "" | "/read", given: Record<string, string | readonly string[] | undefined>) => {
  const asked = new URLSearchParams(Object.entries(given).flatMap(([name, value]) => (typeof value === "string" ? [value] : value ?? []).flatMap(one => one ? [[name, one]] : [])));
  return `/projects/${encodeURIComponent(document.body.dataset.projectId || PERSONAL_SPACE_PROJECT_ID)}/api/memory/conversations${what}?${asked}`;
};
/** The words with what was looked for marked, from a little before it where the line is short of room. */
function marked(text: string, query: string, tag: "b" | "mark", from = 0): string {
  const place = wordsAt(text, query);
  if (!place) return e(text);
  const before = from && place.at > from ? "…" + cutTail(text.slice(0, place.at), from) : text.slice(0, place.at);
  return `${e(before)}<${tag}>${e(text.slice(place.at, place.end))}</${tag}>${e(text.slice(place.end))}`;
}
/** The first few by name, the rest by their number: a computer knows of dozens of tools. */
const NAMED = 3, names = (some: readonly ConversationSource[]) => { const said = globalThis.format.list(some.slice(0, NAMED).map(one => one.name)); return some.length > NAMED ? say("workbench.past.names-more", { names: said, count: some.length }) : said; };
/** One with the Assistant that was put away is brought back to be opened: only what is on its list is open. */
const putAway = (one: ConversationFound) => Boolean(one.archived && one.subject?.kind === "assistant_work");

/** Conversations that were found, one line each, opening in place to what was said around it: the page's own, and those under an answer that looked for them. */
interface Rows { query(): string; rows(): readonly ConversationFound[]; paint(): void; /** Once a press under way is over. */ late(): void; readonly openItem: OpenItem; readonly signal: AbortSignal }
function foundRows({ query, rows, paint, late, openItem, signal }: Rows) {
  let opened: Opened | undefined;
  async function open(one: ConversationFound, at: number): Promise<void> {
    const mine: Opened = opened = { key: keyOf(one), at };
    paint();
    try {
      mine.read = await molisWorkRequest<ConversationReadResult>(path("/read", { conversation: one.conversation, around: one.passages[at]?.round, outside: one.outside && "1", discussion: one.discussion && "1" }), { signal });
    } catch (failure) { mine.failure = failure; }
    if (opened === mine && !signal.aborted) late();
  }

  const who = (one: ConversationFound, said: ConversationPassage) => said.who === "person" ? say("workbench.past.you") : said.by ?? one.with;
  function insideHtml(one: ConversationFound, { read, failure, at }: Opened): string {
    const open = one.outside || one.discussion || one.subject ? act(say(putAway(one) ? "workbench.past.restore" : "workbench.past.open"), "past-go", keyOf(one)) : "", next = one.passages.length > 1 ? act(say("workbench.past.next", { at: at + 1, count: one.passages.length }), "past-next", keyOf(one), { variant: "ghost" }) : "";
    if (failure) return `<p class="memory-hint" role="alert" data-past-row-error></p><div class="memory-actions">${act(say("common.control.retry"), "past-open", keyOf(one))}${open}</div>`;
    if (!read) return `<p class="memory-hint" role="status">${e(say("workbench.memory-page.reading"))}</p>`;
    const hit = one.passages[at]?.round;
    return `<ol class="memory-past__said" role="list">${read.said.map(said => { const here = said.round === hit && !!wordsAt(said.text, query());
      return `<li${here ? ' class="is-hit"' : ""}><span>${e(who(one, said))}</span><p>${here ? marked(said.text.trim(), query(), "mark", 120) : e(said.text.trim())}</p></li>`; }).join("")}</ol>${read.said.length ? "" : `<p class="memory-hint">${e(say("workbench.past.no-words"))}</p>`}<div class="memory-actions">${open}${next}</div>`;
  }
  function rowHtml(one: ConversationFound): string {
    const key = keyOf(one), on = opened?.key === key, said = one.passages[0], title = one.title || say("workbench.past.untitled"), others = one.passages.length + one.more - 1;
    const elsewhere = one.project_title && one.project_id !== document.body.dataset.projectId ? one.project_title : "";
    const tag = [...(said ? [title] : []), one.with, elsewhere, one.archived ? say("workbench.past.archived") : "", shortDay(one.last_activity_at), others > 0 ? say("workbench.past.more-n", { count: others }) : ""].filter(Boolean).join(" · ");
    return `<li class="memory-row memory-past__row${on ? " is-front" : ""}" data-past-row="${e(key)}"><button type="button" class="memory-row__open" data-memory-act="past-open" data-memory-arg="${e(key)}" aria-expanded="${on}"><span class="memory-row__words">${said ? marked(said.text, query(), "b", BEFORE_CHARS) : e(title)}</span><span class="memory-row__tag">${e(tag)}</span></button>${on ? `<div class="memory-past__in">${insideHtml(one, opened!)}</div>` : ""}</li>`;
  }

  const byKey = (key: string) => rows().find(one => keyOf(one) === key);
  const actions: Record<string, (arg: string) => void> = {
    "past-open": key => { const one = byKey(key); if (!one) return; if (opened?.key === key && !opened.failure) { opened = undefined; paint(); } else void open(one, opened?.key === key ? opened.at : 0); },
    "past-next": key => { const one = byKey(key); if (one && opened) void open(one, (opened.at + 1) % one.passages.length); },
    "past-go": key => {
      const one = byKey(key), go = () => { if (one && !signal.aborted) openSaid(one, one.passages[opened?.key === key ? opened.at : 0]?.round, openItem); };
      if (!one || !putAway(one)) { go(); return; }
      molisWorkRequest(`/projects/${encodeURIComponent(one.project_id)}/api/assistant/works/${encodeURIComponent(one.subject!.id)}/archive`, { body: { archived: false } })
        .then(() => { delete one.archived; paint(); go(); }, error => { toastFailure(error); });
    },
  };
  const hydrate = (box: HTMLElement) => {
    if (!opened?.failure) return;
    const errEl = box.querySelector<HTMLElement>("[data-past-row-error]");
    if (errEl) molisWorkRequest.show(errEl, opened.failure);
  };
  return { actions, close: () => { opened = undefined; }, hydrate, html: () => `<ul class="memory-list" role="list">${rows().map(rowHtml).join("")}</ul>` };
}
/** Drawn again, the button that had the keyboard has it still. */
function redraw(box: HTMLElement, html: string): void {
  const held = box.contains(document.activeElement) ? document.activeElement as HTMLElement : null, mark = held?.dataset.memoryAct, arg = held?.dataset.memoryArg;
  box.innerHTML = html;
  if (!held) return;
  const line = held.closest<HTMLElement>("[data-past-row]")?.dataset.pastRow, all = [...box.querySelectorAll<HTMLElement>("[data-memory-act]")];
  // Pressed to go on, it is gone once there is no more: the last of what came has the keyboard then.
  (all.find(one => one.dataset.memoryAct === mark && one.dataset.memoryArg === arg) ?? all.find(one => one.dataset.memoryAct === "past-open" && one.dataset.memoryArg === line)
    ?? all.filter(one => one.dataset.memoryAct === "past-open").at(-1))?.focus({ preventScroll: true });
}

/** A page says what it could not look through of its own stretch: what an earlier page could not is still so. */
function stillLeft(before: readonly ConversationSource[], now: readonly ConversationSource[]): ConversationSource[] {
  const same = (one: ConversationSource) => (other: ConversationSource) => one.outside ? one.outside === other.outside : !other.outside && one.name === other.name;
  const was = before.filter(one => one.left || one.reason === "unreadable" || one.reason === "not_allowed" || one.reason === "kept_here");
  return [...now.map((one): ConversationSource => {
    const old = was.find(same(one)), left = (one.left ?? 0) + (old?.left ?? 0);
    return !old ? one : left ? { ...one, looked: "partly", reason: "time", left } : one.reason && one.reason !== "time" ? one : { ...one, looked: old.looked, reason: old.reason! };
  }), ...was.filter(one => !now.some(same(one)))];
}

/** 「已搜索以前的对话」 opened under an answer: what that search found, looked up again as the person. One that is gone since is said to be. */
export type MountPastFound = (place: HTMLElement, looked: { words: string; ids: readonly string[] }, openItem: OpenItem, signal: AbortSignal) => void;
export const mountPastFound: MountPastFound = (place, { words, ids }, openItem, signal) => {
  let found: ConversationFound[] = [], note: string | undefined = say("workbench.memory-page.reading"), failure: unknown;
  const settled = afterPress(target => place.contains(target), signal), late = () => settled(paint);
  const list = foundRows({ query: () => words, rows: () => found, paint: () => paint(), late, openItem, signal });
  const paint = () => {
    redraw(place, `${found.length ? list.html() : ""}${failure ? `<p class="memory-hint" role="alert" data-past-found-error></p>${act(say("common.control.retry"), "past-again")}` : note ? `<p class="memory-hint" role="status">${e(note)}</p>` : ""}`);
    list.hydrate(place);
    if (failure) {
      const errEl = place.querySelector<HTMLElement>("[data-past-found-error]");
      if (errEl) molisWorkRequest.show(errEl, failure);
    }
  };
  const read = async () => {
    failure = undefined;
    paint();
    try {
      const { conversations, sources } = await molisWorkRequest<ConversationSearchResult>(path("", { query: words, of: ids }), { signal });
      found = conversations;
      // Gone, only where everything was looked through.
      note = found.length >= ids.length ? undefined : sources.every(one => one.looked === "all" || one.reason === "not_allowed") ? say("workbench.past.some-gone") : say("workbench.past.some-unfound");
    } catch (error) { failure = error; }
    if (!signal.aborted) late();
  };
  place.addEventListener("click", event => { const button = (event.target as Element).closest<HTMLElement>("[data-memory-act]"); if (!button) return; if (button.dataset.memoryAct === "past-again") void read(); else list.actions[button.dataset.memoryAct!]?.(button.dataset.memoryArg ?? ""); }, { signal });
  void read();
};

export function mountPast(root: HTMLElement, given: { query: string; back: () => void; openItem: OpenItem; signal?: AbortSignal }): () => void {
  const closed = new AbortController(), signal = given.signal ? AbortSignal.any([given.signal, closed.signal]) : closed.signal;
  const unasked: Looked = { found: [], cursor: null, sources: [], reading: false };
  const looked: Record<Part, Looked> = { molis: unasked, outside: unasked };
  let query = given.query.trim(), part: Part | "" = "", asking: AbortController | undefined, settling = 0;
  const shown = () => PARTS.filter(one => !part || one === part), rows = () => shown().flatMap(one => looked[one].found).sort((a, b) => a.last_activity_at < b.last_activity_at ? 1 : -1);
  // Drawn while a row is pressed, the list would take the press away.
  const settled = afterPress(target => root.contains(target), signal), late = () => settled(paint), tooLong = () => query.length > CONVERSATION_QUERY_MAX;
  const list = foundRows({ query: () => query, rows, paint: () => paint(), late, openItem: given.openItem, signal });

  async function look(which: Part, asked?: "past-more" | "past-again"): Promise<void> {
    const mine = asking!, at = looked[which], more = asked === "past-more";
    if (at.reading) return;
    looked[which] = { ...at, reading: true, failure: undefined, ...(asked ? { asked } : {}) };
    if (asked) paint();
    try {
      const answer = await molisWorkRequest<ConversationSearchResult>(path("", { from: which, query, limit: String(PAGE), cursor: more ? at.cursor ?? undefined : undefined }), { signal: AbortSignal.any([signal, mine.signal]) });
      if (asking !== mine) return;
      const known = new Set((more ? at.found : answer.conversations).map(keyOf));
      const found = more ? [...at.found, ...answer.conversations.filter(one => !known.has(keyOf(one)))]
        : asked === "past-again" ? [...answer.conversations, ...at.found.filter(one => !known.has(keyOf(one)))] : answer.conversations;
      looked[which] = { found, cursor: asked === "past-again" && at.paged ? at.cursor : answer.next_cursor, paged: at.paged || more, sources: more ? stillLeft(which === "molis" ? at.sources : at.sources.filter(one => one.outside), answer.sources) : answer.sources, reading: false };
    } catch (failure) {
      if (asking !== mine || signal.aborted) return;
      const { asked: _asked, ...was } = at;
      looked[which] = { ...was, reading: false, failure };
    }
    if (!part || part === which) late();
  }
  function showPart() {
    if (!tooLong()) for (const one of shown()) if (looked[one] === unasked) void look(one);
    paint();
  }
  /** Asked for anew: what an earlier question still finds is not shown. */
  const search = (words: string) => {
    clearTimeout(settling);
    query = words;
    asking?.abort();
    asking = new AbortController();
    list.close();
    for (const one of PARTS) looked[one] = unasked;
    showPart();
  };

  /** What was not looked through, one line for each reason: whoever it is, and what can be done about it. */
  function leftHtml(): string {
    const line = (words: string, button = "") => `<div class="memory-past__left"><span>${e(words)}</span>${button}</div>`, lines: string[] = [];
    for (const which of shown()) {
      const { reading, asked, failure, sources, cursor } = looked[which], place = say(which === "molis" ? "workbench.past.molis" : "workbench.conversations.outside-tools");
      const go = (label: string, name: string) => act(label, name, which, reading ? { attrs: { "aria-disabled": "true" } } : {}), goOn = query ? say("workbench.past.go-on") : say("workbench.past.show-earlier");
      if (reading) { lines.push(line(say(query ? "workbench.past.searching" : "workbench.past.listing", { place }), asked ? go(asked === "past-more" ? goOn : say("workbench.past.go-on"), asked) : "")); continue; }
      if (failure) { lines.push(line(say("workbench.past.unread", { names: place }), go(say("common.control.retry"), cursor ? "past-more" : "past-again"))); continue; }
      const of = (reason: ConversationSource["reason"]) => sources.filter(one => one.reason === reason), unread = of("unreadable"), closed = of("not_allowed"), here = of("kept_here"), left = of("time").filter(one => one.left), cut = which === "outside" && of("time").some(one => !one.left);
      if (cursor) lines.push(line(query ? which === "molis" ? say("workbench.past.earlier-unsearched") : say("workbench.past.outside-unsearched") : which === "molis" ? say("workbench.past.earlier") : say("workbench.past.outside-earlier"), go(goOn, "past-more")));
      if (cut) lines.push(line(say("workbench.past.unfinished", { names: place }), go(say("workbench.past.go-on"), "past-again")));
      if (left.length) lines.push(line(say("workbench.past.left", { names: names(left), count: left.reduce((sum, one) => sum + one.left!, 0) }), go(say("workbench.past.go-on"), "past-again")));
      if (unread.length) lines.push(line(say("workbench.past.unread", { names: names(unread) }), go(say("common.control.retry"), "past-again")));
      if (query && here.length) lines.push(line(say("workbench.past.kept-here", { names: names(here) })));
      if (closed.length) lines.push(line(say("workbench.past.not-allowed", { names: names(closed) }), act(say("workbench.past.to-settings"), "", "", { attrs: { "data-sessions-open-scope": "tools" } })));
      const empty = sources.filter(one => one.empty && one.looked === "all");
      if (query && part === "outside" && empty.length) lines.push(line(say("workbench.past.none-here", { names: names(empty) })));
    }
    return lines.join("");
  }

  /** What came of it, in one sentence; nothing while it is still being looked for. */
  function outcome(count: number): string {
    if (tooLong()) return say("workbench.past.too-long", { max: CONVERSATION_QUERY_MAX });
    const of = shown().map(one => looked[one]);
    if (of.some(one => one.reading)) return "";
    if (count) return query ? say("workbench.past.found-n", { count }) : "";
    return !query ? say("workbench.past.empty") : say(of.some(one => one.cursor || one.failure || one.sources.some(source => source.looked !== "all" && source.reason !== "not_allowed")) ? "workbench.past.none-yet" : "workbench.past.none", { query });
  }
  function results(all: number, told: string): string {
    const hint = query && !tooLong() ? `<p class="memory-hint">${e(say("workbench.past.none-hint"))}</p>` : "";
    return `${query ? "" : `<h2 class="memory-group">${e(say("workbench.past.recent"))}</h2>`}${all ? list.html() : told ? `<p class="memory-none">${e(told)}</p>${hint}` : ""}${leftHtml()}`;
  }
  /** Only the results are drawn again: what is being typed is left alone, and what came of it is told in one place that stays. */
  function paint(): void {
    const box = root.querySelector<HTMLElement>("[data-past-found]"), status = root.querySelector<HTMLElement>("[data-past-status]");
    const count = shown().reduce((n, one) => n + looked[one].found.length, 0), told = outcome(count);
    if (box) { redraw(box, results(count, told)); list.hydrate(box); }
    if (status && status.textContent !== told) status.textContent = told;
  }
  const parts = () => segments(say("workbench.past.where"), "past-part", [["", say("workbench.past.all")], ["molis", say("workbench.past.molis")], ["outside", say("workbench.conversations.outside-tools")]], part);
  root.innerHTML = `<div class="memory-axis"><header class="memory-head"><h1>${e(say("workbench.past.title"))}</h1><div class="memory-tools is-words">${act(say("workbench.memory-page.title"), "past-back", "", { variant: "ghost" })}</div></header>
    <input class="mw-input memory-find" type="search" data-past-find autocomplete="off" aria-label="${e(say("workbench.past.find"))}" placeholder="${e(say("workbench.past.find"))}" value="${e(given.query)}"><div data-past-parts>${parts()}</div><p class="mw-sr-only" role="status" data-past-status></p><div class="memory-past" data-past-found></div></div>`;
  root.scrollTop = 0;

  const actions: Record<string, (arg: string) => void> = {
    "past-back": () => given.back(),
    "past-part": which => { part = which as Part | ""; list.close(); root.querySelector("[data-past-parts]")!.innerHTML = parts(); root.querySelector<HTMLElement>(`[data-memory-act="past-part"][data-memory-arg="${which}"]`)?.focus(); showPart(); },
    ...list.actions,
    "past-more": which => void look(which as Part, "past-more"), "past-again": which => void look(which as Part, "past-again"),
  };
  root.addEventListener("click", event => { const button = (event.target as Element).closest<HTMLElement>("[data-memory-act]"); if (button) actions[button.dataset.memoryAct!]?.(button.dataset.memoryArg ?? ""); }, { signal });
  // Letters still being put together into a word are not looked for.
  const ime = createImeGuard();
  ime.bind(root, signal);
  for (const type of ["input", "compositionend"]) root.addEventListener(type, event => {
    const box = (event.target as Element).closest<HTMLInputElement>("[data-past-find]");
    if (!box || (type === "input" && (ime.active() || composing(event as InputEvent)))) return;
    clearTimeout(settling);
    if (box.value.trim() !== query) settling = window.setTimeout(() => search(box.value.trim()), SETTLE_MS);
  }, { signal });
  // What Molis may read of outside tools is changed on a sheet over the page.
  document.addEventListener("molis-work:sessions-scope-saved", () => search(query), { signal });
  const lines = () => [...root.querySelectorAll<HTMLElement>("[data-past-row] > .memory-row__open")];
  root.addEventListener("keydown", event => {
    if (event.metaKey || event.ctrlKey || event.altKey || ime.isActive(event)) return;
    const target = event.target as HTMLElement, finding = target.matches("[data-past-find]"), all = lines(), at = all.indexOf(target);
    if (event.key === "Escape" && finding) { event.preventDefault(); event.stopPropagation(); given.back(); }
    else if (event.key === "Enter" && finding) { event.preventDefault(); search((target as HTMLInputElement).value.trim()); }
    else if (event.key === "ArrowDown" && (finding || at >= 0)) { event.preventDefault(); all[Math.min(all.length - 1, at + 1)]?.focus(); }
    else if (event.key === "ArrowUp" && at >= 0) { event.preventDefault(); if (at) all[at - 1]?.focus(); else root.querySelector<HTMLElement>("[data-past-find]")?.focus(); }
  }, { signal });
  signal.addEventListener("abort", () => clearTimeout(settling), { once: true });
  search(query);
  root.querySelector<HTMLElement>("[data-past-find]")?.focus();
  return () => { asking?.abort(); closed.abort(); };
}
