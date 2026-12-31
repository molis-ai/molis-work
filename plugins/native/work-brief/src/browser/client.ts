import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiFailureSteps, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, createFailureToast, createImeGuard, isAbort, statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { mountReadingIndex } from "@molis-ai/molis-work-plugin-sdk/ui";
import { BRIEF_KIND, WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_SLOTS, WORK_BRIEF_VIEW_ID } from "../model.js";
import type { BriefRefreshed, BriefSaved } from "../store.js";
import { loadingLine, renderBrief, type BriefPage, type BriefPageState, type BriefVersionHead, type BriefView, type NextMark, type WorkBriefHost } from "./brief.js";
import { issuesPart, type IssuesPart } from "./issues.js";
import { patch } from "./patch.js";

const uiText = globalThis.t;

/** The actions the page calls, as Work Brief's Manifest declares them. */
const ALLOWED_ACTIONS = new Set([
  "work-brief.briefs.get",
  "work-brief.versions.list",
  "work-brief.briefs.refresh",
  "work-brief.briefs.edit",
  "work-brief.proposals.resolve",
  "work-brief.versions.fix",
  "work-brief.next.run",
  "work-brief.next.set",
  "work-brief.issues.list",
  "work-brief.issues.write",
  "work-brief.issues.stop",
  "work-brief.rhythms.save",
  "work-brief.rhythms.enabled",
  "work-brief.reads.save",
  "work-brief.rhythms.delete",
  "work-brief.rhythms.restore",
]);

const initialState = (): BriefPageState => ({
  mode: "issues", loading: true, briefId: null, error: null, head: null, headRead: 0, history: null, historyRead: 0, historyLoading: false,
  old: null, thenNow: "then", pop: "", selection: 0, editing: null, attempts: new Map(), picks: new Map(), delta: null, busy: "",
});

/** Keep the host's frame root and build the reading area before the first saved brief arrives. */
function briefPage(host: WorkBriefHost, render: (page: BriefPage) => void): BriefPage | null {
  const { root } = host;
  const scope = host.mountPluginClient(root);
  if (!scope) return null;
  root.dataset.workBrief = "workbench";
  root.dataset.workBriefStageShell = "";
  root.dataset.expanded = "false";
  root.dataset.workSurfaceLabel = uiText.text("work-brief.view.brief");
  root.innerHTML = `<div class="wb-reader"><div class="wb mw-layout-primitives" data-work-brief-body aria-live="polite">${loadingLine()}</div></div>`;
  const body = root.querySelector<HTMLElement>("[data-work-brief-body]")!;
  const showFailureToast = createFailureToast(root, scope);
  let resumeRefresh: (() => void) | undefined;
  const page: BriefPage = {
    host, scope, root, body, state: initialState(),
    render() {
      render(page);
      if (!page.state.editing && !page.state.busy) resumeRefresh?.();
    },
    whenIdle(signal) {
      if (signal.aborted || (!page.state.editing && !page.state.busy)) return Promise.resolve();
      // The host delivers one refresh at a time, including while this handler waits for the editor.
      return new Promise(resolve => {
        const resume = () => { signal.removeEventListener("abort", resume); resumeRefresh = undefined; resolve(); };
        resumeRefresh = resume;
        signal.addEventListener("abort", resume, { once: true });
      });
    },
    async call<O>(capability: string, input: unknown): Promise<O> {
      if (!ALLOWED_ACTIONS.has(capability)) throw new Error(`unknown action ${capability}`);
      try { return await host.invokeAction<O>({ capability_id: capability }, input); }
      catch (error) {
        if (error && typeof error === "object" && !isAbort(error)) {
          const failure = error as Partial<UiRequestFailure> & { details?: Record<string, unknown> };
          const answer = failure.body as { details?: Record<string, unknown> } | undefined;
          if (answer?.details) Object.assign(failure, { details: answer.details });
          // A refusal for who-may-read reasons is said as the platform says it; an unreachable service is said plainly without hiding an unknown write outcome.
          const status = statusOf(error), code = codeOf(error);
          const refusal = host.readRefusal(status ?? 0, code);
          if (refusal) failure.message = refusal;
          else if (status === 0 && stepOf(error) !== "check_result") {
            failure.message = uiText.text("work-brief.error.no-answer");
          }
        }
        throw error;
      }
    },
    // The workbench's one toast queue (UXP-02): its timing, its place clear of the input, and a failure kept as an alert.
    toast(message: string, failed = false) { host.showToast(message, { tone: failed ? "error" : "success" }); },
    failure(error: unknown, steps?: UiFailureSteps) { showFailureToast(error, uiText.text("work-brief.error.failed"), steps); },
    run(work: () => Promise<unknown>) {
      const selection = page.state.selection;
      void Promise.resolve().then(work).catch((error: unknown) => {
        if (scope.signal.aborted || isAbort(error) || page.state.selection !== selection) return;
        page.state.busy = "";
        // A write whose outcome is not known is checked by reading the brief again, never by doing it again.
        const recheck = page.recheck;
        page.failure(error, recheck ? { check_result: () => page.run(recheck) } : undefined);
        page.render();
      });
    },
  };
  return page;
}

