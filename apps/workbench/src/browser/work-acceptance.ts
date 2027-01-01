/**
 * Requirements & acceptance column (PWA-144～147) and event information cards/pages (WLN-08, WLN-09, WLN-11, WLN-14).
 * Both paint from the work bar's read and live in its bundle.
 */
import type { AcceptanceReadResult, AcceptanceRequirementState, AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { objectLink } from "@molis-ai/molis-work-contracts/platform/object-link";
import { PLATFORM_RECEIVE_STATION, type UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderAcceptanceOverview, renderRequirementColumn, type RequirementColumnUi } from "../work-acceptance-parts.js";
import { renderCardOwn, renderCardProcess, renderCardResult, renderEventCard, renderEventPage, renderStateGlyph, type StateGlyph } from "../work-line-parts.js";
import { OWN_PLACE_EVENT, type OwnPlace, type OwnPlaceAsked } from "./contextual/carry-source.js";
import type { createPositionViews } from "./project-position.js";
import { placeOfObject, requestTransfer } from "./shell/spatial-transfer.js";
import type { LineEventPress, WorkBarHost } from "./work-bar.js";
import { keepNote } from "./decision-note.js";
import type { WorkTasks } from "./work-tasks.js";

export interface AcceptanceTarget { provider_id: string; subject: ActionSubject }
export interface AcceptanceOverview { update(): void; destroy(): void }
type KnownAcceptance = { target: AcceptanceTarget; view: AcceptanceView; stale?: { error: unknown } };
const staleNote = (now: KnownAcceptance) => now.stale ? `<p class="mw-alert" role="status">${uiText("workbench.acceptance.stale")}</p>` : "";
type AcceptanceUi = RequirementColumnUi & {
  failure?: unknown;
  additions?: Map<string, string>;
  writingAt?: { version: number; delivery: string | null; requirement?: AcceptanceRequirementState };
};

const acceptanceKey = (target: AcceptanceTarget) => `${target.provider_id}\u001f${target.subject.kind}\u001f${target.subject.id}`;

function createAcceptanceReader(route: (path: string) => string, request: UiRequest, known: Map<string, KnownAcceptance>) {
  const pending = () => {
    let resolve!: (view: AcceptanceView | PromiseLike<AcceptanceView>) => void, reject!: (error: unknown) => void;
    const promise = new Promise<AcceptanceView>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
  type Ask = { target: AcceptanceTarget; key: string; result: ReturnType<typeof pending> };
  const latest = new Map<string, Ask>();
  const queued = new Map<string, Ask>();
  const flush = async () => {
    const batch = [...queued.values()];
    if (!batch.length) return;
    queued.clear();
    let reply: AcceptanceReadResult | undefined, failure: unknown;
    try { reply = await request(route("/api/acceptance/read"), { body: { subjects: batch.map(one => one.target) }, readOnly: true }) as AcceptanceReadResult; }
    catch (error) { failure = error; }
    batch.forEach(({ key, target, result }, index) => {
      // A later read or a local write already supplied this caller's answer.
      if (latest.get(key)?.result !== result) return;
      latest.delete(key);
      const view = reply?.views[index], cached = known.get(key);
      if (view) { known.set(key, { target, view }); result.resolve(view); }
      else if (cached) { cached.stale = { error: failure }; result.resolve(cached.view); }
      else result.reject(failure);
    });
  };
  const read = (target: AcceptanceTarget) => {
    const key = acceptanceKey(target), waiting = queued.get(key);
    if (waiting) return waiting.result.promise;
    if (!queued.size) queueMicrotask(flush);
    const ask = { target, key, result: pending() };
    latest.get(key)?.result.resolve(ask.result.promise);
    latest.set(key, ask);
    queued.set(key, ask);
    return ask.result.promise;
  };
  const written = (key: string, target: AcceptanceTarget, view: AcceptanceView) => {
    known.set(key, { target, view });
    latest.get(key)?.result.resolve(view);
    latest.delete(key);
    queued.delete(key);
  };
  return { read, written };
}

function drawAcceptanceColumn(
  column: HTMLElement, request: UiRequest, now: KnownAcceptance | undefined, ui: AcceptanceUi,
  nextForm: string, prevDrawn: string, prevForm: string,
): [string, string] {
  if (now?.view.review_reference) { column.dataset.reviewReference = now.view.review_reference.id; column.dataset.reviewVersion = now.view.review_reference.version; }
  else { delete column.dataset.reviewReference; delete column.dataset.reviewVersion; }
  const html = now ? staleNote(now) + renderRequirementColumn(now.view, ui) : "";
  if (html === prevDrawn && prevForm === nextForm) return [prevDrawn, prevForm];
  const prevField = nextForm && nextForm === prevForm ? column.querySelector<HTMLTextAreaElement>("textarea") : null;
  const draft = prevField ? { value: prevField.value, focus: document.activeElement === prevField, start: prevField.selectionStart, end: prevField.selectionEnd } : null;
  const view = column.closest<HTMLElement>(".mw-side-block__body"), at = view?.scrollTop ?? 0;
  column.innerHTML = html;
  if (now && ui.error) request.show(column.querySelector("[role=alert]")!, ui.failure, ui.error);
  if (view) view.scrollTop = at;
  const nextField = column.querySelector<HTMLTextAreaElement>("textarea");
  if (nextField) {
    if (draft) {
      nextField.value = draft.value;
      if (draft.focus && !nextField.disabled) { nextField.focus(); nextField.setSelectionRange(draft.start, draft.end); }
    } else if (!nextField.disabled) nextField.focus();
  }
  return [html, nextForm];
}

/** `after`: what of the column's forms is still open when it is done; none, unless it says. */
type Act = (work: (now: KnownAcceptance) => Promise<AcceptanceView>, after?: (ui: AcceptanceUi) => AcceptanceUi, addition?: { id: string; retry: boolean }) => Promise<void>;

function bindAcceptanceColumnInputs(
  column: HTMLElement, getUi: () => AcceptanceUi, setUi: (next: AcceptanceUi) => void, draw: () => void,
  act: Act, current: () => AcceptanceView | undefined,
  post: (path: string, body: unknown) => Promise<AcceptanceView>, open: (subject: ActionSubject) => void,
): void {
  const item = (from: Element) => { const card = from.closest<HTMLElement>("[data-requirement]"); return card ? { id: card.dataset.requirement!, version: Number(card.dataset.requirementVersion) } : null; };
  const add = (field: HTMLTextAreaElement) => {
    const words = field.value.trim();
    if (!words) { field.focus(); return; }
    const additions = getUi().additions!, previous = additions.get(words);
    const id = previous ?? `req-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    additions.set(words, id);
    void act(now => post("requirements", { subject: now.target, merge: true, requirements: [{ id, statement: words, requires_person: false }] }), undefined, { id, retry: !!previous });
  };
  const revise = (base: AcceptanceRequirementState, statement: string) => {
    void act(now => post("requirements", { subject: now.target, merge: true, requirements: [{
      id: base.id, base_version: base.version, statement, requires_person: base.requires_person,
      ...(base.expected ? { expected: base.expected } : {}), ...(base.part ? { part: base.part } : {}),
    }] }));
  };
  const send = (from: Element) => {
    const one = item(from), field = from.closest("[data-requirement]")?.querySelector<HTMLTextAreaElement>("textarea"), words = field?.value.trim() ?? "";
    if (!one || !field) return;
    const ui = getUi();
    if (ui.returning && ui.writingAt && (ui.writingAt.version !== one.version || ui.writingAt.delivery !== current()?.version)) {
      setUi({ ...ui, failure: undefined, error: uiText.text("workbench.acceptance.error.review-changed") });
      draw();
      return;
    }
    if (ui.returning) void act(now => post("decide", { subject: now.target, version: now.view.version, accepts: [], returns: [{ ...one, ...(words ? { note: words } : {}) }] }));
    else if (!words) field.focus();
    else if (ui.writingAt?.requirement?.id === one.id) revise(ui.writingAt.requirement, words);
  };
  column.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("button") : null, one = target ? item(target) : null;
    if (!target) return;
    const ui = getUi();
    if (target.matches("[data-acceptance-attach-cancel]")) { setUi({ ...ui, attaching: null, error: "" }); draw(); }
    else if (target.matches("[data-acceptance-cancel]")) { setUi({ ...ui, returning: null, editing: null, adding: false, attaching: null, error: "" }); draw(); }
    else if (target.matches("[data-acceptance-add]")) { setUi({ ...ui, adding: true, additions: new Map(), returning: null, editing: null, attaching: null, error: "" }); draw(); }
    else if (target.matches("[data-acceptance-new-send]")) { const field = column.querySelector<HTMLTextAreaElement>("[data-acceptance-new]"); if (field) add(field); }
    else if (target.matches("[data-acceptance-note-send], [data-acceptance-text-send]")) send(target);
    else if (!one) return;
    else if (target.matches("[data-acceptance-accept]")) void act(now => post("decide", { subject: now.target, version: now.view.version, accepts: [one], returns: [] }), ui => ui);
    else if (target.matches("[data-acceptance-evidence]")) open({ kind: ARTIFACT_SUBJECT_KIND, id: target.dataset.acceptanceEvidence! });
    else if (target.matches("[data-acceptance-detach]")) void act(now => post("withdraw", { subject: now.target, evidence_id: target.dataset.acceptanceDetach! }), now => now);
    else if (target.matches("[data-acceptance-return]")) { setUi({ ...ui, writingAt: { version: one.version, delivery: current()?.version ?? null }, returning: one.id, editing: null, adding: false, attaching: null, error: "" }); draw(); }
    else if (target.matches("[data-acceptance-edit], [data-acceptance-restore]")) {
      const view = current(), requirement = view?.requirements.find(each => each.id === one.id);
      if (!view || !requirement) return;
      if (target.matches("[data-acceptance-restore]")) {
        const entry = requirement.history.find(row => row.type === "requirement" && row.requirement_version === Number(target.dataset.acceptanceRestore));
        if (entry?.type === "requirement") revise(requirement, entry.statement);
      } else {
        setUi({ ...ui, writingAt: { version: one.version, delivery: view.version, requirement }, editing: one.id, returning: null, adding: false, attaching: null, error: "" }); draw();
      }
    }
  });
  const imeTail = createImeGuard();
  imeTail.bind(column);
  column.addEventListener("keydown", event => {
    const field = event.target instanceof HTMLTextAreaElement ? event.target : null, ui = getUi();
    // With a form open Escape puts that away first; with none, it is the block's own and closes it.
    if (event.key === "Escape") {
      if (imeTail.isActive(event) || !(ui.attaching || ui.returning || ui.editing || ui.adding)) return;
      event.preventDefault(); event.stopPropagation();
      setUi(ui.attaching ? { ...ui, attaching: null, error: "" } : { ...ui, returning: null, editing: null, adding: false, error: "" }); draw();
    }
    else if (field && event.key === "Enter" && !event.shiftKey && !imeTail.isActive(event)) { event.preventDefault(); if (field.matches("[data-acceptance-new]")) add(field); else send(field); }
  });
}

/**
 * A requirement as a place to let go on (user, 2026-12-23): what was let go is shown in its card first, and attaching it only puts it there to
 * look at. A file becomes a version of the project's own before it is attached.
 */
function bindEvidence(column: HTMLElement, getUi: () => AcceptanceUi, setUi: (next: AcceptanceUi) => void, draw: () => void,
  act: Act, post: (path: string, body: unknown) => Promise<AcceptanceView>, keep: (file: File) => Promise<ActionSubject>): void {
  let given: Array<{ evidence_id: string; subject(): ActionSubject | Promise<ActionSubject> }> = [], version = 0;
  column.addEventListener(OWN_PLACE_EVENT, event => {
    const { what, answer } = (event as CustomEvent<OwnPlaceAsked>).detail, id = (event.target as HTMLElement).dataset.requirement, ui = getUi();
    if (!id || ui.busy) return;
    const card = event.target as HTMLElement;
    const put: OwnPlace["put"] = now => {
      if (!column.contains(card) || getUi().busy) return;
      version = Number(card.dataset.requirementVersion);
      const files = "files" in now ? now.files : [], secret = files.find(file => isCredentialPath(file.name));
      const error = secret ? uiText.text("workbench.acceptance.attach-sensitive", { name: secret.name }) : "";
      given = "object" in now ? [{ evidence_id: crypto.randomUUID(), subject: () => ({ kind: now.object.kind, id: now.object.id }) }] : files.map(file => {
        // If a later attachment fails, retry against the same saved version, without importing it a second time.
        let saved: ActionSubject | undefined;
        return { evidence_id: crypto.randomUUID(), subject: async () => saved ??= await keep(file) };
      });
      // Whatever the person is writing in the column stays as it is.
      setUi({ ...getUi(), error, failure: undefined,
        attaching: error ? null : { id, items: "object" in now ? [now.object.title || now.object.id] : files.map(file => file.name), files: "files" in now } });
      draw();
      column.querySelector<HTMLElement>("[data-acceptance-attach]")?.focus();
    };
    answer({ title: uiText.text("workbench.acceptance.attach-here"), listed: uiText.text("workbench.acceptance.attach-on", { requirement: event.target instanceof Element ? event.target.querySelector("strong")?.textContent ?? "" : "" }),
      ...(what === "words" ? { refused: uiText.text("workbench.acceptance.attach-whole-only") } : {}), put });
  });
  column.addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("[data-acceptance-attach]") : null, id = getUi().attaching?.id;
    if (!button || !id) return;
    const picked = given, requirement = { id, version };
    void act(async now => {
      let view = now.view;
      for (const one of picked) view = await post("attach", { subject: now.target, requirement, evidence_id: one.evidence_id, object: await one.subject() });
      return view;
    }, now => ({ ...now, attaching: null }));
  });
}

/**
 * The requirements of one deliverable in the right column. Switching tools or closing the column
 * keeps both the chosen deliverable and what the person was writing.
 */
export function installAcceptance(route: (path: string) => string, request: UiRequest, openObject: (subject: ActionSubject) => void): { overview(slot: HTMLElement, targets: () => AcceptanceTarget[]): AcceptanceOverview; refresh(): void } {
  const known = new Map<string, KnownAcceptance>(), slots = new Set<() => void>();
  const paintSlots = () => { for (const paint of slots) paint(); };
  const post = (path: string, body: unknown) => request(route(`/api/acceptance/${path}`), { body }) as Promise<AcceptanceView>;
  const { read, written } = createAcceptanceReader(route, request, known);
  const column = document.querySelector<HTMLElement>("[data-acceptance-column]") ?? document.createElement("div");
  const kept = `molis.acceptance-side:${document.body.dataset.projectId ?? ""}`, none = (): AcceptanceUi => ({ returning: null, editing: null, adding: false, attaching: null, busy: false, error: "" });
  let open: string | null = null, drawn = "", drawnForm = "", openSeq = 0, reviewSeq = 0;
  // Event cards may read a newer version without updating the open column.
  let displayed: KnownAcceptance | undefined;
  const forms = new Map<string, AcceptanceUi>();
  const drafts = new Map<string, { value: string } & Pick<AcceptanceUi, "writingAt" | "additions">>();
  const uiOf = (key: string | null): AcceptanceUi => key !== null && forms.get(key) || none();
  const formKey = (ui = uiOf(open)) => open ? `${open}\u001f${ui.returning ?? ""}\u001f${ui.editing ?? ""}\u001f${ui.adding ? "1" : "0"}` : "";
  const field = () => column.querySelector<HTMLTextAreaElement>("textarea");
  const remember = () => {
    const left = field();
    if (left && left.value !== left.defaultValue) drafts.set(drawnForm, { value: left.value, writingAt: uiOf(open).writingAt, additions: uiOf(open).additions });
  };
  const setUi = (next: AcceptanceUi) => {
    if (!open) return;
    if (next.returning || next.editing || next.adding) {
      if (formKey(next) !== drawnForm) remember();
      else next = { ...next, writingAt: uiOf(open).writingAt };
    }
    forms.set(open, next);
  };
  const redraw = () => {
    const key = formKey(), draft = drafts.get(key);
    if (open && draft) {
      displayed = known.get(open);
      forms.set(open, { ...uiOf(open), writingAt: draft.writingAt, additions: draft.additions });
    }
    [drawn, drawnForm] = drawAcceptanceColumn(column, request, displayed, uiOf(open), key, drawn, drawnForm);
    if (draft) {
      const back = field();
      if (back) { back.value = draft.value; drafts.delete(key); }
    }
  };
  const draw = () => { displayed = open ? known.get(open) : undefined; redraw(); };
  const side = (detail: { target?: AcceptanceTarget; close?: true }) => { document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "acceptance", focus: false, ...detail }, cancelable: true })); };
  /** Opens the block on a deliverable already read. */
  const show = (key: string) => {
    if (open !== key) {
      remember();
      // What was let go here and not attached yet is held once for the whole block: it does not wait behind another deliverable.
      if (open && uiOf(open).attaching) forms.set(open, { ...uiOf(open), attaching: null });
      openSeq++; open = key; draw();
    } else draw();
    reviewSeq++; side({ target: known.get(key)!.target });
    column.querySelector("[data-lead]")?.scrollIntoView({ block: "nearest" });
    // Opening the column should focus what needs reading, never a button that immediately approves it.
    (column.querySelector<HTMLElement>("[data-lead]") ?? column.closest("[data-side-block]")?.querySelector<HTMLElement>("[data-side-switch]"))?.focus();
  };
  /** The block came into sight. After a reload it goes back to the deliverable it was on; only which one is kept, never its words. */
  const shown = (asked?: AcceptanceTarget | null) => {
    if (asked) { try { sessionStorage.setItem(kept, JSON.stringify(asked)); } catch { /* A full or closed store: the next reload starts without it. */ } return; }
    if (open) { void read(known.get(open)!.target).then(() => { draw(); paintSlots(); }, () => undefined); return; }
    let target: AcceptanceTarget | null = null;
    try { target = JSON.parse(sessionStorage.getItem(kept) ?? "null") as AcceptanceTarget | null; } catch { /* Not readable: nothing to go back to. */ }
    if (!target?.subject) { side({ close: true }); return; }
    const session = openSeq, key = acceptanceKey(target);
    void read(target).then(() => { if (openSeq === session) { openSeq++; open = key; draw(); } }, error => {
      if (openSeq !== session) return;
      drawn = ""; column.innerHTML = `<p class="mw-alert mw-alert--danger" role="alert"></p>`;
      request.show(column.firstElementChild as HTMLElement, error, uiText.text("common.request-client.can-t-do-that-right-now-try-again"));
    });
  };
  document.addEventListener("molis:side-shown", event => {
    const { tab, open: seen, target } = (event as CustomEvent<{ tab?: string; open?: boolean; target?: AcceptanceTarget | null }>).detail ?? {};
    if (tab === "acceptance" && seen) shown(target);
  });
  // A reload may have put the block back before this ran: nobody says so again.
  if (column.checkVisibility?.()) shown();
  const act: Act = async (work, after, addition) => {
    const targetKey = open, now = displayed, submitting = drawnForm;
    if (!targetKey || !now || uiOf(targetKey).busy) return;
    forms.set(targetKey, { ...uiOf(targetKey), busy: true, error: "" }); redraw();
    // Replaying an existing requirement would edit it, including words since changed in another window.
    const checked = async () => {
      const view = await read(now.target);
      const stale = known.get(targetKey)?.stale;
      if (stale) throw stale.error;
      return addition && view.requirements.some(one => one.id === addition.id);
    };
    try {
      if (!addition?.retry || !await checked()) {
        try { written(targetKey, now.target, await work(now)); }
        catch (error) { if (!await checked().catch(() => false)) throw error; }
      }
      if (!after) drafts.delete(submitting);
      forms.set(targetKey, { ...(after ? after(uiOf(targetKey)) : none()), busy: false, error: "" });
    } catch (error) {
      const ui = uiOf(targetKey), view = known.get(targetKey)?.view;
      // After a refused return, the next press refers to the delivery shown with that refusal.
      const rejected = !after && ui.returning && view?.requirements.find(one => one.id === ui.returning);
      if (rejected && view) ui.writingAt = { version: rejected.version, delivery: view.version };
      forms.set(targetKey, { ...ui, busy: false, error: uiText.text("common.request-client.can-t-do-that-right-now-try-again"), failure: error });
    }
    if (open === targetKey) draw();
    paintSlots();
  };
  bindAcceptanceColumnInputs(column, () => uiOf(open), setUi, redraw, act, () => displayed?.view, post, openObject);
  bindEvidence(column, () => uiOf(open), setUi, redraw, act, post, async file => {
    const saved = await (request(route("/api/artifacts/import/original"), { file, headers: { "x-molis-work-filename": encodeURIComponent(file.name) } }) as Promise<{ version_uuid: string }>);
    return { kind: ARTIFACT_SUBJECT_KIND, id: saved.version_uuid };
  });
  document.addEventListener("click", event => {
    const from = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-acceptance-open]") : null;
    if (from && known.has(from.dataset.acceptanceOpen ?? "")) show(from.dataset.acceptanceOpen!);
  });
  document.addEventListener("molis:acceptance-review-requested", event => {
    const target = (event as CustomEvent<{ subject?: AcceptanceTarget }>).detail?.subject;
    if (!target || typeof target.provider_id !== "string" || typeof target.subject?.kind !== "string" || typeof target.subject.id !== "string") return;
    const turn = ++reviewSeq;
    void read(target).then(() => { if (turn === reviewSeq) show(acceptanceKey(target)); }, error => { if (turn === reviewSeq) request.toast?.(document.querySelector("[data-toast]") as never, error); });
  });
  return {
    overview(slot, targets) {
      let html = "", gone = false;
      const paint = () => {
        const next = targets().map(target => known.get(acceptanceKey(target))).map(now => now ? staleNote(now) + renderAcceptanceOverview(now.view, acceptanceKey(now.target)) : "").join("");
        if (next === html) return;
        const held = slot.contains(document.activeElement);
        html = next; slot.hidden = !next; slot.innerHTML = next;
        if (held) slot.querySelector<HTMLElement>("[data-acceptance-open]")?.focus();
      };
      slots.add(paint);
      return { update() { paint(); void Promise.all(targets().map(target => read(target).catch(() => undefined))).then(() => { if (!gone) paint(); }); }, destroy() { gone = true; slots.delete(paint); } };
    },
    refresh() {
      const current = displayed;
      const canRefresh = () => {
        const ui = uiOf(open);
        return displayed === current && !ui.busy && !ui.returning && !ui.editing && !ui.adding && !ui.attaching;
      };
      if (current && column.checkVisibility?.() && canRefresh()) void read(current.target).then(() => {
        if (canRefresh()) draw();
        paintSlots();
      }, () => undefined);
    },
  };
}

// ---- event information cards & pages -----------------------------------------------------------------------------------------------

const ASK_WORD = {
  approve: "common.run-state.needs-decision",
  decide: "common.run-state.needs-decision",
  failed: "workbench.work-line.asked-failed",
  done: "workbench.work-line.asked-done",
} as const;

export function openEventTarget(host: Pick<WorkBarHost, "openItem" | "openSurface">, target: NonNullable<WorkLineEvent["open"]>): void {
  if (target.kind === "surface" || !target.id) host.openSurface(target.surface);
  else host.openItem(target.surface, target.id, target.title, target.view);
}

export type PositionViews = ReturnType<typeof createPositionViews>;
export type EventCardOpen = LineEventPress & { composed: boolean };
export interface EventCardHandle { update(): void; destroy(): void }
export interface EventCardLine {
  event(subject: ActionSubject): WorkLineEvent | undefined;
  keyOf(subject: ActionSubject): string;
  facts(event: WorkLineEvent): string;
  parts(event: WorkLineEvent): { owner: string; state: string; glyph: StateGlyph };
  rows: WorkTasks["rows"];
  decisions: WorkTasks["decisions"];
  acceptance(slot: HTMLElement, subject: ActionSubject): AcceptanceOverview;
  press(event: WorkLineEvent): LineEventPress;
}
type ReceiversCache = {
  targets?: Parameters<typeof renderCardResult>[0]["targets"];
  deliveries: Map<string, { status: "" | "busy" | "done"; place: string; requests: Map<string, string> }>;
  read(): void;
  paint(): void;
};

const deliveryOf = (event: WorkLineEvent) => JSON.stringify([event.id, event.subject.kind, event.subject.id, event.occurred_at, event.title, event.content]);

function paintCardHeader(
  facts: HTMLElement, now: HTMLElement | null, nothing: HTMLElement | null, factOwner: HTMLElement | null, factState: HTMLElement | null,
  name: HTMLElement | null, event: WorkLineEvent | undefined, line: EventCardLine, page: boolean, prevNamed: string,
): [{ owner: string; state: string; glyph: StateGlyph } | null, string] {
  const said = event ? line.facts(event) : uiText.text("workbench.work-line.not-on-line-now");
  const stands = event ? line.parts(event) : null;
  const stood = stands ? [said, stands.owner, stands.state, stands.glyph].join("\n") : said;
  if (facts.dataset.drawn !== stood) {
    facts.dataset.drawn = stood; facts.title = said;
    if (page || !stands) facts.textContent = said;
    else {
      const owner = document.createElement("span"), state = document.createElement("span");
      owner.textContent = stands.owner; state.textContent = stands.state; state.dataset.g = stands.glyph;
      facts.replaceChildren(owner, state);
    }
  }
  // An event's own page has no such part.
  const nowHead = now?.querySelector<HTMLElement>(":scope > .work-card-part-head > h4"), nowLabel = uiText.text("workbench.work-line.how-it-stands");
  if (nowHead && nowHead.textContent !== nowLabel) nowHead.textContent = nowLabel;
  if (nothing) { const lbl = uiText.text("workbench.work-line.event-page-nothing-more"); if (nothing.textContent !== lbl) nothing.textContent = lbl; }
  if (factOwner && factState) {
    const { owner, state } = stands ?? { owner: "", state: said };
    if (factOwner.textContent !== owner) factOwner.textContent = factOwner.title = owner;
    if (factState.textContent !== state) factState.textContent = factState.title = state;
    if (stands) factState.dataset.g = stands.glyph; else delete factState.dataset.g;
  }
  const shown = name && event ? line.press(event) : null, mark = page || !stands ? "" : renderStateGlyph(stands.glyph);
  let named = prevNamed;
  if (name && named !== (shown ? mark + shown.title : "")) {
    named = shown ? mark + shown.title : "";
    if (!shown) name.replaceChildren();
    else if (page) name.textContent = shown.title;
    else { const title = document.createElement("strong"); title.textContent = title.title = shown.title; name.innerHTML = mark; name.append(title); }
  }
  return [stands, named];
}

function mountEventCard(
  slot: HTMLElement, card: EventCardOpen, parked: boolean, page: boolean,
  host: WorkBarHost, line: EventCardLine, receivers: ReceiversCache, request: UiRequest | undefined,
  live: Set<() => void>, park: (card: EventCardOpen) => void,
): EventCardHandle {
  slot.innerHTML = page ? renderEventPage({ id: line.keyOf(card.subject), place: host.placeName?.() ?? "" }) : renderEventCard({ id: line.keyOf(card.subject), facts: "", parked, ...(parked ? { title: card.title, mark: card.mark } : {}),
    body: `<div class="work-card-body" data-card-body></div><div class="work-card-own" data-card-own hidden></div><div class="work-card-result" data-card-result hidden></div><div data-card-tasks hidden></div><div data-card-acceptance hidden></div>` });
  const facts = slot.querySelector<HTMLElement>(".work-card-facts")!, tasks = slot.querySelector<HTMLElement>("[data-card-tasks]")!, decisions = slot.querySelector<HTMLElement>("[data-card-decisions]")!;
  const askTitle = slot.querySelector<HTMLElement>("[data-card-ask-title]"), ask = slot.querySelector<HTMLElement>("[data-card-ask]")!, askBody = slot.querySelector<HTMLElement>("[data-card-ask-body]")!, now = slot.querySelector<HTMLElement>(".work-card-now");
  const name = slot.querySelector<HTMLElement>("[data-card-name]"), gone = new AbortController();
  const result = slot.querySelector<HTMLElement>("[data-card-result]")!, body = slot.querySelector<HTMLElement>("[data-card-body]")!;
  const rest = slot.querySelector<HTMLElement>("[data-card-body-home]"), own = slot.querySelector<HTMLElement>("[data-card-own]")!, nothing = slot.querySelector<HTMLElement>("[data-card-nothing]");
  const factOwner = slot.querySelector<HTMLElement>("[data-fact-owner]"), factState = slot.querySelector<HTMLElement>("[data-fact-state]");
  const accepting = line.acceptance(slot.querySelector<HTMLElement>("[data-card-acceptance]")!, card.subject);
  let rows = "", named = "", asks = "", offered = "", owned = "", composed = !card.composed, choosing = false, delivery = "";
  const objects = card.composed ? host.positions?.()?.mount(body, ((b, signal) => host.positionRead!("/api/mainline/event/surfaces", b, signal)) as Parameters<PositionViews["mount"]>[1], {
    source: () => ({ subject: card.subject }), visibilityRoot: slot, onPaint: () => { composed = true; paint(); },
  }) : undefined;
  slot.addEventListener("click", pressed => {
    const target = pressed.target instanceof Element ? pressed.target : null, event = line.event(card.subject);
    if (!event) return;
    const receive = target?.closest<HTMLElement>("[data-event-receive-more],[data-event-receive]");
    if (target?.closest("[data-event-open]") && event.open) openEventTarget(host, event.open);
    else if (receive && request) {
      if (event.wing !== "done" || deliveryOf(event) !== delivery) { paint(); return; }
      const previous = receivers.deliveries.get(delivery);
      if (previous?.status) return;
      const place = receive.dataset.eventReceive;
      if (place === undefined) { choosing = !choosing; paint(); return; }
      const to = event.open && event.open.kind !== "surface" && event.open.id ? { surface: event.open.surface, id: event.open.id, title: event.open.title } : event.subject;
      const address = location.origin + objectLink(document.body.dataset.projectId ?? "", to);
      // The receipt belongs to the delivery, even when the card that sent it has closed.
      const sent = previous ?? { status: "", place, requests: new Map<string, string>() };
      const id = place === PLATFORM_RECEIVE_STATION ? null : sent.requests.get(place) ?? crypto.randomUUID();
      if (id) sent.requests.set(place, id);
      sent.place = place; sent.status = "busy";
      receivers.deliveries.set(delivery, sent);
      receivers.paint();
      void request(host.route("/api/mainline/receive"), { body: { place, ...(id ? { request_id: id } : {}), source: { kind: event.subject.kind, id: event.subject.id }, title: event.title, text: [event.title, event.content, address].filter(Boolean).join("\n"),
        // A long text is not on the line: the Host asks the event's owner for the whole of it.
        event: { source: event.source, event_id: event.event_id, address } } })
        .then((answer) => {
          sent.requests.clear();
          sent.status = "done";
          const went = place === PLATFORM_RECEIVE_STATION ? { kind: "shelf" as const } : placeOfObject((answer as { open?: { surface?: string; project_id?: string } } | null)?.open, document.body.dataset.projectId ?? null);
          if (went) requestTransfer({ to: went });
        }, (error: unknown) => {
          sent.status = "";
          request.toast?.(document.querySelector("[data-toast]") as never, error);
        }).finally(receivers.paint);
    }
  }, { signal: gone.signal });
  if (!parked && !page) slot.addEventListener("click", event => { if (event.target instanceof Element && event.target.closest("[data-event-park]")) { park(card); host.parked?.(card.subject); } }, { signal: gone.signal });
  const paint = () => {
    const event = line.event(card.subject);
    const [stands, nextNamed] = paintCardHeader(facts, now, nothing, factOwner, factState, name, event, line, page, named);
    named = nextNamed;
    const { html: asked, hasChanges } = line.decisions(card.subject);
    if (asked !== asks) { asks = asked; keepNote(decisions, () => { decisions.hidden = !asked; decisions.innerHTML = asked; }); }
    const owners = Boolean(event?.needs_attention) && body.childElementCount > 0, home = owners ? askBody : rest ?? now!;
    if (body.parentElement !== home) { if (owners) askBody.append(body); else if (rest) rest.prepend(body); else facts.after(body); }
    const slim = composed && !body.querySelector(".mw-presentation:not(.mw-presentation--chip)");
    // Beside a conversation its own card only says how it stands: a round that ended was answered, and what it made is under its answer.
    const done = event?.wing === "done";
    const shown = done && card.composed ? deliveryOf(event) : "";
    const sent = receivers.deliveries.get(shown);
    if (shown !== delivery || sent?.status) choosing = false;
    if (shown && shown !== delivery) receivers.read();
    delivery = shown;
    const offer = done && card.composed ? renderCardResult({ id: line.keyOf(card.subject), preview: slim ? event.content.trim() : "", open: Boolean(event.open),
      shelf: sent?.status ?? "", placed: sent?.place ?? "", choosing, ...(receivers.targets ? { targets: receivers.targets } : {}) }) : "";
    if (offer !== offered) { offered = offer; result.hidden = !offer; result.innerHTML = offer; }
    const finished = Boolean(offer) && !asked && !owners && !page;
    if (finished) { if (result.parentElement !== ask) ask.append(result); } else if (result.parentElement === ask) own.after(result);
    ask.hidden = !asked && !owners && !finished;
    const tone = finished ? "done" : stands?.glyph === "bad" ? "failed" : hasChanges ? "approve" : "decide";
    if (askTitle) {
      const askLabel = uiText.text(ASK_WORD[tone]);
      if (ask.dataset.tone !== tone) ask.dataset.tone = tone;
      if (askTitle.textContent !== askLabel) askTitle.textContent = askLabel;
    }
    const registered = event && !done && slim ? renderCardOwn({ words: event.content.trim(), facts: event.facts }) : "";
    if (registered !== owned) { owned = registered; own.hidden = !registered; own.innerHTML = registered; }
    body.hidden = slim && !owners && body.childElementCount > 0 && Boolean(registered);
    if (nothing) nothing.hidden = Boolean(registered) || done || (body.childElementCount > 0 && !body.hidden) || !ask.hidden;
    const { html: next, includesEvent } = line.rows(card.subject);
    const label = done || includesEvent ? uiText("workbench.work-line.process") : uiText("workbench.work-line.tasks-behind");
    const drawn = `${done}:${label}:${next}`;
    if (drawn === rows) return;
    rows = drawn; tasks.hidden = !next; tasks.className = done ? "" : "work-card-tasks";
    tasks.innerHTML = !next ? "" : done ? renderCardProcess(next) : `<small>${label}</small>${next}`;
  };
  const read = () => { void objects?.update().then(() => { composed = true; paint(); }, () => { composed = true; paint(); }); };
  slot.hidden = false; live.add(paint); paint(); read(); accepting.update();
  return {
    update() { paint(); if (delivery) receivers.read(); read(); accepting.update(); },
    destroy() { gone.abort(); live.delete(paint); objects?.destroy(); accepting.destroy(); slot.replaceChildren(); if (!parked && !page) slot.hidden = true; },
  };
}

export function installEventCards(host: WorkBarHost, line: EventCardLine): { mount(slot: HTMLElement, card: EventCardOpen): EventCardHandle; page(slot: HTMLElement, card: EventCardOpen): EventCardHandle; park(card: EventCardOpen): void; paint(): void; setItem(item: string | null): void; sideChanged(): void } {
  const { molisWorkRequest: request } = globalThis as typeof globalThis & { molisWorkRequest?: UiRequest };
  const live = new Set<() => void>(), baseKey = `molis.work-line.parked:${document.body.dataset.projectId ?? ""}`;
  let key = baseKey, loading = false;
  const receivers: ReceiversCache = {
    deliveries: new Map(),
    paint() { for (const paint of live) paint(); },
    read() {
      if (!request || loading || receivers.targets) return;
      loading = true;
      void request<{ targets: NonNullable<ReceiversCache["targets"]> }>(host.route("/api/mainline/receive/targets"), { body: {}, readOnly: true }).then(answer => {
        receivers.targets = answer.targets;
        receivers.paint();
      }, error => request.toast?.(document.querySelector("[data-toast]") as never, error, undefined, { steps: { retry: receivers.read } }))
        .finally(() => { loading = false; });
    },
  };
  const side = document.querySelector<HTMLElement>("[data-side-parked]"), tab = document.querySelector<HTMLElement>('[data-side-tool="conversation"]');
  let parked: Array<{ card: EventCardOpen; slot: HTMLElement; handle: EventCardHandle }> = [];
  const draw = (slot: HTMLElement, card: EventCardOpen, isParked: boolean, isPage = false) =>
    mountEventCard(slot, card, isParked, isPage, host, line, receivers, request, live, c => park(c));
  const keep = () => { try { localStorage.setItem(key, JSON.stringify(parked.map(one => ({ subject: one.card.subject, composed: one.card.composed })))); } catch { /* viewer convenience only */ } };
  const showSide = () => {
    const none = !side?.querySelector(":scope > .side-parked-card");
    tab?.toggleAttribute("hidden", none);
    if (side) side.dataset.empty = String(none);
    if (none) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "conversation", close: true }, cancelable: true }));
  };
  document.addEventListener("molis:side-shown", event => { if ((event as CustomEvent<{ tab?: string }>).detail?.tab === "conversation") for (const one of parked) one.handle.update(); });
  const park = (card: EventCardOpen, open = true) => {
    if (!side || !tab) return;
    const at = line.keyOf(card.subject);
    if (!parked.some(one => line.keyOf(one.card.subject) === at)) {
      const slot = document.createElement("div"); slot.className = "side-parked-card"; side.prepend(slot);
      parked.unshift({ card, slot, handle: draw(slot, card, true) });
      if (open) keep();
      showSide();
      if (open) queueMicrotask(() => requestTransfer({ to: { kind: "side-panel", tab: "conversation" } }));
    }
    if (open) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "conversation", focus: false }, cancelable: true }));
  };
  const leave = (at: string) => {
    const found = parked.find(one => line.keyOf(one.card.subject) === at);
    if (!found) return undefined;
    found.handle.destroy(); found.slot.remove(); parked = parked.filter(one => one !== found); keep(); showSide();
    return found.card;
  };
  side?.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null, at = target?.closest<HTMLElement>("[data-event-card]")?.dataset.eventCard ?? "";
    if (target?.closest("[data-event-unpark]")) { const card = leave(at); if (card) host.openEvent(card); }
    else if (target?.closest("[data-event-close]")) leave(at);
  });
  function restoreParked() {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "[]") as Array<Partial<EventCardOpen>>;
      for (const card of [...saved].reverse()) if (typeof card?.subject?.kind === "string" && typeof card.subject.id === "string") park({ subject: { kind: card.subject.kind, id: card.subject.id }, title: "", mark: "", owner: "", composed: card.composed === true }, false);
    } catch { /* nothing was parked */ }
    showSide();
  }
  function setItem(item: string | null) {
    const next = item ? baseKey + ":" + item : baseKey;
    if (key === next) return;
    for (const one of parked) { one.handle.destroy(); one.slot.remove(); }
    parked = []; key = next; restoreParked();
  }
  restoreParked();
  return { mount: (slot, card) => draw(slot, card, false), page: (slot, card) => draw(slot, card, false, true), park: card => park(card), paint: receivers.paint, setItem, sideChanged: showSide };
}
