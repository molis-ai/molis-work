import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { formDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { escapeHtml as esc, renderEmpty } from "@molis-ai/molis-work-plugin-sdk/ui";
import { blankDraft, changes, currentDraft, draftOf, readDraft, renderDraftForm, setDraft } from "./form.js";
import { loadOverview, renderOverview } from "./overview.js";
import { failureOf, isPermission, riskPage } from "./page.js";
import { text } from "./parts.js";
import { renderRecord } from "./record.js";
import { customAt, renderReview, reviewAt } from "./review.js";
import type { RiskEvent, RiskHost, RiskLevel, RiskLink, RiskPage, RiskRecord, RiskReview, RiskStatus } from "./types.js";

/**
 * The risk page (specs/risk-plugin/implementation.md §4.1): the overview, one risk's record and the new-risk form on the stage; one risk,
 * compact, in the side panel. Every write goes through the risk's own actions and the page reads the record again from its answer.
 */

type RecordAnswer = { risk: RiskRecord; links: RiskLink[]; events: RiskEvent[] };
type ReviewAnswer = { state: "ok" | "unavailable"; review: RiskReview | null };
type Candidate = { kind: string; id: string; label: string; plugin_title: string; snippet: string };

let linkSlots: { dispose(): void } | null = null;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchSeq = 0;

function draw(page: RiskPage): void {
  if (!page.scope.alive) return;
  const { state, body } = page;
  const active = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
  const focused = active?.dataset.rkFocus ?? null;
  const activeField = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
    ? { form: active.form?.dataset.rkForm ?? "", name: active.name, start: active.selectionStart, end: active.selectionEnd } : null;
  linkSlots?.dispose();
  linkSlots = null;
  body.innerHTML = state.view === "overview" ? renderOverview(page) : state.view === "new" ? renderDraftForm(page, "new")
    : state.view === "idle" ? renderEmpty({ icon: "shield", title: text("side.idle"), body: text("side.idle-body") }) : renderRecord(page);
  placeLinks(page);
  if (state.pop === "link") body.querySelector<HTMLInputElement>("#rk-link-query")?.focus();
  else if (state.pop === "linked") body.querySelector<HTMLInputElement>("#rk-linked-query")?.focus();
  else if (state.pop === "review") body.querySelector<HTMLInputElement>("#rk-review-focus")?.focus();
  else if (focused) body.querySelector<HTMLElement>(`[data-rk-focus="${CSS.escape(focused)}"]`)?.focus();
  else if (activeField?.form && activeField.name) {
    const restored = body.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `form[data-rk-form="${CSS.escape(activeField.form)}"] [name="${CSS.escape(activeField.name)}"]`);
    if (restored) {
      restored.focus();
      if (activeField.start !== null && activeField.end !== null
        && (restored instanceof HTMLTextAreaElement || restored.type === "text" || restored.type === "search")) {
        restored.setSelectionRange(activeField.start, activeField.end);
      }
    }
  }
}

/** Each linked object is drawn by the shell as its owner presents it (or says it is gone); the page holds only kind and id. */
function placeLinks(page: RiskPage): void {
  if (!page.scope.alive) return;
  const slots = [...page.body.querySelectorAll<HTMLElement>("[data-rk-link-slot]")];
  if (!slots.length) return;
  const held = slots.map(element => {
    const subject = { kind: element.dataset.kind ?? "", id: element.dataset.id ?? "" };
    return page.host.view.surfaceSlot(element, { slot_id: "risk.links", subjects: [subject] });
  });
  linkSlots = { dispose: () => { for (const slot of held) slot.dispose(); } };
}

