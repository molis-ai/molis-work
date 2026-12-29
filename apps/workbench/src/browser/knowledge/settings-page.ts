import { LOCAL_PERSON_ACTOR_ID, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  knowledgeAdoption, type KnowledgeCardRecord, type KnowledgeCardsResponse, type KnowledgeEditableField, type KnowledgeEditRequest,
  type KnowledgeOrganizeResponse, type KnowledgeQuota, type KnowledgeReadReceipt, type KnowledgeReceiptsResponse,
} from "@molis-ai/molis-work-contracts/services/knowledge";
import type { SettingsEmbed } from "../settings/elements.js";
import { subscribeShellEvents } from "../shell-event-stream.js";
import { button, el, keywordFields, request } from "./picker.js";

/** What the detail needs from its page: the routes, and a way to put a changed card back into the list. */
export interface KnowledgeDetailHost {
  api<T>(path: string, body?: unknown): Promise<T>;
  replaced(card: KnowledgeCardRecord): void;
  organize(card: KnowledgeCardRecord): Promise<void>;
  fail(error: unknown): void;
  toast(text: string, onUndo?: () => Promise<void> | void): void;
}

const subjectKey = (subject: ActionSubject): string => subject.kind + "\u0000" + subject.id;

/** Where a card stands, in the person's words, with the badge tone the catalog gives it. `changed` and `excluded` are not states. */
function stateOf(card: KnowledgeCardRecord): { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" } {
  const uiText = globalThis.t;
  if (card.state === "pending") return card.excluded ? { label: uiText.text("workbench.common.not-organized"), tone: "neutral" } : { label: uiText.text("workbench.common.waiting"), tone: "info" };
  if (card.state === "failed") return { label: uiText.text("workbench.common.failed"), tone: "danger" };
  if (card.state === "over_quota") return { label: uiText.text("workbench.common.over-allowance"), tone: "warning" };
  if (card.state === "missing") return { label: uiText.text("workbench.common.not-present"), tone: "neutral" };
  if (card.state === "listed") return { label: uiText.text("workbench.settings-knowledge.title-only"), tone: "neutral" };
  if (card.suggestion) return { label: uiText.text("workbench.common.new-suggestion"), tone: "warning" };
  return { label: uiText.text("workbench.common.organized"), tone: "success" };
}

const badge = (label: string, tone: string): HTMLSpanElement => {
  const node = el("span", "mw-badge mw-badge--" + tone, label);
  node.dataset.slot = "badge";
  return node;
};

/** Who read a piece: the agent the Host named for the call when it did, otherwise the caller. */
function readerOf(receipt: KnowledgeReadReceipt): string {
  const uiText = globalThis.t;
  const name = receipt.agent || receipt.actor_id;
  if (receipt.audience === "mcp") return uiText.text("workbench.common.external-ai-clients") + " · " + name;
  if (receipt.actor_id === LOCAL_PERSON_ACTOR_ID && !receipt.agent) return uiText.text("workbench.common.label");
  // Only the Host's structured audit id for a local assistant round carries this identity.
  if (receipt.actor_id === LOCAL_PERSON_ACTOR_ID && receipt.agent?.startsWith("assistant:")) return uiText.text("workbench.common.assistant");
  return name;
}

const when = (iso: string | null): string => {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return globalThis.format.date(date.toISOString(), "month-day-time");
};

const count = (value: number): string => globalThis.format.number(value);

/* ───────── Card detail editor ───────── */

const suggested = (card: KnowledgeCardRecord, field: KnowledgeEditableField): string | null => {
  const value = card.suggestion?.[field];
  if (value === undefined) return null;
  return Array.isArray(value) ? globalThis.format.list.text(value) : value;
};

/**
 * What the person typed into a card and has not saved, by piece: the card is drawn again when its exclusion changes, a suggestion
 * is adopted or the page refreshes, and their words come back with it.
 */
type Draft = Partial<Pick<KnowledgeCardRecord, KnowledgeEditableField>>;
const drafts = /* @__PURE__ */ new Map<string, Draft>();
// The detail may be redrawn while a save is pending. Its old card is no longer a baseline for the submitted fields.
const savingFields = /* @__PURE__ */ new Map<string, ReadonlySet<KnowledgeEditableField>>();

