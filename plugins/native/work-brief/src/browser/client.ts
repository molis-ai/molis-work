import { codeOf, createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_SLOTS } from "../identity.js";
import type { BriefRefreshed, BriefSaved } from "../actions.js";
import { renderBrief } from "./brief.js";
import { briefPage } from "./page.js";
import { loadHead, loadVersions, refreshView } from "./reads.js";
import type { BriefPage, BriefView, NextMark, WorkBriefHost } from "./types.js";

/**
 * The brief page (docs/design/work-brief-core): the project's brief on the stage, with its versions, the bases after each sentence,
 * the person's own changes, a waiting proposal and the next steps. Every write goes through
 * Work Brief's own actions and the page reads the brief again from their answer. Objects of other plugins are drawn by the shell.
 */

type ReferenceSlot = ReturnType<WorkBriefHost["view"]["surfaceSlot"]>;

function draw(page: BriefPage, placed: ReferenceSlot[]): void {
  if (page.scope.signal.aborted) return;
  const { state, body } = page;
  const focused = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement.dataset.wbFocus ?? null : null;
  const field = body.querySelector<HTMLTextAreaElement>('[data-wb-focus="editor"]');
  const fieldId = field?.form?.dataset.wbValue;
  const scroll = body.scrollTop;
  const historyScroll = body.querySelector(".wb-pop--end")?.scrollTop;
  for (const held of placed.splice(0)) held.dispose();
  body.innerHTML = renderBrief(page);
  const failure = body.querySelector<HTMLElement>("[data-wb-failure]");
  if (failure && state.error !== null) {
    const words = document.createElement("p");
    failure.append(words);
    const retry = () => { if (!state.loading) page.run(() => loadHead(page)); };
    molisWorkRequest.show(words, state.error, globalThis.t.text("work-brief.error.failed"), { retry, check_result: retry });
  }
  for (const element of body.querySelectorAll<HTMLElement>("[data-wb-slot]")) {
    const slot = page.host.view.surfaceSlot(element, {
      slot_id: WORK_BRIEF_SLOTS[element.dataset.wbSlot as keyof typeof WORK_BRIEF_SLOTS], subjects: [{ kind: element.dataset.kind ?? "", id: element.dataset.id ?? "" }] });
    placed.push(slot);
    // A reread may replace the slot while the shell is still reserving its place.
    void slot.ready.catch(error => {
      if (!isAbort(error) && element.isConnected && !page.scope.signal.aborted) element.textContent = globalThis.t.text("work-brief.read.unreadable");
    });
  }
  // A repaint (a background refresh, an answer arriving) keeps the place and the field in hand.
  body.scrollTop = scroll;
  const history = body.querySelector(".wb-pop--end");
  if (history && historyScroll !== undefined) history.scrollTop = historyScroll;
  const editor = body.querySelector<HTMLTextAreaElement>('[data-wb-focus="editor"]');
  if (editor && field && fieldId === state.editing) editor.replaceWith(field);
  else if (editor) { editor.focus(); editor.setSelectionRange(editor.value.length, editor.value.length); }
  if (focused) body.querySelector<HTMLElement>(`[data-wb-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

/** A write on the brief: the page is busy while it runs; a conflict means someone else moved the brief, so it is read again and said. */
async function write<O>(page: BriefPage, capability: string, input: Record<string, unknown>): Promise<O | null> {
  page.state.busy = "write";
  page.render();
  try { return await page.call<O>(capability, input); }
  catch (error) {
    if (codeOf(error) !== "work_brief.conflict") throw error;
    page.toast(globalThis.t.text("work-brief.conflict.reread"), true);
    await loadHead(page, { quiet: true, finishWrite: true });
    return null;
  }
}

const briefOf = (page: BriefPage) => page.state.head?.brief ?? null;

async function refresh(page: BriefPage): Promise<void> {
  const { state } = page;
  state.busy = "refresh";
  state.pop = "";
  page.render();
  try {
    const briefId = briefOf(page)?.brief_id ?? state.briefId;
    const answer = await page.call<BriefRefreshed>("work-brief.briefs.refresh", briefId ? { brief_id: briefId } : {});
    state.delta = { changed: answer.changed, version: answer.version.version, changes: answer.changes };
    state.old = null;
  } catch (error) {
    state.busy = "";
    page.render();
    throw error;
  }
  await loadHead(page, { quiet: true, finishWrite: true });
}

/** Open a specific brief (topic brief or 111-2 saved copy), or return to the partition's home brief (`null`). */
async function openBrief(page: BriefPage, briefId: string | null, signal?: AbortSignal): Promise<boolean> {
  const { state } = page;
  const nextId = briefId && briefId.trim() ? briefId.trim() : null;
  if (state.briefId !== nextId) {
    state.briefId = nextId;
    state.old = null;
    state.pop = "";
    state.editing = "";
    state.picks = {};
    state.delta = null;
    state.history = null;
    state.error = null;
  }
  const loaded = await loadHead(page, { ...(signal ? { signal } : {}) });
  return Boolean(loaded && (!nextId || page.state.head?.brief?.brief_id === nextId));
}

async function openVersion(page: BriefPage, version: number): Promise<void> {
  const { state } = page, brief = briefOf(page);
  if (!brief) return;
  state.pop = "";
  if (version === brief.current_version) { state.old = null; page.render(); return; }
  state.old = await page.call<BriefView>("work-brief.briefs.get", { brief_id: brief.brief_id, version });
  state.thenNow = "then";
  state.editing = "";
  page.render();
}

async function saveClaim(page: BriefPage, claimId: string, value: string | null): Promise<void> {
  const brief = briefOf(page);
  if (!brief) return;
  if (value !== null && !value.trim()) { page.toast(globalThis.t.text("work-brief.claim.empty"), true); return; }
  const answer = await write<BriefSaved>(page, "work-brief.briefs.edit", { brief_id: brief.brief_id, ...(claimId === "+" ? {} : { claim_id: claimId }), text: value === null ? null : value.trim() });
  if (!answer) return;
  page.state.editing = "";
  page.state.delta = null;
  await loadHead(page, { quiet: true, finishWrite: true });
}

async function resolve(page: BriefPage, discard: boolean): Promise<void> {
  const brief = briefOf(page), proposal = page.state.head?.proposal;
  if (!brief || !proposal) return;
  const choices = proposal.conflicts.map(conflict => ({ claim_id: conflict.claim_id, take: page.state.picks[conflict.claim_id] }));
  if (!discard && choices.some(choice => !choice.take)) { page.toast(globalThis.t.text("work-brief.proposal.pick-all"), true); return; }
  const answer = await write<BriefSaved>(page, "work-brief.proposals.resolve", { brief_id: brief.brief_id, proposal_id: proposal.proposal_id, ...(discard ? { discard: true } : { choices }) });
  if (!answer) return;
  page.state.picks = {};
  page.toast(globalThis.t.text(discard ? "work-brief.proposal.dropped" : "work-brief.proposal.done"));
  await loadHead(page, { quiet: true, finishWrite: true });
}

async function fix(page: BriefPage, version: number): Promise<void> {
  const brief = briefOf(page);
  if (!brief) return;
  page.state.pop = "";
  const answer = await write(page, "work-brief.versions.fix", { brief_id: brief.brief_id, version });
  if (!answer) return;
  page.toast(globalThis.t.text("work-brief.fixed.toast"));
  await loadHead(page, { quiet: true, finishWrite: true });
  if (page.state.old) await openVersion(page, version);
}

/** A next step: run the prepared action as the person, set it aside, take that back, or hand it to the Assistant with the brief it is from. */
async function nextStep(page: BriefPage, action: string, optionId: string): Promise<void> {
  const head = page.state.head, brief = head?.brief, option = head?.version?.next.find(entry => entry.option_id === optionId);
  if (!brief) return;
  if (!option && (action !== "undo-next" || !head.marks.some(mark => mark.option_id === optionId && mark.state === "unknown"))) return;
  const input = { brief_id: brief.brief_id, option_id: optionId };
  if (action === "run-next") {
    page.state.busy = "write";
    page.render();
    try {
      const { mark } = await page.call<{ mark: NextMark }>("work-brief.next.run", input);
      page.toast(globalThis.t.text(mark.state === "done" ? "work-brief.next.done-toast" : mark.state === "unknown" ? "work-brief.next.unknown-toast" : "work-brief.next.failed-toast"), mark.state !== "done");
    } finally { await loadHead(page, { quiet: true, finishWrite: true }); }
    return;
  }
  if (action === "hand-next" && option) {
    const answer = await write(page, "work-brief.next.set", { ...input, state: "handed" });
    // A conflict means the brief moved under this page and the mark was not written; the shell must not delegate the old step.
    if (!answer) return;
    // The platform's delegation message: the Assistant takes the step with the brief as what it is about; only the person's press sent it.
    window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: { message_id: `work-brief-${optionId}`, purpose: "delegate", source: { surface: WORK_BRIEF_PLUGIN_ID, title: globalThis.t.text("work-brief.page.title") },
      object: { kind: "brief", id: brief.brief_id, title: brief.title || globalThis.t.text("work-brief.page.title"), version: head.version?.version ?? null }, text: `${option.text}\n${option.why}` } }));
    page.toast(globalThis.t.text("work-brief.next.handed-toast"));
  } else {
    if (!await write(page, "work-brief.next.set", { ...input, state: action === "skip-next" ? "later" : null })) return;
    if (action === "skip-next") page.toast(globalThis.t.text("work-brief.next.skipped-toast"));
  }
  await loadHead(page, { quiet: true, finishWrite: true });
}

/**
 * Escape or Cancel puts a popover or the sentence editor away, and the control that opened it takes the focus back (DESIGN.md
 * 「Focus and accessibility」): the version button, the footnote, the sentence's edit button or the button that adds one.
 */
function closeLayer(page: BriefPage): void {
  const { state } = page;
  const trigger = state.pop ? `pop:${state.pop}` : state.editing ? `edit:${state.editing}` : "";
  if (!trigger) return;
  state.pop = "";
  state.editing = "";
  page.render();
  page.body.querySelector<HTMLElement>(`[data-wb-focus="${CSS.escape(trigger)}"]`)?.focus();
}

/** Opens the Assistant with the brief in hand; nothing is written for the person and nothing is sent. */
function ask(page: BriefPage): void {
  const brief = briefOf(page);
  document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { new: true, source: { surface: WORK_BRIEF_PLUGIN_ID, title: globalThis.t.text("work-brief.page.title") },
    ...(brief ? { object: { kind: "brief", id: brief.brief_id, title: brief.title || globalThis.t.text("work-brief.page.title") } } : {}) } }));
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
    case "back": state.old = null; state.pop = ""; page.render(); return;
    case "refresh": await refresh(page); return;
    case "version": await openVersion(page, Number(value)); return;
    case "fix": await fix(page, Number(value)); return;
    case "edit-claim": state.editing = value; state.pop = ""; page.render(); return;
    case "cancel-edit": closeLayer(page); return;
    case "remove-claim": await saveClaim(page, value, null); return;
    case "pick": { const at = value.indexOf(":"), take = value.slice(0, at), claimId = value.slice(at + 1); if (claimId && (take === "mine" || take === "theirs")) state.picks[claimId] = take; page.render(); return; }
    case "resolve": await resolve(page, false); return;
    case "discard": await resolve(page, true); return;
    case "run-next": case "hand-next": case "skip-next": case "undo-next": await nextStep(page, action, value); return;
    case "ask": ask(page); return;
    default: return;
  }
}

export function mountWorkBrief(host: WorkBriefHost): void {
  const placed: ReferenceSlot[] = [];
  const page = briefPage(host, view => draw(view, placed));
  if (!page) return;
  const { scope, body, state } = page;
  // Not quiet: a check that cannot read says so, with its own retry, rather than leaving the old view as if checked.
  page.recheck = () => loadHead(page, { finishWrite: true });
  scope.listen(body, "click", event => {
    const target = event.target as Element;
    const button = target.closest<HTMLElement>("[data-wb-act]");
    if (button && body.contains(button)) {
      if (button.matches("button[type=submit]")) return;
      event.preventDefault();
      if (button.getAttribute("aria-disabled") === "true" || (button as HTMLButtonElement).disabled) return;
      page.run(() => onAct(page, button.dataset.wbAct ?? "", button.dataset.wbValue ?? ""));
      return;
    }
    // A click outside an open popover closes it.
    if (state.pop && !target.closest(".wb-anchor")) { state.pop = ""; page.render(); }
  });
  // On the frame's document: a click on a popover's text leaves the focus on the page's body, and Escape still puts the popover away.
  const ime = createImeGuard();
  ime.bind(document, scope.signal);
  scope.listen(document, "keydown", event => {
    const key = event as KeyboardEvent;
    if (key.key !== "Escape" || ime.isActive(key) || (!state.pop && !state.editing)) return;
    key.preventDefault();
    closeLayer(page);
  });
  scope.listen(body, "submit", event => {
    const form = (event.target as HTMLElement).closest<HTMLFormElement>('form[data-wb-form="claim"]');
    if (!form) return;
    event.preventDefault();
    if (state.busy) return;
    const value = new FormData(form).get("text");
    page.run(() => saveClaim(page, form.dataset.wbValue ?? "+", typeof value === "string" ? value : ""));
  });
  scope.own(() => { for (const held of placed.splice(0)) held.dispose(); });
  scope.own(host.onRefresh(event => refreshView(page, event)));
  const notifyUnreadable = (itemId: string) => {
    if (typeof page.root.dispatchEvent === "function") {
      page.root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId } }));
    }
  };
  const unbindRecord = host.onOpenRecord?.(async (request, recordSignal) => {
    const id = typeof request.id === "string" && request.id.trim() ? request.id.trim() : null;
    if (!id) return false;
    const shown = await openBrief(page, id, recordSignal);
    if (!shown && !recordSignal?.aborted && !scope.signal.aborted) notifyUnreadable(id);
    return shown;
  });
  if (unbindRecord) scope.own(unbindRecord);
  if (typeof page.root.addEventListener === "function") {
    scope.listen(page.root, "molis-work:select-item", event => {
      const detail = (event as CustomEvent<{ itemId?: unknown }>).detail;
      if (!detail || (detail.itemId !== null && typeof detail.itemId !== "string")) return;
      event.preventDefault();
      const nextId = typeof detail.itemId === "string" && detail.itemId.trim() ? detail.itemId.trim() : null;
      page.run(async () => {
        const shown = await openBrief(page, nextId);
        if (nextId && !shown && !scope.signal.aborted) notifyUnreadable(nextId);
      });
    });
  }
  // Opening the page reads what is saved and nothing else: no model, no refresh of the sources, no task (WBR-24).
  page.run(() => loadHead(page));
}
