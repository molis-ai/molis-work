import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { UI_HOST_CLIENT_CODES, type UiFailureSteps, type UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { afterPress, codeOf, createFailureToast, createImeGuard, isAbort, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DraftStore, formDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { escapeHtml as esc, mountPluginStage, renderEmpty } from "@molis-ai/molis-work-plugin-sdk/ui";
import { RISK_PAGE_SIZE, RISK_PLUGIN_ID } from "../model.js";
import { blankDraft, changes, clock, customAt, draftOf, linkedKinds, pastDay, readDraft, renderDraftForm, renderOverview,
  renderRecord, renderReview, reviewAt, reviewCalendar, reviewLabel, reviewPick, settleCalendar, statusLabel, stepDay,
  type ReviewPick, type RiskDraft, type RiskEvent, type RiskHost, type RiskLevel, type RiskLink, type RiskPage,
  type RiskPageState, type RiskRecord, type RiskReview, type RiskRow, type RiskStatus, type RiskStatusSet } from "./views.js";

/**
 * The risk page (specs/risk-plugin/implementation.md §4.1): the overview, one risk's record and the new-risk form on the stage; one risk,
 * compact, in the side panel. Every write goes through the risk's own actions and the page reads the record again from its answer.
 */

/** The style sheet, minified: the package's build script defines it (`--define:RISK_CSS`, from src/styles.ts). */
declare const RISK_CSS: string;

type RecordAnswer = { risk: RiskRecord; links: RiskLink[]; events: RiskEvent[] };
type ReviewAnswer = { state: "ok" | "unavailable"; review: RiskReview | null };
type Candidate = { kind: string; id: string; label: string; plugin_title: string; snippet: string };

const RISK_CAPABILITIES = new Set([
  "risk.list", "risk.get", "risk.create", "risk.update", "risk.status.set", "risk.status.restore", "risk.links.add", "risk.links.remove",
  "risk.notes.add", "risk.review.get", "risk.review.schedule", "risk.review.enabled", "risk.review.cancel", "risk.links.find",
]);
const POP_FOCUS = { link: "#rk-link-query", linked: "#rk-linked-query", review: "#rk-review-focus" } as const;
/** Refused for who may do it: an action's forbidden kind (packages/contracts/src/platform/action-errors.ts) answers 403 with an
 * `actions.` code. A 403 of the Host's own or a session that is not signed in or not this Home's is not about this person and this risk. */
const SESSION_REFUSALS = new Set(["actions.unauthenticated", "actions.home_mismatch"]);

const isPermission = (error: unknown) => {
  const status = statusOf(error), code = codeOf(error);
  return status === 403 && typeof code === "string" && code.startsWith("actions.") && !SESSION_REFUSALS.has(code);
};
const failureWords = (page: RiskPage, error: unknown, fallback: string) => {
  const status = statusOf(error), code = codeOf(error);
  return page.host.readRefusal(status ?? 0, code) || (status === 0 ? globalThis.t.text("risk.error.no-answer") : fallback);
};
const subjectOf = (value: string) => { const [kind = "", id = ""] = value.split("\n"); return { kind, id }; };

function initialState(): RiskPageState {
  return { view: "overview", filter: { status: "open", impact: "", owner_name: "", linked: "", linkedSubject: null, linkedLabel: "" }, rows: [], anyClosed: false, owners: [], next: null, overviewError: null,
    loading: true, record: null, recordError: null, review: null, reviewError: null, recordId: "", editing: false, pop: "", reviewPick: null, busy: false,
    overviewEpoch: 0, recordEpoch: 0, noteDraft: "" };
}

/** The overview and the compact record each own one frame and one draft store. */
function riskPage(host: RiskHost, render: (page: RiskPage, refresh?: boolean) => void): RiskPage | null {
  const { root, side } = host;
  const scope = host.mountPluginClient(root);
  if (!scope) return null;
  if (side) root.dataset.riskSide = "";
  mountPluginStage(root, {
    dataset: "risk", label: globalThis.t.text("risk.view.overview"),
    body: `<div class="rk mw-layout-primitives" data-risk-body aria-live="polite"><p class="mw-loading rk-loading" role="status" aria-busy="true">${globalThis.t("risk.overview.loading")}</p></div>`,
  });
  const body = root.querySelector<HTMLElement>("[data-risk-body]")!;
  const style = document.createElement("style");
  style.textContent = RISK_CSS;
  root.appendChild(style);
  scope.own(() => { style.remove(); });
  const failureToast = createFailureToast(root, scope);
  // What waits for a press to end is drawn once, from the state as it is then.
  const settled = afterPress(target => body.contains(target), scope.signal);
  const due = { page: false, all: false };
  const drawDue = () => {
    const part = due.page ? render : updateReviewSection, refresh = !due.all;
    due.page = due.all = false;
    if (scope.alive) part(page, refresh);
  };
  const ask = (whole: boolean, refresh = false) => { due.page ||= whole; due.all ||= !refresh; settled(drawDue); };
  const page: RiskPage = {
    host, scope, root, body, side, state: initialState(), drafts: new DraftStore(host.drafts), note: null, form: null, formKey: "", levels: new Map(), attempts: new Map(),
    draft: blankDraft(), linkSlots: null, drawn: "", searchTimer: undefined, searchSeq: 0,
    settled, render: refresh => ask(true, refresh), renderReview: refresh => ask(false, refresh),
    async call<O>(capability: string, input: unknown): Promise<O> {
      if (!RISK_CAPABILITIES.has(capability)) throw new Error(`unknown action ${capability}`);
      try { return await host.invokeAction<O>({ capability_id: capability }, input); }
      catch (error) {
        const failure = error as Partial<UiRequestFailure> & { details?: Record<string, unknown> };
        const details = (failure.body as { details?: Record<string, unknown> } | undefined)?.details;
        if (details) Object.assign(failure, { details });
        throw error;
      }
    },
    // The workbench's one toast queue (UXP-02): its timing, its place clear of the input, and a failure kept as an alert.
    toast(message: string, failed = false, undo?: () => void) {
      if (!scope.alive) return;
      host.showToast?.(message, { tone: failed ? "error" : "success", ...(undo ? { undo } : {}) });
    },
    failure(error: unknown, steps?: UiFailureSteps) {
      if (!scope.alive) return;
      failureToast(error, failureWords(page, error, globalThis.t.text("risk.error.failed")), steps);
    },
    run(work: () => Promise<unknown>) {
      void Promise.resolve().then(work).catch((error: unknown) => {
        if (!scope.alive || isAbort(error)) return;
        page.state.busy = false;
        // A write whose outcome is not known is checked by reading the page again, never by doing it again.
        const recheck = page.recheck;
        page.failure(error, recheck ? { check_result: () => page.run(recheck) } : undefined);
        page.render();
      });
    },
  };
  return page;
}

// --- Rendering & focus --------------------------------------------------------------------------------------------------------

function settleShownCalendar(page: RiskPage): void {
  const calendar = page.body.querySelector<HTMLElement>("[data-rk-calendar]");
  if (calendar && page.state.reviewPick) settleCalendar(calendar, page.state.reviewPick);
}

function focusCalendarDay(calendar: ParentNode, target: HTMLButtonElement): void {
  for (const day of calendar.querySelectorAll<HTMLButtonElement>(".mw-calendar__day")) day.tabIndex = day === target ? 0 : -1;
  target.focus();
}

// invokeAction uses POST even for queries. Only a lost read can be repeated without checking for a write.
function readFailure(error: unknown): unknown {
  return statusOf(error) === 0 && codeOf(error) === UI_HOST_CLIENT_CODES.outcomeUnknown ? { recovery: "retry" } : error;
}

function showReadFailure(page: RiskPage): void {
  for (const alert of page.body.querySelectorAll<HTMLElement>("[data-rk-failure]")) showFailureIn(page, alert);
}

function showFailureIn(page: RiskPage, alert: HTMLElement): void {
  const { state } = page, part = alert.dataset.rkFailure;
  const failure = part === "overview" ? state.overviewError : part === "record" ? state.recordError : state.reviewError;
  if (!failure) return;
  const words = document.createElement("p");
  alert.append(words);
  const fallback = part === "overview" ? globalThis.t.text("risk.overview.failed-body")
    : part === "record" && statusOf(failure.error) === 404 ? globalThis.t.text("risk.record.missing") : globalThis.t.text("risk.error.failed");
  molisWorkRequest.show(words, readFailure(failure.error), failureWords(page, failure.error, fallback), { retry: () => page.run(async () => {
    if (!alert.isConnected) return;
    if (part === "overview") await loadOverview(page);
    else if (part === "record") {
      if (!state.record) await openRecord(page, state.recordId);
      else if (await reread(page)) await loadReview(page);
    } else { state.reviewError = null; page.renderReview(); await loadReview(page); }
  }) });
}

/** Each linked object is drawn by the shell as its owner presents it (or says it is gone); the page holds only kind and id. */
function placeLinks(page: RiskPage): void {
  if (!page.scope.alive) return;
  const slots = [...page.body.querySelectorAll<HTMLElement>("[data-rk-link-slot]")];
  if (!slots.length) return;
  const held = slots.map(element => page.host.view.surfaceSlot(element, {
    slot_id: "risk.links", subjects: [{ kind: element.dataset.kind ?? "", id: element.dataset.id ?? "" }],
  }));
  page.linkSlots = { dispose: () => { for (const slot of held) slot.dispose(); } };
}

const markupOf = (page: RiskPage): string => page.state.view === "overview" ? renderOverview(page) : page.state.view === "new" ? renderDraftForm(page, "new")
  : page.state.view === "idle" ? renderEmpty({ icon: "shield", title: globalThis.t.text("risk.side.idle"), body: globalThis.t.text("risk.side.idle-body") }) : renderRecord(page);

/** A background `refresh` that read nothing new leaves the page as it is: a press under way still ends on the control it began on. */
function draw(page: RiskPage, refresh = false): void {
  if (!page.scope.alive) return;
  const { state, body } = page, html = markupOf(page);
  // A failure's own words are not part of the markup, so a page that shows one is always drawn again.
  if (refresh && html === page.drawn && !body.querySelector("[data-rk-failure]")) return;
  page.drawn = html;
  const active = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
  const focused = active?.dataset.rkFocus ?? null;
  const activeField = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
    ? { form: active.form?.dataset.rkForm ?? "", name: active.name, start: active.selectionStart, end: active.selectionEnd } : null;
  page.linkSlots?.dispose();
  page.linkSlots = null;
  body.innerHTML = html;
  showReadFailure(page);
  placeLinks(page);
  settleShownCalendar(page);
  const popFocus = state.pop && state.pop !== "status" ? POP_FOCUS[state.pop] : null;
  if (popFocus) body.querySelector<HTMLElement>(popFocus)?.focus();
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

function updateReviewSection(page: RiskPage, refresh = false): void {
  if (!page.scope.alive) return;
  const html = markupOf(page);
  if (refresh && html === page.drawn && !page.body.querySelector("[data-rk-failure]")) return;
  const section = page.body.querySelector("[data-rk-section=review]"), record = page.state.record;
  if (!section || !record) return;
  page.drawn = html;
  section.outerHTML = renderReview(page, record.risk);
  const failure = page.body.querySelector<HTMLElement>('[data-rk-failure="review"]');
  if (failure) showFailureIn(page, failure);
  settleShownCalendar(page);
}

// --- Reads --------------------------------------------------------------------------------------------------------------------

async function loadOverview(page: RiskPage, more = false, refresh?: AbortSignal): Promise<void> {
  const { state } = page, epoch = ++state.overviewEpoch;
  const current = () => !refresh?.aborted && page.scope.alive && state.overviewEpoch === epoch && state.view === "overview";
  const { status, impact, owner_name, linked, linkedSubject } = state.filter;
  state.loading = !more && !refresh;
  if (state.loading) page.render();
  try {
    const answer = await page.call<Page<RiskRow> & { owners: string[] }>("risk.list", {
      status, page_size: refresh ? Math.max(RISK_PAGE_SIZE, state.rows.length) : RISK_PAGE_SIZE,
      ...(impact ? { impact } : {}), ...(owner_name ? { owner_name } : {}),
      ...(linkedSubject ? { linked: linkedSubject } : linked ? { unlinked: linked === "none" } : {}),
      ...(more && state.next ? { cursor: state.next } : {}) });
    if (!current()) return;
    // No open risk under the default view is not no risk: a project whose risks are all closed still reaches them (RISK-04).
    const anyClosed = !more && !answer.items.length && status === "open" && !impact && !owner_name && !linked && !linkedSubject
      ? (await page.call<Page<RiskRow>>("risk.list", { status: "closed", page_size: 1 })).items.length > 0 : false;
    if (!current()) return;
    if (more) {
      const known = new Set(state.rows.map(row => row.risk_id));
      state.rows.push(...answer.items.filter(row => !known.has(row.risk_id)));
    } else state.rows = [...answer.items];
    Object.assign(state, { owners: answer.owners, next: answer.next_cursor, anyClosed, overviewError: null });
  } catch (error) {
    if (!current()) return;
    if (more) throw error;
    // Not read is not none: the page says it could not read, never that there are no risks.
    state.overviewError = { error };
  } finally {
    if (state.overviewEpoch === epoch) state.loading = false;
  }
  if (current()) page.render(Boolean(refresh));
}

function unreadable(page: RiskPage, riskId: string, error: unknown): boolean {
  const status = statusOf(error);
  if (status !== 403 && status !== 404) return status === 401;
  // The workbench must neither name nor carry an inaccessible item.
  page.root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: riskId } }));
  return true;
}

