import { RISK_PLUGIN_ID } from "../identity.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createImeGuard, isAbort, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { formDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { escapeHtml as esc, renderEmpty } from "@molis-ai/molis-work-plugin-sdk/ui";
import { blankDraft, changes, draftOf, readDraft, renderDraftForm } from "./form.js";
import { loadOverview, renderOverview } from "./overview.js";
import { failureWords, isPermission, riskPage } from "./page.js";
import { statusLabel } from "./parts.js";
import { renderRecord } from "./record.js";
import { clock, customAt, pastDay, renderReview, reviewAt, reviewCalendar, reviewPick, settleCalendar, stepDay } from "./review.js";
import type { ReviewPick, RiskEvent, RiskHost, RiskLevel, RiskLink, RiskPage, RiskRecord, RiskReview, RiskStatus } from "./types.js";

/**
 * The risk page (specs/risk-plugin/implementation.md §4.1): the overview, one risk's record and the new-risk form on the stage; one risk,
 * compact, in the side panel. Every write goes through the risk's own actions and the page reads the record again from its answer.
 */

type RecordAnswer = { risk: RiskRecord; links: RiskLink[]; events: RiskEvent[] };
type ReviewAnswer = { state: "ok" | "unavailable"; review: RiskReview | null };
type Candidate = { kind: string; id: string; label: string; plugin_title: string; snippet: string };

function showReadFailure(page: RiskPage): void {
  const alert = page.body.querySelector<HTMLElement>("[data-rk-failure]");
  if (!alert) return;
  const { state } = page, part = alert.dataset.rkFailure;
  const failure = part === "overview" ? state.overviewError : part === "record" ? state.recordError : state.reviewError;
  if (!failure) return;
  const words = document.createElement("p");
  alert.append(words);
  const fallback = part === "overview" ? globalThis.t.text("risk.overview.failed-body")
    : part === "record" && statusOf(failure.error) === 404 ? globalThis.t.text("risk.record.missing") : globalThis.t.text("risk.error.failed");
  molisWorkRequest.show(words, failure.error, failureWords(page, failure.error, fallback), { retry: () => page.run(async () => {
    if (!alert.isConnected) return;
    if (part === "overview") await loadOverview(page);
    else if (part === "record") await openRecord(page, state.recordId);
    else { state.reviewError = null; updateReviewSection(page); await loadReview(page); }
  }) });
}

function draw(page: RiskPage): void {
  if (!page.scope.alive) return;
  const { state, body } = page;
  const active = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
  const focused = active?.dataset.rkFocus ?? null;
  const activeField = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
    ? { form: active.form?.dataset.rkForm ?? "", name: active.name, start: active.selectionStart, end: active.selectionEnd } : null;
  page.linkSlots?.dispose();
  page.linkSlots = null;
  body.innerHTML = state.view === "overview" ? renderOverview(page) : state.view === "new" ? renderDraftForm(page, "new")
    : state.view === "idle" ? renderEmpty({ icon: "shield", title: globalThis.t.text("risk.side.idle"), body: globalThis.t.text("risk.side.idle-body") }) : renderRecord(page);
  showReadFailure(page);
  placeLinks(page);
  const calendar = body.querySelector<HTMLElement>("[data-rk-calendar]");
  if (calendar && state.reviewPick) settleCalendar(calendar, state.reviewPick);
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
  page.linkSlots = { dispose: () => { for (const slot of held) slot.dispose(); } };
}