async function openRecord(page: RiskPage, riskId: string, options: { quiet?: boolean; signal?: AbortSignal } = {}): Promise<void> {
  const { state } = page;
  const same = state.record?.risk.risk_id === riskId;
  const passive = options.signal !== undefined && same;
  const epoch = passive ? state.recordEpoch : ++state.recordEpoch;
  const current = () => !options.signal?.aborted && page.scope.alive && state.recordEpoch === epoch && state.view === "record";
  if (!passive) {
    state.overviewEpoch += 1;
    Object.assign(state, { view: "record", recordError: "", editing: null, pop: "",
      ...(same ? {} : { record: null, review: null, reviewError: "", noteDraft: "" }), recordId: riskId });
    page.render();
  }
  try {
    const answer = await page.call<RecordAnswer>("risk.get", { risk_id: riskId });
    if (!current()) return;
    state.record = answer;
    state.recordError = "";
  } catch (error) {
    if (!current()) return;
    const failure = failureOf(error);
    if (failure.status === 404 || failure.status === 403) {
      // The workbench is told so it neither names it nor carries it; a reopen nobody asked for forgets it without a word.
      page.root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: riskId } }));
      if (options.quiet && failure.status === 404) { state.view = "overview"; await loadOverview(page, false, options.signal); return; }
    }
    if (passive && failure.status !== 403 && failure.status !== 404) throw error;
    state.record = null;
    state.editing = null;
    state.recordError = failure.status === 404 ? text("record.missing") : (error instanceof Error ? error.message : text("error.failed"));
    page.render();
    return;
  }
  if (!passive || (!state.editing && !state.busy && !state.pop)) page.render();
  if (!passive || (!page.note && state.record.risk.status !== "closed")) keepNote(page, riskId, current);
  else if (state.record.risk.status === "closed") leaveNote(page);
  await loadReview(page, "review", epoch, options.signal);
}

function updateReviewSection(page: RiskPage): void {
  if (!page.scope.alive) return;
  const section = page.body.querySelector("[data-rk-section=review]"), record = page.state.record;
  if (section && record) section.outerHTML = renderReview(page, record.risk);
}

async function loadReview(page: RiskPage, region: "review" | "record" = "review", expectedEpoch = page.state.recordEpoch, signal?: AbortSignal): Promise<void> {
  const { state } = page;
  const riskId = state.record?.risk.risk_id;
  if (!riskId) return;
  const current = () => !signal?.aborted && page.scope.alive && state.view === "record" && state.recordEpoch === expectedEpoch && state.record?.risk.risk_id === riskId;
  try {
    const answer = await page.call<ReviewAnswer>("risk.review.get", { risk_id: riskId });
    if (!current()) return;
    state.review = answer;
    state.reviewError = "";
  } catch (error) {
    if (!current()) return;
    state.review = null;
    state.reviewError = error instanceof Error ? error.message : text("error.failed");
  }
  if (!current() || (signal && state.pop === "review")) return;
  if (region === "record") page.render();
  else updateReviewSection(page);
}

/** A write refused for who-may-write reasons is said once for that write; the page stays as it was, and the next try is the person's (spec slimming §5.4). */
async function write<O>(page: RiskPage, capability: string, input: unknown): Promise<O | null> {
  page.state.busy = true;
  page.render();
  try { return await page.call<O>(capability, input); }
  catch (error) {
    if (isPermission(error)) { page.toast(error instanceof Error && error.message ? error.message : text("error.failed"), true); return null; }
    throw error;
  } finally { page.state.busy = false; }
}

/** After a write, the record is what the risk now says. */
async function reread(page: RiskPage, message?: string): Promise<void> {
  const riskId = page.state.record?.risk.risk_id;
  if (!riskId) return;
  const epoch = ++page.state.recordEpoch;
  const answer = await page.call<RecordAnswer>("risk.get", { risk_id: riskId });
  if (!page.scope.alive || page.state.recordEpoch !== epoch || page.state.view !== "record") return;
  page.state.record = answer;
  page.state.pop = "";
  if (message) page.toast(message);
  page.render();
}

async function saveEdit(page: RiskPage, form: HTMLFormElement): Promise<void> {
  const record = page.state.record;
  if (!record) return;
  const epoch = page.state.recordEpoch;
  const draft = readDraft(form);
  if (!draft.title.trim() || !draft.statement.trim()) { page.toast(text("form.required"), true); return; }
  const changed = changes(page.state.editing ?? record.risk, draft);
  if (!Object.keys(changed).length) { page.state.editing = null; page.render(); return; }
  // On this machine the last save wins (spec slimming §5.8): no revision is sent and nothing is compared.
  const answer = await write<{ risk: RiskRecord }>(page, "risk.update", { risk_id: record.risk.risk_id, ...changed });
  if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
  if (!answer) { page.render(); return; }
  page.state.editing = null;
  await reread(page, text("record.saved"));
}