function renderDetailBanners(box: HTMLElement, card: KnowledgeCardRecord, host: KnowledgeDetailHost): void {
  const uiText = globalThis.t;
  if (card.unstructured_reply) box.append(el("p", "settings-muted", uiText.text("workbench.knowledge-detail.original-reply")));
  if (card.state === "failed") {
    const failed = el("div", "knowledge-failed");
    const retry = button(uiText.text("common.control.retry"), "mw-btn--secondary");
    retry.addEventListener("click", () => void host.organize(card));
    failed.append(el("span", "", uiText.text("workbench.knowledge-detail.organizing-failed", { reason: card.error || uiText.text("workbench.knowledge-detail.no-reason-given") })), retry);
    box.append(failed);
  }
  if (card.state === "listed") {
    box.append(el("p", "settings-muted", card.content_policy === "summary"
      ? uiText.text("workbench.knowledge-detail.piece-s-owner-lets-out-only-its-title")
      : uiText.text("workbench.knowledge-detail.no-text-could-be-read-piece-image-binary")));
  }
  if (card.excluded && card.state === "pending") box.append(el("p", "settings-muted", uiText.text("workbench.knowledge-detail.pieces-kept-agents-not-organized-organized-once-agents")));
  if (card.state === "missing") box.append(el("p", "settings-muted", uiText.text("workbench.knowledge-detail.piece-not-project-s-catalog-now-moved-switched")));
}

function renderDetailFooter(box: HTMLElement, card: KnowledgeCardRecord, host: KnowledgeDetailHost): void {
  const uiText = globalThis.t;
  if (card.outline.length) {
    const outline = el("details", "knowledge-outline");
    outline.append(el("summary", "", uiText.text("workbench.knowledge-detail.section-notes-count", { count: card.outline.length })));
    const list = el("ol");
    for (const note of card.outline) {
      const item = el("li");
      item.append(el("strong", "", note.title), ...(note.summary ? [el("span", "", note.summary)] : []));
      list.append(item);
    }
    outline.append(list);
    box.append(outline);
  }
  const used = el("div", "knowledge-detail-receipts", uiText.text("workbench.knowledge-detail.loading-reads"));
  box.append(used);
  void host.api<KnowledgeReceiptsResponse>("/receipts?kind=" + encodeURIComponent(card.subject.kind) + "&id=" + encodeURIComponent(card.subject.id)).then(result => {
    used.textContent = result.total ? uiText.text("workbench.knowledge-detail.read-count-count-lately", { count: result.total }) : uiText.text("workbench.knowledge-detail.no-agent-has-read-its-original-yet");
    const shown = result.receipts.slice(0, 5);
    for (const receipt of shown) {
      used.append(el("span", "knowledge-receipt-inline", [readerOf(receipt), when(receipt.at), ...receipt.chars ? [uiText.text("workbench.knowledge-detail.chars-chars", { chars: count(receipt.chars) })] : []].join(" · ")));
    }
    if (result.total > shown.length) used.append(el("span", "knowledge-receipt-inline", uiText.text("workbench.settings-parts.only-latest-count-listed", { count: shown.length })));
  }, () => { used.textContent = uiText.text("workbench.knowledge-detail.reads-cannot-be-loaded-right-now"); });
}

/**
 * One piece's card, opened under its row: the three fields the person may write (marked when they did), the newer writing
 * organizing put beside a field the person kept, the section notes, why organizing failed, and who read it lately.
 */