/** Replace the open history window, or append the next page the person asked for. */
async function loadVersions(page: BriefPage, more = false, signal = page.scope.signal): Promise<void> {
  const { state } = page, brief = state.head?.brief, previous = state.history;
  if (signal.aborted || page.scope.signal.aborted || !brief || state.pop !== "ver" || (more && (state.historyLoading || !previous?.next_cursor))) return;
  const request = ++state.historyRead;
  const current = () => !signal.aborted && !page.scope.signal.aborted && state.historyRead === request && state.pop === "ver" && state.head?.brief?.brief_id === brief.brief_id;
  state.historyLoading = true;
  page.render();
  try {
    const result = await page.call<Page<BriefVersionHead>>("work-brief.versions.list", { brief_id: brief.brief_id,
      ...(more ? { cursor: previous!.next_cursor } : previous?.items.length ? { page_size: previous.items.length } : {}) });
    if (current()) state.history = more ? { ...result, items: [...previous!.items, ...result.items] } : result;
  } catch (error) {
    if (current()) page.failure(error);
  } finally {
    if (current()) { state.historyLoading = false; page.render(); }
  }
}

/** A proposal survives further edits. Only keep a choice on the particular edit the person saw. */
function reviewPicks(state: BriefPageState, head: BriefView): BriefPageState["picks"] {
  const picks: BriefPageState["picks"] = new Map();
  if (!head.proposal) return picks;
  const same = state.head?.brief?.brief_id === head.brief?.brief_id && state.head?.proposal?.proposal_id === head.proposal.proposal_id;
  const edits = new Map(head.edits.map(edit => [edit.claim_id, edit.edit_id]));
  for (const conflict of head.proposal.conflicts) {
    const editId = edits.get(conflict.claim_id), prior = same && state.picks.get(conflict.claim_id);
    picks.set(conflict.claim_id, prior && prior.editId === editId ? { ...prior, conflict } : { conflict, editId, changed: same });
  }
  return picks;
}

