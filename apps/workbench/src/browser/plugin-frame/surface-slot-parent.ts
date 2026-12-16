import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SurfaceDisplayCorrection, SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import type { FramedSurfaceControl } from "../project-home-render.js";
import type * as SurfaceRenderer from "../project-home.js";
import type { FramedArea, PageFramedAreas } from "./framed-area.js";
import type { FrameBox, FrameHost, FrameScope, SurfaceSlotDown, SurfaceSlotUp } from "./types.js";
import { unsettledSurfaceActions } from "../unsettled-surface-actions.js";
import { positionMenuKey } from "../project-position-menu.js";

type Rendered = { render: string; display: SurfaceHomeDisplay; controls: FramedSurfaceControl[] };
type Activated = { preparation?: string; label?: string; consequence?: string[]; choices?: FramedSurfaceControl[]; description?: string;
  result?: { kind?: string; row?: SurfaceHomeRowDisplay; label?: string; receipt?: { title: string } } };
/** The slot's own status words; labels and confirmations arrive already in the person's language from the Host. */
const slotNotes = { unavailable: "common.presentation.unreadable", completed: "common.presentation.done", unknown: "workbench.position.unknown", changed: "workbench.position.changed",
  timeout: "common.error.timeout" } as const;
type SlotNote = { kind: keyof typeof slotNotes; title?: string; failure?: unknown };
type Entry = { id: number; slot_id: string; subjects: unknown; box: FrameBox | null; slot?: string; area?: FramedArea;
  read?: AbortController; operation?: AbortController; pending?: { id: string; shown: boolean }; render?: Rendered; ready?: boolean; press?: string; preparation?: string;
  corrections: Map<string, SurfaceDisplayCorrection>; correcting?: SurfaceDisplayCorrection; correctionNote?: "saved" | "failed"; recovery?: SurfaceDisplayCorrection["subject"];
  peek?: SurfaceHomeRowDisplay; choices?: FramedSurfaceControl[]; description?: string; note?: SlotNote; commandSource?: string; focusAfter?: { original: HTMLElement; selector: string; fallback?: string } };

const renderers = () => {
  type WindowWithRenderer = Window & { molisWorkHomeView?: typeof SurfaceRenderer };
  return (window as WindowWithRenderer).molisWorkHomeView ?? (window.parent as WindowWithRenderer).molisWorkHomeView;
};

const visibleArea = (entry: Entry, document: Document) => !document.hidden && entry.box !== null
  && entry.area?.shown;

const commandControl = (entry: Entry, { owner, subject, command }: FramedSurfaceControl) =>
  command ? JSON.stringify([entry.slot_id, owner, subject.kind, subject.id, command]) : null;