export function renderDetail(card: KnowledgeCardRecord, host: KnowledgeDetailHost): HTMLElement {
  const uiText = globalThis.t;
  const box = el("div", "knowledge-detail");
  box.dataset.knowledgeDetail = "";
  renderDetailBanners(box, card, host);
  const key = JSON.stringify([card.project_id, card.subject.kind, card.subject.id]);
  let ownDraft: Draft | undefined;
  let submitting = false;
  const form = el("form", "knowledge-fields");
  const proposalButtons: HTMLButtonElement[] = [];
  const inputs = new Map<KnowledgeEditableField, () => string | string[]>();
  const unsaved = drafts.get(key) ?? {};
  const dirty = () => {
    if (Object.keys(drafts.get(key) ?? {}).length) box.dataset.knowledgeDirty = "";
    else delete box.dataset.knowledgeDirty;
  };
  const fields: Array<{ field: KnowledgeEditableField; label: string }> = [
    { field: "title", label: uiText.text("workbench.knowledge-detail.title") },
    { field: "brief", label: uiText.text("workbench.knowledge-detail.brief") },
    { field: "keywords", label: uiText.text("workbench.knowledge-detail.keyword") },
  ];
  for (const { field, label } of fields) {
    const row = el(field === "keywords" ? "div" : "label", "knowledge-field");
    const head = el("span", "knowledge-field-head", label);
    if (card.edited.includes(field)) head.append(el("span", "knowledge-mark", uiText.text("workbench.knowledge-detail.edited")));
    row.append(head);
    const changed = () => {
      const value = inputs.get(field)!();
      ownDraft = { ...drafts.get(key), [field]: value };
      if (!savingFields.get(key)?.has(field) && JSON.stringify(value) === JSON.stringify(card[field])) delete ownDraft[field];
      if (Object.keys(ownDraft).length) drafts.set(key, ownDraft); else drafts.delete(key);
      dirty();
    };
    if (field === "keywords") {
      const words = el("div");
      inputs.set(field, keywordFields(() => { const input = el("textarea"); words.append(input); return input; }, label, unsaved.keywords ?? card.keywords, changed));
      row.append(words);
    } else {
      const input = el("textarea", "mw-textarea");
      input.rows = field === "brief" ? 3 : 1;
      input.value = unsaved[field] ?? card[field];
      input.dataset.knowledgeField = field;
      input.addEventListener("input", changed);
      inputs.set(field, () => input.value);
      row.append(input);
    }
    const proposal = suggested(card, field);
    if (proposal !== null) {
      const line = el("div", "knowledge-suggestion");
      const adopt = button(uiText.text("workbench.knowledge-detail.adopt"), "mw-btn--secondary", uiText.text("workbench.knowledge-detail.adopt-new-suggestion", { label }));
      proposalButtons.push(adopt);
      adopt.dataset.knowledgeAdopt = field;
      adopt.addEventListener("click", () => void save({ adopt: [knowledgeAdoption(card, field)] }, uiText.text("workbench.knowledge-detail.suggestion-adopted")));
      line.append(el("span", "", uiText.text("workbench.knowledge-detail.organizing-suggests", { proposal: proposal || uiText.text("workbench.knowledge-detail.empty") })), adopt);
      row.append(line);
    }
    form.append(row);
  }
  const actions = el("div", "knowledge-detail-actions");
  const saveButton = el("button", "mw-btn mw-btn--primary mw-btn--sm", uiText.text("workbench.knowledge-detail.save-card"));
  saveButton.type = "submit";
  const organize = button(uiText.text("workbench.knowledge-detail.organize-again"), "mw-btn--secondary");
  organize.addEventListener("click", () => void host.organize(card));
  const keep = el("label", "knowledge-exclude");
  const toggle = el("input");
  toggle.type = "checkbox"; toggle.checked = card.excluded; toggle.dataset.knowledgeExcluded = "";
  toggle.addEventListener("change", () => void exclude(toggle.checked));
  keep.append(toggle, el("span", "", uiText.text("workbench.knowledge-detail.kept-agents")));
  organize.hidden = card.excluded || card.state === "listed" || card.state === "missing";
  actions.append(saveButton, organize, keep);
  form.append(actions);
  form.addEventListener("submit", event => {
    event.preventDefault();
    const change: Record<string, unknown> = {};
    // The browser normalizes line endings in textareas. Do not re-submit untouched fields.
    for (const [field, read] of inputs) {
      if (!Object.hasOwn(drafts.get(key) ?? {}, field)) continue;
      const raw = read();
      const value = typeof raw === "string" ? raw.trim() : raw;
      if (JSON.stringify(value) !== JSON.stringify(card[field])) change[field] = value;
    }
    if (!Object.keys(change).length) { host.toast(uiText.text("workbench.knowledge-detail.no-changes")); return; }
    void save(change, uiText.text("workbench.knowledge-detail.saved"));
  });
  box.append(form);
  dirty();
  renderDetailFooter(box, card, host);

  function setSubmitting(on: boolean) {
    submitting = on;
    saveButton.disabled = organize.disabled = toggle.disabled = on;
    for (const button of proposalButtons) button.disabled = on;
  }

  async function save(change: Record<string, unknown>, done: string, allowUndo = true) {
    if (submitting || savingFields.has(key)) return;
    setSubmitting(true);
    const changed = new Set((change.adopt as KnowledgeEditRequest["adopt"])?.map(item => item.field));
    const previous: Record<string, unknown> = {};
    for (const k of ["title", "brief", "keywords"] as const) {
      if (!Object.hasOwn(change, k)) continue;
      changed.add(k);
      previous[k] = k === "keywords" ? [...card.keywords] : card[k];
    }
    savingFields.set(key, changed);
    // Undo belongs to the editor that submitted the save. A later editor owns its own drafts.
    const submitted = allowUndo ? drafts.get(key) : ownDraft;
    try {
      const saved = await host.api<KnowledgeCardRecord>("/edit", { subject: card.subject, ...change });
      // What was saved, or given back to organizing, is no longer a draft; what else the person typed stays one.
      const left = { ...drafts.get(key) };
      for (const field of changed) {
        const unchanged = (allowUndo || submitted === drafts.get(key)) && left[field] === submitted?.[field];
        if (unchanged || JSON.stringify(left[field]) === JSON.stringify(saved[field])) delete left[field];
      }
      if (Object.keys(left).length) drafts.set(key, left); else drafts.delete(key);
      host.replaced(saved);
      const canUndo = allowUndo && Object.keys(previous).length > 0;
      host.toast(canUndo && drafts.has(key) ? uiText.text("workbench.knowledge-detail.saved-with-draft") : done,
        canUndo ? () => save(previous, uiText.text("common.reading.undone"), false) : undefined);
    } catch (error) { host.fail(error); }
    finally { savingFields.delete(key); setSubmitting(false); }
  }
  async function exclude(excluded: boolean, allowUndo = true) {
    if (submitting) return;
    setSubmitting(true);
    try {
      host.replaced(await host.api<KnowledgeCardRecord>("/exclude", { subject: card.subject, excluded }));
      host.toast(
        excluded ? uiText.text("workbench.knowledge-detail.agents-will-no-longer-find-read") : uiText.text("workbench.knowledge-detail.agents-can-find-again"),
        allowUndo ? () => exclude(!excluded, false) : undefined,
      );
    } catch (error) { toggle.checked = !excluded; host.fail(error); }
    finally { setSubmitting(false); }
  }
  return box;
}