/** Read the saved brief first. The comparison and any open historical version follow under the same read lifetime. */
async function loadHead(page: BriefPage, options: { open?: string | null; quiet?: boolean; finishWrite?: boolean; signal?: AbortSignal } = {}): Promise<boolean> {
  const { state } = page, signal = options.signal ?? page.scope.signal;
  if (signal.aborted || page.scope.signal.aborted) return false;
  const request = ++state.headRead, briefId = options.open === undefined ? state.briefId : options.open;
  const current = () => !signal.aborted && !page.scope.signal.aborted && request === state.headRead;
  const read = async (input: Record<string, unknown>) => {
    try { return await page.call<BriefView>("work-brief.briefs.get", input); }
    finally { if (options.open === undefined && options.signal && current() && (state.editing || state.busy)) await page.whenIdle(signal); }
  };
  const opening = options.open !== undefined;
  if (!opening && !options.quiet) { state.error = null; state.loading = true; page.render(); }
  try {
    let head = await read(briefId ? { brief_id: briefId } : {});
    if (!current()) return false;
    const comparison = head.brief && head.version?.base_version
      ? { brief_id: head.brief.brief_id, version: head.version.version, compare_with: head.version.base_version } : null;
    // A switch changes the controls and their target together, only once the new brief and comparison are readable.
    if (opening) {
      if (briefId && head.brief?.brief_id !== briefId) return false;
      if (comparison) {
        head = { ...head, changes: (await read(comparison)).changes ?? [] };
        if (!current()) return false;
      }
      state.mode = "brief";
      if (state.briefId !== briefId) {
        state.historyRead++;
        Object.assign(state, { briefId, old: null, pop: "", editing: null, delta: null, history: null });
      }
    }
    if (options.finishWrite) state.busy = "";
    if (state.old && (!head.version || state.old.brief?.brief_id !== head.brief?.brief_id)) state.old = null;
    if (state.delta && state.delta.version !== head.brief?.current_version) state.delta = null;
    state.picks = reviewPicks(state, head);
    // The same version read again keeps its comparison on show until the new one arrives, so an unchanged brief is not repainted.
    const shown = state.head;
    state.head = shown?.changes && shown.brief?.brief_id === head.brief?.brief_id && shown.version?.version === head.version?.version ? { ...head, changes: shown.changes } : head;
    state.error = null;
    state.loading = false;
    page.render();
    if (!head.brief || !head.version) return Boolean(head.brief || !state.briefId);
    const brief_id = head.brief.brief_id;
    if (comparison && !opening) {
      const compared = await read(comparison);
      if (!current()) return false;
      state.head = { ...head, changes: compared.changes ?? [] };
      if (!state.editing && !state.busy) page.render();
    }
    const old = state.old;
    if (options.signal && old?.version) {
      let updated: BriefView | null;
      try { updated = await read({ brief_id, version: old.version.version }); }
      catch (error) { if (codeOf(error) !== "work_brief.not_found") throw error; updated = null; }
      if (!current()) return false;
      if (state.old === old) { state.old = updated; page.render(); }
    }
    if (state.pop === "ver") await loadVersions(page, false, signal);
    return true;
  } catch (error) {
    if (!current()) return false;
    if (opening) {
      if (!isAbort(error) && codeOf(error) !== "work_brief.not_found") page.failure(error);
      return false;
    }
    state.loading = false;
    if (isAbort(error)) { page.render(); return false; }
    // A failed reread after a write must offer a retry before enabling the old controls.
    if (state.head && options.quiet && !(options.finishWrite && state.busy)) return false;
    if (options.finishWrite) state.busy = "";
    state.error = error;
    page.render();
    return false;
  }
}

async function refreshView(page: BriefPage, issues: IssuesPart, { signal, target }: RefreshEvent): Promise<void> {
  if (target?.topics && !target.topics.some(topic => topic === "self" || topic === `view:${WORK_BRIEF_VIEW_ID}`)) return;
  // A switch can change which brief the refresh belongs to. Check the target once the page is settled.
  await page.whenIdle(signal);
  if (signal.aborted) return;
  if (page.state.mode === "issues") { if (!issues.editing()) await issues.load({ signal }); return; }
  const briefId = page.state.briefId ?? page.state.head?.brief?.brief_id;
  if (target?.subjects && !target.subjects.some(subject => subject.kind === BRIEF_KIND && (!briefId || subject.id === briefId))) return;
  await loadHead(page, { quiet: Boolean(page.state.head), signal });
}

/** What is on the page: the markup last drawn, and the shell's place for each object of another plugin. */
interface Drawn {
  markup: string;
  /** Keep unsaved words and selections by brief and claim for this page only. */
  briefId?: string;
  drafts: Map<string, { text: string; start: number; end: number; direction: HTMLTextAreaElement["selectionDirection"] }>;
  placed: Map<HTMLElement, ReturnType<WorkBriefHost["view"]["surfaceSlot"]>>;
  outline?: ReturnType<typeof mountReadingIndex> | undefined;
  rows?: ReturnType<typeof watchRows> | undefined;
  mode?: BriefPageState["mode"];
}