async function openRecord(page: RiskPage, riskId: string, options: { quiet?: boolean; refresh?: AbortSignal } = {}): Promise<void> {
  const { state } = page;
  state.overviewEpoch += 1;
  const epoch = ++state.recordEpoch;
  const current = () => !options.refresh?.aborted && page.scope.alive && state.recordEpoch === epoch && state.view === "record" && (!options.refresh || !state.editing && !state.pop && !state.busy);
  const same = state.record?.risk.risk_id === riskId;
  Object.assign(state, { view: "record", recordError: null, editing: false, pop: "",
    ...(same ? {} : { record: null, review: null, reviewError: null, noteDraft: "" }), recordId: riskId });
  page.render();
  try {
    const answer = await page.call<RecordAnswer>("risk.get", { risk_id: riskId });
    if (!current()) return;
    state.record = answer;
  } catch (error) {
    if (!current()) return;
    const status = statusOf(error);
    if (status === 404 || status === 403) {
      // The workbench is told so it neither names it nor carries it; a reopen nobody asked for forgets it without a word.
      page.root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: riskId } }));
      if (options.quiet && status === 404) { state.view = "overview"; void loadOverview(page); return; }
    }
    state.record = null;
    state.recordError = { error };
    page.render();
    return;
  }
  page.render();
  keepNote(page, riskId, current);
  await loadReview(page, "review", epoch, options.refresh);
}

function updateReviewSection(page: RiskPage): void {
  if (!page.scope.alive) return;
  const section = page.body.querySelector("[data-rk-section=review]"), record = page.state.record;
  if (section && record) {
    section.outerHTML = renderReview(page, record.risk);
    showReadFailure(page);
    const calendar = page.body.querySelector<HTMLElement>("[data-rk-calendar]");
    if (calendar && page.state.reviewPick) settleCalendar(calendar, page.state.reviewPick);
  }
}

async function loadReview(page: RiskPage, region: "review" | "record" = "review", expectedEpoch = page.state.recordEpoch, signal?: AbortSignal): Promise<void> {
  const { state } = page;
  const riskId = state.record?.risk.risk_id;
  if (!riskId) return;
  const current = () => !signal?.aborted && page.scope.alive && state.view === "record" && state.recordEpoch === expectedEpoch && state.record?.risk.risk_id === riskId;
  // The review shown until now on this same risk (a first read has none): a round that ends while the record is open is seen arriving.
  const before = state.review?.state === "ok" ? state.review.review : null;
  try {
    const answer = await page.call<ReviewAnswer>("risk.review.get", { risk_id: riskId });
    if (!current()) return;
    state.review = answer;
    state.reviewError = null;
  } catch (error) {
    if (!current()) return;
    state.review = null;
    state.reviewError = { error };
  }
  if (!current()) return;
  if (region === "record") page.render();
  else updateReviewSection(page);
  const result = state.review?.state === "ok" ? state.review.review?.result : null;
  if (before && result && result.at !== before.result?.at) arrived(page, result.important);
}

/** A review round's conclusion that came in while the risk is open: one ring when it asks for the person's look, else one wash. */
function arrived(page: RiskPage, important: boolean): void {
  const result = page.body.querySelector("[data-rk-section=review] [data-rk-result]");
  if (!result) return;
  if (important) window.molisCraft?.ask(result);
  else window.molisCraft?.land(result);
}