/* ───────── Settings page parts ───────── */

function pageNotices(errorBox: HTMLElement) {
  return {
    toast(text: string, undo?: () => Promise<void> | void) { window.molisToast?.(text, { undo }); },
    fail(failure: unknown) {
      request().show(errorBox, failure); errorBox.hidden = false;
      window.molisToast?.(request().text(failure), { tone: "error" });
    },
  };
}

/** Today's allowance; the confirm button shows only once organizing stopped at it. */
function drawQuota(root: HTMLElement, quota: KnowledgeQuota, waiting: boolean): void {
  const uiText = globalThis.t;
  const bar = root.querySelector<HTMLElement>(".knowledge-quota-bar")!;
  bar.hidden = quota.limit_pieces === null || quota.limit_chars === null;
  if (quota.limit_pieces === null || quota.limit_chars === null) {
    root.querySelector("[data-knowledge-quota-text]")!.textContent = uiText.text("workbench.knowledge.organized-usage", { pieces: quota.used_pieces, chars: count(quota.used_chars) });
    root.querySelector<HTMLElement>("[data-knowledge-quota-note]")!.hidden = true;
    root.querySelector<HTMLElement>("[data-knowledge-confirm]")!.hidden = true;
    return;
  }
  const share = Math.min(100, Math.round(100 * Math.max(quota.used_pieces / Math.max(1, quota.limit_pieces), quota.used_chars / Math.max(1, quota.limit_chars))));
  root.querySelector("[data-knowledge-quota-text]")!.textContent = uiText.text("workbench.settings-parts.pieces-piece-limit-pieces-organized-chars-char-limit", {
    pieces: quota.used_pieces, pieceLimit: quota.limit_pieces, chars: count(quota.used_chars), charLimit: count(quota.limit_chars),
  });
  root.querySelector<HTMLElement>("[data-knowledge-quota-bar]")!.style.width = share + "%";
  root.querySelector(".knowledge-quota-bar")!.setAttribute("aria-valuenow", String(share));
  root.querySelector<HTMLElement>("[data-knowledge-quota-note]")!.hidden = !waiting;
  root.querySelector<HTMLElement>("[data-knowledge-confirm]")!.hidden = !waiting;
}