async function create(page: RiskPage, form: HTMLFormElement): Promise<void> {
  const draft = readDraft(form);
  if (!draft.title.trim() || !draft.statement.trim()) { page.toast(text("form.required"), true); return; }
  const answer = await write<{ risk: RiskRecord }>(page, "risk.create", { title: draft.title, statement: draft.statement, impact: draft.impact,
    likelihood: draft.likelihood, ...(draft.treatment.trim() ? { treatment: draft.treatment } : {}), ...(draft.owner_name.trim() ? { owner_name: draft.owner_name } : {}) });
  if (!page.scope.alive) return;
  if (!answer) { page.render(); return; }
  setDraft(blankDraft());
  page.toast(text("form.recorded"));
  await openRecord(page, answer.risk.risk_id);
}

async function setStatus(page: RiskPage, status: RiskStatus): Promise<void> {
  const risk = page.state.record?.risk;
  if (!risk || risk.status === status) { page.state.pop = ""; page.render(); return; }
  const epoch = page.state.recordEpoch;
  const answer = await write<{ risk: RiskRecord; review_left?: { task_id: string | null } }>(page, "risk.status.set",
    { risk_id: risk.risk_id, status });
  if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
  if (!answer) { page.render(); return; }
  await reread(page, text("record.status-set", { status: text(`status.${status}`) }));
  // Closing archives the review; when Schedule could not be reached, the task is left and the person is told.
  // `task_id: null` means the archive could not even read the review; the person still needs to look in Schedule.
  if (answer.review_left) page.toast(text("review.left"), true);
  await loadReview(page);
}

async function schedule(page: RiskPage, form: HTMLFormElement, submitter: HTMLElement | null): Promise<void> {
  const risk = page.state.record?.risk;
  if (!risk) return;
  const epoch = page.state.recordEpoch;
  const days = (submitter as HTMLButtonElement | null)?.value ?? "custom";
  const at = days === "custom" ? customAt((form.elements.namedItem("at") as HTMLInputElement | null)?.value ?? "") : reviewAt(Number(days));
  if (!at) { page.toast(text("review.pick-time"), true); return; }
  const focus = ((form.elements.namedItem("focus") as HTMLInputElement | null)?.value ?? "").trim();
  const answer = await write<{ review: RiskReview }>(page, "risk.review.schedule", { risk_id: risk.risk_id, at, ...(focus ? { focus } : {}) });
  if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
  if (!answer) { page.render(); return; }
  page.state.review = { state: "ok", review: answer.review };
  page.state.pop = "";
  page.toast(text("review.scheduled-at", { when: globalThis.format.date(at, "datetime") }));
  page.render();
}

async function reviewCommand(page: RiskPage, capability: "risk.review.enabled" | "risk.review.cancel", input: Record<string, unknown>): Promise<void> {
  const risk = page.state.record?.risk;
  if (!risk) return;
  const epoch = page.state.recordEpoch;
  const answer = await write<{ review?: RiskReview; cancelled?: boolean }>(page, capability, { risk_id: risk.risk_id, ...input });
  if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
  if (!answer) { page.render(); return; }
  if (capability === "risk.review.cancel") page.toast(text("review.cancelled"));
  await loadReview(page, "record");
}

