import type { KnowledgeCardRecord, KnowledgeCardsResponse, KnowledgeOrganizeResponse, KnowledgeReadReceipt, KnowledgeReceiptsResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { subscribeShellEvents } from "../shell-event-stream.js";
import { badge, el, readerOf, request, stateOf, subjectKey, when } from "./common.js";
import { renderDetail, type KnowledgeDetailHost } from "./detail.js";
import { drawQuota, drawReceipts, pageNotices } from "./settings-parts.js";

const uiText = globalThis.t;

type Overview = KnowledgeCardsResponse & { recent: KnowledgeReceiptsResponse };
const BACKEND_STATES = ["pending", "ready", "listed", "failed", "over_quota", "missing"];
/** Waiting for organizing; a piece kept from agents waits for nothing (its text goes to no model). */
const waiting = (card: KnowledgeCardRecord) => card.state === "pending" && !card.excluded;

/**
 * The read asked for last wins (VUX-31): an answer that comes after a newer question (another state, a refresh, a longer list)
 * changes nothing, and a longer list is not asked for while the list is being replaced, so it is never added to a list other than
 * its own. `read` asks, `apply` changes the page; the answer says whether the page changed.
 */
function latestReads() {
  let newest = 0, replacing = 0;
  return async <T>(more: boolean, read: () => Promise<T>, apply: (data: T) => void): Promise<boolean> => {
    if (more && replacing) return false;
    const ticket = ++newest;
    if (!more) replacing = ticket;
    try { const data = await read(); return ticket === newest && (apply(data), true); }
    catch (error) { if (ticket === newest) throw error; return false; }
    finally { if (replacing === ticket) replacing = 0; }
  };
}

/**
 * Binds one 项目资料 page (a standalone settings page, or the same page placed into the settings cover). Everything is drawn
 * with textContent: nothing a card or a piece says is ever parsed as markup.
 */
export function bindKnowledgeSettings(root: HTMLElement): void {
  if (root.dataset.knowledgeBound === "1") return;
  root.dataset.knowledgeBound = "1";
  const project = root.dataset.project || "";
  const base = "/projects/" + encodeURIComponent(project) + "/api/knowledge";
  const $ = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const errorBox = $("[data-knowledge-error]");
  const list = $("[data-knowledge-list]");
  const stateFilter = $<HTMLSelectElement>("[data-knowledge-filter=state]");
  const queryFilter = $<HTMLInputElement>("[data-knowledge-filter=query]");
  let cards: KnowledgeCardRecord[] = [], total = 0, recent: KnowledgeReadReceipt[] = [], open = "", modelReady = true, listing = false, stale = false, lost = false;
  const selected = new Set<string>();

  const api = <T>(path: string, body?: unknown) => request()<T>(base + path, body === undefined ? {} : { body, fallback: uiText.text("workbench.settings-page.that-did-not-finish") });
  const { toast, fail } = pageNotices(errorBox);

  const backendState = () => BACKEND_STATES.includes(stateFilter.value) ? stateFilter.value : "";
  const reading = latestReads();
  async function load(more = false): Promise<boolean> {
    return reading(more, () => api<Overview>("/overview?offset=" + (more ? cards.length : 0) + (backendState() ? "&state=" + backendState() : "")), data => {
      cards = more ? [...cards, ...data.cards] : data.cards;
      total = data.total; recent = data.recent.receipts; modelReady = data.model_ready; listing = data.listing;
      $("[data-knowledge-model]").hidden = modelReady || !cards.some(waiting);
      errorBox.hidden = true;
      drawQuota(root, data.quota, data.quota.reached || cards.some(card => card.state === "over_quota"));
      drawList(); drawReceipts(root, recent, cards, data.recent.total);
    });
  }
  /** Loads again as far as the person had loaded (a refresh does not fold the list back to its first page). */
  async function reload(): Promise<void> {
    stale = false;
    const had = cards.length;
    if (!await load()) return;
    while (cards.length < Math.min(had, total)) if (!await load(true)) break;
  }
  const writing = () => { const detail = list.querySelector?.("[data-knowledge-detail]"); return !!detail && (detail.contains(document.activeElement) || detail.hasAttribute("data-knowledge-dirty")); };
  // Event-driven updates via the single shell event stream + visibility catch-up (no fixed polling timer).
  // An open card the person is writing in is not redrawn under them; a deferred refresh runs when they close it or return to the tab.
  const refreshIfIdle = () => {
    if (!root.isConnected) { stopEvents(); return; }
    if (document.hidden || (open && writing())) { stale = true; return; }
    void reload().catch(fail);
  };
  const stream = subscribeShellEvents({
    frame(frame) {
      if (frame.kind === "reset" || frame.kind === "platform" || (frame.kind === "invalidate" && (frame.partition_id === project || frame.partition_id === null))) refreshIfIdle();
    },
    status(state) {
      if (state === "lost") lost = true;
      else if (state === "open" && lost) { lost = false; refreshIfIdle(); }
    },
  });
  const onVisible = () => {
    if (!root.isConnected) { stopEvents(); return; }
    if (!document.hidden && (stale || listing || (modelReady && cards.some(waiting)))) refreshIfIdle();
  };
  const stopEvents = () => {
    stream.close();
    document.removeEventListener("visibilitychange", onVisible);
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("pagehide", stopEvents, { once: true });
  // The filters the page applies itself (changed, kept from agents, the words) look at every card, not only the loaded pages.
  const whole = async () => { while (cards.length < total) { const had = cards.length; if (!await load(true) || cards.length === had) break; } };
  const local = () => !!queryFilter.value.trim() || stateFilter.value === "changed" || stateFilter.value === "excluded";

  const visible = () => {
    const query = queryFilter.value.trim().toLowerCase();
    return cards.filter(card => (stateFilter.value !== "changed" || !!card.suggestion) && (stateFilter.value !== "excluded" || card.excluded)
      && (!query || [card.title, card.plugin_title, card.brief, ...card.keywords].some(text => text.toLowerCase().includes(query))));
  };
  const lastRead = (card: KnowledgeCardRecord) => recent.find(receipt => subjectKey(receipt.subject) === subjectKey(card.subject));

  function drawList() {
    const active = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
    const focusedRow = active?.closest<HTMLElement>("[data-knowledge-subject]");
    const keepFocus = focusedRow?.dataset.knowledgeSubject
      ? { subject: focusedRow.dataset.knowledgeSubject, kind: active?.matches("input[type=checkbox]") ? "checkbox" : active?.matches(".knowledge-title") ? "title" : null }
      : null;
    const shown = visible();
    const counts = { all: cards.length, ready: 0, pending: 0, failed: 0 };
    for (const card of cards) if (card.state === "ready" || card.state === "failed" || waiting(card)) counts[card.state as "ready" | "pending" | "failed"] += 1;
    $("[data-knowledge-summary]").textContent = !total && listing ? uiText.text("workbench.settings-page.listing-project-s-pieces")
      : !total ? uiText.text("workbench.settings-page.no-pieces-yet-project-s-documents-pages-goals")
      : backendState() ? uiText.text("workbench.settings-page.count", { count: total })
      : uiText.text("workbench.settings-page.total-total-ready-organized-pending-waiting-failed-failed", { total, ready: counts.ready, pending: counts.pending, failed: counts.failed });
    list.replaceChildren(...(shown.length ? shown.map(row) : [el("li", "settings-muted knowledge-empty", cards.length ? uiText.text("workbench.settings-page.no-pieces-match-filter") : uiText.text("workbench.settings-page.nothing-here-yet"))]));
    if (keepFocus?.kind) {
      const targetRow = list.querySelector?.<HTMLElement>(`[data-knowledge-subject="${CSS.escape(keepFocus.subject)}"]`);
      targetRow?.querySelector<HTMLElement>(keepFocus.kind === "checkbox" ? "input[type=checkbox]" : ".knowledge-title")?.focus({ preventScroll: true });
    }
    $("[data-knowledge-more]").hidden = cards.length >= total;
    $(".knowledge-select-all").hidden = !shown.length;
    $("[data-knowledge-organize-all]").hidden = !cards.some(card => !card.excluded && (card.state === "failed" || card.state === "over_quota"));
    drawBatch();
  }

  function row(card: KnowledgeCardRecord): HTMLLIElement {
    const key = subjectKey(card.subject);
    const item = el("li", "knowledge-row" + (card.excluded ? " is-excluded" : ""));
    item.dataset.knowledgeSubject = card.subject.kind + ":" + card.subject.id;
    const pick = el("input");
    pick.type = "checkbox"; pick.checked = selected.has(key);
    pick.setAttribute("aria-label", uiText.text("workbench.settings-page.choice") + " " + card.title);
    pick.addEventListener("change", () => { if (pick.checked) selected.add(key); else selected.delete(key); drawBatch(); });
    const copy = el("div", "knowledge-row-copy");
    const title = el("button", "knowledge-title", card.title);
    title.type = "button";
    title.setAttribute("aria-expanded", String(open === key));
    title.addEventListener("click", () => { open = open === key ? "" : key; drawList(); if (!open && stale) refreshIfIdle(); });
    const meta = el("div", "knowledge-meta");
    const state = stateOf(card);
    meta.append(badge(state.label, state.tone), el("span", "", card.plugin_title));
    if (card.excluded) meta.append(el("span", "knowledge-tag", uiText.text("workbench.settings-page.kept-agents")));
    if (card.edited.length) meta.append(el("span", "knowledge-tag", uiText.text("workbench.settings-page.edited")));
    if (card.updated_at) meta.append(el("span", "", uiText.text("workbench.settings-page.updated-time", { time: when(card.updated_at) })));
    const read = lastRead(card);
    if (read) meta.append(el("span", "", uiText.text("workbench.settings-page.read-who-time", { who: readerOf(read), time: when(read.at) })));
    copy.append(title);
    if (card.brief) copy.append(el("p", "knowledge-brief", card.brief));
    copy.append(meta);
    item.append(pick, copy);
    if (open === key) item.append(renderDetail(card, detailHost));
    return item;
  }

  function drawBatch() {
    const keys = new Set(visible().map(card => subjectKey(card.subject)));
    for (const key of [...selected]) if (!cards.some(card => subjectKey(card.subject) === key)) selected.delete(key);
    $("[data-knowledge-batch]").hidden = selected.size === 0;
    $("[data-knowledge-batch-count]").textContent = uiText.text("workbench.settings-page.count-selected", { count: selected.size });
    const all = $<HTMLInputElement>("[data-knowledge-select-all]");
    all.checked = keys.size > 0 && [...keys].every(key => selected.has(key));
  }

  async function organize(subjects: KnowledgeCardRecord["subject"][] | undefined, confirm = false) {
    try {
      const result = await api<KnowledgeOrganizeResponse>("/organize", { ...(subjects ? { subjects } : {}), ...(confirm ? { confirm_over_quota: true } : {}) });
      toast(result.queued ? uiText.text("workbench.settings-page.queued-organizing-count", { count: result.queued }) : uiText.text("workbench.settings-page.nothing-organize"));
      await reload();
    } catch (error) { fail(error); }
  }
  const detailHost: KnowledgeDetailHost = {
    api, fail, toast,
    replaced: card => { cards = cards.map(item => subjectKey(item.subject) === subjectKey(card.subject) ? card : item); drawList(); },
    organize: card => organize([card.subject]),
  };

  async function batch(action: string) {
    const picked = cards.filter(card => selected.has(subjectKey(card.subject)));
    if (action === "clear") { selected.clear(); drawList(); return; }
    if (action === "organize") { await organize(picked.map(card => card.subject)); selected.clear(); drawList(); return; }
    const excluded = action === "exclude";
    try {
      for (const card of picked.filter(item => item.excluded !== excluded)) detailHost.replaced(await api<KnowledgeCardRecord>("/exclude", { subject: card.subject, excluded }));
      toast(excluded ? uiText.text("workbench.settings-page.these-pieces-kept-agents") : uiText.text("workbench.settings-page.agents-can-use-these-pieces-again"));
      selected.clear(); drawList();
    } catch (error) { fail(error); }
  }

  stateFilter.addEventListener("change", () => { selected.clear(); void load().then(applied => applied && local() ? whole() : undefined).then(() => drawList()).catch(fail); });
  queryFilter.addEventListener("input", () => { drawList(); if (local() && cards.length < total) void whole().then(() => drawList()).catch(fail); });
  $("[data-knowledge-more]").addEventListener("click", () => void load(true).catch(fail));
  $("[data-knowledge-select-all]").addEventListener("change", event => {
    const on = (event.target as HTMLInputElement).checked;
    for (const card of visible()) if (on) selected.add(subjectKey(card.subject)); else selected.delete(subjectKey(card.subject));
    drawList();
  });
  root.querySelectorAll<HTMLButtonElement>("[data-knowledge-batch-action]").forEach(control =>
    control.addEventListener("click", () => void batch(control.dataset.knowledgeBatchAction || "")));
  root.querySelector<HTMLButtonElement>("[data-knowledge-refresh]")?.addEventListener("click", () => void reload().catch(fail));
  $("[data-knowledge-organize-all]").addEventListener("click", () => void organize(undefined));
  $("[data-knowledge-confirm]").addEventListener("click", () => void organize(undefined, true));
  void load().catch(fail);
}