/** The shell draws rows above the frame. A clipped row must never cover the fixed header or the open outline. */
function watchRows(page: BriefPage, panel: HTMLElement, popup: HTMLElement) {
  const visible = new Set<Element>();
  const check = () => {
    if (!visible.size) return;
    const top = panel.getBoundingClientRect().top;
    const menu = popup.hidden ? null : popup.getBoundingClientRect();
    const rows = [...visible].map(row => ({ row, box: row.getBoundingClientRect() }));
    for (const { row, box } of rows) {
      const behind = menu && box.left < menu.right && box.right > menu.left && box.top < menu.bottom && box.bottom > menu.top;
      row.toggleAttribute("data-wb-covered", box.top < top || Boolean(behind));
    }
  };
  const seen = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    check();
  }, { root: panel, threshold: [0, 1] });
  const size = new ResizeObserver(check);
  size.observe(popup);
  size.observe(panel);
  // A large scroll can move a partly visible row from one edge to the other without crossing a threshold.
  page.scope.listen(panel, "scroll", check);
  page.scope.own(() => { seen.disconnect(); size.disconnect(); visible.clear(); });
  return {
    add(row: HTMLElement) { seen.observe(row); },
    remove(row: HTMLElement) { seen.unobserve(row); visible.delete(row); row.removeAttribute("data-wb-covered"); },
  };
}

function draw(page: BriefPage, drawn: Drawn, issues: IssuesPart): void {
  if (page.scope.signal.aborted || page.state.mode === "issues" && issues.editing()) return;
  const { state, body } = page, { placed } = drawn;
  body.inert = state.busy === "open";
  // The two have nothing in common to keep, and the reading index belongs to the brief alone.
  if (drawn.mode !== state.mode) { drawn.outline?.destroy(); body.innerHTML = ""; Object.assign(drawn, { mode: state.mode, markup: "", outline: undefined, rows: undefined }); }
  const active = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
  const field = body.querySelector<HTMLTextAreaElement>('[data-wb-focus="editor"]');
  const briefId = state.head?.brief?.brief_id, previous = field?.form?.dataset.wbValue;
  if (field && drawn.briefId && previous !== undefined && state.editing) {
    drawn.drafts.set(JSON.stringify([drawn.briefId, previous]), {
      text: field.value, start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection,
    });
  }
  drawn.briefId = briefId;
  const markup = state.mode === "issues" ? issues.render(loadingLine()) : renderBrief(page), failed = state.mode === "issues" ? issues.state.error : state.error;
  // A repaint (a background refresh, an answer arriving) changes only what differs: the head's buttons, the field in hand and the place stay.
  // Compared with what was drawn, not with the page: the platform adds to the marks it finds there. A failure's words are added below.
  if (!body.querySelector(".wb-frame, .wi")) body.innerHTML = markup;
  else if (markup !== drawn.markup || failed !== null) {
    const next = document.createElement("template");
    next.innerHTML = markup;
    patch(body, next.content);
  }
  drawn.markup = markup;
  // Only this version's section headings. The host owns the referenced objects and their contents.
  const sections = body.querySelectorAll<HTMLElement>(".wb-sec > .wb-h");
  if (sections.length && !drawn.outline) {
    const panel = body.querySelector<HTMLElement>(".mw-frame__panel")!;
    drawn.outline = mountReadingIndex(panel, {
      mode: "headings", pane: body, label: uiText.text("work-brief.page.outline"),
    });
    page.scope.own(drawn.outline.destroy);
    drawn.rows = watchRows(page, panel, drawn.outline.popup);
  }
  drawn.outline?.update([...sections].map(target => ({ target, title: target.textContent })));
  const failure = body.querySelector<HTMLElement>("[data-wb-failure]");
  if (failure && failed !== null) {
    const words = document.createElement("p");
    failure.append(words);
    const retry = () => { if (state.mode === "issues") page.run(() => issues.load()); else if (!state.loading) page.run(() => loadHead(page)); };
    molisWorkRequest.show(words, failed, uiText.text("work-brief.error.failed"), { retry, check_result: retry });
  }
  const references = new Set(body.querySelectorAll<HTMLElement>("[data-wb-slot]"));
  for (const [element, slot] of placed) if (!references.has(element)) { drawn.rows?.remove(element); placed.delete(element); slot.dispose(); }
  for (const element of references) {
    if (placed.has(element)) continue;
    element.textContent = "";
    const slot = page.host.view.surfaceSlot(element, {
      slot_id: WORK_BRIEF_SLOTS[element.dataset.wbSlot as keyof typeof WORK_BRIEF_SLOTS], subjects: [{ kind: element.dataset.kind ?? "", id: element.dataset.id ?? "" }] });
    placed.set(element, slot);
    drawn.rows?.add(element);
    // A reread may take the slot away while the shell is still reserving its place. One that failed is asked for again by the next repaint.
    void slot.ready.catch(error => {
      if (isAbort(error) || placed.get(element) !== slot || page.scope.signal.aborted) return;
      drawn.rows?.remove(element);
      placed.delete(element);
      element.textContent = uiText.text("work-brief.read.unreadable");
    });
  }
  const editor = body.querySelector<HTMLTextAreaElement>('[data-wb-focus="editor"]');
  if (editor) {
    const key = JSON.stringify([briefId, editor.form?.dataset.wbValue]);
    const draft = drawn.drafts.get(key);
    drawn.drafts.delete(key);
    if (editor !== field) {
      if (draft) editor.value = draft.text;
      editor.focus();
      editor.setSelectionRange(draft?.start ?? editor.value.length, draft?.end ?? editor.value.length, draft?.direction);
    }
  }
  if (state.mode === "issues") issues.drawn();
  if (!active || document.activeElement === active) return;
  if (active.isConnected) active.focus({ preventScroll: true });
  else if (active.dataset.wbFocus) body.querySelector<HTMLElement>(`[data-wb-focus="${CSS.escape(active.dataset.wbFocus)}"]`)?.focus({ preventScroll: true });
}