/** Who read which piece's original lately, newest first. */
function drawReceipts(root: HTMLElement, recent: readonly KnowledgeReadReceipt[], cards: readonly KnowledgeCardRecord[], total: number): void {
  const uiText = globalThis.t;
  const box = root.querySelector("[data-knowledge-receipts]")!;
  if (!recent.length) { box.replaceChildren(el("li", "settings-muted", uiText.text("workbench.settings-parts.no-agent-has-read-original-yet"))); return; }
  const titles = new Map(cards.map(card => [subjectKey(card.subject), card.title]));
  box.replaceChildren(...recent.map(receipt => {
    const item = el("li", "knowledge-receipt");
    const what = titles.get(subjectKey(receipt.subject)) ?? uiText.text("workbench.settings-parts.untitled-item");
    item.append(
      el("strong", "", readerOf(receipt)),
      el("span", "", (receipt.via === "grep" ? uiText.text("workbench.settings-parts.found-lines-title", { title: what }) : uiText.text("workbench.settings-parts.read-title", { title: what })) + (receipt.chars ? " · " + uiText.text("workbench.settings-parts.chars-chars", { chars: count(receipt.chars) }) : "")),
      el("span", "settings-muted", when(receipt.at)),
    );
    return item;
  }));
  if (total > recent.length) box.append(el("li", "settings-muted", uiText.text("workbench.settings-parts.only-latest-count-listed", { count: recent.length })));
}

/* ───────── Settings page controller ───────── */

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
  let newest = 0, replacing = 0, writes = 0;
  async function run<T>(more: boolean, read: () => Promise<T>, apply: (data: T) => boolean): Promise<boolean> {
    if (more && replacing) return false;
    const ticket = ++newest, before = writes;
    if (!more) replacing = ticket;
    try {
      const data = await read();
      if (ticket !== newest) return false;
      // The same page is still wanted but its snapshot predates a confirmed change.
      if (before !== writes) return run(more, read, apply);
      return apply(data);
    } catch (error) { if (ticket === newest) throw error; return false; }
    finally { if (replacing === ticket) replacing = 0; }
  }
  return { run, saved() { writes++; } };
}

function renderCardRow(
  card: KnowledgeCardRecord,
  selected: Set<string>,
  isOpen: boolean,
  lastRead: KnowledgeReadReceipt | undefined,
  detailHost: KnowledgeDetailHost,
  onSelect: () => void,
  onToggleOpen: () => void,
): HTMLLIElement {
  const uiText = globalThis.t;
  const key = subjectKey(card.subject);
  const item = el("li", "knowledge-row" + (card.excluded ? " is-excluded" : ""));
  item.dataset.knowledgeSubject = card.subject.kind + ":" + card.subject.id;
  const pick = el("input");
  pick.type = "checkbox"; pick.checked = selected.has(key);
  pick.setAttribute("aria-label", uiText.text("workbench.settings-page.choice") + " " + card.title);
  pick.addEventListener("change", () => { if (pick.checked) selected.add(key); else selected.delete(key); onSelect(); });
  const copy = el("div", "knowledge-row-copy");
  const title = el("button", "knowledge-title", card.title);
  title.type = "button";
  title.setAttribute("aria-expanded", String(isOpen));
  title.addEventListener("click", onToggleOpen);
  const meta = el("div", "knowledge-meta");
  const state = stateOf(card);
  meta.append(badge(state.label, state.tone), el("span", "", card.plugin_title));
  if (card.excluded) meta.append(el("span", "knowledge-tag", uiText.text("workbench.settings-page.kept-agents")));
  if (card.edited.length) meta.append(el("span", "knowledge-tag", uiText.text("workbench.settings-page.edited")));
  if (card.updated_at) meta.append(el("span", "", uiText.text("workbench.settings-page.updated-time", { time: when(card.updated_at) })));
  if (lastRead) meta.append(el("span", "", uiText.text("workbench.settings-page.read-who-time", { who: readerOf(lastRead), time: when(lastRead.at) })));
  copy.append(title);
  if (card.brief) copy.append(el("p", "knowledge-brief", card.brief));
  copy.append(meta);
  item.append(pick, copy);
  if (isOpen) item.append(renderDetail(card, detailHost));
  return item;
}