function drawSurfaceSlot(entry: Entry, unsettled: ReturnType<typeof unsettledSurfaceActions>,
  confirmation?: { label: string; consequence: readonly string[] }) {
  const { area, render } = entry, sdk = renderers();
  const surface = area?.surface;
  if (!area || !surface || !sdk) return;
  entry.corrections.clear();
  let unknown = entry.note?.kind === "unknown";
  const labels = (entry.choices ?? render?.controls ?? []).flatMap(control => {
    const command = commandControl(entry, control);
    if (command && unsettled.has(command)) { unknown = true; return []; }
    return [control];
  });
  const content = render && (entry.peek ? sdk.renderHomePeek(render.display, entry.peek, new Map(),
    labels.filter(control => control.kind === "open" && control.subject.kind === entry.peek!.subject.kind && control.subject.id === entry.peek!.subject.id))
    : sdk.renderPositionGroup(render.display, 0, new Map(), labels, { controls: entry.corrections, recovery: render.display.object_restore_available ? entry.recovery : undefined }).html);
  const button = (kind: string, key: string, primary = false) => '<button class="mw-btn mw-btn--' + (primary ? "primary" : "secondary") +
    '" type="button" data-framed-control="' + kind + '">' + escapeHtml(uiText.text(key)) + "</button>";
  const note = entry.note && (entry.note.title ?? uiText.text(slotNotes[entry.note.kind]));
  const template = surface.ownerDocument.createElement("template");
  template.innerHTML = '<div class="surface-slot-body"><div data-framed-area-head class="surface-slot-edge"></div><div data-framed-scroll>' +
    (entry.description ? '<p>' + escapeHtml(entry.description) + '</p>' : '') + (content || "") + '</div><div data-framed-area-foot class="surface-slot-edge">' +
    (entry.correcting ? '<span>' + escapeHtml(sdk.surfaceCorrectionWord("confirm-reset")) + ' · ' + escapeHtml(sdk.surfaceCorrectionWord("plugin-slot")) + '</span>'
      + button("correction-cancel", "common.control.cancel") + button("correction-confirm", "workbench.position.confirm", true)
      : confirmation ? '<span>' + escapeHtml(confirmation.label) + '</span>' +
      confirmation.consequence.map(word => '<small>' + escapeHtml(sdk.presentationWord(word)) + '</small>').join("") + button("cancel", "common.control.cancel") + button("confirm", "workbench.position.confirm", true)
      : (entry.peek || entry.choices ? button("back", "common.control.back") : "") +
        (unknown ? '<span role="status">' + escapeHtml(uiText.text(slotNotes.unknown)) + '</span>'
          : entry.correctionNote ? '<span role="status">' + escapeHtml(sdk.surfaceCorrectionWord(entry.correctionNote)) + '</span>'
          : note || entry.choices?.length === 0 ? '<span role="status">' + escapeHtml(note ?? uiText.text("workbench.position.no-actions")) + '</span>' : "")) + '</div></div>';
  for (const button of template.content.querySelectorAll<HTMLElement>("[data-presentation-action]")) {
    const index = labels.findIndex(control => control.key === button.dataset.presentationAction);
    const control = labels[index];
    if (control) button.dataset.framedControl = JSON.stringify([control.subject.kind, control.subject.id,
      control.command ?? (control.kind === "open" || control.kind === "peek" ? control.kind : control.key)]);
    else if (entry.corrections.has(button.dataset.presentationAction ?? "")) button.dataset.framedControl = button.dataset.presentationAction!;
  }
  area.redraw(template.innerHTML, true);
  if (!unknown && !entry.correctionNote && entry.note?.failure) {
    const line = surface.querySelector("[data-framed-area-foot] [role=status]");
    if (line) molisWorkRequest.show(line, entry.note.failure, uiText.text(slotNotes[entry.note.kind]));
  }
  markPending(entry);
  const focus = entry.focusAfter, doc = surface.ownerDocument;
  entry.focusAfter = undefined;
  if (focus && (doc.activeElement === doc.body || doc.activeElement === focus.original))
    (surface.querySelector<HTMLElement>(focus.selector) ?? (focus.fallback ? surface.querySelector<HTMLElement>(focus.fallback) : null)
      ?? surface.querySelector<HTMLElement>(".surface-correction-default summary"))?.focus({ preventScroll: true });
}

function correctionFocus(input: SurfaceDisplayCorrection, original: HTMLElement) {
  const subject = input.subject;
  if (!subject) return { original, selector: ".surface-correction-default summary" };
  if (input.correction === "remove") return { original, selector: '[data-presentation-action="surface-correction:restore"]' };
  const row = '[data-home-subject-kind="' + CSS.escape(subject.kind) + '"][data-home-subject-id="' + CSS.escape(subject.id) + '"]';
  return { original, selector: row + " .surface-correction-menu summary", fallback: row + " .mw-presentation__more summary" };
}

function clearSlotChoice(entry: Entry) {
  entry.commandSource = undefined; entry.peek = undefined; entry.choices = undefined; entry.description = undefined;
}

