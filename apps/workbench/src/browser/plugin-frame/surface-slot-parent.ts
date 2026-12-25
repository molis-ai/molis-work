import type { SurfaceDisplayCorrection, SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FramedSurfaceControl } from "../project-home-render.js";
import type * as SurfaceRenderer from "../project-home.js";
import { positionMenuKey } from "../browser-utils.js";
import { unsettledSurfaceActions } from "../browser-utils.js";
import type { FramedArea, PageFramedAreas } from "./framed-area.js";
import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import { frameLayout } from "./over-frame.js";
import { checkPageGrant, isSafePositiveId } from "./port-rpc.js";
import type { FrameBox, FrameDown, FrameHost, FrameScope, FrameUp, PlacementMaterialAction, PlacementMaterialSpec, PlacementSnapshotSpec, PlacementUp, SurfaceSlotDown, SurfaceSlotUp } from "./types.js";

/* ─── Surface slots (parent) ─── */

type Rendered = { render: string; display: SurfaceHomeDisplay; controls: FramedSurfaceControl[] };
type Activated = { preparation?: string; label?: string; consequence?: string[]; choices?: FramedSurfaceControl[]; description?: string;
  result?: { kind?: string; row?: SurfaceHomeRowDisplay; label?: string; receipt?: { title: string } } };
const slotNotes = { unavailable: "common.presentation.unreadable", completed: "common.presentation.done", unknown: "workbench.position.unknown", changed: "workbench.position.changed", timeout: "common.error.timeout" } as const;
type SlotNote = { kind: keyof typeof slotNotes; title?: string; failure?: unknown };
type SlotEntry = { id: number; slot_id: string; subjects: unknown; box: FrameBox | null; slot?: string; area?: FramedArea;
  read?: AbortController; operation?: AbortController; pending?: { id: string; shown: boolean }; render?: Rendered; ready?: boolean; press?: string; preparation?: string;
  corrections: Map<string, SurfaceDisplayCorrection>; correcting?: SurfaceDisplayCorrection; correctionNote?: "saved" | "failed"; recovery?: SurfaceDisplayCorrection["subject"];
  peek?: SurfaceHomeRowDisplay; choices?: FramedSurfaceControl[]; description?: string; note?: SlotNote; commandSource?: string; focusAfter?: { original: HTMLElement; selector: string; fallback?: string } };

/** The page whose renderer draws the slots, and whose words they are drawn with. */
const rendererPage = () => {
  type PageWithRenderer = Window & { molisWorkHomeView?: typeof SurfaceRenderer; molisWorkSurfaceText?: typeof globalThis.molisWorkSurfaceText };
  return (window as PageWithRenderer).molisWorkHomeView ? window as PageWithRenderer : window.parent as PageWithRenderer;
};
const renderers = () => rendererPage().molisWorkHomeView;
const visibleArea = (entry: SlotEntry, doc: Document) => !doc.hidden && entry.box !== null && entry.area?.shown;
const commandControl = (entry: SlotEntry, { owner, subject, command }: FramedSurfaceControl) =>
  command ? JSON.stringify([entry.slot_id, owner, subject.kind, subject.id, command]) : null;
const slotButton = (kind: string, label: string, primary = false) =>
  `<button class="mw-btn mw-btn--${primary ? "primary" : "secondary"}" type="button" data-framed-control="${kind}">${escapeHtml(label)}</button>`;