/** A write on the brief: the page is busy while it runs; a conflict means someone else moved the brief, so it is read again and said. */
async function write<O>(page: BriefPage, capability: string, input: Record<string, unknown>): Promise<O | null> {
  const selection = page.state.selection;
  // A late receipt closes the submitted editor. Do not take new input there while the request is in flight.
  page.state.busy = capability === "work-brief.briefs.edit" ? "claim" : "write";
  page.render();
  try {
    const answer = await page.call<O>(capability, input);
    return selection === page.state.selection && !page.scope.signal.aborted ? answer : null;
  }
  catch (error) {
    const code = codeOf(error), proposal = capability === "work-brief.proposals.resolve";
    // This page checked every choice before sending. A missing choice now means the set changed, or the draft itself was replaced.
    if (code !== "work_brief.conflict" && !(proposal && (code === "work_brief.invalid" || code === "work_brief.not_found"))) throw error;
    if (selection === page.state.selection && await rereadQuiet(page)) {
      const changed = proposal && [...page.state.picks.values()].some(pick => pick.changed);
      page.toast(uiText.text(changed ? "work-brief.proposal.reread" : "work-brief.conflict.reread"), true);
      if (document.activeElement === document.body) page.body.querySelector<HTMLElement>("[data-wb-review]")?.focus();
    }
    return null;
  }
}

const briefOf = (page: BriefPage) => page.state.head?.brief ?? null;
const rereadQuiet = (page: BriefPage) => loadHead(page, { quiet: true, finishWrite: true });
const assistantSource = () => ({ surface: WORK_BRIEF_PLUGIN_ID, title: uiText.text("work-brief.page.title") });
const briefObject = (brief: NonNullable<BriefView["brief"]>) => ({ kind: BRIEF_KIND, id: brief.brief_id, title: brief.title || uiText.text("work-brief.presentation.home-title") });

async function refresh(page: BriefPage): Promise<void> {
  const { state } = page, { selection } = state;
  state.busy = "refresh";
  state.pop = "";
  page.render();
  try {
    const briefId = briefOf(page)?.brief_id ?? state.briefId;
    const answer = await page.call<BriefRefreshed>("work-brief.briefs.refresh", briefId ? { brief_id: briefId } : {});
    if (selection !== state.selection || page.scope.signal.aborted) return;
    state.delta = { changed: answer.changed, version: answer.version.version, changes: answer.changes };
    state.old = null;
  } catch (error) {
    if (selection !== state.selection || page.scope.signal.aborted) return;
    state.busy = "";
    page.render();
    throw error;
  }
  await rereadQuiet(page);
}

async function openVersion(page: BriefPage, version: number): Promise<void> {
  const { state } = page, brief = briefOf(page);
  if (!brief) return;
  const request = ++state.historyRead;
  state.pop = "";
  if (version === brief.current_version) { state.old = null; page.render(); return; }
  page.render();
  const old = await page.call<BriefView>("work-brief.briefs.get", { brief_id: brief.brief_id, version });
  if (page.scope.signal.aborted || request !== state.historyRead || briefOf(page)?.brief_id !== brief.brief_id) return;
  state.old = old;
  state.thenNow = "then";
  page.render();
}