/**
 * The pressed control stays busy for as long as its request runs, through every redraw of the area; after the usual 250 ms it
 * shows its spinner. A second press on it reaches nothing (`data-loading` takes no pointer), so it never starts a second read.
 */
function markPending(entry: Entry, done?: string) {
  const surface = entry.area?.surface;
  if (!surface) return;
  for (const button of surface.querySelectorAll<HTMLElement>("[data-presentation-action], [data-framed-control]")) {
    const id = button.dataset.presentationAction ?? button.dataset.framedControl;
    if (entry.pending && id === entry.pending.id) {
      button.setAttribute("aria-busy", "true");
      if (!entry.pending.shown || button.hasAttribute("data-loading")) continue;
      button.setAttribute("data-loading", "");
      const spinner = button.ownerDocument.createElement("span");
      spinner.className = "mw-spinner";
      spinner.setAttribute("aria-hidden", "true");
      spinner.dataset.slot = "button-loading-indicator";
      button.prepend(spinner);
    } else if (id === done) {
      button.removeAttribute("aria-busy");
      button.removeAttribute("data-loading");
      button.querySelector(":scope > .mw-spinner")?.remove();
    }
  }
}

function forgetSlot(entry: Entry) {
  entry.read?.abort(); entry.operation?.abort(); entry.render = undefined; clearSlotChoice(entry);
  entry.preparation = undefined; entry.note = undefined;
  entry.corrections.clear(); entry.correcting = undefined; entry.correctionNote = undefined; entry.recovery = undefined; entry.focusAfter = undefined;
  entry.area?.redraw(""); entry.press = undefined;
}

function pressedSlotControl(entry: Entry, event: MouseEvent) {
  const { area, render, slot } = entry;
  const hit = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-framed-control]") : null;
  if (!area || !hit || !slot || !render || entry.operation || event.detail > 0 && entry.press !== render.render || area.gate(event, hit)) return;
  return { area, render, slot, hit };
}

function acceptSlotRead(entry: Entry, result?: Rendered) {
  entry.render = result;
  const kind = entry.note?.kind;
  if (kind === "unknown" || (result && kind === "completed")) { entry.note = { kind }; return; }
  const display = result?.display;
  if (!display || (!display.display.rows.length && !display.object_restore_available && Array.isArray(entry.subjects) && entry.subjects.length))
    entry.note = { kind: "unavailable" };
  else if (kind === "unavailable") entry.note = undefined;
}