function drawSurfaceSlot(entry: SlotEntry, unsettled: ReturnType<typeof unsettledSurfaceActions>, confirmation?: { label: string; consequence: readonly string[] }) {
  const { area, render } = entry, sdk = renderers(), surface = area?.surface;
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
  const note = entry.note && (entry.note.title ?? uiText.text(slotNotes[entry.note.kind]));
  const template = surface.ownerDocument.createElement("template");
  template.innerHTML = '<div class="surface-slot-body"><div data-framed-area-head class="surface-slot-edge"></div><div data-framed-scroll>' +
    (entry.description ? "<p>" + escapeHtml(entry.description) + "</p>" : "") + (content || "") + '</div><div data-framed-area-foot class="surface-slot-edge">' +
    (entry.correcting ? "<span>" + escapeHtml(sdk.surfaceCorrectionWord("confirm-reset")) + " · " + escapeHtml(sdk.surfaceCorrectionWord("plugin-slot")) + "</span>"
      + slotButton("correction-cancel", uiText.text("common.control.cancel")) + slotButton("correction-confirm", uiText.text("workbench.position.confirm"), true)
      : confirmation ? "<span>" + escapeHtml(confirmation.label) + "</span>"
      + confirmation.consequence.map(word => "<small>" + escapeHtml(sdk.presentationWord(word)) + "</small>").join("")
      + slotButton("cancel", uiText.text("common.control.cancel")) + slotButton("confirm", uiText.text("workbench.position.confirm"), true)
      : (entry.peek || entry.choices ? slotButton("back", uiText.text("common.control.back")) : "") +
        (unknown ? '<span role="status">' + escapeHtml(uiText.text("workbench.position.unknown")) + "</span>"
          : entry.correctionNote ? '<span role="status">' + escapeHtml(sdk.surfaceCorrectionWord(entry.correctionNote)) + "</span>"
          : note || entry.choices?.length === 0 ? '<span role="status">' + escapeHtml(note ?? uiText.text("workbench.position.no-actions")) + "</span>" : "")) + "</div></div>";
  for (const btn of template.content.querySelectorAll<HTMLElement>("[data-presentation-action]")) {
    const control = labels.find(one => one.key === btn.dataset.presentationAction);
    if (control) btn.dataset.framedControl = JSON.stringify([control.subject.kind, control.subject.id, control.command ?? (control.kind === "open" || control.kind === "peek" ? control.kind : control.key)]);
    else if (entry.corrections.has(btn.dataset.presentationAction ?? "")) btn.dataset.framedControl = btn.dataset.presentationAction!;
  }
  area.redraw(template.innerHTML, true);
  if (!unknown && !entry.correctionNote && entry.note?.failure) {
    const line = surface.querySelector("[data-framed-area-foot] [role=status]");
    if (line) molisWorkRequest.show(line, entry.note.failure, uiText.text(slotNotes[entry.note.kind]));
  }
  markSlotPending(entry);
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

function clearSlotChoice(entry: SlotEntry) {
  entry.commandSource = undefined; entry.peek = undefined; entry.choices = undefined; entry.description = undefined;
}

function markSlotPending(entry: SlotEntry, done?: string) {
  const surface = entry.area?.surface;
  if (!surface) return;
  for (const button of surface.querySelectorAll<HTMLElement>("[data-presentation-action], [data-framed-control]")) {
    const id = button.dataset.presentationAction ?? button.dataset.framedControl;
    if (entry.pending && id === entry.pending.id) {
      button.setAttribute("aria-busy", "true");
      if (!entry.pending.shown || button.hasAttribute("data-loading")) continue;
      button.setAttribute("data-loading", "");
      const spinner = button.ownerDocument.createElement("span");
      spinner.className = "mw-spinner"; spinner.setAttribute("aria-hidden", "true"); spinner.dataset.slot = "button-loading-indicator";
      button.prepend(spinner);
    } else if (id === done) {
      button.removeAttribute("aria-busy"); button.removeAttribute("data-loading");
      button.querySelector(":scope > .mw-spinner")?.remove();
    }
  }
}

function forgetSlot(entry: SlotEntry) {
  entry.read?.abort(); entry.operation?.abort(); entry.render = undefined; clearSlotChoice(entry);
  entry.preparation = undefined; entry.note = undefined;
  entry.corrections.clear(); entry.correcting = undefined; entry.correctionNote = undefined; entry.recovery = undefined; entry.focusAfter = undefined;
  entry.area?.redraw(""); entry.press = undefined;
}

function acceptSlotRead(entry: SlotEntry, result?: Rendered) {
  entry.render = result;
  const kind = entry.note?.kind;
  if (kind === "unknown" || (result && kind === "completed")) { entry.note = { kind }; return; }
  const display = result?.display;
  if (!display || (!display.display.rows.length && !display.object_restore_available && Array.isArray(entry.subjects) && entry.subjects.length))
    entry.note = { kind: "unavailable" };
  else if (kind === "unavailable") entry.note = undefined;
}

async function handleSlotClick(
  entry: SlotEntry, event: MouseEvent,
  ctx: {
    shown(entry: SlotEntry): boolean; current(entry: SlotEntry): boolean;
    unsettled: ReturnType<typeof unsettledSurfaceActions>; host: FrameHost; root: HTMLElement;
    api<R>(body: Record<string, unknown>, signal?: AbortSignal): Promise<R>;
    draw(entry: SlotEntry, confirmation?: { label: string; consequence: readonly string[] }): void;
    read(entry: SlotEntry): Promise<void>;
  },
) {
  const { area, render, slot } = entry;
  const hit = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-framed-control]") : null;
  if (!ctx.shown(entry) || !area || !hit || !slot || !render || entry.operation || (event.detail > 0 && entry.press !== render.render) || area.gate(event, hit)) return;
  const id = hit.dataset.presentationAction ?? hit.dataset.framedControl!;
  if (id === "back") { clearSlotChoice(entry); ctx.draw(entry); return; }
  if (entry.preparation && id !== "confirm" && id !== "cancel") return;
  if (id === "correction-cancel") { entry.correcting = undefined; ctx.draw(entry); return; }
  if (entry.correcting && id !== "correction-confirm") return;
  const correction = id === "correction-confirm" ? entry.correcting : entry.corrections.get(id);
  if (correction && !correction.subject && id !== "correction-confirm") {
    entry.correcting = correction; ctx.draw(entry);
    area.surface?.querySelector<HTMLElement>('[data-framed-control="correction-cancel"]')?.focus(); return;
  }
  entry.correcting = undefined;
  const preparation = entry.preparation;
  const original = render.controls.find(control => control.key === id);
  const command = original && commandControl(entry, original);
  if (command) { if (ctx.unsettled.has(command)) return; entry.commandSource = command; }
  const finishing = id === "confirm" ? entry.commandSource : undefined;
  const request = correction ? { intent: "correct", slot, render: render.render, correct: correction } : id === "confirm" || id === "cancel"
    ? { intent: id, slot, preparation, ...(id === "confirm" ? { render: render.render } : {}) }
    : { intent: "activate", slot, render: render.render, control: id };
  if ((id === "confirm" || id === "cancel") && !preparation) return;
  const navigate = ctx.host.positionNavigationFrom?.(ctx.root);
  const operation = entry.operation = new AbortController(), pending: NonNullable<SlotEntry["pending"]> = { id, shown: false };
  entry.pending = pending;
  if (finishing && preparation) ctx.unsettled.keep(finishing, preparation);
  markSlotPending(entry);
  const loading = setTimeout(() => { if (entry.pending === pending) { pending.shown = true; markSlotPending(entry); } }, 250);
  try {
    const result = await ctx.api<Activated>(request, operation.signal);
    if (!ctx.shown(entry) || entry.render !== render) return;
    if (finishing) ctx.unsettled.clear(finishing);
    if (correction) {
      if (correction.correction === "remove") entry.recovery = correction.subject;
      else if (correction.correction === "reset") entry.recovery = undefined;
      entry.focusAfter = correctionFocus(correction, hit); entry.correctionNote = "saved"; ctx.host.positionChanged?.(); return;
    }
    entry.preparation = result.preparation;
    if (result.preparation) {
      ctx.draw(entry, { label: result.label ?? "", consequence: result.consequence ?? [] });
      area.surface?.querySelector<HTMLElement>('[data-framed-control="cancel"]')?.focus();
    } else if (result.choices) { entry.choices = result.choices; entry.description = result.description; ctx.draw(entry); }
    else if (result.result?.kind === "stage") navigate?.(result.result);
    else if (result.result?.kind === "peek") { entry.peek = result.result.row; ctx.draw(entry); }
    else {
      if (id === "confirm") { entry.choices = undefined; entry.description = undefined; }
      entry.note = id === "confirm" ? { kind: "completed", title: result.result?.receipt?.title } : undefined; ctx.draw(entry);
      if (id === "confirm") ctx.host.positionChanged?.();
    }
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    const uncertain = id === "confirm" && (!code || code === "actions.outcome_unknown" || code === "actions.cancelled");
    if (finishing && !uncertain) ctx.unsettled.clear(finishing);
    if (ctx.current(entry) && entry.render === render) {
      entry.preparation = undefined; entry.choices = undefined; entry.description = undefined;
      if (correction) entry.correctionNote = "failed";
      else entry.note = uncertain ? { kind: "unknown" } : code === "actions.timeout" ? { kind: "timeout", failure: error } : { kind: "changed" };
      ctx.draw(entry);
    }
  } finally {
    if (entry.operation === operation) entry.operation = undefined;
    clearTimeout(loading);
    if (entry.pending === pending) { entry.pending = undefined; markSlotPending(entry, id); }
    hit.removeAttribute("aria-busy");
    if (id === "confirm") entry.commandSource = undefined;
    if ((id === "confirm" || correction || !entry.render) && ctx.shown(entry)) void ctx.read(entry);
  }
}

