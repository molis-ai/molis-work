import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { ConversationFound, ConversationPassage, ConversationReadResult, ConversationSearchResult, ConversationSource } from "@molis-ai/molis-work-contracts/services/conversations";
import { openSaid, type OpenItem } from "./open-said.js";
import { say } from "./store.js";
import { act, e, segments, shortDay } from "./words.js";

/** 「以前的对话」 (116-4): what was said before, here and in outside tools, looked for where it is kept. One column; one opened shows a few lines in place. */
type Part = "molis" | "outside";
const PARTS: readonly Part[] = ["molis", "outside"];
interface Looked { found: ConversationFound[]; cursor: string | null; sources: ConversationSource[]; reading: boolean; failure?: unknown }
interface Opened { key: string; at: number; read?: ConversationReadResult; failure?: unknown }
const SETTLE_MS = 260, PAGE = 20, FOUND_AGAIN = 50, BEFORE_CHARS = 14;

const keyOf = (one: ConversationFound) => `${one.outside ? "outside" : one.discussion ? "discussion" : "molis"} ${one.conversation}`;
const path = (what: "" | "/read", given: Record<string, string | undefined>) => {
  const asked = new URLSearchParams(Object.entries(given).flatMap(([name, value]) => value ? [[name, value]] : []));
  return `/projects/${encodeURIComponent(document.body.dataset.projectId || PERSONAL_SPACE_PROJECT_ID)}/api/memory/conversations${what}?${asked}`;
};
const hitAt = (text: string, query: string) => query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
/** The words with what was looked for marked, from a little before it where the line is short of room. */
function marked(text: string, query: string, tag: "b" | "mark", from = 0): string {
  const at = hitAt(text, query), start = from && at > from ? at - from : 0;
  return at < 0 ? e(text) : `${start ? "…" : ""}${e(text.slice(start, at))}<${tag}>${e(text.slice(at, at + query.length))}</${tag}>${e(text.slice(at + query.length))}`;
}
/** The first few by name, the rest by their number: a computer knows of dozens of tools. */
const NAMED = 3, names = (some: readonly ConversationSource[]) => { const said = globalThis.format.list(some.slice(0, NAMED).map(one => one.name)); return some.length > NAMED ? say("workbench.past.names-more", { names: said, count: some.length }) : said; };
/** As it was said, without its empty lines. */
const close = (text: string) => text.trim().replace(/\n\s*\n/gu, "\n");

