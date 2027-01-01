import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { readGoalArtifacts } from "./artifact-reads.js";
import { GOALS_PLUGIN_API } from "../plugin-api.js";
import type { Route } from "./dom.js";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, format } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { historyStatusLabel, historyTypeLabel, isHistoryType } from "../event-history-keys.js";
import { relationWord } from "../relation-words.js";

type VersionReference = ArtifactReference;
interface RecordedDeliverable { readonly version: number | null; readonly reference: VersionReference; readonly title: string | null; readonly proposed?: boolean; readonly reason?: string }
interface LibraryVersion { readonly reference: VersionReference; readonly title: string; readonly version?: number | null; readonly type_title?: string }
/** A version or a material the person ticked or unticked in the closure form and has not handed in. */
export interface Tick { readonly name: string; readonly value: string; readonly checked: boolean; readonly proposed: boolean }
interface PinCandidate { readonly subject: unknown; readonly title: string }

const isToggleControl = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): control is HTMLInputElement =>
  control.type === "checkbox" || control.type === "radio";

/** Whether any non-deliverable control in the closure form differs from how the page drew it. */
function closureControlsEdited(form: ParentNode): boolean {
  for (const control of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input[name], textarea[name], select[name]")) {
    if (control.closest("[data-closure-deliverables]")) continue;
    if (isToggleControl(control)) { if (control.checked !== control.defaultChecked) return true; }
    else if (control instanceof HTMLSelectElement) {
      const options = [...control.options];
      const drawn = options.some((option) => option.defaultSelected) ? options.every((option) => option.selected === option.defaultSelected) : control.selectedIndex <= 0;
      if (!drawn) return true;
    } else if (control.value !== control.defaultValue) return true;
  }
  return false;
}

/** Propagates cleared proposal ticks back to `DraftStore` and dismisses a restored-draft banner when no edits remain. */
function syncClosureDraft(form: HTMLElement): void {
  form.dispatchEvent(new Event("change", { bubbles: true }));
  const formStatus = form.querySelector<HTMLElement>("[data-form-status]");
  if (formStatus?.querySelector("[data-form-draft-clear]") && !editedTicks(form).length && !closureControlsEdited(form)) {
    formStatus.hidden = true;
    formStatus.replaceChildren();
  }
}

/** The ticks a closure form holds: what the person changed in its list, or, before the list was read, what their draft puts back in it. */
export function editedTicks(form: ParentNode): Tick[] {
  const box = form.querySelector<HTMLElement>("[data-closure-deliverables]");
  if (box?.dataset.ticks) return JSON.parse(box.dataset.ticks) as Tick[];
  return [...box?.querySelectorAll<HTMLInputElement>('input[name="deliverable"], input[name="deliverable-pin"]') ?? []]
    .filter((input) => !input.disabled && input.checked !== (input.dataset.was === "true"))
    .map((input) => ({ name: input.name, value: input.value, checked: input.checked, proposed: input.dataset.proposed !== undefined }));
}

/**
 * The closure form's deliverables (specs/artifact-positioning A5): versions in the 成果库, recorded before closing, and the
 * Goal's own materials, which can be pinned on the spot.
 */