function searchLinks(page: RiskPage, query: string, filter = false, cursor?: string): void {
  clearTimeout(searchTimer);
  const seq = ++searchSeq;
  const list = page.body.querySelector<HTMLElement>(filter ? '[data-rk-found="linked"]' : "[data-rk-found]");
  if (!list) return;
  const current = () => page.scope.alive && seq === searchSeq && list.isConnected;
  const kinds = filter ? page.state.linkedKinds : undefined;
  if (!cursor) list.replaceChildren();
  if (!query.trim()) return;
  if (kinds && !kinds.length) { list.innerHTML = `<li class="rk-muted">${esc(text("filter.no-kind"))}</li>`; return; }
  const fetchPage = async () => {
    if (!current()) return;
    const answer = await page.call<Page<Candidate>>("risk.links.find", { query: query.trim(), ...(kinds && { kinds }), cursor: cursor ?? null });
    if (!current()) return;
    list.querySelector("[data-rk-more]")?.remove();
    const linked = new Set(page.state.record?.links.map(link => `${link.subject.kind}\n${link.subject.id}`));
    const rows = answer.items.filter(item => filter || !(item.kind === "risk" && item.id === page.state.record?.risk.risk_id));
    for (const item of rows) {
      const key = `${item.kind}\n${item.id}`;
      list.insertAdjacentHTML("beforeend", `<li class="mw-item rk-found__item" role="button" tabindex="0" data-rk-act="${filter ? "set-linked" : "link"}"
        data-rk-value="${esc(key)}" data-rk-label="${esc(item.label)}"${!filter && linked.has(key) ? ' aria-disabled="true"' : ""}>
        <span><strong>${esc(item.label)}</strong><small>${esc(filter ? item.plugin_title : item.snippet || item.plugin_title)}</small></span></li>`);
    }
    if (answer.next_cursor) {
      list.insertAdjacentHTML("beforeend", `<li data-rk-more><button type="button" class="mw-btn mw-btn--ghost" data-rk-act="more-links"
        data-rk-value="${esc(answer.next_cursor)}">${esc(text("overview.more"))}</button></li>`);
    } else if (!list.children.length) {
      list.innerHTML = `<li class="rk-muted">${esc(text(filter ? "filter.no-object" : "record.nothing-found"))}</li>`;
    }
  };
  const run = () => page.run(() => fetchPage().catch((error: unknown) => {
    if (!current()) return;
    if (cursor) page.toast(error instanceof Error ? error.message : text("error.failed"), true);
    else list.innerHTML = `<li class="rk-muted">${esc(error instanceof Error ? error.message : text("error.failed"))}</li>`;
  }));
  if (cursor) run();
  else searchTimer = setTimeout(run, 200);
}

/**
 * The note being written on this risk is kept until it is added; leaving the risk keeps it for next time. Putting it back runs beside
 * the rest of the record: a draft that cannot be read shows in the page's draft state and never holds up the review.
 */
function keepNote(page: RiskPage, riskId: string, current: () => boolean): void {
  leaveNote(page);
  if (page.state.record?.risk.status === "closed") return;
  const note = page.note = formDraft(page.drafts, `note:${riskId}`, page.body, { form: 'form[data-rk-form="note"]' });
  void note.restore().then(back => { if (back && current() && page.note === note) page.render(); });
}
function leaveNote(page: RiskPage): void { page.note?.stop(); page.note = null; }

const subjectOf = (value: string) => { const [kind = "", id = ""] = value.split("\n"); return { kind, id }; };