export function pageSurfaceSlots(port: MessagePort, scope: FrameScope, areas: PageFramedAreas, pageId: string, positionScope: string,
  route: (path: string) => string, host: FrameHost, root: HTMLElement, subscribe: (active: boolean) => void) {
  const entries = new Map<number, SlotEntry>(), unsettled = unsettledSurfaceActions(route("/api/contextual/surface-slot") + ":" + positionScope);
  let last = 0, reservation = 0;
  const send = (message: SurfaceSlotDown) => port.postMessage(message);
  const words = (text: NonNullable<SurfaceHomeDisplay["surface_text"]>, signal: AbortSignal) =>
    rendererPage().molisWorkSurfaceText?.keep(route("/api/ui/locales"), text, signal) ?? Promise.resolve();
  const api = async <Result>(body: Record<string, unknown>, signal?: AbortSignal) => {
    const answer = await molisWorkRequest<Result>(route("/api/contextual/surface-slot"), { method: "POST", headers: { "x-molis-context-page": pageId }, body, signal });
    type WithWords = { surface_text?: SurfaceHomeDisplay["surface_text"] };
    const surface_text = (answer as WithWords & { display?: WithWords } | null)?.display?.surface_text ?? (answer as WithWords | null)?.surface_text;
    if (surface_text?.length) await words(surface_text, signal ?? new AbortController().signal).catch(() => undefined);
    return answer;
  };
  const current = (entry: SlotEntry) => scope.alive && entries.get(entry.id) === entry;
  const shown = (entry: SlotEntry) => Boolean(current(entry) && scope.visible && visibleArea(entry, root.ownerDocument));
  const close = (entry: SlotEntry) => {
    entries.delete(entry.id); if (!entries.size) subscribe(false);
    forgetSlot(entry); entry.area?.close();
    if (entry.slot) void api({ intent: "close", slot: entry.slot }).catch(() => {});
  };
  const draw = (entry: SlotEntry, confirmation?: { label: string; consequence: readonly string[] }) => drawSurfaceSlot(entry, unsettled, confirmation);
  async function read(entry: SlotEntry) {
    if (!entry.slot || !shown(entry) || entry.operation) return;
    entry.read?.abort(); const request = entry.read = new AbortController();
    if (entry.peek || entry.choices || entry.preparation) entry.area?.redraw("");
    Object.assign(entry, { render: undefined, press: undefined, choices: undefined, description: undefined, preparation: undefined, peek: undefined, correcting: undefined });
    entry.corrections.clear();
    try {
      const result = await api<Rendered>({ intent: "read", slot: entry.slot, ...(entry.recovery ? { recovery: entry.recovery } : {}) }, request.signal);
      if (!shown(entry) || entry.read !== request || request.signal.aborted) return;
      acceptSlotRead(entry, result); draw(entry);
    } catch {
      if (entry.read === request && !request.signal.aborted && current(entry)) { acceptSlotRead(entry); draw(entry); }
    } finally { if (entry.read === request) entry.read = undefined; }
  }
  async function reserve(entry: SlotEntry) {
    let held: string | undefined;
    try {
      const result = await api<{ slot: string; heights: { narrow: number; wide: number } }>({ intent: "reserve", mount_id: ++reservation, slot_id: entry.slot_id, subjects: entry.subjects });
      held = result.slot;
      if (!current(entry)) return;
      const area = entry.area = areas.open({ heights: result.heights,
        onHeight: height => { if (entry.ready && current(entry)) send({ type: "surface-slot-size", id: entry.id, height }); },
        mount(surface) {
          surface.addEventListener("pointerdown", event => { if (event.isTrusted) entry.press = entry.render?.render; }, true);
          surface.addEventListener("click", event => { void handleSlotClick(entry, event, { shown, current, unsettled, host, root, api, draw, read }); });
          surface.addEventListener("keydown", positionMenuKey);
        },
        onShown: visible => { if (visible) void read(entry); else forgetSlot(entry); },
      });
      entry.slot = held; held = undefined;
      if (!entry.ready) { entry.ready = true; send({ type: "surface-slot-ready", id: entry.id }); }
      area.layout(entry.box);
    } catch {
      if (current(entry) && !entry.ready) { send({ type: "surface-slot-ready", id: entry.id, error: "unavailable" }); close(entry); }
    } finally { if (held) void api({ intent: "close", slot: held }).catch(() => {}); }
  }
  scope.own(() => { for (const entry of entries.values()) close(entry); });
  scope.listen(root.ownerDocument, "molis-work:plugins-changed", () => { for (const entry of entries.values()) { forgetSlot(entry); void read(entry); } });
  scope.listen(root, "molis-work:view-refresh", () => { for (const entry of entries.values()) void read(entry); });
  return (message: SurfaceSlotUp) => {
    if (message.type === "surface-slot-open") {
      if (!Number.isSafeInteger(message.id) || message.id <= last || !scope.alive) { send({ type: "surface-slot-ready", id: message.id, error: "unavailable" }); return; }
      last = message.id;
      const entry: SlotEntry = { id: message.id, slot_id: message.slot_id, subjects: message.subjects, box: null, corrections: new Map() };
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

/* ─── Placement labels & linked materials ─── */

function applyPlacementMessage(
  message: FrameDown, slots: Map<number, HTMLElement>, materials: Map<number, HTMLElement>, snapshots: Map<number, HTMLElement>, syncMaterials: () => void,
): void {
  if (message.type === "placement-label") {
    const element = slots.get(message.id); if (!element) return;
    element.innerHTML = message.html;
    if (element.hasAttribute("data-placement-target")) element.classList.add("placement-target");
    return;
  }
  if (message.type === "placement-material-update") {
    const store = message.kind === "material" ? materials : snapshots;
    const row = store.get(message.id);
    if (!row || !row.isConnected) return;
    if (message.removed) { row.remove(); store.delete(message.id); return; }
    if (message.filled) row.dataset.placementFilled = "1";
    row.classList.toggle("is-gone", message.gone);
    if (message.kind === "material") {
      if (message.digest !== undefined) row.dataset.placementInputDigest = message.digest;
      if (message.pendingReview) row.dataset.sourceReviewPending = "1"; else delete row.dataset.sourceReviewPending;
      const state = row.querySelector<HTMLElement>("[data-placement-material-state]");
      if (state && message.stateHtml !== undefined) state.innerHTML = message.stateHtml;
      const actions = row.querySelector<HTMLElement>(".placement-linked-material-actions");
      if (actions && message.actions) {
        actions.replaceChildren(...message.actions.map(item => {
          const btn = document.createElement("button");
          btn.type = "button"; btn.className = "mw-btn mw-btn--ghost mw-btn--sm"; btn.textContent = item.label;
          btn.dataset.placementFrameAction = item.name; btn.dataset.placementFrameRow = String(message.id);
          if (item.name === "source-review") btn.dataset.placementSourceReview = "";
          return btn;
        }));
      }
    } else {
      const state = row.querySelector<HTMLElement>("[data-placement-snapshot-state]");
      if (state && message.stateHtml !== undefined) state.innerHTML = message.stateHtml;
    }
    return;
  }
  if (message.type !== "placement-material-created") return;
  const sections = [...document.querySelectorAll<HTMLElement>("[data-placement-linked-materials]")].filter(
    el => el.querySelector(`[data-placement-target-kind="${CSS.escape(message.targetKind)}"][data-placement-target-id="${CSS.escape(message.targetId)}"]`),
  );
  for (const section of sections) {
    const row = document.createElement("article");
    row.className = "placement-linked-material";
    Object.assign(row.dataset, { placementMaterial: "", placementKind: message.kind, placementId: message.id, placementTargetKind: message.targetKind, placementTargetId: message.targetId });
    const copy = document.createElement("div"), strong = document.createElement("strong"), state = document.createElement("small");
    strong.textContent = message.title; state.dataset.placementMaterialState = ""; state.textContent = "…";
    copy.append(strong, state);
    const actions = document.createElement("span"); actions.className = "placement-linked-material-actions";
    row.append(copy, actions);
    let list = section.querySelector<HTMLElement>(".bound-list");
    if (!list) {
      list = document.createElement("div"); list.className = "bound-list";
      const empty = section.querySelector(".empty-row");
      if (empty) empty.replaceWith(list); else section.append(list);
    }
    list.prepend(row);
  }
  syncMaterials();
}

function handlePlacementClick(
  event: Event, port: MessagePort, route: (path: string) => string,
  slots: Map<number, HTMLElement>, takeCredential?: TakeInteractionCredential,
): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target || event.defaultPrevented) return;
  const slotEl = target.closest(".placement-bar, [data-placement-part]")?.closest("[data-placement-slot]");
  const entry = slotEl ? [...slots].find(([, slot]) => slot === slotEl) : undefined;
  if (entry) {
    event.preventDefault();
    const credential = takeCredential?.(), part = target.closest<HTMLElement>("[data-placement-part]")?.dataset.placementPart;
    port.postMessage({ type: "placement-open", id: entry[0], ...(part ? { part } : {}), ...(credential ? { credential } : {}) } satisfies FrameUp);
    return;
  }
  const postBtn = target.closest<HTMLButtonElement>("[data-placement-input-post]");
  if (postBtn) {
    event.preventDefault();
    const postPath = postBtn.dataset.placementInputPost || "", rawBody = postBtn.dataset.placementInputBody || "{}";
    if (!postPath) return;
    postBtn.disabled = true;
    const fallback = postBtn.dataset.placementInputFail || globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again");
    void molisWorkRequest(route(postPath), { method: "POST", body: JSON.parse(rawBody), fallback }).then(() => {
      const row = postBtn.closest("article"), done = postBtn.dataset.placementInputDone;
      if (done) { const st = row?.querySelector("[data-placement-input-state]"); if (st) st.textContent = done; postBtn.parentElement?.remove(); }
      else row?.remove();
      // The page that wrote is not told of its own change (view.ts), so its client hears it here and reads again what else shows it.
      document.dispatchEvent(new CustomEvent("molis:placement-input-answered"));
    }, error => {
      postBtn.disabled = false;
      const toast = document.querySelector<HTMLElement>("[data-failure-toast]");
      if (toast) molisWorkRequest.toast(toast, error, fallback);
      else { const line = postBtn.closest("article")?.querySelector("[data-placement-input-state]"); if (line) molisWorkRequest.show(line, error, fallback); }
    });
    return;
  }
  const addBtn = target.closest<HTMLElement>("[data-placement-input-add]");
  if (addBtn?.dataset.placementTargetKind && addBtn.dataset.placementTargetId) {
    event.preventDefault();
    const credential = takeCredential?.();
    port.postMessage({ type: "placement-material-act", act: "add", targetKind: addBtn.dataset.placementTargetKind, targetId: addBtn.dataset.placementTargetId, ...(credential ? { credential } : {}) } satisfies FrameUp);
    return;
  }
  const createBtn = target.closest<HTMLButtonElement>("[data-placement-create]");
  if (createBtn?.dataset.placementCreate) {
    event.preventDefault();
    const credential = takeCredential?.();
    port.postMessage({ type: "placement-material-act", act: "create", station: createBtn.dataset.placementCreate,
      title: (createBtn.textContent || "").trim() || createBtn.dataset.placementCreateTitle || "",
      targetKind: createBtn.dataset.placementTargetKind, targetId: createBtn.dataset.placementTargetId, ...(credential ? { credential } : {}) } satisfies FrameUp);
    return;
  }
  const actBtn = target.closest<HTMLElement>("[data-placement-frame-action]");
  if (actBtn) {
    const act = actBtn.dataset.placementFrameAction, id = Number(actBtn.dataset.placementFrameRow || 0);
    if ((act === "open" || act === "remove" || act === "source-review") && id > 0) {
      event.preventDefault();
      const credential = takeCredential?.();
      port.postMessage({ type: "placement-material-act", act, id, ...(credential ? { credential } : {}) } satisfies FrameUp);
    }
  }
}

export function childPlacement(port: MessagePort, scope: FrameScope, route: (path: string) => string, takeCredential?: TakeInteractionCredential): void {
  const slots = new Map<number, HTMLElement>(), materials = new Map<number, HTMLElement>(), snapshots = new Map<number, HTMLElement>();
  let sequence = 0, matSequence = 0, shown = false, last = "", lastMatKey = "";
  const syncMaterials = () => {
    const matSpecs: PlacementMaterialSpec[] = [], snapSpecs: PlacementSnapshotSpec[] = [];
    for (const [id, el] of materials) if (!el.isConnected) materials.delete(id);
    for (const [id, el] of snapshots) if (!el.isConnected) snapshots.delete(id);
    for (const row of document.querySelectorAll<HTMLElement>("[data-placement-material]")) {
      let id = Number(row.dataset.placementFrameId || 0);
      if (!id || !materials.has(id)) { id = ++matSequence; row.dataset.placementFrameId = String(id); materials.set(id, row); }
      matSpecs.push({ id, kind: row.dataset.placementKind ?? "", objectId: row.dataset.placementId ?? "",
        targetKind: row.dataset.placementTargetKind ?? "", targetId: row.dataset.placementTargetId ?? "",
        ...(row.dataset.placementInputBinding !== undefined ? { bindingId: row.dataset.placementInputBinding } : {}),
        ...(row.dataset.placementInputDigest !== undefined ? { digest: row.dataset.placementInputDigest } : {}),
        ...(row.dataset.placementSourceReviewAction !== undefined ? { reviewAction: row.dataset.placementSourceReviewAction } : {}),
        ...(row.dataset.placementSourceReviewDraft !== undefined ? { reviewDraft: row.dataset.placementSourceReviewDraft } : {}) });
    }
    for (const row of document.querySelectorAll<HTMLElement>("[data-placement-snapshot]")) {
      let id = Number(row.dataset.placementFrameId || 0);
      if (!id || !snapshots.has(id)) { id = ++matSequence; row.dataset.placementFrameId = String(id); snapshots.set(id, row); }
      snapSpecs.push({ id, snapshot: row.dataset.placementSnapshot ?? "" });
    }
    const key = JSON.stringify([matSpecs, snapSpecs]);
    if (key !== lastMatKey) { lastMatKey = key; port.postMessage({ type: "placement-materials-sync", materials: matSpecs, snapshots: snapSpecs } satisfies FrameUp); }
  };
  const schedule = frameLayout(scope, { get size() { return shown ? slots.size : 0; } }, {
    anchors: () => [...slots.values()],
    measure() {
      const values = [...slots].map(([id, element]) => {
        if (!element.isConnected) { slots.delete(id); return null; }
        const rect = element.getBoundingClientRect();
        return { id, target: element.hasAttribute("data-placement-target"), saved: element.dataset.placementSaved !== "off",
          box: element.checkVisibility() ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null };
      }).filter(value => value !== null);
      if (!slots.size) schedule();
      const next = JSON.stringify(values);
      if (next !== last) { last = next; port.postMessage({ type: "placement-slots", slots: values } satisfies FrameUp); }
    },
  });
  scope.whenVisible(() => {
    shown = true;
    const collect = () => {
      const targets = new Set(document.querySelectorAll<HTMLElement>("[data-placement-slot],[data-placement-target]"));
      for (const [id, element] of slots) if (!targets.has(element)) slots.delete(id);
      const kept = new Set(slots.values());
      for (const element of targets) if (!kept.has(element)) slots.set(++sequence, element);
      syncMaterials(); schedule();
    };
    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.type === "childList" || (change.attributeName?.startsWith("data-placement-") && change.attributeName !== "data-placement-frame-id"))) collect();
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true });
    last = ""; lastMatKey = ""; collect();
    return () => { shown = false; observer.disconnect(); schedule(); };
  });
  scope.listen(port, "message", event => applyPlacementMessage((event as MessageEvent<FrameDown>).data, slots, materials, snapshots, syncMaterials));
  scope.listen(document, "click", event => handlePlacementClick(event, port, route, slots, takeCredential));
}