async function saveClaim(page: BriefPage, claimId: string, value: string | null): Promise<void> {
  const brief = briefOf(page), { editing, attempts } = page.state;
  if (!brief || !editing || editing.id !== claimId || page.state.busy) return;
  const text = value === null ? null : value.trim();
  if (text === "") { page.toast(uiText.text("work-brief.claim.empty"), true); return; }
  const pending = attempts.get(claimId) ?? new Map<string | null, string>();
  const request_id = pending.get(text) ?? crypto.randomUUID();
  pending.set(text, request_id);
  attempts.set(claimId, pending);
  const answer = await write<BriefSaved>(page, "work-brief.briefs.edit", { brief_id: brief.brief_id, ...(claimId ? { claim_id: claimId } : {}), text, request_id });
  if (!answer) return;
  attempts.delete(claimId);
  page.state.editing = null;
  page.state.delta = null;
  await rereadQuiet(page);
}

async function resolve(page: BriefPage, discard: boolean): Promise<void> {
  const brief = briefOf(page), proposal = page.state.head?.proposal;
  if (!brief || !proposal || page.state.busy) return;
  const choices = [...page.state.picks].map(([claim_id, pick]) => ({ claim_id, expected_edit_id: pick.editId, take: pick.take }));
  if (!discard && choices.some(choice => !choice.take)) { page.toast(uiText.text("work-brief.proposal.pick-all"), true); return; }
  const answer = await write<BriefSaved>(page, "work-brief.proposals.resolve", { brief_id: brief.brief_id, proposal_id: proposal.proposal_id, ...(discard ? { discard: true } : { choices }) });
  if (!answer) return;
  page.toast(uiText.text(discard ? "work-brief.proposal.dropped" : "work-brief.proposal.done"));
  await rereadQuiet(page);
}

async function fix(page: BriefPage, version: number): Promise<void> {
  const brief = briefOf(page);
  if (!brief) return;
  page.state.pop = "";
  if (!await write(page, "work-brief.versions.fix", { brief_id: brief.brief_id, version })) return;
  page.toast(uiText.text("work-brief.fixed.toast"));
  await rereadQuiet(page);
  if (page.state.old) await openVersion(page, version);
}

/** A next step: run the prepared action as the person, set it aside, take that back, or hand it to the Assistant with the brief it is from. */
async function nextStep(page: BriefPage, action: string, optionId: string): Promise<void> {
  const head = page.state.head, brief = head?.brief, option = head?.version?.next.find(entry => entry.option_id === optionId);
  if (!brief || option?.source_unreadable) return;
  if (!option && (action !== "undo-next" || !head.marks.some(mark => mark.option_id === optionId && mark.state === "unknown"))) return;
  const input = { brief_id: brief.brief_id, option_id: optionId };
  if (action === "run-next") {
    const { selection } = page.state;
    page.state.busy = "write";
    page.render();
    try {
      const { mark } = await page.call<{ mark: NextMark }>("work-brief.next.run", input);
      if (selection !== page.state.selection || page.scope.signal.aborted) return;
      if (!mark.card) page.toast(uiText.text("work-brief.next.source-unreadable"), true);
      else page.toast(uiText.text(mark.state === "done" ? "work-brief.next.done-toast" : mark.state === "unknown" ? "work-brief.next.unknown-toast" : "work-brief.next.failed-toast"), mark.state !== "done");
    } finally { if (selection === page.state.selection) await rereadQuiet(page); }
    return;
  }
  if (action === "hand-next" && option) {
    // A conflict means the brief moved under this page and the mark was not written; the shell must not delegate the old step.
    if (!await write(page, "work-brief.next.set", { ...input, state: "handed" })) return;
    // The platform's delegation message: the Assistant takes the step with the brief as what it is about; only the person's press sent it.
    window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: { message_id: `work-brief-${optionId}`, purpose: "delegate", source: assistantSource(),
      object: { ...briefObject(brief), version: head.version?.version ?? null }, text: `${option.text}\n${option.why}` } }));
    page.toast(uiText.text("work-brief.next.handed-toast"));
  } else {
    if (!await write(page, "work-brief.next.set", { ...input, state: action === "skip-next" ? "later" : null })) return;
    if (action === "skip-next") page.toast(uiText.text("work-brief.next.skipped-toast"));
  }
  await rereadQuiet(page);
}