async function onAct(page: RiskPage, action: string, value: string, element: HTMLElement): Promise<void> {
  const { state } = page;
  const risk = state.record?.risk;
  switch (action) {
    case "back":
      state.recordEpoch += 1;
      state.noteDraft = "";
      leaveNote(page);
      state.view = "overview";
      state.pop = "";
      await loadOverview(page);
      return;
    case "new":
      state.overviewEpoch += 1;
      state.recordEpoch += 1;
      state.noteDraft = "";
      leaveNote(page);
      setDraft(blankDraft());
      state.view = "new";
      page.render();
      page.body.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
      return;
    case "reload": await loadOverview(page); return;
    case "more": await loadOverview(page, true); return;
    case "clear-filter": state.filter = { ...state.filter, impact: "", owner_name: "", linked: "", linkedSubject: null, linkedLabel: "" }; await loadOverview(page); return;
    case "filter-status": state.filter.status = value as typeof state.filter.status; await loadOverview(page); return;
    case "pick-linked": state.pop = state.pop === "linked" ? "" : "linked"; page.render();
      if (state.pop) page.body.querySelector<HTMLInputElement>("#rk-linked-query")?.focus(); return;
    case "clear-linked": state.filter.linkedSubject = null; state.filter.linkedLabel = ""; state.pop = ""; await loadOverview(page); return;
    case "set-linked": state.filter.linkedSubject = subjectOf(value); state.filter.linkedLabel = element.dataset.rkLabel ?? ""; state.filter.linked = "";
      state.pop = ""; await loadOverview(page); return;
    case "draft-impact": case "draft-likelihood": {
      const form = element.closest("form");
      if (form) readDraft(form);
      setDraft({ ...currentDraft(), [action === "draft-impact" ? "impact" : "likelihood"]: value as RiskLevel });
      page.render();
      return;
    }
    case "edit": if (risk) { setDraft(draftOf(risk)); state.editing = risk; page.render(); page.body.querySelector<HTMLInputElement>('input[name="title"]')?.focus(); } return;
    case "cancel-edit": state.editing = null; page.render(); return;
    case "pop": state.pop = state.pop === value ? "" : value as typeof state.pop; page.render(); return;
    case "more-links": {
      const filter = state.pop === "linked";
      const query = page.body.querySelector<HTMLInputElement>(filter ? "#rk-linked-query" : "#rk-link-query")?.value ?? "";
      searchLinks(page, query, filter, value);
      return;
    }
    case "set-status": state.pop = ""; await setStatus(page, value as RiskStatus); return;
    case "unlink": if (risk) { const answer = await write(page, "risk.links.remove", { risk_id: risk.risk_id, subject: subjectOf(value) }); if (answer) await reread(page); else page.render(); } return;
    case "link": if (risk && element.getAttribute("aria-disabled") !== "true") { const answer = await write(page, "risk.links.add", { risk_id: risk.risk_id, subject: subjectOf(value) }); if (answer) await reread(page, text("record.linked")); else page.render(); } return;
    case "expand": if (risk) page.host.openItem("risk", risk.risk_id, risk.title); return;
    // A record that could not be read is tried again by its id; only with none to try does the page go back to the overview.
    case "reload-record": if (risk ?? state.recordId) await openRecord(page, risk?.risk_id ?? state.recordId); else { state.view = "overview"; await loadOverview(page); } return;
    case "reload-review": state.reviewError = ""; updateReviewSection(page); await loadReview(page); return;
    case "review-enabled": await reviewCommand(page, "risk.review.enabled", { enabled: value === "true" }); return;
    case "review-cancel": await reviewCommand(page, "risk.review.cancel", {}); return;
    // The task's reads are granted on Schedule's own page, by the person: the review opens that task there.
    case "review-grants": page.host.openItem("schedule", value); return;
  }
}

function onSubmit(page: RiskPage, event: SubmitEvent): void {
  const form = event.target as HTMLFormElement;
  const kind = form.dataset.rkForm;
  if (!kind) return;
  event.preventDefault();
  if (page.state.busy) return;
  const risk = page.state.record?.risk;
  if (kind === "new") page.run(() => create(page, form));
  else if (kind === "edit") page.run(() => saveEdit(page, form));
  else if (kind === "review") page.run(() => schedule(page, form, event.submitter));
  else if (kind === "link-search") searchLinks(page, (form.elements.namedItem("query") as HTMLInputElement).value);
  else if (kind === "linked-search") searchLinks(page, (form.elements.namedItem("query") as HTMLInputElement).value, true);
  else if (kind === "note" && risk) {
    const input = form.elements.namedItem("note") as HTMLInputElement;
    const note = input.value.trim();
    if (!note) return;
    const epoch = page.state.recordEpoch, draft = page.note;
    page.run(async () => {
      const answer = await write(page, "risk.notes.add", { risk_id: risk.risk_id, text: note });
      // The note was added to this risk: its draft goes even if the page has moved on, or it would come back as unwritten.
      if (answer) void draft?.clear();
      if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
      if (answer) {
        page.state.noteDraft = "";
        await reread(page);
      } else {
        page.render();
      }
    });
  }
}