export function eventDeliverables(host: { readonly route: Route; readonly goalId: () => string }) {
  const { route, goalId } = host;
  let latest = 0;
  const releaseDraftTicks = (form: HTMLElement, box: HTMLElement) => {
    if (!box.dataset.ticks) return;
    delete box.dataset.ticks;
    const list = box.querySelector<HTMLElement>("[data-closure-deliverable-list]");
    if (list) list.inert = false;
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
    if (submit) submit.disabled = false;
    const retry = box.querySelector<HTMLElement>("[data-reconcile-deliverables]");
    if (retry) retry.hidden = true;
    const status = box.querySelector<HTMLElement>("[data-deliverable-read-status]");
    if (status) status.hidden = true;
  };
  const loadDeliverables = async (form: HTMLElement, reconcile = false) => {
    const box = form.querySelector<HTMLElement>("[data-closure-deliverables]"), currentGoal = goalId();
    if (!box || (!reconcile && !box.dataset.ticks && box.dataset.loadedFor === currentGoal)) return;
    const list = box.querySelector<HTMLElement>("[data-closure-deliverable-list]");
    const status = box.querySelector<HTMLElement>("[data-deliverable-read-status]");
    if (!list || !status) return;
    // Read again while an earlier read is on its way: only the later one is shown.
    const checkingPin = reconcile && Boolean(box.dataset.pinUnknown);
    const turn = ++latest, left = () => goalId() !== currentGoal || !form.isConnected || !checkingPin && turn !== latest;
    // A list already on show stays, with what the person ticks, until the new one takes its place.
    const again = reconcile || Boolean(list.querySelector("input"));
    if (box.dataset.ticks) {
      list.inert = true;
      const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
      if (submit) submit.disabled = true;
      status.hidden = false;
      status.textContent = globalThis.t.text("goals.event-document-deliverables.loading-selection");
    } else if (again) {
      status.hidden = false;
      status.textContent = globalThis.t.text("goals.event-document-deliverables.loading-artifacts");
    }
    else list.textContent = globalThis.t.text("goals.event-document-deliverables.loading-artifacts");
    try {
      const read = <T>(path: string) => molisWorkRequest<T>(route(path), { fallback: globalThis.t.text("goals.event-document-deliverables.deliverable-list-could-not-be-read-check-again") });
      const readPages = <T>(kind: "deliverables" | "candidates") => readGoalArtifacts<T>(route, currentGoal, kind, left,
        globalThis.t.text("goals.event-document-deliverables.deliverable-list-could-not-be-read-check-again"));
      const [library, recorded, candidates] = await Promise.all([read<{ versions?: LibraryVersion[] }>("/api/artifacts/versions"),
        readPages<RecordedDeliverable>("deliverables"), readPages<PinCandidate>("candidates")]);
      if (left()) return;
      const key = (reference: VersionReference) => reference.version_uuid;
      const listed = new Set(recorded.map(item => key(item.reference)));
      const was = new Set(recorded.filter(item => !item.proposed).map(item => key(item.reference)));
      const chosen = new Set(was), pins = new Set<string>();
      let droppedProposal = false;
      for (const tick of editedTicks(form)) {
        if (tick.name === "deliverable-pin") { pins.add(tick.value); continue; }
        const version = key(JSON.parse(tick.value) as VersionReference);
        if (!tick.checked) chosen.delete(version);
        // A proposal that is gone was turned down: its tick goes with it.
        else if (!tick.proposed || listed.has(version)) chosen.add(version);
        else droppedProposal = true;
      }
      const unmatched = box.dataset.ticks ? new Set([...pins, ...chosen]) : null;
      const named = (item: RecordedDeliverable) => item.title ?? globalThis.t.text("goals.inputs.version-can-t-be-found");
      // Proposals from the assistant, Coding or a workflow stay unticked: ticking one is the person's confirmation.
      const rows: LibraryVersion[] = [...recorded.filter(item => item.proposed).map(item => ({ reference: item.reference, version: item.version, title: named(item), type_title: item.reason ? globalThis.t.text("goals.event-document-deliverables.proposed-reason", { reason: item.reason }) : globalThis.t.text("goals.event-document-deliverables.proposed-assistant") })),
        ...recorded.filter(item => !item.proposed).map(item => ({ reference: item.reference, version: item.version, title: named(item), type_title: "" })),
        ...(library.versions || []).filter(item => !listed.has(key(item.reference)))];
      const option = (fieldName: string, value: unknown, checked: boolean, title: string, meta: string) => {
        const label = document.createElement("label"), input = document.createElement("input"), name = document.createElement("span"), small = document.createElement("small");
        input.type = "checkbox";
        input.name = fieldName;
        input.value = JSON.stringify(value);
        input.checked = checked;
        input.dataset.was = String(checked);
        name.textContent = title;
        small.textContent = meta;
        label.append(input, name, small);
        return { label, input };
      };
      // The Goal's own materials can be pinned on the spot: the current content becomes a new version and is handed in.
      const attempted: string[] = JSON.parse(box.dataset.attemptedPins || "[]");
      const pinnable = candidates.map(item => {
        const row = option("deliverable-pin", item.subject, false, item.title, globalThis.t.text("goals.event-document-deliverables.pin-current-content-hand"));
        row.input.disabled = attempted.includes(row.input.value);
        row.input.checked = !row.input.disabled && pins.has(row.input.value);
        if (row.input.checked) unmatched?.delete(row.input.value);
        return row.label;
      });
      const versions = rows.map(item => {
        const row = option("deliverable", item.reference, chosen.has(key(item.reference)), item.title, [item.type_title, item.version == null ? "" : "v" + item.version].filter(Boolean).join(" · "));
        if (row.input.checked) unmatched?.delete(key(item.reference));
        row.input.dataset.was = String(was.has(key(item.reference)));
        if (listed.has(key(item.reference)) && !was.has(key(item.reference))) row.input.dataset.proposed = "";
        return row.label;
      });
      list.replaceChildren(...(pinnable.length || versions.length ? [...pinnable, ...versions]
        : [Object.assign(document.createElement("p"), { className: "form-note", textContent: globalThis.t.text("goals.event-document-deliverables.results-library-has-no-versions-yet-save-one") })]));
      box.dataset.loadedFor = currentGoal;
      // Entries left after drawing the choices are no longer available. Do not select a replacement.
      const missingSelection = unmatched && (droppedProposal || unmatched.size > 0);
      releaseDraftTicks(form, box);
      if (droppedProposal || missingSelection) syncClosureDraft(form);
      if (checkingPin) {
        delete box.dataset.pinUnknown;
        const reconcileButton = box.querySelector<HTMLElement>("[data-reconcile-deliverables]");
        if (reconcileButton) reconcileButton.hidden = true;
        status.textContent = globalThis.t.text("goals.event-document-deliverables.checked-if-pinned-version-exists-without-goal-link");
        const formStatus = form.querySelector<HTMLElement>("[data-form-status]");
        if (formStatus) formStatus.hidden = true;
      } else if (missingSelection) {
        status.hidden = false;
        status.textContent = globalThis.t.text("goals.event-document-deliverables.selection-unavailable");
      } else status.hidden = true;
    } catch {
      if (left()) return;
      if (box.dataset.ticks) {
        status.hidden = false;
        status.textContent = globalThis.t.text("goals.event-document-deliverables.retry-selection");
        const retry = box.querySelector<HTMLElement>("[data-reconcile-deliverables]");
        if (retry) retry.hidden = false;
      } else if (again) status.textContent = globalThis.t.text("goals.event-document-deliverables.deliverable-list-could-not-be-read-check-again");
      else list.textContent = globalThis.t.text("goals.event-document-deliverables.results-library-cannot-be-read-right-now-can");
    }
  };
  const saveDeliverables = async (form: HTMLElement, currentGoal: string) => {
    const box = form.querySelector<HTMLElement>("[data-closure-deliverables]");
    if (box?.dataset.pinUnknown) throw new Error(globalThis.t.text("goals.event-document-deliverables.pin-result-still-unknown-check-deliverables-before-continuing"));
    for (const input of form.querySelectorAll<HTMLInputElement>('input[name="deliverable"], input[name="deliverable-pin"]')) {
      if (input.checked === (input.dataset.was === "true")) continue;
      const pin = input.name === "deliverable-pin";
      if (pin && box) box.dataset.attemptedPins = JSON.stringify([...JSON.parse(box.dataset.attemptedPins || "[]"), input.value]);
      try {
        const writeKey = globalThis.crypto?.randomUUID?.() || String(Date.now()) + Math.random();
        await molisWorkRequest(route(GOALS_PLUGIN_API + "/goals/" + encodeURIComponent(currentGoal) + "/deliverables"), { method: "POST",
          headers: { accept: "application/json" },
          body: { [pin ? "subject" : "reference"]: JSON.parse(input.value), delivered: input.checked, idempotency_key: writeKey }, fallback: globalThis.t.text("goals.event-document-deliverables.deliverables-were-not-recorded") });
        input.dataset.was = String(input.checked);
        // A pinned version is now an ordinary deliverable; pinning again would write another version.
        if (pin) input.disabled = true;
      } catch (error) {
        if (!pin || !box) throw error;
        box.dataset.pinUnknown = "true";
        input.disabled = true;
        const reconcileButton = box.querySelector<HTMLElement>("[data-reconcile-deliverables]");
        if (reconcileButton) reconcileButton.hidden = false;
        throw new Error(globalThis.t.text("goals.event-document-deliverables.pin-result-still-unknown-check-deliverables-before-continuing"));
      }
    }
  };
  /** The person answered proposals on the Goal page: one they turned down loses a tick it still had here, and the list is read again when next shown. */
  const proposalsAnswered = (form: HTMLElement, left: ReadonlySet<string>) => {
    let changed = false;
    for (const input of form.querySelectorAll<HTMLInputElement>('input[name="deliverable"][data-proposed]')) {
      if (!left.has((JSON.parse(input.value) as VersionReference).version_uuid)) {
        if (input.checked) changed = true;
        input.checked = false;
      }
    }
    const box = form.querySelector<HTMLElement>("[data-closure-deliverables]");
    if (box?.dataset.ticks) {
      const parsed = JSON.parse(box.dataset.ticks) as Tick[];
      const kept = parsed.filter((tick) =>
        tick.name !== "deliverable" || !tick.proposed || left.has((JSON.parse(tick.value) as VersionReference).version_uuid));
      if (kept.length !== parsed.length) {
        changed = true;
        if (kept.length) box.dataset.ticks = JSON.stringify(kept);
        else releaseDraftTicks(form, box);
      }
    }
    delete box?.dataset.loadedFor;
    if (changed) syncClosureDraft(form);
  };
  return { loadDeliverables, saveDeliverables, proposalsAnswered };
}

