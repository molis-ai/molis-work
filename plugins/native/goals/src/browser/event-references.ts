import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { GOAL_CONCERN_CITED_SUBJECT_LIMIT } from "../contract/goal-event-state.js";

type Host = Pick<UiPluginClientHost<HTMLElement>, "invokeAction" | "subjectKinds" | "surfaceFor" | "pluginTitle" | "view">;
type Candidate = { kind: string; id: string; label: string };

/** References remain owner objects: the form keeps kind/id; the owner's presentation supplies the visible name. */
export function mountConcernReferences(pane: HTMLElement, host: Host, signal: AbortSignal) {
  const slots = new Map<HTMLElement, { dispose(): void }>();
  const searches = new WeakMap<HTMLElement, number>();
  const latestCandidates = new WeakMap<HTMLElement, Candidate[]>();
  function refresh() {
    for (const [node, slot] of slots) if (!pane.contains(node)) { slot.dispose(); slots.delete(node); }
    for (const node of pane.querySelectorAll<HTMLElement>("[data-goal-cited]")) {
      if (slots.has(node)) continue;
      const slot = host.view.surfaceSlot(node, { slot_id: "goals.cited", subjects: [{ kind: node.dataset.kind!, id: node.dataset.id! }] });
      slots.set(node, slot);
      void slot.ready.catch(() => { if (node.isConnected && !signal.aborted) node.textContent = globalThis.t.text("goals.references.unavailable"); });
    }
    for (const picker of pane.querySelectorAll<HTMLElement>("[data-concern-references]:not([data-ready])")) {
      picker.dataset.ready = "true";
      const select = picker.querySelector<HTMLSelectElement>("[data-reference-kind]")!;
      for (const kind of host.subjectKinds()) {
        const option = document.createElement("option"); option.value = kind;
        const surface = host.surfaceFor(kind);
        option.textContent = (surface && host.pluginTitle?.(surface)) || kind;
        select.append(option);
      }
      picker.querySelector<HTMLButtonElement>("[data-reference-search]")!.disabled = !select.options.length;
    }
  }
  function drawResults(picker: HTMLElement) {
    const candidates = latestCandidates.get(picker) ?? [];
    const results = picker.querySelector<HTMLElement>("[data-reference-results]")!;
    results.replaceChildren();
    const selected = picker.querySelector<HTMLElement>("[data-reference-selected]")!;
    for (const candidate of candidates) {
      if ([...selected.children].some(node => (node as HTMLElement).dataset.kind === candidate.kind && (node as HTMLElement).dataset.id === candidate.id)) continue;
      const button = document.createElement("button"); button.type = "button"; button.className = "mw-btn mw-btn--secondary";
      button.textContent = candidate.label;
      button.addEventListener("click", () => {
        const status = picker.querySelector<HTMLElement>("[data-reference-status]")!;
        if (selected.children.length >= GOAL_CONCERN_CITED_SUBJECT_LIMIT) { status.textContent = globalThis.t.text("goals.references.limit"); return; }
        const row = document.createElement("div"); row.className = "mw-item"; row.dataset.citedSelection = "";
        row.dataset.kind = candidate.kind; row.dataset.id = candidate.id;
        const label = document.createElement("span"); label.textContent = candidate.label;
        const remove = document.createElement("button"); remove.type = "button"; remove.className = "mw-btn mw-btn--secondary mw-btn--sm";
        remove.textContent = globalThis.t.text("goals.references.remove"); remove.addEventListener("click", () => { row.remove(); drawResults(picker); }, { signal });
        row.append(label, remove); selected.append(row); status.textContent = "";
        drawResults(picker);
      }, { signal });
      results.append(button);
    }
  }
  async function search(picker: HTMLElement) {
    const seq = (searches.get(picker) ?? 0) + 1; searches.set(picker, seq);
    const kind = picker.querySelector<HTMLSelectElement>("[data-reference-kind]")!.value;
    const query = picker.querySelector<HTMLInputElement>("[data-reference-query]")!.value.trim();
    const status = picker.querySelector<HTMLElement>("[data-reference-status]")!;
    latestCandidates.set(picker, []);
    picker.querySelector("[data-reference-results]")!.replaceChildren();
    if (!kind || !query) { status.textContent = globalThis.t.text("goals.references.query"); return; }
    status.textContent = globalThis.t.text("goals.references.loading");
    const current = () => !signal.aborted && pane.contains(picker) && searches.get(picker) === seq;
    try {
      const answer = await host.invokeAction<{ candidates: Candidate[] }>({ capability_id: "search.references" }, { kinds: [kind], query, limit: 8 });
      if (!current()) return;
      status.textContent = answer.candidates.length ? "" : globalThis.t.text("goals.references.empty");
      latestCandidates.set(picker, answer.candidates);
      drawResults(picker);
    } catch { if (current()) status.textContent = globalThis.t.text("goals.references.unavailable"); }
  }
  pane.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null;
    const picker = target?.closest<HTMLElement>("[data-concern-references]");
    if (picker && target?.closest("[data-reference-search]")) void search(picker);
  }, { signal });
  pane.addEventListener("keydown", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === "Enter" && target?.matches("[data-reference-query]")) { event.preventDefault(); void search(target.closest<HTMLElement>("[data-concern-references]")!); }
  }, { signal });
  pane.addEventListener("change", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.matches("[data-reference-kind]")) void search(target.closest<HTMLElement>("[data-concern-references]")!);
  }, { signal });
  // A response to an older query must not be offered as the current query's result.
  pane.addEventListener("input", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.matches("[data-reference-query]")) return;
    const picker = target.closest<HTMLElement>("[data-concern-references]")!;
    searches.set(picker, (searches.get(picker) ?? 0) + 1);
    latestCandidates.set(picker, []);
    picker.querySelector("[data-reference-results]")!.replaceChildren();
    picker.querySelector("[data-reference-status]")!.textContent = "";
  }, { signal });
  return { refresh, dispose() { for (const slot of slots.values()) slot.dispose(); slots.clear(); } };
}