function isOwnReviewAction(raw: string | undefined, pluginId: string): boolean {
  if (!raw) return false;
  try { return (JSON.parse(raw) as { provider_id?: unknown })?.provider_id === pluginId; } catch { return false; }
}

function extractMaterialActions(node: HTMLElement): PlacementMaterialAction[] {
  const container = node.querySelector(".placement-linked-material-actions");
  if (!container) return [];
  const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
  return buttons.map(button => button.hasAttribute("data-placement-source-review")
    ? { name: "source-review", label: button.textContent || "" }
    : button === buttons.at(-1) && !node.dataset.sourceReviewPending
      ? { name: "remove", label: button.textContent || "" }
      : { name: "open", label: button.textContent || "" });
}

function createPlacementMirror(root: HTMLElement, port: MessagePort, pluginId: string) {
  const mirror = document.createElement("div");
  mirror.hidden = true; mirror.setAttribute("aria-hidden", "true"); mirror.dataset.placementFrameMirror = "";
  root.append(mirror);
  const mirrorMaterials = new Map<number, { node: HTMLElement; last: string }>();
  const mirrorSnapshots = new Map<number, { node: HTMLElement; last: string }>();
  const publishMaterials = () => {
    for (const [id, entry] of [...mirrorMaterials]) {
      if (!entry.node.isConnected) { mirrorMaterials.delete(id); port.postMessage({ type: "placement-material-update", id, kind: "material", gone: false, filled: true, removed: true } satisfies FrameDown); continue; }
      const stateHtml = entry.node.querySelector("[data-placement-material-state]")?.innerHTML ?? "";
      const gone = entry.node.classList.contains("is-gone"), filled = entry.node.dataset.placementFilled === "1";
      const digest = entry.node.dataset.placementInputDigest, pendingReview = entry.node.dataset.sourceReviewPending === "1";
      const actions = extractMaterialActions(entry.node), next = JSON.stringify([stateHtml, gone, filled, digest, pendingReview, actions]);
      if (next !== entry.last) { entry.last = next; port.postMessage({ type: "placement-material-update", id, kind: "material", stateHtml, gone, filled, digest, pendingReview, actions } satisfies FrameDown); }
    }
    for (const [id, entry] of [...mirrorSnapshots]) {
      if (!entry.node.isConnected) { mirrorSnapshots.delete(id); port.postMessage({ type: "placement-material-update", id, kind: "snapshot", gone: false, filled: true, removed: true } satisfies FrameDown); continue; }
      const stateHtml = entry.node.querySelector("[data-placement-snapshot-state]")?.innerHTML ?? "";
      const gone = entry.node.classList.contains("is-gone"), filled = entry.node.dataset.placementFilled === "1";
      const next = JSON.stringify([stateHtml, gone, filled]);
      if (next !== entry.last) { entry.last = next; port.postMessage({ type: "placement-material-update", id, kind: "snapshot", stateHtml, gone, filled } satisfies FrameDown); }
    }
  };
  const sync = (materials: PlacementMaterialSpec[], snapshots: PlacementSnapshotSpec[]) => {
    const keptMat = new Set<number>();
    for (const spec of materials) {
      if (!isSafePositiveId(spec.id)) continue;
      keptMat.add(spec.id);
      if (mirrorMaterials.has(spec.id)) continue;
      const node = document.createElement("article");
      Object.assign(node.dataset, { placementMaterial: "", placementKind: String(spec.kind || ""), placementId: String(spec.objectId || ""), placementTargetKind: String(spec.targetKind || ""), placementTargetId: String(spec.targetId || "") });
      if (spec.bindingId !== undefined) node.dataset.placementInputBinding = String(spec.bindingId);
      if (spec.digest !== undefined) node.dataset.placementInputDigest = String(spec.digest);
      if (isOwnReviewAction(spec.reviewAction, pluginId)) {
        node.dataset.placementSourceReviewAction = spec.reviewAction!;
        if (spec.reviewDraft !== undefined) node.dataset.placementSourceReviewDraft = String(spec.reviewDraft);
      }
      const state = document.createElement("small"); state.dataset.placementMaterialState = "";
      const actions = document.createElement("span"); actions.className = "placement-linked-material-actions";
      node.append(state, actions); mirror.append(node); mirrorMaterials.set(spec.id, { node, last: "" });
    }
    for (const [id, entry] of [...mirrorMaterials]) if (!keptMat.has(id)) { entry.node.remove(); mirrorMaterials.delete(id); }
    const keptSnap = new Set<number>();
    for (const spec of snapshots) {
      if (!isSafePositiveId(spec.id)) continue;
      keptSnap.add(spec.id);
      if (mirrorSnapshots.has(spec.id)) continue;
      const node = document.createElement("article"); node.dataset.placementSnapshot = String(spec.snapshot || "");
      const state = document.createElement("small"); state.dataset.placementSnapshotState = "";
      node.append(state); mirror.append(node); mirrorSnapshots.set(spec.id, { node, last: "" });
    }
    for (const [id, entry] of [...mirrorSnapshots]) if (!keptSnap.has(id)) { entry.node.remove(); mirrorSnapshots.delete(id); }
  };
  return { mirror, mirrorMaterials, publishMaterials, sync, clear() { mirrorMaterials.clear(); mirrorSnapshots.clear(); mirror.remove(); } };
}