type Host = Pick<UiPluginClientHost<HTMLElement>, "invokeAction" | "subjectKinds" | "surfaceFor" | "pluginTitle" | "view">;
type Candidate = { kind: string; id: string; label: string };
/** An object a concern cites, named as it was when the person picked it. */
export type Cited = Candidate;
const CITED = "[data-cited-selection]";
/** The objects a concern form cites. */
export const citedIn = (form: ParentNode): Cited[] => [...form.querySelectorAll<HTMLElement>(CITED)]
  .map((row) => ({ kind: row.dataset.kind!, id: row.dataset.id!, label: row.firstElementChild?.textContent ?? "" }));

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
  function cite(picker: ParentNode, candidate: Candidate) {
    const row = document.createElement("div"); row.className = "mw-item"; row.dataset.citedSelection = "";
    row.dataset.kind = candidate.kind; row.dataset.id = candidate.id;
    const label = document.createElement("span"); label.textContent = candidate.label;
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "mw-btn mw-btn--secondary mw-btn--sm";
    remove.textContent = globalThis.t.text("goals.references.remove");
    remove.addEventListener("click", () => { const from = row.closest<HTMLElement>("[data-concern-references]"); row.remove(); if (from) drawResults(from); }, { signal });
    row.append(label, remove); picker.querySelector("[data-reference-selected]")?.append(row);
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
        cite(picker, candidate);
        picker.querySelector<HTMLElement>("[data-reference-status]")!.textContent = "";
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
      const answer = await host.invokeAction<{ candidates: Candidate[] }>({ capability_id: "search.references" }, { kinds: [kind], query, limit: 8 }, { readOnly: true });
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
  const ime = createImeGuard();
  ime.bind(pane, signal);
  pane.addEventListener("keydown", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === "Enter" && !ime.isActive(event) && target?.matches("[data-reference-query]")) { event.preventDefault(); void search(target.closest<HTMLElement>("[data-concern-references]")!); }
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
  return { refresh, cite, dispose() { for (const slot of slots.values()) slot.dispose(); slots.clear(); } };
}

