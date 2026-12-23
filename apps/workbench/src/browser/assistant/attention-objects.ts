import { el, subjectKey } from "./stage.js";
import type { Host, Session, Subject } from "./types.js";

/** The objects that want a look (「要你看的」): how many and which, for the card stack, and their list over the input. */
export function createAttentionObjects({ host, island, session, you, changed }: { host: Host; island: HTMLElement; session: Session; you: HTMLElement | null; changed: () => void }) {
  const pop = island.querySelector<HTMLElement>("[data-assistant-attention]"), list = el("div", "assistant-attention-objects");
  list.dataset.attentionObjects = "";
  pop?.append(el("p", "assistant-popover-title", globalThis.t.text("workbench.assistant-notice.to-look-at")), list);
  const read = (body: unknown, signal: AbortSignal) => host.positionRead!("/api/host/surface-attention", body, signal);
  const objects = pop && host.positions?.mount(list, read, { source: () => ({}), onNavigate: () => close() });
  let count = 0, subjects: Subject[] = [], restorable = false, reading: AbortController | null = null, readAt: string | null | undefined = null;
  let trigger: HTMLElement | null = null, only: Set<string> | null = null;
  const readCount = (cursor?: string) => {
    if (!objects || document.hidden || cursor !== undefined && cursor === readAt) return;
    readAt = cursor; reading?.abort(); const pending = reading = new AbortController();
    read({ count: true }, pending.signal).then(result => {
      if (pending.signal.aborted || pending !== reading) return;
      count = result.count; subjects = Array.isArray(result.subjects) ? result.subjects : []; restorable = result.can_restore === true; changed();
    }, () => { if (!pending.signal.aborted && pending === reading) readAt = null; });
  };
  const paintOnly = () => {
    const rowsOf = (scope: HTMLElement) => [...scope.querySelectorAll<HTMLElement>("[data-home-row]")];
    for (const row of rowsOf(list)) row.hidden = only !== null && !only.has(row.dataset.homeSubjectKind + ":" + row.dataset.homeSubjectId);
    for (const group of list.querySelectorAll<HTMLElement>("[data-home-group]")) group.hidden = rowsOf(group).length > 0 && rowsOf(group).every(row => row.hidden);
  };
  const observer = new MutationObserver(paintOnly); observer.observe(list, { childList: true, subtree: true });
  const close = () => { if (pop) pop.hidden = true; objects?.clear(); };
  const open = (from: HTMLElement | null, subjectsOnly?: Subject[]) => {
    if (!pop || session.signal.aborted) return;
    only = subjectsOnly ? new Set(subjectsOnly.map(subjectKey)) : null; trigger = from ?? you;
    const at = trigger?.isConnected ? trigger.getBoundingClientRect() : null, frame = (pop.offsetParent || island).getBoundingClientRect();
    pop.style.right = at ? Math.round(Math.max(8 - (innerWidth - frame.right), Math.min(frame.right - at.right, frame.right - 8 - Math.min(420, frame.width)))) + "px" : "";
    pop.hidden = false;
    void objects?.update().then(() => {
      if (pop.hidden) return;
      const first = [...list.querySelectorAll<HTMLElement>("[data-home-row] [tabindex], [data-home-row] button, .surface-correction-default summary")].find(node => node.closest<HTMLElement>("[data-home-row]") && node.checkVisibility() && !(node as HTMLButtonElement).disabled);
      (first || list.querySelector<HTMLElement>(".surface-correction-default summary"))?.focus();
    });
  };
  document.addEventListener("molis-work:attention", event => readCount((event as CustomEvent<{ board_cursor?: string }>).detail?.board_cursor), { signal: session.signal });
  document.addEventListener("molis-work:attention-refresh", () => readCount(), { signal: session.signal });
  session.signal.addEventListener("abort", () => { reading?.abort(); subjects = []; only = null; observer.disconnect(); objects?.destroy(); if (pop) pop.hidden = true; }, { once: true });
  return {
    pop, open, close, get trigger() { return trigger; }, get subjects() { return subjects; },
    /** The person put some of them away and none is left: their list is still where that is taken back. */
    get restorable() { return restorable && !count; },
  };
}
