import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import { MEMORY_FOLDED_AFTER_DAYS, type MemoryBoard, type MemoryBoardRow } from "@molis-ai/molis-work-contracts/services/memory";
import { renderEmpty, renderSelectionBar, renderSkeleton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { askHtml } from "./asks.js";
import { spacesPicker } from "./places.js";
import { openSide } from "./open.js";
import type { OpenItem } from "./open-said.js";
import { mountPast } from "./past.js";
import { change, changeCards, forget, moveBack, restoreBatch, say, settle, store, takeBack, undoChange } from "./store.js";
import { act, activeAlwaysCount, ALWAYS_USAGE_NOTICE_AT, awayWords, byItsCard, cardPath, cardsById, e, glyphAct, icon, isOver, NAMING_CARD_ID, onCards, samePlaces, shortDay, tagOf, UNFILED } from "./words.js";

interface PageState {
  category: string;
  /** Undefined: the category is shown. */
  query: string | undefined;
  selected: Set<string>;
  /** The cards whose put-away rows are open. */
  opened: Set<string>;
  /** The card being added, as far as it is written. */
  adding: { category_id: string; id?: string; words: { name: string; keeps: string } } | undefined;
  /** What the selection bar has open under it. */
  choosing: "cards" | "places" | undefined;
}

function rowHtml(row: MemoryBoardRow, state: PageState, front: string | undefined, more = ""): string {
  const id = e(row.memory_id);
  if (store.leaving(row.memory_id)) return `<li class="memory-row is-leaving" data-memory-row="${id}"><span class="memory-row__words">${e(row.text)}</span><span class="memory-row__tag">${e(say("workbench.memory-page.undo-window"))}</span>${act(say("common.control.undo"), "take-back", row.memory_id, { variant: "ghost" })}</li>`;
  const on = state.selected.has(row.memory_id), tag = more || tagOf(row);
  return `<li class="memory-row${front === row.memory_id ? " is-front" : ""}" data-memory-row="${id}"${on ? ' data-selected=""' : ""}>
    <button type="button" class="memory-row__check" role="checkbox" aria-checked="${on}" aria-label="${e(say("workbench.memory-page.select", { text: row.text }))}" tabindex="-1" data-memory-act="select" data-memory-arg="${id}">${icon("check")}</button>
    <button type="button" class="memory-row__open" data-memory-act="open" data-memory-arg="${id}"${front === row.memory_id ? ' aria-current="true"' : ""}><span class="memory-row__words">${e(row.text)}</span>${tag ? `<span class="memory-row__tag">${e(tag)}</span>` : ""}</button></li>`;
}

/** What is open of a card: what was put away by its id, what nobody looked at lately with this before it. */
const IDLE = "idle:";
const list = (rows: readonly string[]) => `<ul class="memory-list" role="list">${rows.join("")}</ul>`;
const heading = (words: string) => `<h3 class="memory-group">${e(words)}</h3>`;

/** 近期未使用: what an AI noted and nobody looked at for long is folded away, still given to an AI. Never the person's own, one given every time, or all a card has. */
function lately(rows: readonly MemoryBoardRow[], given = byItsCard(store.board)): { live: MemoryBoardRow[]; idle: MemoryBoardRow[] } {
  const since = new Date(Date.now() - MEMORY_FOLDED_AFTER_DAYS * 86_400_000).toISOString();
  const idle = rows.filter(row => row.source === "auto" && !row.always && !given(row) && !store.leaving(row.memory_id) && row.looked_at !== null && row.looked_at < since);
  return idle.length === rows.length ? { live: [...rows], idle: [] } : { live: rows.filter(row => !idle.includes(row)), idle };
}

export function cardHtml(id: string, name: string, rows: readonly MemoryBoardRow[], state: PageState, front: string | undefined, settings: boolean, alwaysTotal = 0, given = false): string {
  const { live, idle } = lately(rows.filter(row => row.state === "active" && !row.expires_at), given ? () => true : undefined), passing = rows.filter(row => row.state === "active" && row.expires_at), away = rows.filter(row => row.state === "disabled");
  live.sort((a, b) => Number(!!b.pattern) - Number(!!a.pattern));
  const always = live.filter(row => row.always), regular = live.filter(row => !row.always);
  const draw = (row: MemoryBoardRow) => rowHtml(row, state, front), open = state.opened.has(id), idleOpen = state.opened.has(IDLE + id);
  const alwaysGroup = always.length ? `<div class="memory-always-group" data-memory-always-group>${heading(say("workbench.memory-page.every-time"))}${alwaysTotal >= ALWAYS_USAGE_NOTICE_AT ? `<p class="memory-hint" data-memory-always-notice>${e(say("workbench.memory-page.always-usage-notice", { count: alwaysTotal }))}</p>` : ""}${list(always.map(draw))}</div>` : "";
  return `<section class="memory-card" data-memory-card="${e(id)}"><header><h2>${e(name)}</h2>${settings ? glyphAct(say("workbench.memory-page.card-settings", { card: name }), "settings", "card-settings", id, { className: "memory-quiet" }) : ""}</header>${given ? `<p class="memory-hint" data-memory-card-always>${e(say("workbench.memory-page.every-time"))}</p>` : ""}
    ${live.length || passing.length || away.length ? "" : `<p class="memory-none">${e(say(id === NAMING_CARD_ID ? "workbench.memory-page.naming-empty" : "workbench.memory-page.card-empty"))}</p>`}${alwaysGroup}${regular.length ? list(regular.map(draw)) : ""}
    ${passing.length ? heading(say("workbench.memory-page.exceptions")) + list(passing.map(draw)) : ""}
    ${idle.length ? idleOpen ? `${heading(say("workbench.memory-page.idle-n", { count: idle.length }))}<p class="memory-hint">${e(say("workbench.memory-page.idle-hint"))}</p>${list(idle.map(row => `<li class="memory-row" data-memory-row="${e(row.memory_id)}"><button type="button" class="memory-row__open" data-memory-act="open" data-memory-arg="${e(row.memory_id)}"><span class="memory-row__words">${e(row.text)}</span><span class="memory-row__tag">${e(say("workbench.memory-page.last-looked", { date: shortDay(row.looked_at!) }))}</span></button>${act(say("workbench.memory-page.move-back"), "move-back", row.memory_id, { variant: "ghost" })}</li>`))}`
      : act(say("workbench.memory-page.idle-n", { count: idle.length }), "open-away", IDLE + id, { variant: "ghost", className: "memory-fold" }) : ""}
    ${away.length ? open ? heading(say("workbench.memory-page.away")) + list(away.map(row => `<li class="memory-row is-away" data-memory-row="${e(row.memory_id)}"><button type="button" class="memory-row__open" data-memory-act="open" data-memory-arg="${e(row.memory_id)}"><span class="memory-row__words">${e(row.text)}</span><span class="memory-row__tag">${e(awayWords(row))}</span></button>${isOver(row) ? "" : act(say("workbench.memory-page.put-back"), "put-back", row.memory_id, { variant: "ghost" })}</li>`))
      : act(say("workbench.memory-page.away-n", { count: away.length }), "open-away", id, { variant: "ghost", className: "memory-fold" }) : ""}</section>`;
}

const found = (board: MemoryBoard, query: string) => { const words = query.trim().toLowerCase(); return words ? store.rows().filter(row => `${row.text}\n${row.said ?? ""}`.toLowerCase().includes(words)) : board.rows.slice(0, 0); };

export function mountMemoryPage(root: HTMLElement, openItem: OpenItem, signal?: AbortSignal): void {
  const state: PageState = { category: "", query: undefined, selected: new Set(), opened: new Set(), adding: undefined, choosing: undefined };
  const surface = root.closest<HTMLElement>("[data-work-surface]") ?? root;
  let front: string | undefined, picking: { rows: string[]; ticked?: Set<string> } | undefined;
  /** 「以前的对话」 stands where the memories stood, until the way back is taken. */
  let leavePast: (() => void) | undefined, shown = false;
  /** 「整理过的」 is open beside the page and asks there: a question is on screen once. */
  let askedBeside = false;

  const category = (board: MemoryBoard) => state.category === UNFILED ? undefined : board.categories.find(one => one.category_id === state.category) ?? board.categories[0];
  /** What waits for the person in the category in front. A suggestion for no card, or for one that is gone, waits with what is unfiled. */
  const waitingHere = (board: MemoryBoard) => { const here = category(board), cards = cardsById(board);
    return (board.waiting ?? []).filter(one => (one.new_card?.category_id ?? (one.card_id ? cards.get(one.card_id)?.category.category_id : undefined)) === here?.category_id); };

  function results(board: MemoryBoard): string {
    const query = state.query ?? "", rows = found(board, query), cards = cardsById(board);
    if (!rows.length) return `<p class="memory-none">${e(say(query.trim() ? "workbench.memory-page.find-none" : "workbench.memory-page.find-hint"))}</p>${query.trim() ? act(say("workbench.past.look-there"), "past", "", { variant: "ghost", className: "memory-fold" }) : ""}`;
    return list(rows.map(row => { const [first] = onCards(row, cards); return rowHtml(row, state, front, [row.state === "disabled" ? say("workbench.memory-page.away") : "", first ? cardPath(first) : say("workbench.memory-page.unfiled")].filter(Boolean).join(" · ")); }));
  }

  const cardActions = (editing: boolean) => `<button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">${e(editing ? say("common.control.save") : say("workbench.memory-page.add-it"))}</button>${act(editing ? say("workbench.memory-page.save-not") : say("workbench.memory-page.add-not"), "add-card", "", { variant: "ghost" })}`;

  function body(): string {
    const { board, failure } = store;
    if (!board) return failure
      ? `<header class="memory-head"><h1>${e(say("workbench.memory-page.title"))}</h1></header>${renderEmpty({ title: say("workbench.memory-page.unread"), body: say("workbench.memory-page.unread-body"), action: act(say("workbench.memory-page.read-again"), "reload", "", { variant: "primary" }) })}`
      : `<header class="memory-head"><h1>${e(say("workbench.memory-page.title"))}</h1></header><p class="memory-none" role="status">${e(say("workbench.memory-page.reading"))}</p><div class="memory-waiting" aria-hidden="true">${Array.from({ length: 7 }, () => renderSkeleton()).join("")}</div>`;
    if (state.query !== undefined) return `<header class="memory-head"><h1>${e(say("workbench.memory-page.find"))}</h1><div class="memory-tools">${act(say("workbench.memory-page.find-done"), "find-done", "", { variant: "ghost" })}</div></header>
      <input class="mw-input memory-find" type="search" data-memory-find autocomplete="off" aria-label="${e(say("workbench.memory-page.find-what"))}" value="${e(state.query)}"><div data-memory-found aria-live="polite">${results(board)}</div>`;
    const here = category(board), rows = store.rows(), cards = cardsById(board), alwaysTotal = activeAlwaysCount(rows, id => store.leaving(id), board);
    const filed = here ? here.cards.map(card => cardHtml(card.card_id, card.name, rows.filter(row => row.cards.includes(card.card_id)), state, front, true, alwaysTotal, card.always)).join("")
      : cardHtml(UNFILED, say("workbench.memory-page.to-place"), rows.filter(row => !onCards(row, cards).length), state, front, false, alwaysTotal);
    const empty = !board.rows.length && !(board.waiting?.length) && here === board.categories[0] ? renderEmpty({ title: say("workbench.memory-page.empty"), body: say("workbench.memory-page.empty-body") }) : "";
    const adding = state.adding?.category_id === here?.category_id ? state.adding : undefined;
    const add = here ? adding ? `<form class="memory-add" data-memory-add><label>${e(say("workbench.memory-page.card-name"))}<input class="mw-input" name="name" required autocomplete="off" value="${e(adding.words.name)}" placeholder="${e(say("workbench.memory-page.card-name-example"))}"></label>
        <label>${e(say("workbench.memory-page.keeps"))}<input class="mw-input" name="keeps" autocomplete="off" value="${e(adding.words.keeps)}" placeholder="${e(say("workbench.memory-page.keeps-example"))}"></label>
        <div class="memory-actions">${cardActions(!!adding.id)}</div></form>`
      : act(say("workbench.memory-page.add-card"), "add-card", "", { variant: "ghost", icon: "plus", className: "memory-fold" }) : "";
    return `<header class="memory-head"><div><h1>${e(here?.name ?? say("workbench.memory-page.unfiled"))}</h1><p>${e(here ? here.from ? say(here.from.installed ? "workbench.memory-page.category-from" : "workbench.memory-page.category-left", { name: here.from.name }) : say("workbench.memory-page.category-own") : say("workbench.memory-page.unfiled-hint"))}</p></div>
      <div class="memory-tools">${act(say("workbench.past.title"), "past", "", { variant: "ghost" })}${glyphAct(say("workbench.memory-page.find-key"), "search", "find")}${glyphAct(board.waiting?.length ? say("workbench.memory-page.tidied-waiting", { count: board.waiting.length }) : say("workbench.memory-page.tidied"), "history", "tidied", "", board.waiting?.length ? { className: "memory-dot" } : {})}${here ? glyphAct(say("workbench.memory-page.category-settings"), "settings", "category-settings", here.category_id) : ""}${glyphAct(say("workbench.memory-page.add-category"), "plus", "add-category")}</div></header>
      ${board.waiting === null ? `<p class="memory-none" role="alert">${e(say("workbench.memory-page.asks-unread"))}</p>` : askedBeside ? "" : askHtml(board, waitingHere(board))}${empty}${filed}${add}
      <p class="memory-keys">${e(say("workbench.memory-page.keys", { select: "X" }))}</p>`;
  }

  function selectionHtml(board: MemoryBoard): string {
    const count = state.selected.size;
    const under = state.choosing === "cards" ? `<div class="memory-choose" role="group" aria-label="${e(say("workbench.memory-page.put-on"))}">${board.categories.map(one => heading(one.name) + one.cards.map(card => act(card.name, "put-on", card.card_id, { variant: "ghost" })).join("")).join("")}</div>`
      : state.choosing === "places" ? `<div class="memory-choose" data-memory-places></div>` : "";
    return `<div class="memory-selection"${count ? "" : " hidden"}>${under}${renderSelectionBar({ label: say("workbench.memory-page.selected"), count: say("workbench.memory-page.selected-n", { count }), clearLabel: say("workbench.memory-page.select-none"), hidden: !count,
      actions: act(say("workbench.memory-page.put-on"), "choose", "cards", { variant: "ghost", attrs: { "aria-expanded": String(state.choosing === "cards") } }) + act(say("workbench.memory-page.where"), "choose", "places", { variant: "ghost", attrs: { "aria-expanded": String(state.choosing === "places") } }) + act(say("workbench.memory-page.forget"), "forget-selected", "", { variant: "ghost" }) })}</div>`;
  }

  // These buttons expire with their rows, including while a toast would be paused by focus or hover.
  function batchActions(): string {
    const batches = [...store.undoBatches()];
    return batches.map(([id, count], index) => {
      const label = batches.length === 1 ? say("workbench.memory-page.restore-remaining", { count })
        : say("workbench.memory-page.restore-numbered", { batch: index + 1, count });
      return act(label, "restore-batch", id, { variant: "ghost" });
    }).join("");
  }

  /** Drawn again in place: the row or button that had the keyboard has it still, and what was being typed stays. */
  function paint(): void {
    if (leavePast) return;
    const held = root.contains(document.activeElement) ? document.activeElement as HTMLElement : null, row = held?.closest<HTMLElement>("[data-memory-row]")?.dataset.memoryRow;
    const mark = held?.dataset.memoryAct, arg = held?.dataset.memoryArg;
    const batches = root.querySelector<HTMLElement>("[data-memory-batches]");
    if (batches && (held?.matches("[data-memory-find]") || held?.closest("[data-memory-add]"))) batches.innerHTML = batchActions();
    if (state.query !== undefined && held?.matches("[data-memory-find]") && store.board) { root.querySelector("[data-memory-found]")!.innerHTML = results(store.board); return; }
    if (state.adding && held?.closest("[data-memory-add]")) return;
    for (const id of state.selected) if (!store.board?.rows.some(one => one.memory_id === id)) state.selected.delete(id);
    if (!state.selected.size) state.choosing = undefined;
    root.innerHTML = `<div class="memory-axis" aria-busy="${store.reading && !store.board}"><div data-memory-batches>${batchActions()}</div>${body()}</div>${store.board ? selectionHtml(store.board) : ""}`;
    const places = root.querySelector<HTMLElement>("[data-memory-places]");
    if (places && store.board) {
      if (!picking || picking.rows.length !== state.selected.size || picking.rows.some(id => !state.selected.has(id))) picking = { rows: [...state.selected] };
      places.append(spacesPicker({ value: [], draft: picking, projects: store.board.projects, confirm: say("workbench.memory-page.places-do"), choose: spaces => void placeAll(spaces) }));
    } else picking = undefined;
    if (!held || held.isConnected) return;
    const again = mark ? [...root.querySelectorAll<HTMLElement>(`[data-memory-act="${mark}"]`)].find(one => one.dataset.memoryArg === arg) : undefined;
    (again ?? (row ? focusable(row) : undefined))?.focus({ preventScroll: true });
  }
  const focusable = (id: string) => root.querySelector<HTMLElement>(`[data-memory-row="${CSS.escape(id)}"] :is(.memory-row__open, [data-memory-act="take-back"])`) ?? undefined;
  const lines = () => [...root.querySelectorAll<HTMLElement>("[data-memory-row]")].map(row => row.querySelector<HTMLElement>(".memory-row__open, [data-memory-act='take-back']")!).filter(Boolean);

  async function placeAll(spaces: string[]): Promise<void> {
    const ids = [...state.selected];
    state.selected.clear();
    paint();
    // Each is a change of its own: one that is used there already needs none, and one that is refused says so and holds up no other.
    let done = 0;
    const undo: string[] = [];
    for (const id of ids) {
      if (samePlaces(store.row(id)?.spaces ?? [], spaces)) { done++; continue; }
      const result = await change({ memory_id: id, action: "spaces", spaces });
      if (!result) continue;
      done++;
      if (result.change.undoable) undo.push(result.change.change_id);
    }
    // Taken back together, each goes to where it was used before.
    if (done) window.molisToast?.(say("workbench.memory-page.places-changed", { count: done }), undo.length ? { undo: async () => { for (const id of undo) await undoChange(id); } } : {});
  }
  const show = (id: string) => openSide({ view: "one", id });
  const find = () => { state.query ??= ""; paint(); root.querySelector<HTMLInputElement>("[data-memory-find]")?.focus(); };
  const findDone = () => { state.query = undefined; paint(); root.querySelector<HTMLElement>('[data-memory-act="find"]')?.focus(); };
  const select = (id: string) => { if (!state.selected.delete(id)) state.selected.add(id); paint(); };
  const drop = (ids: readonly string[]) => {
    // The keyboard goes on to the next row, not to the top of the page.
    const all = lines(), at = all.findIndex(line => line === document.activeElement), next = at < 0 ? undefined : (all[at + 1] ?? all[at - 1])?.closest<HTMLElement>("[data-memory-row]")?.dataset.memoryRow;
    for (const id of ids) state.selected.delete(id);
    void forget(ids).then(() => { if (next) focusable(next)?.focus({ preventScroll: true }); });
  };

  /** One new card or category at a time: Enter pressed twice makes one. */
  let making: ReturnType<typeof changeCards> | undefined;
  const make = async (body: Parameters<typeof changeCards>[0]) => { if (making) return undefined; try { return await (making = changeCards(body)); } finally { making = undefined; } };

  const lookInPast = (query: string) => {
    leavePast?.();
    const back = () => { leavePast?.(); leavePast = undefined; paint(); root.querySelector<HTMLElement>(`[data-memory-act="past"], [data-memory-find]`)?.focus(); };
    leavePast = mountPast(root, { query, back, openItem, ...(signal ? { signal } : {}) });
  };
  const actions: Record<string, (arg: string, button: HTMLElement) => void> = {
    "restore-batch": id => void restoreBatch(id),
    open: show, select, "take-back": id => void takeBack(id), reload: () => void store.load(), find, "find-done": findDone,
    "open-away": id => { state.opened.add(id); paint(); },
    "move-back": id => void moveBack(id),
    "put-back": id => void change({ memory_id: id, action: "enable" }, say("workbench.memory-page.put-back-done")),
    keep: (id, button) => void settle(id, true, button.dataset), decline: (id, button) => void settle(id, false, button.dataset), tidied: () => openSide({ view: "tidied" }),
    "card-settings": id => openSide({ view: "card", id }), "category-settings": id => openSide({ view: "category", id }),
    "add-card": () => {
      const here = store.board && category(store.board);
      if (!here) return;
      state.adding = state.adding?.category_id === here.category_id ? undefined : { category_id: here.category_id, words: { name: "", keeps: "" } };
      paint();
      root.querySelector<HTMLElement>("[data-memory-add] input, [data-memory-act='add-card']")?.focus();
    },
    past: () => lookInPast(state.query ?? ""),
    "add-category": () => void make({ action: "add-category", name: say("workbench.memory-page.category-new") }).then(result => { if (!result?.id) return; state.category = result.id; paint(); openSide({ view: "category", id: result.id }); }),
    choose: what => { state.choosing = state.choosing === what ? undefined : what as PageState["choosing"]; paint(); },
    "put-on": id => { const memory_ids = [...state.selected], name = cardsById(store.board!).get(id)?.card.name ?? ""; state.selected.clear(); paint();
      // Taken back, those that were on it before stay on it.
      const fresh = memory_ids.filter(one => !store.row(one)?.cards.includes(id));
      void changeCards({ action: "file", id, memory_ids }, say("workbench.memory-page.put-on-done", { card: name }), fresh.length ? { action: "unfile", id, memory_ids: fresh } : undefined); },
    "forget-selected": () => drop([...state.selected]),
  };
  root.addEventListener("click", event => {
    const target = event.target as Element, button = target.closest<HTMLElement>("[data-memory-act]");
    if (target.closest("[data-selection-clear]")) { state.selected.clear(); paint(); return; }
    if (button) actions[button.dataset.memoryAct!]?.(button.dataset.memoryArg ?? "", button);
  }, { signal });
  const cardWords = (form: HTMLFormElement) => {
    const data = new FormData(form);
    return { name: String(data.get("name") ?? ""), keeps: String(data.get("keeps") ?? "") };
  };
  root.addEventListener("input", event => {
    const box = (event.target as Element).closest<HTMLInputElement>("[data-memory-find]"), form = (event.target as Element).closest<HTMLFormElement>("[data-memory-add]");
    // Half written, it is there after whatever else is pressed.
    if (form && state.adding) state.adding.words = cardWords(form);
    if (box && store.board) { state.query = box.value; root.querySelector("[data-memory-found]")!.innerHTML = results(store.board); }
  }, { signal });
  root.addEventListener("submit", event => {
    const form = (event.target as Element).closest<HTMLFormElement>("[data-memory-add]"), here = store.board && category(store.board);
    if (!form || !here) return;
    event.preventDefault();
    const draft = state.adding;
    if (making || !draft || draft.category_id !== here.category_id) return;
    const words = cardWords(form);
    draft.words = words;
    void make(draft.id ? { action: "edit", id: draft.id, ...words } : { action: "add-card", category_id: draft.category_id, ...words }).then(result => {
      if (!result?.id || state.adding !== draft) return;
      // New words belong to the same card. Leave its fields, selection and composition in place.
      if (draft.words !== words) {
        if (!draft.id) {
          draft.id = result.id;
          const buttons = root.querySelector<HTMLElement>("[data-memory-add] .memory-actions");
          if (buttons) buttons.innerHTML = cardActions(true);
        }
        return;
      }
      state.adding = undefined; paint();
      root.querySelector<HTMLElement>(`[data-memory-card="${CSS.escape(result.id)}"] [data-memory-act]`)?.focus();
    });
  }, { signal });
  // ↑↓ walk the rows, Enter opens (a button's own), X marks, / finds, Delete forgets with a way back.
  surface.addEventListener("keydown", event => {
    if (leavePast || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    const target = event.target as HTMLElement, typing = target.matches("input, textarea, [contenteditable=true]");
    if (target.matches("[data-memory-find]")) {
      if (event.key === "ArrowDown") { event.preventDefault(); lines()[0]?.focus(); }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); findDone(); }
      return;
    }
    if (typing) return;
    if (event.key === "/") { event.preventDefault(); find(); return; }
    const row = target.closest<HTMLElement>("[data-memory-row]"), id = row?.dataset.memoryRow;
    if (!row || !id) return;
    const all = lines(), at = all.findIndex(line => row.contains(line)), leaves = !!store.leaving(id);
    if (event.key === "ArrowDown") { event.preventDefault(); all[Math.min(all.length - 1, at + 1)]?.focus(); }
    else if (event.key === "ArrowUp") { event.preventDefault(); if (at === 0) root.querySelector<HTMLElement>("[data-memory-find]")?.focus(); else all[at - 1]?.focus(); }
    else if (event.key.toLowerCase() === "x" && row.querySelector("[data-memory-act='select']")) { event.preventDefault(); select(id); }
    else if ((event.key === "Backspace" || event.key === "Delete") && !leaves) { event.preventDefault(); drop([id]); }
  }, { signal });
  // The directory on the left opens the page on one of its categories.
  surface.addEventListener("molis-work:select-item", event => {
    const { view, directory, intent } = (event as CustomEvent<{ view?: string; intent?: string; directory?: { search?: string } }>).detail ?? {}, first = !shown;
    shown = true;
    // Coming back to the tab leaves it as it was left, looking for something or not: the tab only knows where it was opened.
    if (intent === "restore" && !first && (view === "past" || leavePast || view === state.category)) return;
    // Asked for by name, from the search of everything: 「以前的对话」, with the words that were typed there.
    if (view === "past") { if (!leavePast || directory) lookInPast(directory?.search ?? ""); return; }
    if (view === undefined || view === state.category && state.query === undefined && !leavePast) return;
    leavePast?.(); leavePast = undefined;
    // A card half written stays in its own category.
    Object.assign(state, { category: view, query: undefined, choosing: undefined });
    state.selected.clear();
    paint();
    root.scrollTop = 0;
  }, { signal });
  surface.addEventListener("molis-work:view-refresh", () => void store.load(), { signal });
  // Whoever opens one beside the page (this list, a conversation, what is left of an erased one), its row here says so.
  document.addEventListener("molis:side-open", event => { const { tab, target } = (event as CustomEvent<{ tab?: string; target?: { view?: string; id?: string } }>).detail ?? {}; if (tab !== "memory") return;
    front = target?.view === "one" ? target.id : undefined; askedBeside = target?.view === "tidied"; paint(); }, { signal });
  document.addEventListener("molis:side-shown", event => { const detail = (event as CustomEvent<{ tab?: string; open?: boolean }>).detail; if (detail?.tab === "memory" && !detail.open && (front || askedBeside)) { front = undefined; askedBeside = false; paint(); } }, { signal });
  // Drawn while a row is pressed, the list would take the press away.
  const settled = afterPress(target => root.contains(target), signal);
  store.watch(() => settled(paint), signal);
  paint();
  void store.load();
}