/** One record of the timeline, as `/event-timeline` lists it. */
export interface TimelineItem {
  readonly item_id: string;
  readonly event_id?: string;
  readonly source?: string;
  readonly original_id?: string;
  readonly lane?: string;
  readonly received_at?: string;
  readonly title?: string;
  readonly type_label?: string;
  readonly title_from_type?: boolean;
  readonly type_key?: string;
  readonly actor_id?: string;
  readonly status_label?: string;
  readonly status_key?: string | null;
  readonly relation?: {
    readonly type?: string;
    readonly label?: string;
    readonly from_title?: string;
    readonly to_title?: string;
  } | null;
}

const RELATION_TYPES = new Set([
  "part_of", "depends_on", "conflicts_with", "mitigates", "extends",
  "replaces", "corrects", "invalidates", "migrates_from",
]);


/** Hides a row the lane filter leaves out. */
export const applyLaneFilter = (node: HTMLElement, filter: string) => {
  node.hidden = filter !== "all" && node.dataset.lane !== filter;
};

const markOf = (item: TimelineItem) => item.relation ? "↗" : item.lane === "result" ? "✓" : item.lane === "decision" ? "◇" : item.lane === "problem" ? "!" : "·";

/** Appends the rows of `items` the timeline does not show yet, under a day heading when the day changes. */
export const appendTimelineItems = (nav: HTMLElement, items: readonly TimelineItem[], reading: { readonly item: string; readonly filter: string }) => {
  const existing = new Set([...nav.querySelectorAll<HTMLElement>("[data-timeline-item]")].map((node) => node.dataset.timelineItem));
  const pending = new Set<string>(JSON.parse(nav.dataset.pendingDecisionEvents || "[]"));
  let lastDay = [...nav.querySelectorAll(".day-label")].at(-1)?.textContent;
  items.forEach((item) => {
    if (existing.has(item.item_id)) return;
    existing.add(item.item_id);
    const received = item.received_at || "";
    const date = new Date(received);
    const validDate = !Number.isNaN(date.getTime());
    const day = validDate ? format.date(received, "date") : globalThis.t.text("goals.event-document-client.no-date");
    if (day !== lastDay) {
      const heading = document.createElement("div");
      heading.className = "day-label";
      heading.textContent = day;
      nav.append(heading);
      lastDay = day;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "timeline-entry";
    button.dataset.timelineItem = item.item_id;
    button.dataset.eventId = item.event_id || "";
    button.dataset.source = item.source || "";
    button.dataset.originalId = item.original_id || "";
    button.dataset.lane = item.lane || "other";
    if (item.lane && item.lane !== "other") button.classList.add("is-" + item.lane);
    button.setAttribute("aria-current", String(item.item_id === reading.item));
    button.setAttribute("aria-expanded", "false");
    applyLaneFilter(button, reading.filter);
    const time = validDate ? format.date(received, "time") : "--:--";
    const typeKey = item.type_key;
    const hasTypeKey = isHistoryType(typeKey);
    const typeLabel = hasTypeKey ? historyTypeLabel(typeKey, globalThis.t.text) : (item.type_label || "");
    const relationLabel = item.relation?.type && RELATION_TYPES.has(item.relation.type) ? relationWord(item.relation.type, "out", globalThis.t.text) : (item.relation?.label || "");
    const title = item.relation && item.relation.from_title && item.relation.to_title
      ? item.relation.from_title + " → " + relationLabel + " → " + item.relation.to_title
      : (item.title_from_type && hasTypeKey ? typeLabel : (item.title || ""));
    const status = item.type_key === "decision_requested"
      ? pending.has(item.event_id || "") ? globalThis.t.text("goals.event-document-client.needs-decision") : globalThis.t.text("goals.event-document-client.handled")
      : historyStatusLabel(item.status_key, globalThis.t.text) ?? item.status_label;
    button.innerHTML = "<time></time><span class=timeline-dot aria-hidden=true><span class=timeline-mark>" + markOf(item) + "</span></span><span class=timeline-copy><strong>" + escapeHtml(title) + "</strong><small><b class=timeline-type>" + escapeHtml(typeLabel) + "</b> <span class=timeline-actor>" + escapeHtml(item.actor_id || "") + "</span></small>" + (status ? "<em class=history-state>" + escapeHtml(status) + "</em>" : "") + "</span>";
    const stamp = button.querySelector("time");
    if (stamp) {
      stamp.dateTime = received;
      stamp.textContent = time;
    }
    nav.append(button);
  });
};

/** What `/event-state` says of the current agreement and configuration. */
export interface EventState {
  readonly agreement?: { readonly outcome?: string; readonly version?: number };
  readonly config?: { readonly version?: number };
  readonly review_version?: string;
}

/** The lines a version conflict shows: the current expected result and the two versions it is measured against. */
export const conflictLines = (state: EventState) =>
  "<p>" + escapeHtml(globalThis.t.text("goals.event-document-client.current-expected-result", { result: state.agreement?.outcome || globalThis.t.text("goals.event-document-client.not-filled") })) + "</p>"
  + "<p>" + escapeHtml(globalThis.t.text("goals.event-document-client.agreement-version")) + " " + escapeHtml(state.agreement?.version ?? "") + " · " + escapeHtml(globalThis.t.text("goals.event-document-client.configuration-version")) + " " + escapeHtml(state.config?.version ?? "") + "</p>";

const newId = (kind: string) => kind + "-" + (globalThis.crypto?.randomUUID?.().slice(0, 8) || String(Date.now()));

/** Gives what the document's forms would make an id of its own, once each time the document is drawn: sending a form again names the same thing. */
export const giveNewIds = (article: ParentNode) => {
  for (const input of article.querySelectorAll<HTMLInputElement>("input[data-new-id]")) input.value ||= newId(input.dataset.newId!);
};

/** A new row of a record template's field list. */
export const typeFieldRow = () => {
  const wrap = document.createElement("div");
  wrap.className = "type-field-row";
  wrap.innerHTML = '<input type="hidden" name="field_id" value="' + newId("field") + '"><label><span>' + escapeHtml(globalThis.t.text("goals.event-document-client.field-name")) + '</span><input name="field_name" required></label><label><span>' + escapeHtml(globalThis.t.text("goals.event-document-client.description")) + '</span><input name="field_purpose" required value="' + escapeHtml(globalThis.t.text("goals.event-document-client.record-original-text")) + '"></label><div class="type-field-tools"><label><span>' + escapeHtml(globalThis.t.text("goals.event-document-client.content-form")) + '</span><select class="mw-select" name="field_format"><option value="text">' + escapeHtml(globalThis.t.text("goals.event-document-client.short-text")) + '</option><option value="longtext" selected>' + escapeHtml(globalThis.t.text("goals.event-document-client.long-text")) + '</option></select></label><label class="check-row"><input type="checkbox" name="field_required" checked><span>' + escapeHtml(globalThis.t.text("goals.event-document-client.required")) + '</span></label><button type="button" class="mw-btn mw-btn--link" data-remove-type-field>' + escapeHtml(globalThis.t.text("goals.event-document-client.remove")) + "</button></div>";
  return wrap;
};

/** The event forms of a Goal's document: which route each one writes to, and the body it sends. */

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const q = <T extends Element = Field>(node: ParentNode, selector: string) => node.querySelector<T>(selector);

/** Marks the field a refusal names, or clears every mark when `fieldId` is empty. */
export const fieldError = (form: HTMLFormElement, fieldId: string | undefined, message: string) => {
  form.querySelectorAll<HTMLElement>("[data-field-error]").forEach((node) => {
    node.hidden = true;
    node.textContent = "";
  });
  for (const field of form.querySelectorAll<Field>("[data-server-invalid]")) {
    field.setCustomValidity("");
    delete field.dataset.serverInvalid;
  }
  if (!fieldId) return;
  const node = q<HTMLElement>(form, '[data-field-error="' + CSS.escape(fieldId) + '"]');
  const input = q(form, '[name="' + CSS.escape(fieldId) + '"]');
  if (node) {
    node.hidden = false;
    node.textContent = message;
  }
  if (input?.setCustomValidity) {
    input.dataset.serverInvalid = "";
    input.setCustomValidity(message);
    input.addEventListener("input", () => fieldError(form, undefined, ""), { once: true });
    input.reportValidity();
  }
};
const checkedValues = (form: ParentNode, name: string) => [...form.querySelectorAll<HTMLInputElement>('[name="' + name + '"]:checked')].map((input) => input.value);

/** The fields a record template declares, as its form lists them. */
export const typeFields = (form: ParentNode) => [...form.querySelectorAll(".type-field-row")].map((row) => ({
  field_id: q(row, '[name="field_id"]')?.value.trim(),
  name: q(row, '[name="field_name"]')?.value.trim(),
  purpose: q(row, '[name="field_purpose"]')?.value.trim(),
  format: q(row, '[name="field_format"]')?.value || "text",
  required: q<HTMLInputElement>(row, '[name="field_required"]')?.checked === true,
})).filter((field) => field.field_id && field.name && field.purpose);

const FORM_PATHS: Readonly<Record<string, string>> = {
  report: "/event-report", note: "/event-note", type: "/event-configure", "type-edit": "/event-configure",
  progress: "/event-progress",
  concern: "/event-concern", decision: "/event-decision", closure: "/event-close",
  resume: "/event-resume", agreement: "/event-agree",
};
/** The Goal route an event form writes to. */
export const formPath = (kind: string) => (Object.hasOwn(FORM_PATHS, kind) ? FORM_PATHS[kind] : "/event-report");

const words = (value: string) => value.split(/[\s,，、]+/).filter(Boolean);

const concernPayload = (form: HTMLFormElement, text: (name: string) => string) => {
  const action = text("action") || "open";
  const payload: Record<string, unknown> = { action, concern_id: text("concern_id") || undefined, title: text("title") || undefined, statement: text("statement") || undefined, reason: text("reason") || undefined, cited_decision_id: text("cited_decision_id") || undefined, blocks_closure: q<HTMLInputElement>(form, '[name="blocks_closure"]')?.checked === true };
  if (action === "open") {
    payload.cited_subjects = [...form.querySelectorAll<HTMLElement>(CITED)].map(node => ({ kind: node.dataset.kind, id: node.dataset.id }));
    payload.scope = {
      requirement_ids: checkedValues(form, "requirement_ids"),
      event_ids: text("event_ids") ? words(text("event_ids")) : [],
      concern_ids: [],
      action: text("scope_action") || null,
    };
  } else if (action === "resolve" || action === "overturn") {
    payload.supporting_event_ids = words(text("supporting_event_ids"));
  }
  return payload;
};

const decisionPayload = (form: HTMLFormElement, text: (name: string) => string) => {
  const agreementChoice = q<HTMLInputElement>(form, '[name="agreement_change_decision"]:checked')?.value;
  if (q(form, '[name="agreement_change_decision"]')) {
    return {
      request_id: text("request_id") || undefined,
      conclusion: text("conclusion"),
      effects: agreementChoice === "authorize"
        ? [{ kind: "authorize_agreement_change" }]
        : agreementChoice === "deny" ? [{ kind: "deny_action", action: form.dataset.pendingAction || "set_agreement" }] : [],
    };
  }
  const pendingAction = form.dataset.pendingAction || text("action");
  const effects = [...form.querySelectorAll<HTMLInputElement>('[name="effect"]:checked')].map((input) => {
    if (input.value === "authorize_action" || input.value === "deny_action") return { kind: input.value, action: pendingAction || undefined };
    return { kind: input.value };
  });
  return { request_id: text("request_id") || undefined, selected_option_id: text("selected_option_id") || undefined, conclusion: text("conclusion"), effects, scope: { requirement_ids: checkedValues(form, "requirement_ids"), concern_ids: checkedValues(form, "concern_ids"), action: pendingAction || null } };
};

/** The body an event form sends, read from what the person entered. */
export const buildPayload = (form: HTMLFormElement, kind: string, article: HTMLElement | null): Record<string, unknown> => {
  const data = new FormData(form);
  const text = (name: string) => String(data.get(name) || "").trim();
  if (kind === "report") {
    const fields: Record<string, string> = Object.create(null);
    form.querySelectorAll<Field>("[data-report-field]").forEach((input) => { fields[input.name] = input.value; });
    const title = q(form, "[data-event-title]")?.value.trim() || text("event_title");
    return { events: [{ type_id: form.dataset.typeId, type_version: Number(form.dataset.typeVersion), title, fields }] };
  }
  if (kind === "note") return { body: text("note") };
  if (kind === "type" || kind === "type-edit") {
    return {
      types: [{ type_id: text("type_id"), version: Number(text("version") || 1), name: text("name"), purpose: text("purpose"), semantic_family: text("semantic_family") || undefined, fields: typeFields(form) }],
    };
  }
  if (kind === "progress") return { summary: text("summary"), next_step: text("next_step") || undefined, next_actor: text("next_actor") || undefined, based_on_cursor: Number(data.get("based_on_cursor") || article?.dataset.goalEventCursor || 0) };
  if (kind === "concern") return concernPayload(form, text);
  if (kind === "decision") return decisionPayload(form, text);
  if (kind === "agreement") {
    return {
      outcome: text("outcome") || undefined,
      expected_config_version: Number(data.get("expected_config_version")),
      expected_agreement_version: Number(data.get("expected_agreement_version")),
    };
  }
  if (kind === "closure") {
    return { kind: text("kind"), result: text("result") || undefined, reason: text("reason") || undefined, expected_config_version: Number(data.get("expected_config_version")), expected_agreement_version: Number(data.get("expected_agreement_version")) };
  }
  if (kind === "resume") return { reason: text("reason") || undefined };
  return {};
};

/** Keeps a concern form's rows in step with whether it opens a new concern or acts on one already raised. */
export const syncConcernForm = (form: HTMLFormElement, changed: string) => {
  const existing = Boolean(q(form, '[name="concern_id"]')?.value);
  const action = q<HTMLSelectElement>(form, '[name="action"]');
  if (!action) return;
  if (changed === "concern_id") action.value = existing ? "resolve" : "open";
  form.querySelectorAll<HTMLElement>("[data-concern-new]").forEach(row => { row.hidden = existing; });
  form.querySelectorAll<HTMLElement>("[data-concern-existing]").forEach(row => { row.hidden = !existing; });
  const require = (name: string, required: boolean) => {
    const field = q(form, '[name="' + name + '"]');
    if (field) field.required = required;
  };
  require("title", !existing);
  require("statement", !existing);
  const open = q<HTMLOptionElement>(action, 'option[value="open"]');
  if (open) open.hidden = existing;
  form.querySelectorAll<HTMLElement>("[data-concern-decision]").forEach(row => { row.hidden = !existing; });
  form.querySelectorAll<HTMLElement>("[data-concern-accept]").forEach(row => { row.hidden = action.value !== "accept"; });
  const showEvidence = existing && (action.value === "resolve" || action.value === "overturn");
  form.querySelectorAll<HTMLElement>("[data-concern-evidence]").forEach(row => { row.hidden = !showEvidence; });
  const evidence = q(form, '[name="supporting_event_ids"]');
  if (evidence) evidence.required = false;
  const decision = q(form, '[name="cited_decision_id"]');
  if (decision) decision.required = action.value === "accept";
};
