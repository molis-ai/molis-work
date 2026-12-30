/**
 * That something a page shows as waiting on the person may have changed (specs/work-line WLN-27; user decision 2026-11-15): the
 * page's one subscription (`GET /api/events`) says so, and the page reads `GET /api/attention` once again. Nothing is
 * polled. `null` is a change that belongs to no one project (the Assistant's store, which holds personal and project works): every page hears it.
 */
const pending = new Set<string | null>();
const EACH = new Set<(projectId: string | null) => void>();
let scheduled = false;

const flush = () => {
  scheduled = false;
  const changed = [...pending]; pending.clear();
  for (const projectId of changed) {
    for (const listener of EACH) try { listener(projectId); } catch { /* one listener's fault stays its own */ }
  }
};

/** Something under `projectId` (or under no one project, `null`) may have changed; said once per turn of the event loop, after the write's own commit. */
export function attentionChanged(projectId: string | null): void {
  pending.add(projectId);
  if (!scheduled) { scheduled = true; setImmediate(flush); }
}

/**
 * Hear which project changed, once a turn for each (`null`: the Assistant's own store): for the Host's own looks that read only
 * where something changed (the Assistant's reports on tasks no conversation started), not for pages.
 */
export function onAttentionChangeOf(listener: (projectId: string | null) => void): () => void {
  EACH.add(listener);
  return () => { EACH.delete(listener); };
}