async function openRecord(page: RiskPage, riskId: string, options: { quiet?: boolean; refresh?: AbortSignal; created?: RiskRecord; editCreated?: boolean } = {}): Promise<void> {
  const { state } = page;
  leaveForm(page);
  const same = state.record?.risk.risk_id === riskId;
  if (!same) leaveNote(page);
  state.overviewEpoch += 1;
  const epoch = ++state.recordEpoch;
  const current = () => !options.refresh?.aborted && page.scope.alive && state.recordEpoch === epoch && state.view === "record"
    && (!options.refresh || (!state.editing && !state.pop && !state.busy));
  Object.assign(state, { view: "record", recordError: null, editing: false, pop: "",
    ...(same ? {} : { record: null, review: null, reviewError: null, noteDraft: "" }), recordId: riskId });
  page.render(Boolean(options.refresh));
  try {
    const answer = await page.call<RecordAnswer>("risk.get", { risk_id: riskId });
    if (!current()) return;
    state.record = answer;
  } catch (error) {
    if (!current()) return;
    const missing = unreadable(page, riskId, error);
    if (options.quiet && statusOf(error) === 404) { state.view = "overview"; void loadOverview(page); return; }
    state.recordError = { error };
    state.record = options.created && !missing ? { risk: options.created, links: [], events: [] } : null;
    if (!state.record) { page.render(Boolean(options.refresh)); return; }
  }
  page.render(Boolean(options.refresh));
  // The draft goes into the form just drawn.
  page.settled(() => {
    if (!current()) return;
    keepNote(page, riskId, current, Boolean(options.refresh));
    if (options.editCreated) { state.editing = true; openForm(page, "edit", `edit:${riskId}`); }
  });
  await loadReview(page, "review", epoch, options.refresh);
}