export function pagePlacement(port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, pluginId: string, pageId: string, route: (path: string) => string, consumeGesture: FrameGestureCheck = fallbackGestureCheck) {
  const slots = new Map<number, { node: HTMLElement; html: string }>();
  const mirror = createPlacementMirror(root, port, pluginId);
  const painterOf = () => globalThis.molisPlacement ?? (window.top as typeof globalThis | null)?.molisPlacement;
  const publish = () => {
    if (!globalThis.molisPlacement) {
      const painter = painterOf();
      for (const entry of slots.values()) {
        if (entry.node.hasAttribute("data-placement-slot")) void painter?.paintBar(entry.node);
        else if (!entry.node.childElementCount) painter?.paintTargets(root);
      }
    }
    for (const [id, entry] of slots) if (entry.node.innerHTML !== entry.html) {
      entry.html = entry.node.innerHTML;
      port.postMessage({ type: "placement-label", id, html: entry.html } satisfies FrameDown);
    }
    mirror.publishMaterials();
  };
  scope.observe(new MutationObserver(publish), root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "data-kind", "data-assistant-context", "data-placement-filled", "data-placement-input-digest", "data-source-review-pending", "class"] });
  scope.own(() => { for (const entry of slots.values()) entry.node.remove(); slots.clear(); mirror.clear(); });
  const gestureOk = (credential?: unknown) => scope.visible && document.activeElement === frame && consumeGesture(credential, { requireFocus: true });

  return (message: PlacementUp) => {
    if (message.type === "placement-open") {
      const named = message.part === "put" || message.part === "sent" ? `[data-placement-part="${message.part}"]` : ".placement-bar";
      if (gestureOk(message.credential)) slots.get(message.id)?.node.querySelector<HTMLButtonElement>(named)?.click();
      return;
    }
    if (message.type === "placement-materials-sync") {
      mirror.sync(Array.isArray(message.materials) ? message.materials : [], Array.isArray(message.snapshots) ? message.snapshots : []);
      painterOf()?.paintMaterials?.(mirror.mirror); mirror.publishMaterials();
      return;
    }
    if (message.type === "placement-material-act") {
      if (!gestureOk(message.credential)) return;
      void (async () => {
        try {
          await checkPageGrant(route, pageId, scope); scope.assertCurrent();
          const painter = painterOf(); if (!painter) return;
          if (message.act === "add") { if (message.targetKind && message.targetId) await painter.addTargetInput?.(message.targetId, message.targetKind); }
          else if (message.act === "create") {
            const attachTo = message.targetKind && message.targetId ? { kind: message.targetKind, id: message.targetId } : null;
            const created = await painter.createAttached?.(message.station, message.title, attachTo);
            if (created && scope.alive) port.postMessage({ type: "placement-material-created", ...created } satisfies FrameDown);
          } else {
            const entry = mirror.mirrorMaterials.get(message.id);
            const container = entry?.node.querySelector(".placement-linked-material-actions");
            if (!entry || !container) return;
            const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
            const target = message.act === "source-review" ? buttons.find(b => b.hasAttribute("data-placement-source-review"))
              : message.act === "remove" ? (!entry.node.dataset.sourceReviewPending ? buttons.at(-1) : undefined)
              : buttons.find(b => !b.hasAttribute("data-placement-source-review") && b !== buttons.at(-1));
            target?.click();
          }
        } catch { /* refused or disposed */ }
      })();
      return;
    }
    if (!Array.isArray(message.slots)) return;
    const kept = new Set<number>();
    for (const value of message.slots) {
      if (!value || !isSafePositiveId(value.id) || kept.has(value.id)) continue;
      kept.add(value.id);
      let entry = slots.get(value.id);
      if (!entry) {
        const node = document.createElement("span"); node.toggleAttribute(value.target ? "data-placement-target" : "data-placement-slot", true);
        if (!value.saved) node.dataset.placementSaved = "off";
        node.inert = true; node.setAttribute("aria-hidden", "true"); node.style.cssText = "position:absolute;opacity:0;pointer-events:none";
        root.append(node); entry = { node, html: "" }; slots.set(value.id, entry);
      }
      const box = value.box;
      if (box && [box.x, box.y, box.width, box.height].every(Number.isFinite)) {
        Object.assign(entry.node.style, { left: Math.max(0, Math.min(frame.clientWidth, box.x)) + "px", top: Math.max(0, Math.min(frame.clientHeight, box.y)) + "px",
          width: Math.max(0, Math.min(frame.clientWidth, box.width)) + "px", height: Math.max(0, Math.min(frame.clientHeight, box.height)) + "px" });
      }
    }
    for (const [id, entry] of slots) if (!kept.has(id)) { entry.node.remove(); slots.delete(id); }
  };
}