function onSelectItem(page: RiskPage, event: Event): void {
  const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown } | undefined>).detail;
  if (typeof detail?.itemId !== "string" || !detail.itemId) return;
  event.preventDefault();
  const itemId = detail.itemId;
  page.run(() => openRecord(page, itemId, { quiet: detail.quiet === true }));
}

export function mountRisk(host: RiskHost): void {
  const page = riskPage(host, draw);
  if (!page) return;
  const { scope, root, body } = page;
  scope.listen(body, "click", event => {
    const target = event.target as Element;
    const button = target.closest<HTMLElement>("[data-rk-act]");
    if (button && body.contains(button)) {
      if (button.matches("button[type=submit]")) return;
      event.preventDefault();
      if (page.state.busy || button.getAttribute("aria-disabled") === "true") return;
      page.run(() => onAct(page, button.dataset.rkAct ?? "", button.dataset.rkValue ?? "", button));
      return;
    }
    const row = target.closest<HTMLElement>("[data-rk-open]");
    if (row) { page.run(() => openRecord(page, row.dataset.rkOpen ?? "")); return; }
    // A click outside an open popover closes it.
    if (page.state.pop && !target.closest(".rk-anchor")) { page.state.pop = ""; page.render(); }
  });
  scope.listen(body, "keydown", event => {
    const key = event as KeyboardEvent;
    const target = key.target as HTMLElement;
    if ((key.key === "Enter" || key.key === " ") && target.matches("[data-rk-open], li[data-rk-act]")) { key.preventDefault(); target.click(); return; }
    if (key.key === "Escape" && page.state.pop) { key.preventDefault(); page.state.pop = ""; page.render(); }
    else if (key.key === "Escape" && page.state.editing) { key.preventDefault(); page.state.editing = null; page.render(); }
  });
  scope.listen(body, "change", event => {
    const select = (event.target as HTMLElement).closest<HTMLSelectElement>("select[data-rk-filter]");
    if (!select) return;
    const filter = page.state.filter;
    if (select.dataset.rkFilter === "impact") filter.impact = select.value as RiskLevel | "";
    else if (select.dataset.rkFilter === "owner_name") filter.owner_name = select.value;
    else if (select.dataset.rkFilter === "linked") {
      filter.linked = select.value === "some" || select.value === "none" ? select.value : "";
      filter.linkedSubject = null;
      filter.linkedLabel = "";
    }
    page.run(() => loadOverview(page));
  });
  scope.listen(body, "input", event => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
    const kind = target.form?.dataset.rkForm;
    if (kind === "link-search") searchLinks(page, target.value);
    else if (kind === "linked-search") searchLinks(page, target.value, true);
    else if ((kind === "new" || kind === "edit") && target.form) readDraft(target.form);
    else if (kind === "note" && target.name === "note") page.state.noteDraft = target.value;
  });
  scope.listen(body, "submit", event => onSubmit(page, event as SubmitEvent));
  scope.listen(root, "molis-work:select-item", event => onSelectItem(page, event));
  scope.own(() => { linkSlots?.dispose(); leaveNote(page); clearTimeout(searchTimer); });
  if (page.side) { page.state.view = "idle"; page.render(); }
  else page.run(() => loadOverview(page));
  const off = host.onRefresh?.(async ({ signal, target }) => {
    const { state } = page;
    const viewTopic = page.side ? "view:record" : "view:overview";
    if (signal.aborted || (target?.topics && !target.topics.some(topic => topic === "self" || topic === viewTopic))) return;
    if (target?.subjects && !target.subjects.some(subject => subject.kind === "risk")) return;
    if (state.view === "overview") { await loadOverview(page, false, signal); return; }
    if (state.view !== "record" || !state.recordId || (target?.subjects && !target.subjects.some(subject => subject.kind === "risk" && subject.id === state.recordId))) return;
    await openRecord(page, state.recordId, { signal });
  });
  if (off) scope.own(off);
}