async function loadReview(page: RiskPage, region: "review" | "record" = "review", expectedEpoch = page.state.recordEpoch, signal?: AbortSignal): Promise<void> {
  const { state } = page, riskId = state.record?.risk.risk_id;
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
  else page.renderReview(Boolean(signal));
  const result = state.review?.state === "ok" ? state.review.review?.result : null;
  if (before && result && result.at !== before.result?.at) page.settled(() => {
    const target = page.body.querySelector("[data-rk-section=review] [data-rk-result]");
    if (target) window.molisCraft?.land(target);
  });
}

// --- Writes & drafts ----------------------------------------------------------------------------------------------------------

/** A write refused for who-may-write reasons is said once for that write; the page stays as it was, and the next try is the person's (spec slimming §5.4). */
async function write<O>(page: RiskPage, capability: string, input: unknown): Promise<O | null> {
  const epoch = page.state.recordEpoch;
  page.state.busy = true;
  page.render();
  try { return await page.call<O>(capability, input); }
  catch (error) {
    if (isPermission(error)) { page.failure(error); return null; }
    throw error;
  } finally {
    page.state.busy = false;
    if (page.scope.alive && page.state.recordEpoch !== epoch) page.render(true);
  }
}

async function submitEntry<O>(page: RiskPage, key: string, action: "risk.create" | "risk.notes.add", input: object) {
  const pending = page.attempts.get(key) ?? new Map<string, string>();
  const fields = JSON.stringify(input), request_id = pending.get(fields) ?? crypto.randomUUID();
  pending.set(fields, request_id);
  page.attempts.set(key, pending);
  const answer = await write<O>(page, action, { ...input, request_id });
  if (answer && page.attempts.get(key) === pending) page.attempts.delete(key);
  return answer;
}