/** One sibling area per declared mount. Only the size and the fixed reservation result cross back into the child. */
export function pageSurfaceSlots(port: MessagePort, scope: FrameScope, areas: PageFramedAreas, pageId: string, positionScope: string,
  route: (path: string) => string, host: FrameHost, root: HTMLElement, subscribe: (active: boolean) => void) {
  const entries = new Map<number, Entry>(), unsettled = unsettledSurfaceActions(route("/api/contextual/surface-slot") + ":" + positionScope);
  let last = 0, reservation = 0;
  const send = (message: SurfaceSlotDown) => port.postMessage(message);
  const api = <Result>(body: Record<string, unknown>, signal?: AbortSignal) => molisWorkRequest<Result>(route("/api/contextual/surface-slot"),
    { method: "POST", headers: { "x-molis-context-page": pageId }, body, signal });
  const current = (entry: Entry) => scope.alive && entries.get(entry.id) === entry;
  const shown = (entry: Entry) => current(entry) && scope.visible && visibleArea(entry, root.ownerDocument);

  const close = (entry: Entry) => {
    entries.delete(entry.id); if (!entries.size) subscribe(false);
    forgetSlot(entry); entry.area?.close();
    if (entry.slot) void api({ intent: "close", slot: entry.slot }).catch(() => { /* The page closing releases its slots. */ });
  };
  const draw = (entry: Entry, confirmation?: Parameters<typeof drawSurfaceSlot>[2]) => drawSurfaceSlot(entry, unsettled, confirmation);
  async function read(entry: Entry) {
    if (!entry.slot || !shown(entry) || entry.operation) return;
    entry.read?.abort(); const request = entry.read = new AbortController();
    if (entry.peek || entry.choices || entry.preparation) entry.area?.redraw("");
    entry.render = undefined; entry.press = undefined; entry.choices = undefined; entry.description = undefined; entry.preparation = undefined; entry.peek = undefined; entry.correcting = undefined;
    entry.corrections.clear();
    try {
      const result = await api<Rendered>({ intent: "read", slot: entry.slot, ...(entry.recovery ? { recovery: entry.recovery } : {}) }, request.signal);
      if (!shown(entry) || entry.read !== request || request.signal.aborted) return;
      acceptSlotRead(entry, result); draw(entry);
    } catch {
      if (entry.read === request && !request.signal.aborted && current(entry)) { acceptSlotRead(entry); draw(entry); }
    } finally { if (entry.read === request) entry.read = undefined; }
  }
  async function click(entry: Entry, event: MouseEvent) {
    const pressed = shown(entry) && pressedSlotControl(entry, event);
    if (!pressed) return;
    const { area, render, slot, hit } = pressed;
    const id = hit.dataset.presentationAction ?? hit.dataset.framedControl!;
    if (id === "back") { clearSlotChoice(entry); draw(entry); return; }
    if (entry.preparation && id !== "confirm" && id !== "cancel") return;
    if (id === "correction-cancel") { entry.correcting = undefined; draw(entry); return; }
    if (entry.correcting && id !== "correction-confirm") return;
    const correction = id === "correction-confirm" ? entry.correcting : entry.corrections.get(id);
    if (correction && !correction.subject && id !== "correction-confirm") {
      entry.correcting = correction; draw(entry);
      area.surface?.querySelector<HTMLElement>('[data-framed-control="correction-cancel"]')?.focus(); return;
    }
    entry.correcting = undefined;
    const preparation = entry.preparation;
    const original = render.controls.find(control => control.key === id);
    const command = original && commandControl(entry, original);
    if (command) {
      if (unsettled.has(command)) return;
      entry.commandSource = command;
    }
    const finishing = id === "confirm" ? entry.commandSource : undefined;
    const request = correction ? { intent: "correct", slot, render: render.render, correct: correction } : id === "confirm" || id === "cancel"
      ? { intent: id, slot, preparation, ...(id === "confirm" ? { render: render.render } : {}) }
      : { intent: "activate", slot, render: render.render, control: id };
    if ((id === "confirm" || id === "cancel") && !preparation) return;
    const navigate = host.positionNavigationFrom?.(root);
    const operation = entry.operation = new AbortController(), pending: NonNullable<Entry["pending"]> = { id, shown: false };
    entry.pending = pending;
    if (finishing && preparation) unsettled.keep(finishing, preparation);
    markPending(entry);
    const loading = setTimeout(() => {
      if (entry.pending !== pending) return;
      pending.shown = true;
      markPending(entry);
    }, 250);
    try {
      const result = await api<Activated>(request, operation.signal);
      if (!shown(entry) || entry.render !== render) return;
      if (finishing) unsettled.clear(finishing);
      if (correction) {
        if (correction.correction === "remove") entry.recovery = correction.subject;
        else if (correction.correction === "reset") entry.recovery = undefined;
        entry.focusAfter = correctionFocus(correction, hit); entry.correctionNote = "saved"; host.positionChanged?.(); return;
      }
      entry.preparation = result.preparation;
      if (result.preparation) {
        draw(entry, { label: result.label ?? "", consequence: result.consequence ?? [] });
        area.surface?.querySelector<HTMLElement>('[data-framed-control="cancel"]')?.focus();
      } else if (result.choices) { entry.choices = result.choices; entry.description = result.description; draw(entry); }
      else if (result.result?.kind === "stage") navigate?.(result.result);
      else if (result.result?.kind === "peek") { entry.peek = result.result.row; draw(entry); }
      else {
        if (id === "confirm") { entry.choices = undefined; entry.description = undefined; }
        entry.note = id === "confirm" ? { kind: "completed", title: result.result?.receipt?.title } : undefined; draw(entry);
        if (id === "confirm") host.positionChanged?.();
      }
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      const uncertain = id === "confirm" && (!code || code === "actions.outcome_unknown" || code === "actions.cancelled");
      if (finishing && !uncertain) unsettled.clear(finishing);
      if (current(entry) && entry.render === render) {
        entry.preparation = undefined;
        entry.choices = undefined; entry.description = undefined;
        if (correction) entry.correctionNote = "failed";
        // A read that ran out of time says so (the Host's words for it), not that the object changed.
        else entry.note = uncertain ? { kind: "unknown" } : code === "actions.timeout"
          ? { kind: "timeout", failure: error } : { kind: "changed" };
        draw(entry);
      }
    } finally {
      if (entry.operation === operation) entry.operation = undefined;
      clearTimeout(loading);
      if (entry.pending === pending) {
        entry.pending = undefined;
        markPending(entry, id);
      }
      hit.removeAttribute("aria-busy");
      if (id === "confirm") entry.commandSource = undefined;
      if ((id === "confirm" || correction || !entry.render) && shown(entry)) void read(entry);
    }
  }
  async function reserve(entry: Entry) {
    let held: string | undefined;
    try {
      const result = await api<{ slot: string; heights: { narrow: number; wide: number } }>({ intent: "reserve", mount_id: ++reservation, slot_id: entry.slot_id, subjects: entry.subjects });
      held = result.slot;
      if (!current(entry)) return;
      const area = entry.area = areas.open({ heights: result.heights,
        onHeight: height => { if (entry.ready && current(entry)) send({ type: "surface-slot-size", id: entry.id, height }); },
        mount(surface) {
          surface.addEventListener("pointerdown", event => { if (event.isTrusted) entry.press = entry.render?.render; }, true);
          surface.addEventListener("click", event => { void click(entry, event); });
          surface.addEventListener("keydown", positionMenuKey);
        },
        onShown: visible => { if (visible) void read(entry); else forgetSlot(entry); },
      });
      entry.slot = held; held = undefined;
      if (!entry.ready) { entry.ready = true; send({ type: "surface-slot-ready", id: entry.id }); }
      area.layout(entry.box);
    } catch {
      if (current(entry) && !entry.ready) { send({ type: "surface-slot-ready", id: entry.id, error: "unavailable" }); close(entry); }
    } finally {
      if (held) void api({ intent: "close", slot: held }).catch(() => { /* The original page can already be closed. */ });
    }
  }
  scope.own(() => { for (const entry of entries.values()) close(entry); });
  scope.listen(root.ownerDocument, "molis-work:plugins-changed", () => {
    for (const entry of entries.values()) { forgetSlot(entry); void read(entry); }
  });
  scope.listen(root, "molis-work:view-refresh", () => {
    for (const entry of entries.values()) void read(entry);
  });
  return (message: SurfaceSlotUp) => {
    if (message.type === "surface-slot-open") {
      if (!Number.isSafeInteger(message.id) || message.id <= last || !scope.alive) {
        send({ type: "surface-slot-ready", id: message.id, error: "unavailable" }); return;
      }
      last = message.id;
      const entry: Entry = { id: message.id, slot_id: message.slot_id, subjects: message.subjects, box: null, corrections: new Map() };
      entries.set(entry.id, entry); if (entries.size === 1) subscribe(true);
      void reserve(entry); return;
    }
    const entry = entries.get(message.id);
    if (!entry) return;
    if (message.type === "surface-slot-close") { close(entry); return; }
    entry.box = message.box; entry.area?.layout(entry.box);
    if (!entry.box) forgetSlot(entry);
  };
}
