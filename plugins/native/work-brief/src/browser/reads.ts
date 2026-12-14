import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { BRIEF_KIND, WORK_BRIEF_VIEW_ID } from "../identity.js";
import { failureOf } from "./page.js";
import type { BriefPage, BriefVersionHead, BriefView } from "./types.js";

/** Replace the open history window, or append the next page the person asked for. */
export async function loadVersions(page: BriefPage, more = false, signal = page.scope.signal): Promise<void> {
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
    if (current()) page.toast(error instanceof Error ? error.message : globalThis.t.text("work-brief.error.failed"), true);
  } finally {
    if (current()) { state.historyLoading = false; page.render(); }
  }
}

/** Read the saved brief first. The comparison and any open historical version follow under the same read lifetime. */
export async function loadHead(page: BriefPage, options: { quiet?: boolean; finishWrite?: boolean; signal?: AbortSignal } = {}): Promise<boolean> {
  const { state } = page, signal = options.signal ?? page.scope.signal;
  if (signal.aborted || page.scope.signal.aborted) return false;
  const request = ++state.headRead;
  const current = () => !signal.aborted && !page.scope.signal.aborted && request === state.headRead;
  const read = async (input: Record<string, unknown>) => {
    try { return await page.call<BriefView>("work-brief.briefs.get", input); }
    finally { if (options.signal && current() && (state.editing || state.busy)) await page.whenIdle(signal); }
  };
  if (!options.quiet) { state.loading = true; page.render(); }
  try {
    const head = await read(state.briefId ? { brief_id: state.briefId } : {});
    if (!current()) return false;
    if (options.finishWrite) state.busy = "";
    if (state.old && (!head.version || state.old.brief?.brief_id !== head.brief?.brief_id)) state.old = null;
    if (state.delta && state.delta.version !== head.brief?.current_version) state.delta = null;
    const previous = state.head?.proposal, proposal = head.proposal;
    state.picks = previous && proposal && previous.proposal_id === proposal.proposal_id ? Object.fromEntries(Object.entries(state.picks).filter(([id]) => {
      const was = previous.conflicts.find(conflict => conflict.claim_id === id);
      return was && proposal.conflicts.some(conflict => conflict.claim_id === id && conflict.mine === was.mine && conflict.theirs === was.theirs);
    })) : {};
    state.head = head;
    state.error = "";
    state.loading = false;
    page.render();
    if (!head.brief || !head.version) return Boolean(head.brief || !state.briefId);
    const brief_id = head.brief.brief_id, base = head.version.base_version;
    if (base) {
      const compared = await read({ brief_id, version: head.version.version, compare_with: base });
      if (!current()) return false;
      state.head = { ...head, changes: compared.changes ?? [] };
      if (!state.editing && !state.busy) page.render();
    }
    const old = state.old;
    if (options.signal && old?.version) {
      let updated: BriefView | null;
      try { updated = await read({ brief_id, version: old.version.version }); }
      catch (error) { if (failureOf(error).code !== "work_brief.not_found") throw error; updated = null; }
      if (!current()) return false;
      if (state.old === old) { state.old = updated; page.render(); }
    }
    if (state.pop === "ver") await loadVersions(page, false, signal);
    return true;
  } catch (error) {
    if (!current()) return false;
    state.loading = false;
    // A failed reread after a write must offer a retry before enabling the old controls.
    if (state.head && options.quiet && !(options.finishWrite && state.busy)) return false;
    if (options.finishWrite) state.busy = "";
    state.error = error instanceof Error && error.message ? error.message : globalThis.t.text("work-brief.error.failed");
    page.render();
    return false;
  }
}

export async function refreshView(page: BriefPage, { signal, target }: RefreshEvent): Promise<void> {
  if (target?.topics && !target.topics.some(topic => topic === "self" || topic === `view:${WORK_BRIEF_VIEW_ID}`)) return;
  const briefId = page.state.briefId ?? page.state.head?.brief?.brief_id;
  if (target?.subjects && !target.subjects.some(subject => subject.kind === BRIEF_KIND && (!briefId || subject.id === briefId))) return;
  await page.whenIdle(signal);
  if (!signal.aborted) await loadHead(page, { quiet: Boolean(page.state.head), signal });
}