async function writeOnRecord<O>(page: RiskPage, capability: string, input: unknown): Promise<O | null> {
  const epoch = page.state.recordEpoch;
  const answer = await write<O>(page, capability, input);
  if (!page.scope.alive || page.state.recordEpoch !== epoch) return null;
  if (!answer) page.render();
  return answer;
}

/** Keep a confirmed write visible when only the subsequent read failed. Return whether this record is still open. */
async function reread(page: RiskPage): Promise<boolean> {
  const { state } = page, riskId = state.record?.risk.risk_id;
  if (!riskId) return false;
  const epoch = ++state.recordEpoch;
  const current = () => page.scope.alive && state.recordEpoch === epoch && state.view === "record";
  try {
    const answer = await page.call<RecordAnswer>("risk.get", { risk_id: riskId });
    if (!current()) return false;
    state.record = answer;
    state.recordError = null;
  } catch (error) {
    if (!current() || isAbort(error)) return false;
    if (unreadable(page, riskId, error)) {
      leaveRecord(page);
      state.record = null;
      state.editing = false;
    }
    state.recordError = { error };
  }
  page.render();
  return state.record !== null;
}

function checkedDraft(page: RiskPage, form: HTMLFormElement): RiskDraft | null {
  const draft = readDraft(page, form);
  if (draft.title.trim() && draft.statement.trim()) return draft;
  page.toast(globalThis.t.text("risk.form.required"), true);
  return null;
}

const confirmDanger = (page: RiskPage, title: string, body: string, confirmLabel: string) =>
  page.host.confirm({ title, body, confirmLabel, cancelLabel: globalThis.t.text("risk.action.cancel"), tone: "danger" });

const TEXT_FIELDS = ["title", "statement", "treatment", "owner_name"] as const;

/** The saved words are now the baseline, even if the person changed back to an earlier value while waiting. The form
 * they sent may already be off screen. Bind an independent copy for the SDK to carry those later edits on this risk. */
function keepFurtherEdits(page: RiskPage, form: HTMLFormElement, saved: RiskRecord): void {
  const copy = form.cloneNode(true) as HTMLFormElement, key = `edit:${saved.risk_id}`;
  const fill = (values: RiskDraft) => {
    for (const name of TEXT_FIELDS)
      (copy.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement).value = values[name];
  };
  fill(draftOf(saved));
  const edit = formDraft(page.drafts, key, copy);
  fill(page.draft);
  edit.save();
  edit.stop();
}