/**
 * Binds one 项目资料 page (a standalone settings page, or the same page placed into the settings cover). Everything is drawn
 * with textContent: nothing a card or a piece says is ever parsed as markup.
 */
export function bindKnowledgeSettings(root: HTMLElement, retain?: SettingsEmbed["retain"]): void {
  if (root.dataset.knowledgeBound === "1") return;
  root.dataset.knowledgeBound = "1";
  const uiText = globalThis.t;
  const project = root.dataset.project || "";
  const base = "/projects/" + encodeURIComponent(project) + "/api/knowledge";
  const $ = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const errorBox = $("[data-knowledge-error]"), list = $("[data-knowledge-list]");
  const stateFilter = $<HTMLSelectElement>("[data-knowledge-filter=state]"), queryFilter = $<HTMLInputElement>("[data-knowledge-filter=query]");
  let cards: KnowledgeCardRecord[] = [], total = 0, recent: KnowledgeReadReceipt[] = [], open = "", modelReady = true, listing = false, stale = false, lost = false;
  const selected = new Set<string>();
  let submitting = false;
  const reading = latestReads();
  const api = async <T>(path: string, body?: unknown) => {
    if (body === undefined) return request()<T>(base + path, {});
    const result = await request()<T>(base + path, { body, fallback: uiText.text("workbench.settings-page.that-did-not-finish") });
    reading.saved();
    return result;
  };
  const { toast, fail } = pageNotices(errorBox);
  const backendState = () => BACKEND_STATES.includes(stateFilter.value) ? stateFilter.value : "";

  let loadFailed = false;
  const load = (more = false, background = false): Promise<boolean> =>
    reading.run(more, () => api<Overview>("/overview?offset=" + (more ? cards.length : 0) + (backendState() ? "&state=" + backendState() : "")), data => {
      // An editor may have gained focus while an update was in flight. Leave its node and composition intact.
      if (background && deferRefresh()) return false;
      loadFailed = false;
      cards = more ? [...cards, ...data.cards] : data.cards;
      total = data.total; recent = data.recent.receipts; modelReady = data.model_ready; listing = data.listing;
      $("[data-knowledge-model]").hidden = modelReady || !cards.some(waiting);
      errorBox.hidden = true;
      drawQuota(root, data.quota, data.quota.reached || cards.some(card => card.state === "over_quota"));
      drawList(); drawReceipts(root, recent, cards, data.recent.total);
      return true;
    }).catch((error: unknown) => {
      if (background && deferRefresh()) return false;
      loadFailed = true;
      drawList();
      throw error;
    });
  async function reload(background = false): Promise<void> {
    stale = false;
    const had = cards.length;
    if (!await load(false, background)) return;
    await loadThrough(had, background);
  }
  const writing = () => { const detail = list.querySelector?.("[data-knowledge-detail]"); return !!detail && (detail.contains(document.activeElement) || detail.hasAttribute("data-knowledge-dirty")); };
  const deferRefresh = () => {
    if (!root.isConnected || document.hidden || submitting || (open && writing())) { stale = true; return true; }
    return false;
  };
  const refreshIfIdle = () => {
    if (!root.isConnected && !retain) { stopEvents(); return; }
    if (!deferRefresh()) void reload(true).catch(fail);
  };
  const catchUp = () => { if (stale) refreshIfIdle(); };
  list.addEventListener("focusout", () => { if (stale) queueMicrotask(catchUp); });
  const stream = subscribeShellEvents({
    frame(frame) { if (frame.kind === "reset" || (frame.kind === "platform" && (frame.topic === "sync" || frame.topic === "connections")) || (frame.kind === "invalidate" && (frame.partition_id === project || frame.partition_id === null))) refreshIfIdle(); },
    status(state) { if (state === "lost") lost = true; else if (state === "open" && lost) { lost = false; refreshIfIdle(); } },
  });
  const onVisible = () => {
    if (!root.isConnected && !retain) { stopEvents(); return; }
    if (!document.hidden && (stale || listing || (modelReady && cards.some(waiting)))) refreshIfIdle();
  };
  const stopEvents = () => { stream.close(); document.removeEventListener("visibilitychange", onVisible); };
  document.addEventListener("visibilitychange", onVisible);
  if (retain) retain({ onShow: catchUp, dispose: stopEvents });
  else window.addEventListener("pagehide", stopEvents, { once: true });

  async function loadThrough(target: number, background = false) {
    while (cards.length < Math.min(local() ? total : target, total)) {
      const before = cards.length;
      if (!await load(true, background) || cards.length <= before) break;
    }
  }
  const local = () => !!queryFilter.value.trim() || stateFilter.value === "changed" || stateFilter.value === "excluded";
  const visible = () => {
    const query = queryFilter.value.trim().toLowerCase();
    return cards.filter(card => (stateFilter.value !== "changed" || !!card.suggestion) && (stateFilter.value !== "excluded" || card.excluded)
      && (!query || [card.title, card.plugin_title, card.brief, ...card.keywords].some(text => text.toLowerCase().includes(query))));
  };
  const lastRead = (card: KnowledgeCardRecord) => recent.find(receipt => subjectKey(receipt.subject) === subjectKey(card.subject));
  const detailHost: KnowledgeDetailHost = {
    async api<T>(path: string, body?: unknown) {
      if (body === undefined) return api<T>(path);
      if (submitting) throw new Error(uiText.text("workbench.settings-page.that-did-not-finish"));
      setBusy(true);
      try {
        const result = await api<T>(path, body);
        if (path === "/exclude") void reload().catch(fail);
        return result;
      } finally { setBusy(false); }
    },
    fail, toast,
    replaced: card => { cards = cards.map(item => subjectKey(item.subject) === subjectKey(card.subject) ? card : item); drawList(); catchUp(); },
    organize: card => organize([card.subject]),
  };

  function drawBatch() {
    const keys = new Set(visible().map(card => subjectKey(card.subject)));
    for (const key of selected) if (!keys.has(key)) selected.delete(key);
    $("[data-knowledge-batch]").hidden = selected.size === 0;
    $("[data-knowledge-batch-count]").textContent = uiText.text("workbench.settings-page.count-selected", { count: selected.size });
    const all = $<HTMLInputElement>("[data-knowledge-select-all]");
    all.checked = keys.size > 0 && keys.size === selected.size;
    all.indeterminate = selected.size > 0 && !all.checked;
    if (submitting) setBusy(true);
  }
  function drawList() {
    const active = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
    const focusedRow = active?.closest<HTMLElement>("[data-knowledge-subject]");
    const keepFocus = focusedRow?.dataset.knowledgeSubject
      ? { subject: focusedRow.dataset.knowledgeSubject, kind: active?.matches("input[type=checkbox]") ? "checkbox" : active?.matches(".knowledge-title") ? "title" : null }
      : null;
    const shown = visible();
    const filtered = local() || !!backendState();
    const counts = { ready: 0, pending: 0, failed: 0 };
    for (const card of cards) if (card.state === "ready" || card.state === "failed" || waiting(card)) counts[card.state as "ready" | "pending" | "failed"] += 1;
    const unavailable = loadFailed && !shown.length;
    $("[data-knowledge-summary]").textContent = unavailable ? ""
      : listing && !shown.length ? uiText.text("workbench.settings-page.listing-project-s-pieces")
      : filtered && !shown.length && cards.length >= total ? uiText.text("workbench.settings-page.no-pieces-match-filter")
      : !total ? uiText.text("workbench.settings-page.no-pieces-yet-project-s-documents-pages-goals")
      : !loadFailed && local() && cards.length < total ? uiText.text("workbench.settings-page.listing-project-s-pieces")
      : cards.length < total ? uiText.text("workbench.settings-page.loaded", { loaded: cards.length, total })
      : filtered ? uiText.text("workbench.settings-page.count", { count: shown.length })
      : counts.ready + counts.pending + counts.failed !== total
        ? uiText.text("workbench.settings-page.count", { count: total })
      : uiText.text("workbench.settings-page.total-total-ready-organized-pending-waiting-failed-failed", { total, ready: counts.ready, pending: counts.pending, failed: counts.failed });
    list.replaceChildren(...(shown.length
      ? shown.map(card => {
          const key = subjectKey(card.subject);
          return renderCardRow(card, selected, open === key, lastRead(card), detailHost, drawBatch, () => { open = open === key ? "" : key; drawList(); if (!open) catchUp(); });
        })
      : unavailable ? [] : [el("li", "settings-muted knowledge-empty", listing || cards.length < total ? uiText.text("workbench.settings-knowledge.loading")
        : filtered ? uiText.text("workbench.settings-page.change-filter") : uiText.text("workbench.settings-page.nothing-here-yet"))]));
    if (keepFocus?.kind) {
      list.querySelector?.<HTMLElement>(`[data-knowledge-subject="${CSS.escape(keepFocus.subject)}"]`)
        ?.querySelector<HTMLElement>(keepFocus.kind === "checkbox" ? "input[type=checkbox]" : ".knowledge-title")?.focus({ preventScroll: true });
    }
    $("[data-knowledge-more]").hidden = cards.length >= total;
    $(".knowledge-select-all").hidden = !shown.length;
    $("[data-knowledge-organize-all]").hidden = !cards.some(card => !card.excluded && (card.state === "failed" || card.state === "over_quota"));
    drawBatch();
  }
  function setBusy(on: boolean) {
    submitting = on;
    for (const control of root.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      "[data-knowledge-batch-action], [data-knowledge-confirm], [data-knowledge-organize-all], [data-knowledge-select-all], .knowledge-row > input, .knowledge-detail button, [data-knowledge-excluded]",
    )) control.disabled = on;
  }
  async function organize(subjects: KnowledgeCardRecord["subject"][] | undefined, confirm = false) {
    if (submitting || subjects?.length === 0) return;
    setBusy(true);
    try {
      const result = await api<KnowledgeOrganizeResponse>("/organize", { ...(subjects ? { subjects } : {}), ...(confirm ? { confirm_over_quota: true } : {}) });
      if (subjects) for (const subject of subjects) selected.delete(subjectKey(subject));
      drawBatch();
      toast(result.queued ? uiText.text("workbench.settings-page.queued-organizing-count", { count: result.queued }) : uiText.text("workbench.settings-page.nothing-organize"));
      await reload();
    } catch (error) { fail(error); }
    finally { setBusy(false); }
  }
  async function batch(action: string) {
    if (submitting) return;
    const picked = visible().filter(card => selected.has(subjectKey(card.subject)));
    if (action === "clear") { selected.clear(); drawList(); return; }
    if (!picked.length) return;
    if (action === "organize") return organize(picked.map(card => card.subject));
    if (action !== "exclude" && action !== "include") return;
    const excluded = action === "exclude";
    setBusy(true);
    try {
      for (const card of picked) {
        if (card.excluded !== excluded) {
          const saved = await api<KnowledgeCardRecord>("/exclude", { subject: card.subject, excluded });
          detailHost.replaced(saved);
        }
        selected.delete(subjectKey(card.subject));
      }
      toast(excluded ? uiText.text("workbench.settings-page.these-pieces-kept-agents") : uiText.text("workbench.settings-page.agents-can-use-these-pieces-again"));
      drawList();
      // The owner can update other cards for the same underlying content.
      await reload();
    } catch (error) { drawList(); fail(error); }
    finally { setBusy(false); }
  }

  stateFilter.addEventListener("change", () => {
    selected.clear(); cards = []; total = 0; listing = true; loadFailed = false;
    $("[data-knowledge-model]").hidden = true;
    drawList();
    void reload().catch(fail);
  });
  queryFilter.addEventListener("input", () => { drawList(); if (local()) void loadThrough(0).catch(fail); });
  $("[data-knowledge-more]").addEventListener("click", () => void load(true).catch(fail));
  $("[data-knowledge-select-all]").addEventListener("change", event => {
    const on = (event.target as HTMLInputElement).checked;
    for (const card of visible()) if (on) selected.add(subjectKey(card.subject)); else selected.delete(subjectKey(card.subject));
    drawList();
  });
  root.querySelectorAll<HTMLButtonElement>("[data-knowledge-batch-action]").forEach(control => control.addEventListener("click", () => void batch(control.dataset.knowledgeBatchAction || "")));
  root.querySelector<HTMLButtonElement>("[data-knowledge-refresh]")?.addEventListener("click", () => void reload().catch(fail));
  $("[data-knowledge-organize-all]").addEventListener("click", () => void organize(undefined));
  $("[data-knowledge-confirm]").addEventListener("click", () => void organize(undefined, true));
  void reload().catch(fail);
}