/**
 * Escape or Cancel puts a popover or the sentence editor away, and the control that opened it takes the focus back (DESIGN.md
 * 「Focus and accessibility」): the version button, the footnote, the sentence's edit button or the button that adds one.
 */
function closeLayer(page: BriefPage): void {
  const { state } = page;
  const trigger = state.pop ? `pop:${state.pop}` : state.editing ? `edit:${state.editing.id}` : "";
  if (!trigger || (!state.pop && state.busy === "claim")) return;
  if (state.pop) state.pop = "";
  else if (state.editing) {
    state.attempts.delete(state.editing.id);
    state.editing = null;
  }
  page.render();
  page.body.querySelector<HTMLElement>(`[data-wb-focus="${CSS.escape(trigger)}"]`)?.focus();
}

/** Opens the Assistant with the brief in hand; nothing is written for the person and nothing is sent. */
function ask(page: BriefPage): void {
  const brief = briefOf(page);
  document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { new: true, source: assistantSource(), ...(brief ? { object: briefObject(brief) } : {}) } }));
}

async function onAct(page: BriefPage, action: string, value: string): Promise<void> {
  const { state } = page;
  switch (action) {
    case "pop":
      state.pop = state.pop === value ? "" : value;
      if (state.pop === "ver") { state.history = null; await loadVersions(page); }
      else page.render();
      return;
    case "versions-more": await loadVersions(page, true); return;
    case "versions-retry": await loadVersions(page); return;
    case "then-now": state.thenNow = value === "now" ? "now" : "then"; page.render(); return;
    case "back": state.historyRead++; state.old = null; state.pop = ""; page.render(); return;
    case "refresh": await refresh(page); return;
    case "version": await openVersion(page, Number(value)); return;
    case "fix": await fix(page, Number(value)); return;
    case "edit-claim": state.editing = { id: value }; state.pop = ""; page.render(); return;
    case "cancel-edit": state.pop = ""; closeLayer(page); return;
    case "remove-claim": await saveClaim(page, value, null); return;
    case "pick": {
      const at = value.indexOf(":"), take = value.slice(0, at), pick = state.picks.get(value.slice(at + 1));
      if (state.busy || !pick?.editId || (take !== "mine" && take !== "theirs")) return;
      pick.take = take;
      pick.changed = false;
      page.render();
      return;
    }
    case "resolve": await resolve(page, false); return;
    case "discard": await resolve(page, true); return;
    case "run-next": case "hand-next": case "skip-next": case "undo-next": await nextStep(page, action, value); return;
    case "ask": ask(page); return;
    default: return;
  }
}