async function saveForm(page: RiskPage, form: HTMLFormElement, kind: "new" | "edit"): Promise<void> {
  const { state, form: submitted, formKey } = page;
  const draft = checkedDraft(page, form);
  if (!draft || !submitted) return;
  const record = kind === "edit" ? state.record : null;
  if (kind === "edit" && !record) return;
  const changed = record ? changes(record.risk, draft) : null;
  if (changed && !Object.keys(changed).length) { void forget(page); closeEdit(page); return; }
  const answer = record
    ? await write<{ risk: RiskRecord }>(page, "risk.update", { risk_id: record.risk.risk_id, ...changed })
    : await submitEntry<{ risk: RiskRecord }>(page, formKey, "risk.create", { title: draft.title, statement: draft.statement, impact: draft.impact,
      likelihood: draft.likelihood, ...(draft.treatment.trim() ? { treatment: draft.treatment } : {}), ...(draft.owner_name.trim() ? { owner_name: draft.owner_name } : {}) });
  if (!page.scope.alive) return;
  if (!answer) { page.render(); return; }
  const active = page.form === submitted;
  if (active) void forget(page);
  else { page.levels.delete(formKey); void submitted.clear(); }
  // Bring forward only fields edited since submit. Other fields may have changed in another view.
  const edits = draftOf(answer.risk);
  for (const name of TEXT_FIELDS) if (page.draft[name] !== draft[name]) edits[name] = page.draft[name];
  const later = Object.keys(changes(answer.risk, edits)).length > 0;
  if (later) { page.draft = edits; keepFurtherEdits(page, form, answer.risk); }
  if (state.record === record && record) record.risk = answer.risk;
  page.toast(globalThis.t.text(later ? "risk.form.further-edits" : record ? "risk.record.saved" : "risk.form.recorded"));
  if (!active) { page.render(); return; }
  if (record) {
    state.editing = later;
    if (later) page.form = formDraft(page.drafts, formKey, page.body, { form: 'form[data-rk-form="edit"]' });
    page.render();
    await reread(page);
  } else {
    if (!later) page.draft = blankDraft();
    await openRecord(page, answer.risk.risk_id, { created: answer.risk, editCreated: later });
  }
}

async function setStatus(page: RiskPage, status: RiskStatus): Promise<void> {
  const risk = page.state.record?.risk;
  if (!risk || risk.status === status) { page.state.pop = ""; page.render(); return; }
  const answer = await write<RiskStatusSet>(page, "risk.status.set", { risk_id: risk.risk_id, status });
  if (!page.scope.alive) return;
  if (!answer) { page.render(); return; }
  const refresh = async (saved: RiskRecord) => {
    const { state } = page;
    if (state.view === "overview") { await loadOverview(page); return; }
    if (state.view !== "record" || state.record?.risk.risk_id !== saved.risk_id) { page.render(true); return; }
    if (saved.revision >= state.record.risk.revision) {
      if (state.editing && saved.status === "closed") { leaveForm(page); state.editing = false; }
      state.record.risk = saved;
    }
    state.review = null;
    state.reviewError = null;
    page.render();
    // Opening the record while closed mounted no note form. Reopening it brings its pending draft back.
    if (!page.note && state.record.risk.status !== "closed") {
      const current = () => page.scope.alive && state.view === "record" && state.record?.risk.risk_id === saved.risk_id;
      page.settled(() => { if (current()) keepNote(page, saved.risk_id, current, false); });
    }
    if (await reread(page)) await loadReview(page);
  };
  let undone = false;
  const undo = () => {
    if (undone || !page.scope.alive) return;
    undone = true;
    page.run(async () => {
      const restored = await write<RiskStatusSet>(page, "risk.status.restore", {
        risk_id: risk.risk_id,
        status: answer.previous_status,
        resume_review: answer.review_paused,
      });
      if (!page.scope.alive) return;
      if (!restored) { page.render(); return; }
      const message = restored.review_left ? globalThis.t.text("risk.review.resume-failed")
        : globalThis.t.text("risk.record.status-set", { status: statusLabel(restored.risk.status) });
      page.toast(message, Boolean(restored.review_left));
      await refresh(restored.risk);
    });
  };
  // A failed refresh must never take the warning or Undo away.
  page.toast(answer.review_left ? globalThis.t.text("risk.review.left")
    : globalThis.t.text("risk.record.status-set", { status: statusLabel(answer.risk.status) }), Boolean(answer.review_left), undo);
  await refresh(answer.risk);
}

const reviewChanged = (pick: ReviewPick, before: Partial<ReviewPick>) =>
  pick.day !== before.day || pick.time !== before.time || pick.focus !== before.focus;