/** A write refused for who-may-write reasons is said once for that write; the page stays as it was, and the next try is the person's (spec slimming §5.4). */
async function write<O>(page: RiskPage, capability: string, input: unknown): Promise<O | null> {
  page.state.busy = true;
  page.render();
  try { return await page.call<O>(capability, input); }
  catch (error) {
    if (isPermission(error)) { page.failure(error); return null; }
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
  const draft = readDraft(page, form);
  if (!draft.title.trim() || !draft.statement.trim()) { page.toast(globalThis.t.text("risk.form.required"), true); return; }
  const changed = changes(record.risk, draft);
  if (!Object.keys(changed).length) { page.state.editing = false; page.render(); return; }
  // On this machine the last save wins (spec slimming §5.8): no revision is sent and nothing is compared.
  const answer = await write<{ risk: RiskRecord }>(page, "risk.update", { risk_id: record.risk.risk_id, ...changed });
  if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
  if (!answer) { page.render(); return; }
  page.state.editing = false;
  await reread(page, globalThis.t.text("risk.record.saved"));
}

async function create(page: RiskPage, form: HTMLFormElement): Promise<void> {
  const draft = readDraft(page, form);
  if (!draft.title.trim() || !draft.statement.trim()) { page.toast(globalThis.t.text("risk.form.required"), true); return; }
  const answer = await write<{ risk: RiskRecord }>(page, "risk.create", { title: draft.title, statement: draft.statement, impact: draft.impact,
    likelihood: draft.likelihood, ...(draft.treatment.trim() ? { treatment: draft.treatment } : {}), ...(draft.owner_name.trim() ? { owner_name: draft.owner_name } : {}) });
  if (!page.scope.alive) return;
  if (!answer) { page.render(); return; }
  page.draft = blankDraft();
  page.toast(globalThis.t.text("risk.form.recorded"));
  await openRecord(page, answer.risk.risk_id);
}

async function setStatus(page: RiskPage, status: RiskStatus): Promise<void> {
  const risk = page.state.record?.risk;
  if (!risk || risk.status === status) { page.state.pop = ""; page.render(); return; }
  const epoch = page.state.recordEpoch;
  if (status === "closed") {
    if (!page.state.review && !page.state.reviewError) {
      await loadReview(page, "review", epoch);
      if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
    }
    // C-08: closing a risk with a Schedule review permanently deletes the review task and its conversation history.
    if (page.state.review?.state === "ok" && page.state.review.review) {
      const confirmed = await page.host.confirm({
        title: globalThis.t.text("risk.close.review-confirm-title"),
        body: globalThis.t.text("risk.close.review-confirm-body"),
        confirmLabel: globalThis.t.text("risk.close.review-confirm-action"),
        cancelLabel: globalThis.t.text("risk.action.cancel"),
        tone: "danger",
      });
      if (!confirmed || !page.scope.alive || page.state.recordEpoch !== epoch) { page.render(); return; }
    }
  }
  const answer = await write<{ risk: RiskRecord; review_left?: { task_id: string | null } }>(page, "risk.status.set",
    { risk_id: risk.risk_id, status });
  if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
  if (!answer) { page.render(); return; }
  await reread(page, globalThis.t.text("risk.record.status-set", { status: statusLabel(status) }));
  // Closing deletes the review; when Schedule could not be reached, the task is left and the person is told.
  // `task_id: null` means the delete could not even read the review; the person still needs to look in Schedule.
  if (answer.review_left) page.toast(globalThis.t.text("risk.review.left"), true);
  await loadReview(page);
}

async function schedule(page: RiskPage, form: HTMLFormElement, submitter: HTMLElement | null): Promise<void> {
  const risk = page.state.record?.risk;
  if (!risk) return;
  const epoch = page.state.recordEpoch;
  const days = (submitter as HTMLButtonElement | null)?.value ?? "custom";
  let at: string | null;
  if (days === "custom") {
    const typed = form.elements.namedItem("time") as HTMLInputElement | null;
    const time = clock(typed?.value ?? "");
    if (!page.state.reviewPick?.day) { page.toast(globalThis.t.text("risk.review.pick-day"), true); return; }
    if (!time) { page.toast(globalThis.t.text("risk.review.time-invalid"), true); typed?.focus(); return; }
    at = customAt(page.state.reviewPick.day, time);
    // Today at a time already gone by: said here, as Schedule would refuse it.
    if (at && Date.parse(at) <= Date.now()) { page.toast(globalThis.t.text("risk.review.time-past"), true); typed?.focus(); return; }
  } else at = reviewAt(Number(days));
  if (!at) { page.toast(globalThis.t.text("risk.review.pick-time"), true); return; }
  const focus = ((form.elements.namedItem("focus") as HTMLInputElement | null)?.value ?? "").trim();
  const answer = await write<{ review: RiskReview }>(page, "risk.review.schedule", { risk_id: risk.risk_id, at, ...(focus ? { focus } : {}) });
  if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
  if (!answer) { page.render(); return; }
  page.state.review = { state: "ok", review: answer.review };
  page.state.pop = "";
  page.state.reviewPick = null;
  page.toast(answer.review.state === "scheduled" ? globalThis.t.text("risk.review.scheduled-at", { when: globalThis.format.date(at, "datetime") }) : globalThis.t.text(answer.review.state === "paused" ? "risk.review.paused" : "risk.review.done"));
  page.render();
}

async function reviewCommand(page: RiskPage, capability: "risk.review.enabled" | "risk.review.cancel", input: Record<string, unknown>): Promise<void> {
  const risk = page.state.record?.risk;
  if (!risk) return;
  const epoch = page.state.recordEpoch;
  const answer = await write<{ review?: RiskReview; cancelled?: boolean }>(page, capability, { risk_id: risk.risk_id, ...input });
  if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
  if (!answer) { page.render(); return; }
  if (capability === "risk.review.cancel") page.toast(globalThis.t.text("risk.review.cancelled"));
  await loadReview(page, "record");
}

function searchLinks(page: RiskPage, search: string, filter = false): void {
  clearTimeout(page.searchTimer);
  page.searchTimer = undefined;
  const seq = ++page.searchSeq;
  const list = page.body.querySelector<HTMLElement>(filter ? '[data-rk-found="linked"]' : "[data-rk-found]");
  if (!list) return;
  const query = search.trim();
  list.replaceChildren();
  if (!query) return;
  const kinds = filter ? [...new Set(page.state.rows.flatMap(row => row.links.map(link => link.kind)))].filter(kind => page.host.surfaceFor(kind)) : undefined;
  if (kinds && !kinds.length) { list.textContent = globalThis.t.text("risk.filter.no-kind"); return; }
  const current = () => page.scope.alive && seq === page.searchSeq && list.isConnected;
  const read = async (cursor: string | null, button?: HTMLButtonElement): Promise<void> => {
    if (!current()) return;
    if (button) button.disabled = true;
    try {
      const result = await page.call<Page<Candidate>>("risk.links.find", { query, kinds, cursor, page_size: 8 });
      if (!current()) return;
      button?.parentElement?.remove();
      const linked = page.state.record?.links;
      for (const item of result.items) {
        if (!filter && item.kind === "risk" && item.id === page.state.record?.risk.risk_id) continue;
        const disabled = !filter && linked?.some(link => link.subject.kind === item.kind && link.subject.id === item.id);
        // One already linked stays in the list, stepped back and not chosen again.
        list.insertAdjacentHTML("beforeend", `<li class="rk-found__item" role="button" tabindex="0" data-rk-act="${filter ? "set-linked" : "link"}"
          data-rk-value="${esc(item.kind + "\n" + item.id)}" data-rk-label="${esc(item.label)}"${disabled ? ' aria-disabled="true" data-dimmed' : ""}><span><strong>${esc(item.label)}</strong><small>${esc(filter ? item.plugin_title : item.snippet || item.plugin_title)}</small></span></li>`);
      }
      if (result.next_cursor !== null) {
        const row = document.createElement("li"), more = document.createElement("button");
        more.type = "button"; more.className = "mw-btn mw-btn--ghost"; more.textContent = globalThis.t.text("risk.overview.more");
        more.addEventListener("click", () => page.run(() => read(result.next_cursor, more)), { signal: page.scope.signal });
        row.append(more); list.append(row);
      } else if (!list.childElementCount) list.textContent = globalThis.t.text(filter ? "risk.filter.no-object" : "risk.record.nothing-found");
    } catch (error) {
      if (!current() || isAbort(error)) return;
      if (button) { button.disabled = false; page.failure(error); }
      else molisWorkRequest.show(list, error, failureWords(page, error, globalThis.t.text("risk.error.failed")), { retry: () => {
        if (current()) { list.replaceChildren(); page.run(() => read(cursor)); }
      } });
    }
  };
  page.searchTimer = setTimeout(() => { page.searchTimer = undefined; page.run(() => read(null)); }, 200);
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
      page.draft = blankDraft();
      state.view = "new";
      page.render();
      page.body.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
      return;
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
      if (form) readDraft(page, form);
      page.draft = { ...page.draft, [action === "draft-impact" ? "impact" : "likelihood"]: value as RiskLevel };
      page.render();
      return;
    }
    case "edit": if (risk) { page.draft = draftOf(risk); state.editing = true; page.render(); page.body.querySelector<HTMLInputElement>('input[name="title"]')?.focus(); } return;
    case "cancel-edit": state.editing = false; page.render(); return;
    case "pop":
      state.pop = state.pop === value ? "" : value as typeof state.pop;
      state.reviewPick = state.pop === "review" ? reviewPick(state.review?.state === "ok" ? state.review.review : null) : null;
      page.render();
      // A popover opened near the foot of the page is scrolled into view rather than left under its edge.
      if (state.pop) page.body.querySelector(".rk-anchor .rk-pop")?.scrollIntoView({ block: "nearest" });
      return;
    case "set-status": state.pop = ""; await setStatus(page, value as RiskStatus); return;
    case "unlink": if (risk) { const answer = await write(page, "risk.links.remove", { risk_id: risk.risk_id, subject: subjectOf(value) }); if (answer) await reread(page); else page.render(); } return;
    case "link": if (risk && element.getAttribute("aria-disabled") !== "true") { const answer = await write(page, "risk.links.add", { risk_id: risk.risk_id, subject: subjectOf(value) }); if (answer) await reread(page, globalThis.t.text("risk.record.linked")); else page.render(); } return;
    case "expand": if (risk) page.host.openItem(RISK_PLUGIN_ID, risk.risk_id, risk.title); return;
    case "review-enabled": await reviewCommand(page, "risk.review.enabled", { enabled: value === "true" }); return;
    case "review-cancel": {
      const epoch = state.recordEpoch;
      const confirmed = await page.host.confirm({
        title: globalThis.t.text("risk.review.cancel-confirm-title"),
        body: globalThis.t.text("risk.review.cancel-confirm-body"),
        confirmLabel: globalThis.t.text("risk.review.cancel-confirm-action"),
        cancelLabel: globalThis.t.text("risk.action.cancel"),
        tone: "danger",
      });
      if (!confirmed || !page.scope.alive || state.recordEpoch !== epoch) return;
      await reviewCommand(page, "risk.review.cancel", {});
      return;
    }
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

/** The review picker's calendar is redrawn in place, so what is typed in the rest of the popover stays as it is. */
function repaintCalendar(page: RiskPage, pick: ReviewPick, focus?: string): void {
  const calendar = page.body.querySelector<HTMLElement>("[data-rk-calendar]");
  if (!calendar) return;
  calendar.outerHTML = reviewCalendar(pick);
  const next = page.body.querySelector<HTMLElement>("[data-rk-calendar]");
  if (!next) return;
  settleCalendar(next, pick);
  const day = focus ? next.querySelector<HTMLButtonElement>(`td[data-date="${CSS.escape(focus)}"] .mw-calendar__day`) : null;
  if (!day) return;
  for (const other of next.querySelectorAll<HTMLButtonElement>(".mw-calendar__day")) other.tabIndex = other === day ? 0 : -1;
  day.focus();
}

/** A click in the calendar: a month back or forward, or a day picked (a day of the next or last month shows that month). */
function onCalendar(page: RiskPage, target: Element): void {
  const pick = page.state.reviewPick;
  if (!pick) return;
  const step = target.closest<HTMLElement>("[data-calendar-step]");
  if (step) {
    const to = new Date(pick.year, pick.month + Number(step.dataset.calendarStep), 1);
    Object.assign(pick, { year: to.getFullYear(), month: to.getMonth() });
    repaintCalendar(page, pick);
    page.body.querySelector<HTMLElement>(`[data-rk-calendar] [data-calendar-step="${step.dataset.calendarStep === "1" ? "1" : "-1"}"]`)?.focus();
    return;
  }
  const button = target.closest<HTMLButtonElement>(".mw-calendar__day"), day = button?.closest<HTMLElement>("td[data-date]")?.dataset.date;
  if (!button || button.disabled || !day) return;
  Object.assign(pick, stepDay(day, 0));
  repaintCalendar(page, pick, day);
}

/**
 * Arrow keys walk the days (a week up or down), into the month before or after as they need to; the day reached takes the Tab stop.
 * A day gone by is not walked onto. With a modifier held the key is not the calendar's.
 */
function onCalendarKey(page: RiskPage, key: KeyboardEvent): boolean {
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  const pick = page.state.reviewPick, from = (key.target as Element).closest<HTMLElement>("[data-rk-calendar] td[data-date]")?.dataset.date;
  if (!pick || !from || !(key.key in steps) || key.altKey || key.ctrlKey || key.metaKey || key.shiftKey) return false;
  key.preventDefault();
  const to = stepDay(from, steps[key.key]!);
  if (pastDay(to.day)) return true;
  const shown = page.body.querySelector<HTMLButtonElement>(`[data-rk-calendar] td[data-date="${CSS.escape(to.day)}"]:not(.mw-calendar__outside) .mw-calendar__day`);
  if (shown) {
    for (const day of page.body.querySelectorAll<HTMLButtonElement>("[data-rk-calendar] .mw-calendar__day")) day.tabIndex = day === shown ? 0 : -1;
    shown.focus();
    return true;
  }
  Object.assign(pick, { year: to.year, month: to.month });
  repaintCalendar(page, pick, to.day);
  return true;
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
  // An open risk is read again as it is, its edit left open; anything else (a risk that may have been recorded) is looked for in the
  // overview, where it would be. The draft of a new risk stays until the person records it.
  page.recheck = async () => {
    if (page.state.view === "record" && page.state.record) { await reread(page); return; }
    page.state.view = "overview";
    await loadOverview(page);
  };
  scope.listen(body, "click", event => {
    const target = event.target as Element;
    if (target.closest("[data-rk-calendar]")) { event.preventDefault(); onCalendar(page, target); return; }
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
  const ime = createImeGuard();
  ime.bind(body, scope.signal);
  scope.listen(body, "keydown", event => {
    const key = event as KeyboardEvent;
    const target = key.target as HTMLElement;
    if ((key.key === "Enter" || key.key === " ") && target.matches("[data-rk-open], li[data-rk-act]")) { key.preventDefault(); target.click(); return; }
    if (onCalendarKey(page, key)) return;
    if (ime.isActive(key)) return;
    // Enter in the picker's fields submits the picked day and time: the form's default button is its first preset, which it is not.
    if (key.key === "Enter" && target.matches("[data-rk-form=review] input")) {
      key.preventDefault();
      const form = target.closest<HTMLFormElement>("form");
      form?.requestSubmit(form.querySelector<HTMLButtonElement>("button[value=custom]"));
      return;
    }
    if (key.key === "Escape" && page.state.pop) {
      // The popover closes and the focus goes back to what opened it.
      key.preventDefault();
      const was = page.state.pop;
      Object.assign(page.state, { pop: "", reviewPick: null });
      page.render();
      page.body.querySelector<HTMLElement>(was === "linked" ? "[data-rk-act=pick-linked]" : `[data-rk-act=pop][data-rk-value="${was}"]`)?.focus();
    }
    else if (key.key === "Escape" && page.state.editing) { key.preventDefault(); page.state.editing = false; page.render(); }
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
    else if ((kind === "new" || kind === "edit") && target.form) readDraft(page, target.form);
    else if (kind === "note" && target.name === "note") page.state.noteDraft = target.value;
    else if (kind === "review" && target.name === "time" && page.state.reviewPick) page.state.reviewPick.time = target.value;
  });
  scope.listen(body, "submit", event => onSubmit(page, event as SubmitEvent));
  scope.listen(root, "molis-work:select-item", event => onSelectItem(page, event));
  scope.own(() => {
    page.linkSlots?.dispose();
    page.linkSlots = null;
    leaveNote(page);
    clearTimeout(page.searchTimer);
    page.searchTimer = undefined;
  });
  if (page.side) { page.state.view = "idle"; page.render(); }
  else page.run(() => loadOverview(page));
  if (host.onRefresh) scope.own(host.onRefresh(async ({ target, signal }) => {
    const { state } = page;
    if (state.view === "overview") await loadOverview(page, false, signal);
    else if (state.view === "record" && !state.editing && !state.pop && !state.busy && state.recordId
      && (!target?.subjects?.length || target.subjects.some(subject => subject.kind === "risk" && subject.id === state.recordId))) {
      await openRecord(page, state.recordId, { refresh: signal });
    }
  }));
}