/** Conversations that were found, one line each, opening in place to what was said around it: the page's own, and those under an answer that looked for them. */
interface Rows { query(): string; rows(): readonly ConversationFound[]; paint(): void; readonly openItem: OpenItem; readonly signal: AbortSignal }
function foundRows({ query, rows, paint, openItem, signal }: Rows) {
  let opened: Opened | undefined;
  async function open(one: ConversationFound, at: number): Promise<void> {
    const mine: Opened = opened = { key: keyOf(one), at };
    paint();
    try {
      mine.read = await molisWorkRequest<ConversationReadResult>(path("/read", { conversation: one.conversation, around: one.passages[at]?.round, outside: one.outside && "1", discussion: one.discussion && "1" }), { signal });
    } catch (failure) { mine.failure = failure; }
    if (opened === mine && !signal.aborted) paint();
  }

  const who = (one: ConversationFound, said: ConversationPassage) => said.who === "person" ? say("workbench.past.you") : said.by ?? one.with;
  function insideHtml(one: ConversationFound, { read, failure, at }: Opened): string {
    const open = one.outside || one.discussion || one.subject ? act(say("workbench.past.open"), "past-go", keyOf(one)) : "", next = one.passages.length > 1 ? act(say("workbench.past.next", { at: at + 1, count: one.passages.length }), "past-next", keyOf(one), { variant: "ghost" }) : "";
    if (failure) return `<p class="memory-hint" role="alert">${e(molisWorkRequest.text(failure))}</p><div class="memory-actions">${act(say("common.control.retry"), "past-open", keyOf(one))}${open}</div>`;
    if (!read) return `<p class="memory-hint" role="status">${e(say("workbench.memory-page.reading"))}</p>`;
    const hit = one.passages[at]?.round;
    return `<ol class="memory-past__said" role="list">${read.said.map(said => { const here = said.round === hit && hitAt(said.text, query()) >= 0;
      return `<li${here ? ' class="is-hit"' : ""}><span>${e(who(one, said))}</span><p>${here ? marked(close(said.text), query(), "mark", 120) : e(close(said.text))}</p></li>`; }).join("")}</ol>${read.said.length ? "" : `<p class="memory-hint">${e(say("workbench.past.no-words"))}</p>`}<div class="memory-actions">${open}${next}</div>`;
  }
  function rowHtml(one: ConversationFound): string {
    const key = keyOf(one), on = opened?.key === key, said = one.passages[0], title = one.title || say("workbench.past.untitled"), others = one.passages.length + one.more - 1;
    const elsewhere = one.project_title && one.project_id !== document.body.dataset.projectId ? one.project_title : "";
    const tag = [...(said ? [title] : []), one.with, elsewhere, shortDay(one.last_activity_at), others > 0 ? say("workbench.past.more-n", { count: others }) : ""].filter(Boolean).join(" · ");
    return `<li class="memory-row memory-past__row${on ? " is-front" : ""}" data-past-row="${e(key)}"><button type="button" class="memory-row__open" data-memory-act="past-open" data-memory-arg="${e(key)}" aria-expanded="${on}"><span class="memory-row__words">${said ? marked(said.text, query(), "b", BEFORE_CHARS) : e(title)}</span><span class="memory-row__tag">${e(tag)}</span></button>${on ? `<div class="memory-past__in">${insideHtml(one, opened!)}</div>` : ""}</li>`;
  }

  const byKey = (key: string) => rows().find(one => keyOf(one) === key);
  const actions: Record<string, (arg: string) => void> = {
    "past-open": key => { const one = byKey(key); if (!one) return; if (opened?.key === key && !opened.failure) { opened = undefined; paint(); } else void open(one, opened?.key === key ? opened.at : 0); },
    "past-next": key => { const one = byKey(key); if (one && opened) void open(one, (opened.at + 1) % one.passages.length); },
    "past-go": key => { const one = byKey(key); if (one) openSaid(one, one.passages[opened?.key === key ? opened.at : 0]?.round, openItem); },
  };
  return { actions, close: () => { opened = undefined; }, html: () => `<ul class="memory-list" role="list">${rows().map(rowHtml).join("")}</ul>` };
}
/** Drawn again, the button that had the keyboard has it still. */
function redraw(box: HTMLElement, html: string): void {
  const held = box.contains(document.activeElement) ? document.activeElement as HTMLElement : null, mark = held?.dataset.memoryAct, arg = held?.dataset.memoryArg;
  box.innerHTML = html;
  if (!held) return;
  const line = held.closest<HTMLElement>("[data-past-row]")?.dataset.pastRow, all = [...box.querySelectorAll<HTMLElement>("[data-memory-act]")];
  (all.find(one => one.dataset.memoryAct === mark && one.dataset.memoryArg === arg) ?? all.find(one => one.dataset.memoryAct === "past-open" && one.dataset.memoryArg === line))?.focus({ preventScroll: true });
}

/** 「已搜索以前的对话」 opened under an answer: what that search found, looked up again as the person. One that is gone since is said to be. */
export type MountPastFound = (place: HTMLElement, looked: { words: string; ids: readonly string[] }, openItem: OpenItem, signal: AbortSignal) => void;
export const mountPastFound: MountPastFound = (place, { words, ids }, openItem, signal) => {
  let found: ConversationFound[] = [], note: string | undefined = "workbench.memory-page.reading", failure: unknown;
  const list = foundRows({ query: () => words, rows: () => found, paint: () => paint(), openItem, signal });
  const paint = () => redraw(place, `${found.length ? list.html() : ""}${failure ? `<p class="memory-hint" role="alert">${e(molisWorkRequest.text(failure))}</p>${act(say("common.control.retry"), "past-again")}` : note ? `<p class="memory-hint" role="status">${e(say(note))}</p>` : ""}`);
  const read = async () => {
    failure = undefined;
    paint();
    try {
      const { conversations } = await molisWorkRequest<ConversationSearchResult>(path("", { query: words, limit: String(FOUND_AGAIN) }), { signal });
      found = conversations.filter(one => ids.includes(one.conversation));
      note = found.length < ids.length ? "workbench.past.some-gone" : undefined;
    } catch (error) { failure = error; }
    if (!signal.aborted) paint();
  };
  place.addEventListener("click", event => { const button = (event.target as Element).closest<HTMLElement>("[data-memory-act]"); if (!button) return; if (button.dataset.memoryAct === "past-again") void read(); else list.actions[button.dataset.memoryAct!]?.(button.dataset.memoryArg ?? ""); }, { signal });
  void read();
};