async function schedule(page: RiskPage, form: HTMLFormElement, submitter: HTMLElement | null): Promise<void> {
  const risk = page.state.record?.risk;
  if (!risk) return;
  const days = (submitter as HTMLButtonElement | null)?.value ?? "custom";
  let at: string | null;
  if (days === "custom") {
    const typed = form.elements.namedItem("time") as HTMLInputElement | null, time = clock(typed?.value ?? "");
    if (!page.state.reviewPick?.day) { page.toast(globalThis.t.text("risk.review.pick-day"), true); return; }
    if (!time) { page.toast(globalThis.t.text("risk.review.time-invalid"), true); typed?.focus(); return; }
    at = customAt(page.state.reviewPick.day, time, page.state.review?.review?.at);
    // Today at a time already gone by: said here, as Schedule would refuse it.
    if (at && Date.parse(at) <= Date.now()) { page.toast(globalThis.t.text("risk.review.time-past"), true); typed?.focus(); return; }
  } else at = reviewAt(Number(days));
  if (!at) { page.toast(globalThis.t.text("risk.review.pick-time"), true); return; }
  const pick = page.state.reviewPick, selected = { ...pick }, focus = pick?.focus.trim();
  const answer = await writeOnRecord<{ review: RiskReview }>(page, "risk.review.schedule", { risk_id: risk.risk_id, at, ...(focus ? { focus } : {}) });
  if (!answer) return;
  page.state.review = { state: "ok", review: answer.review };
  const later = pick && page.state.reviewPick === pick && page.state.pop === "review"
    && reviewChanged(pick, selected);
  if (!later) { page.state.pop = ""; page.state.reviewPick = null; }
  const saved = answer.review;
  page.toast(later ? globalThis.t.text("risk.review.further-edits")
    : saved.state === "scheduled" && saved.at ? globalThis.t.text("risk.review.scheduled-at", { when: globalThis.format.date(saved.at, "datetime") })
    : reviewLabel(saved.state));
  page.render();
}