export function mountWorkBrief(host: WorkBriefHost): void {
  host.bindDirectoryPage?.({ capability_id: "work-brief.directory.list", title: globalThis.t.text("work-brief.directory.name") });
  const drawn: Drawn = { markup: "", drafts: new Map(), placed: new Map() };
  let issues: IssuesPart | undefined;
  const page = briefPage(host, view => { if (issues) draw(view, drawn, issues); });
  if (!page) return;
  const scheduled: IssuesPart = issues = issuesPart(page, () => openAny());
  const { scope, body, state } = page;
  /** With no id, open the project brief. The directory's explicit null opens scheduled briefs. */
  const openAny = async (id?: string | null, quiet = false, signal = scope.signal): Promise<boolean> => {
    if (signal.aborted || scope.signal.aborted || state.busy || (state.mode === "issues" && scheduled.editing())) return false;
    const current = state.mode === "issues" ? scheduled.state.shown : state.briefId ?? state.head?.brief?.brief_id;
    const same = id === null ? state.mode === "issues" : current === id;
    const editing = state.editing || drawn.drafts.size || [...state.picks.values()].some(pick => pick.take);
    if ((quiet || same) && (editing || state.pop)) return same;
    state.busy = "open";
    try {
      if (editing && !await host.confirm?.({
        title: uiText.text("work-brief.leave.confirm-title"),
        body: uiText.text("work-brief.leave.confirm-body"),
        confirmLabel: uiText.text("work-brief.leave.confirm-action"),
        cancelLabel: uiText.text("work-brief.claim.cancel"),
        tone: "danger",
      })) return false;
      if (signal.aborted || scope.signal.aborted) return false;
      page.render();
      const scheduledItem = id === null || (id !== undefined && /^(?:issue|rhythm)-/u.test(id));
      const shown = scheduledItem ? await scheduled.load({ signal, ...(id ? { show: id } : {}) }) : await loadHead(page, { open: id ?? null, signal });
      if (signal.aborted || scope.signal.aborted) return false;
      if (shown && !same) {
        state.selection++;
        state.attempts.clear();
        drawn.drafts.clear();
      }
      if (shown && scheduledItem) {
        state.headRead++;
        Object.assign(state, { mode: "issues", head: null, old: null, pop: "", editing: null });
        state.picks.clear();
      }
      if (id && !shown) notifyUnreadable(id);
      return shown;
    } finally {
      state.busy = "";
      page.render();
    }
  };
  // Not quiet: a check that cannot read says so, with its own retry, rather than leaving the old view as if checked.
  page.recheck = () => state.mode === "issues" ? scheduled.load() : loadHead(page, { finishWrite: true });
  scope.listen(body, "click", event => {
    const target = event.target as Element;
    const button = target.closest<HTMLElement>("[data-wb-act]");
    if (button && body.contains(button)) {
      if (button.matches("button[type=submit]")) return;
      event.preventDefault();
      if (state.busy === "open" || button.getAttribute("aria-disabled") === "true" || (button as HTMLButtonElement).disabled) return;
      page.run(async () => {
        if (!body.contains(button)) return;
        const action = button.dataset.wbAct ?? "", value = button.dataset.wbValue ?? "";
        if (action === "issues") await openAny(null);
        else if (state.mode === "issues") await scheduled.act(action, value);
        else await onAct(page, action, value);
      });
      return;
    }
  });
  // Include the reading index, which lives just outside the scrolling brief.
  scope.listen(document, "click", event => {
    if (state.pop && !(event.target as Element).closest(".wb-anchor, [data-wb-act]")) { state.pop = ""; page.render(); }
  });
  // On the frame's document: a click on a popover's text leaves the focus on the page's body, and Escape still puts the popover away.
  const ime = createImeGuard();
  ime.bind(document, scope.signal);
  scope.listen(document, "keydown", event => {
    const key = event as KeyboardEvent;
    if (state.busy === "open" || key.key !== "Escape" || ime.isActive(key) || (!state.pop && (state.old || !state.editing))) return;
    key.preventDefault();
    closeLayer(page);
  });
  scope.listen(body, "submit", event => {
    const form = (event.target as HTMLElement).closest<HTMLFormElement>('form[data-wb-form="claim"]');
    if (!form) return;
    event.preventDefault();
    if (state.busy) return;
    const value = new FormData(form).get("text");
    page.run(() => saveClaim(page, form.dataset.wbValue ?? "", typeof value === "string" ? value : ""));
  });
  scope.own(() => { for (const slot of drawn.placed.values()) slot.dispose(); drawn.placed.clear(); });
  scope.own(host.onRefresh(event => refreshView(page, scheduled, event)));
  const notifyUnreadable = (itemId: string) => {
    if (typeof page.root.dispatchEvent === "function") {
      page.root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId } }));
    }
  };
  const unbindRecord = host.onOpenRecord?.((request, signal) => {
    const id = request.id?.trim();
    return id ? openAny(id, request.reason === "restore", signal) : false;
  });
  if (unbindRecord) scope.own(unbindRecord);
  if (typeof page.root.addEventListener === "function") {
    scope.listen(page.root, "molis-work:select-item", event => {
      const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown }>).detail;
      if (!detail || (detail.itemId !== null && typeof detail.itemId !== "string")) return;
      event.preventDefault();
      const id = detail.itemId?.trim() || null;
      page.run(() => openAny(id, detail.quiet === true));
    });
  }
  // Opening the page reads what is saved and nothing else: no model, no refresh of the sources, no task (WBR-24).
  page.run(() => scheduled.load());
}