export function mountPast(root: HTMLElement, given: { query: string; back: () => void; openItem: OpenItem; signal?: AbortSignal }): () => void {
  const closed = new AbortController(), signal = given.signal ? AbortSignal.any([given.signal, closed.signal]) : closed.signal;
  const none = (): Looked => ({ found: [], cursor: null, sources: [], reading: false }), looked: Record<Part, Looked> = { molis: none(), outside: none() };
  let query = given.query.trim(), part: Part | "" = "", asking: AbortController | undefined, settling = 0;
  const shown = () => PARTS.filter(one => !part || one === part), rows = () => shown().flatMap(one => looked[one].found).sort((a, b) => a.last_activity_at < b.last_activity_at ? 1 : -1);
  const list = foundRows({ query: () => query, rows, paint: () => paint(), openItem: given.openItem, signal });

  async function look(which: Part, more = false): Promise<void> {
    const mine = asking!, at = looked[which];
    looked[which] = { ...at, reading: true, failure: undefined };
    paint();
    try {
      const answer = await molisWorkRequest<ConversationSearchResult>(path("", { from: which, query, limit: String(PAGE), cursor: more ? at.cursor ?? undefined : undefined }), { signal: AbortSignal.any([signal, mine.signal]) });
      if (asking !== mine) return;
      looked[which] = { found: more ? [...at.found, ...answer.conversations] : answer.conversations, cursor: answer.next_cursor, sources: answer.sources, reading: false };
    } catch (failure) {
      if (asking !== mine || signal.aborted) return;
      looked[which] = { ...at, reading: false, failure };
    }
    paint();
  }
  /** Asked for anew: what an earlier question still finds is not shown. */
  const search = () => {
    clearTimeout(settling);
    asking?.abort();
    asking = new AbortController();
    list.close();
    for (const one of PARTS) { looked[one] = none(); void look(one); }
  };

  /** What was not looked through, one line for each reason: whoever it is, and what can be done about it. */
  function leftHtml(): string {
    const line = (words: string, button = "") => `<div class="memory-past__left"><span>${e(words)}</span>${button}</div>`, lines: string[] = [];
    for (const which of shown()) {
      const { reading, failure, sources, cursor } = looked[which], place = say(which === "molis" ? "workbench.past.molis" : "workbench.conversations.outside-tools");
      if (reading) { lines.push(line(say("workbench.past.searching", { place }))); continue; }
      if (failure) { lines.push(line(say("workbench.past.unread", { names: place }), act(say("common.control.retry"), "past-again", which))); continue; }
      if (cursor) lines.push(line(say(query ? "workbench.past.earlier-unsearched" : "workbench.past.earlier"), act(say(query ? "workbench.past.go-on" : "workbench.past.show-earlier"), "past-more", which)));
      const unread = sources.filter(one => one.reason === "unreadable"), closed = sources.filter(one => one.reason === "not_allowed"), late = sources.filter(one => one.left), empty = sources.filter(one => one.empty && one.looked === "all");
      if (late.length) lines.push(line(say("workbench.past.left", { names: names(late), count: late.reduce((sum, one) => sum + one.left!, 0) }), act(say("workbench.past.go-on"), "past-again", which)));
      if (unread.length) lines.push(line(say("workbench.past.unread", { names: names(unread) }), act(say("common.control.retry"), "past-again", which)));
      if (closed.length) lines.push(line(say("workbench.past.not-allowed", { names: names(closed) }), act(say("workbench.past.to-settings"), "past-settings")));
      if (query && part === "outside" && empty.length) lines.push(line(say("workbench.past.none-here", { names: names(empty) })));
    }
    return lines.join("");
  }

  function results(): string {
    const all = rows(), done = shown().every(one => !looked[one].reading);
    const nothing = all.length || !done ? "" : query ? `<p class="memory-none">${e(say("workbench.past.none", { query }))}</p><p class="memory-hint">${e(say("workbench.past.none-hint"))}</p>` : `<p class="memory-none">${e(say("workbench.past.empty"))}</p>`;
    return `${query ? "" : `<h2 class="memory-group">${e(say("workbench.past.recent"))}</h2>`}${all.length ? list.html() : nothing}${leftHtml()}<p class="mw-sr-only" role="status">${e(done && query && all.length ? say("workbench.past.found-n", { count: all.length }) : "")}</p>`;
  }
  /** Only the results are drawn again: what is being typed is left alone. */
  function paint(): void { const box = root.querySelector<HTMLElement>("[data-past-found]"); if (box) redraw(box, results()); }
  const parts = () => segments(say("workbench.past.where"), "past-part", [["", say("workbench.past.all")], ["molis", say("workbench.past.molis")], ["outside", say("workbench.conversations.outside-tools")]], part);
  root.innerHTML = `<div class="memory-axis"><header class="memory-head"><h1>${e(say("workbench.past.title"))}</h1><div class="memory-tools">${act(say("workbench.memory-page.title"), "past-back", "", { variant: "ghost" })}</div></header>
    <input class="mw-input memory-find" type="search" data-past-find autocomplete="off" aria-label="${e(say("workbench.past.find"))}" placeholder="${e(say("workbench.past.find"))}" value="${e(given.query)}"><div data-past-parts>${parts()}</div><div class="memory-past" data-past-found></div></div>`;
  root.scrollTop = 0;

  const actions: Record<string, (arg: string) => void> = {
    "past-back": () => given.back(),
    "past-part": which => { part = which as Part | ""; list.close(); root.querySelector("[data-past-parts]")!.innerHTML = parts(); root.querySelector<HTMLElement>(`[data-memory-act="past-part"][data-memory-arg="${which}"]`)?.focus(); paint(); },
    ...list.actions,
    "past-more": which => void look(which as Part, true), "past-again": which => void look(which as Part),
    "past-settings": () => { document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: "/settings/sessions" } })); },
  };
  root.addEventListener("click", event => { const button = (event.target as Element).closest<HTMLElement>("[data-memory-act]"); if (button) actions[button.dataset.memoryAct!]?.(button.dataset.memoryArg ?? ""); }, { signal });
  root.addEventListener("input", event => {
    const box = (event.target as Element).closest<HTMLInputElement>("[data-past-find]");
    if (!box || box.value.trim() === query) return;
    query = box.value.trim();
    clearTimeout(settling);
    settling = window.setTimeout(search, SETTLE_MS);
  }, { signal });
  const lines = () => [...root.querySelectorAll<HTMLElement>("[data-past-row] > .memory-row__open")];
  root.addEventListener("keydown", event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    const target = event.target as HTMLElement, finding = target.matches("[data-past-find]"), all = lines(), at = all.indexOf(target);
    if (event.key === "Escape" && finding) { event.preventDefault(); event.stopPropagation(); given.back(); }
    else if (event.key === "Enter" && finding) { event.preventDefault(); search(); }
    else if (event.key === "ArrowDown" && (finding || at >= 0)) { event.preventDefault(); all[Math.min(all.length - 1, at + 1)]?.focus(); }
    else if (event.key === "ArrowUp" && at >= 0) { event.preventDefault(); if (at) all[at - 1]?.focus(); else root.querySelector<HTMLElement>("[data-past-find]")?.focus(); }
  }, { signal });
  signal.addEventListener("abort", () => clearTimeout(settling), { once: true });
  search();
  root.querySelector<HTMLElement>("[data-past-find]")?.focus();
  return () => { asking?.abort(); closed.abort(); };
}