async function reviewCommand(page: RiskPage, capability: "risk.review.enabled" | "risk.review.cancel", input: Record<string, unknown>): Promise<void> {
  const risk = page.state.record?.risk;
  if (!risk) return;
  const epoch = page.state.recordEpoch;
  try {
    const answer = await writeOnRecord<{ cancelled?: boolean }>(page, capability, { risk_id: risk.risk_id, ...input });
    if (!answer) return;
    if (capability === "risk.review.cancel") page.toast(answer.cancelled
      ? globalThis.t.text("risk.review.cancelled") : globalThis.t.text("risk.error.review-not-scheduled"));
  } catch (error) {
    if (capability !== "risk.review.cancel" || codeOf(error) !== "actions.conflict") throw error;
    if (!page.scope.alive || page.state.recordEpoch !== epoch) return;
    page.toast(globalThis.t.text("risk.error.review-changed"), true);
  }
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
  const kinds = filter ? linkedKinds(page) : undefined;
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
      else molisWorkRequest.show(list, readFailure(error), failureWords(page, error, globalThis.t.text("risk.error.failed")), { retry: () => {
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
function keepNote(page: RiskPage, riskId: string, current: () => boolean, refresh: boolean): void {
  leaveNote(page);
  if (page.state.record?.risk.status === "closed") return;
  const note = page.note = formDraft(page.drafts, `note:${riskId}`, page.body, { form: 'form[data-rk-form="note"]' });
  void note.restore().then(back => { if (back && current() && page.note === note) page.render(refresh); });
}
const leaveNote = (page: RiskPage) => { page.note?.stop(); page.note = null; };
const leaveRecord = (page: RiskPage) => { page.state.recordEpoch += 1; page.state.noteDraft = ""; leaveNote(page); leaveForm(page); };

/**
 * What is typed into the edit or the new-risk form stays until it is saved or cancelled: Esc, or going to another risk, only puts the form
 * away, and opening it again gives the words back.
 */
function openForm(page: RiskPage, kind: "edit" | "new", key: string, field = "title"): void {
  leaveForm(page);
  // The two choices are pressed, not typed: the drafts keep words only.
  page.draft = { ...page.draft, ...page.levels.get(key) };
  page.formKey = key;
  page.render();
  const form = page.form = formDraft(page.drafts, key, page.body, { form: `form[data-rk-form="${kind}"]` });
  const target = field === "impact" ? "[data-rk-act=draft-impact][aria-pressed=true]" : `[name="${CSS.escape(field)}"]`;
  page.body.querySelector<HTMLElement>(target)?.focus();
  void form.restore().then(back => { if (back && page.scope.alive && page.form === form) page.render(); });
}
function leaveForm(page: RiskPage): void {
  const { form, state } = page, risk = state.record?.risk;
  // With nothing changed there is nothing to keep, and what the risk says next time is what the form starts from.
  if (form && state.editing && risk && !Object.keys(changes(risk, page.draft)).length) void forget(page);
  else if (form) {
    const { impact, likelihood } = page.draft, from = state.editing ? risk : undefined;
    page.levels.set(page.formKey, { ...(impact === from?.impact ? {} : { impact }), ...(likelihood === from?.likelihood ? {} : { likelihood }) });
  }
  form?.stop();
  page.form = null;
}
/** Saved, or given up: nothing of the form is kept. */
function forget(page: RiskPage): Promise<void> | undefined {
  const { form } = page;
  page.form = null;
  page.levels.delete(page.formKey);
  page.attempts.delete(page.formKey);
  form?.stop();
  return form?.clear();
}
/** Puts the edit form away; whether its words are kept was decided before. */
function closeEdit(page: RiskPage): void {
  leaveForm(page);
  page.state.editing = false;
  page.render();
}

// --- Actions & events ---------------------------------------------------------------------------------------------------------

async function onAct(page: RiskPage, action: string, value: string, element: HTMLElement): Promise<void> {
  const { state } = page, risk = state.record?.risk;
  switch (action) {
    case "back":
      leaveRecord(page); state.view = "overview"; state.pop = "";
      await loadOverview(page);
      return;
    case "new":
      state.overviewEpoch += 1; leaveRecord(page); page.draft = blankDraft(); state.view = "new"; openForm(page, "new", "new");
      return;
    case "cancel-new": await forget(page); await onAct(page, "back", "", element); return;
    case "more": await loadOverview(page, true); return;
    case "clear-filter": Object.assign(state.filter, { impact: "", owner_name: "", linked: "", linkedSubject: null, linkedLabel: "" }); await loadOverview(page); return;
    case "filter-status": state.filter.status = value as typeof state.filter.status; await loadOverview(page); return;
    case "pick-linked": state.pop = state.pop === "linked" ? "" : "linked"; page.render(); return;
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
    case "edit": if (risk) { page.draft = draftOf(risk); state.editing = true; openForm(page, "edit", `edit:${risk.risk_id}`, value || "title"); } return;
    case "cancel-edit": void forget(page); closeEdit(page); return;
    case "pop":
      state.pop = state.pop === value ? "" : value as typeof state.pop;
      state.reviewPick = state.pop === "review" ? reviewPick(state.review?.state === "ok" ? state.review.review : null) : null;
      page.render();
      // A popover opened near the foot of the page is scrolled into view rather than left under its edge.
      if (state.pop) page.body.querySelector(".rk-anchor .rk-pop")?.scrollIntoView({ block: "nearest" });
      return;
    case "set-status": state.pop = ""; await setStatus(page, value as RiskStatus); return;
    case "unlink": case "link": {
      if (!risk || element.getAttribute("aria-disabled") === "true") return;
      const answer = await writeOnRecord<{ links: RiskLink[]; revision: number }>(page, action === "link" ? "risk.links.add" : "risk.links.remove",
        { risk_id: risk.risk_id, subject: subjectOf(value) });
      if (!answer || !state.record) return;
      state.record.links = answer.links;
      state.record.risk.revision = answer.revision;
      state.pop = "";
      if (action === "link") page.toast(globalThis.t.text("risk.record.linked"));
      page.render();
      await reread(page);
      return;
    }
    case "expand": if (risk) page.host.openItem(RISK_PLUGIN_ID, risk.risk_id, risk.title); return;
    case "review-enabled": await reviewCommand(page, "risk.review.enabled", { enabled: value === "true" }); return;
    case "review-cancel": {
      const shown = state.review?.review;
      if (!shown) return;
      const epoch = state.recordEpoch, expected = { task_id: shown.task_id, revision: shown.revision };
      const confirmed = await confirmDanger(page, globalThis.t.text("risk.review.cancel-confirm-title"),
        globalThis.t.text("risk.review.cancel-confirm-body"), globalThis.t.text("risk.review.cancel-confirm-action"));
      if (!confirmed || !page.scope.alive || state.recordEpoch !== epoch) return;
      await reviewCommand(page, "risk.review.cancel", { expected });
      return;
    }
  }
}

function onSubmit(page: RiskPage, event: SubmitEvent): void {
  const form = event.target as HTMLFormElement, kind = form.dataset.rkForm;
  if (!kind) return;
  event.preventDefault();
  if (page.state.busy) return;
  const risk = page.state.record?.risk;
  if (kind === "new" || kind === "edit") page.run(() => saveForm(page, form, kind));
  else if (kind === "review") page.run(() => schedule(page, form, event.submitter));
  else if (kind === "link-search" || kind === "linked-search") searchLinks(page, (form.elements.namedItem("query") as HTMLInputElement).value, kind === "linked-search");
  else if (kind === "note" && risk) {
    const note = (form.elements.namedItem("note") as HTMLInputElement).value.trim();
    if (!note) return;
    const draft = page.note, pending = { riskId: risk.risk_id, value: note };
    page.run(async () => {
      page.state.pendingNote = pending;
      try {
        const answer = await submitEntry<{ event: RiskEvent; revision: number }>(page, `note:${risk.risk_id}`, "risk.notes.add", { risk_id: risk.risk_id, text: note });
        const clear = answer && pending.value.trim() === note;
        if (clear) void draft?.clear();
        if (!page.scope.alive || page.state.view !== "record" || page.state.record?.risk.risk_id !== risk.risk_id) return;
        if (clear) page.state.noteDraft = "";
        if (answer && answer.revision > page.state.record.risk.revision) {
          page.state.record.events.unshift(answer.event);
          page.state.record.risk.revision = answer.revision;
        }
        page.render();
        if (answer) await reread(page);
      } finally { if (page.state.pendingNote === pending) delete page.state.pendingNote; }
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
  if (day) focusCalendarDay(next, day);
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
  const calendar = page.body.querySelector<HTMLElement>("[data-rk-calendar]");
  const shown = calendar?.querySelector<HTMLButtonElement>(`td[data-date="${CSS.escape(to.day)}"]:not(.mw-calendar__outside) .mw-calendar__day`);
  if (calendar && shown) { focusCalendarDay(calendar, shown); return true; }
  Object.assign(pick, { year: to.year, month: to.month });
  repaintCalendar(page, pick, to.day);
  return true;
}

function hasUnsavedEdit(page: RiskPage): boolean {
  const { state } = page;
  if (state.view === "new") {
    const form = page.body.querySelector<HTMLFormElement>('form[data-rk-form="new"]');
    if (form) readDraft(page, form);
    const blank = blankDraft();
    return (Object.keys(blank) as (keyof RiskDraft)[]).some(key => page.draft[key] !== blank[key]);
  }
  if (state.editing && state.record) {
    const form = page.body.querySelector<HTMLFormElement>('form[data-rk-form="edit"]');
    if (form) readDraft(page, form);
    if (Object.keys(changes(state.record.risk, page.draft)).length > 0) return true;
  }
  if (state.view === "record") {
    if (state.pop === "review" && state.reviewPick && reviewChanged(state.reviewPick, reviewPick(state.review?.review ?? null))) return true;
    const note = page.body.querySelector<HTMLInputElement | HTMLTextAreaElement>('form[data-rk-form="note"] [name="note"]');
    if ((note?.value ?? state.noteDraft).trim()) return true;
  }
  return page.drafts.unsaved;
}

function bindEvents(page: RiskPage): void {
  const { scope, root, body } = page;
  scope.listen(body, "click", event => {
    const target = event.target as Element;
    if (target.closest("[data-rk-calendar]")) { event.preventDefault(); onCalendar(page, target); return; }
    const work = target.closest<HTMLElement>("[data-rk-work]")?.dataset.rkWork;
    if (work) { document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: work } })); return; }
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
    const key = event as KeyboardEvent, target = key.target as HTMLElement;
    if ((key.key === "Enter" || key.key === " ") && target.matches("[data-rk-open], li[data-rk-act]")) { key.preventDefault(); target.click(); return; }
    if (onCalendarKey(page, key) || ime.isActive(key)) return;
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
    } else if (key.key === "Escape" && page.state.editing) { key.preventDefault(); closeEdit(page); }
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
    if (kind === "link-search" || kind === "linked-search") searchLinks(page, target.value, kind === "linked-search");
    else if ((kind === "new" || kind === "edit") && target.form) readDraft(page, target.form);
    else if (kind === "note" && target.name === "note") {
      page.state.noteDraft = target.value;
      const pending = page.state.pendingNote;
      if (pending && page.state.recordId === pending.riskId) pending.value = target.value;
    }
    else if (kind === "review" && target.name === "time" && page.state.reviewPick) page.state.reviewPick.time = target.value;
    else if (kind === "review" && target.name === "focus" && page.state.reviewPick) page.state.reviewPick.focus = target.value;
  });
  scope.listen(body, "submit", event => onSubmit(page, event as SubmitEvent));
  let lastSelection = 0;
  scope.listen(root, "molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown } | undefined>).detail;
    if (typeof detail?.itemId !== "string" || !detail.itemId) return;
    event.preventDefault();
    const { state } = page, itemId = detail.itemId, quiet = detail.quiet === true;
    const same = state.view === "record" && state.recordId === itemId;
    const activeLayer = state.editing || state.view === "new" || Boolean(state.pop);
    if ((quiet || same) && (state.busy || activeLayer || hasUnsavedEdit(page))) return;
    const selection = ++lastSelection;
    page.run(async () => {
      if (hasUnsavedEdit(page)) {
        const leave = await confirmDanger(page, globalThis.t.text("risk.leave.confirm-title"),
          globalThis.t.text("risk.leave.confirm-body"), globalThis.t.text("risk.leave.confirm-action"));
        if (!leave) return;
      }
      if (selection === lastSelection && page.scope.alive) await openRecord(page, itemId, { quiet });
    });
  });
}

export function mountRisk(host: RiskHost): void {
  host.bindDirectoryPage?.({ capability_id: "risk.directory.list", title: globalThis.t.text("risk.directory.name") });
  const page = riskPage(host, draw);
  if (!page) return;
  // An open risk is read again as it is, its edit left open; anything else is looked for in the overview.
  page.recheck = async () => {
    if (page.state.view === "record" && page.state.record) { if (await reread(page)) await loadReview(page); return; }
    page.state.view = "overview";
    await loadOverview(page);
  };
  bindEvents(page);
  page.scope.own(() => {
    page.linkSlots?.dispose();
    page.linkSlots = null;
    leaveNote(page);
    leaveForm(page);
    clearTimeout(page.searchTimer);
    page.searchTimer = undefined;
  });
  if (page.side) { page.state.view = "idle"; page.render(); }
  else page.run(() => loadOverview(page));
  if (host.onRefresh) page.scope.own(host.onRefresh(async ({ target, signal }) => {
    const { state } = page;
    if (state.view === "overview") await loadOverview(page, false, signal);
    else if (state.view === "record" && !state.editing && !state.pop && !state.busy && state.recordId
      && (!target?.subjects?.length || target.subjects.some(subject => subject.kind === "risk" && subject.id === state.recordId))) {
      await openRecord(page, state.recordId, { refresh: signal });
    }
  }));
}
