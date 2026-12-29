import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ImExcerptOrigin } from "@molis-ai/molis-work-contracts/services/im";
import type { SurfaceDisplayCorrection, SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as e, renderButton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { positionMenuKey, unsettledSurfaceActions } from "./browser-utils.js";
import { mountWorkCard, type WorkCardPort, type WorkCardView } from "./home/work-card.js";
import {
  hasCorrectionScope, homeButton, isPlacementControl, presentationWord, renderHomePeek, renderObjectRow, renderPositionGroup,
  restoreObject, restorePosition, surfaceCorrectionWord,
  type CorrectionControls, type CorrectionRender, type HomeControl,
} from "./project-home-render.js";

// ---- DOM reconciliation for surface rows -------------------------------------------------------------------------------------------

/** Places that draw what is in them themselves: the page only says where they stand. */
const SELF_DRAWN = ["data-home-custom-slot", "data-home-card-slot", "data-home-fault"];

export function reconcileSurfaceRows(root: HTMLElement, html: string, retainedMarkup: WeakMap<Element, string>) {
  const doc = root.ownerDocument, focus = doc.activeElement;
  const focused = focus && root.contains(focus) ? focus.closest("[data-home-row]") : null;
  const rowKey = focused?.getAttribute("data-home-row");
  const action = focus?.getAttribute("data-presentation-action");
  const title = focus?.matches(".mw-presentation__row-title");
  const menu = focus?.matches(".mw-presentation__more summary");
  const template = doc.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll("[data-home-row-peek] .mw-presentation__row-title").forEach(node => {
    node.setAttribute("aria-haspopup", "dialog"); node.setAttribute("role", "button");
  });
  template.content.querySelectorAll("[data-home-row-open] .mw-presentation__row-title").forEach(node => node.setAttribute("role", "button"));
  const retained = "[data-home-row], [data-surface-correction-reason], .surface-correction-default";
  template.content.querySelectorAll(retained).forEach(node => retainedMarkup.set(node, node.outerHTML));
  const branch = "[data-home-cell], .home-cell__body, [data-home-group], .home-rows";
  const key = (node: Element) => node.getAttribute("data-home-row") ?? node.getAttribute("data-home-cell") ?? node.getAttribute("data-home-group") ?? (node.matches(branch) ? node.className + " " + (node.getAttribute("data-home-rows") ?? "") : null);
  function patch(parent: Element, incoming: HTMLCollection) {
    const current = new Map([...parent.children].map(node => [key(node), node]));
    const wanted = new Set([...incoming].map(key));
    let next = parent.firstElementChild;
    for (const candidate of [...incoming]) {
      const id = key(candidate), old = id === null ? next : current.get(id);
      let node = candidate;
      if (candidate.matches(retained)) {
        if (old && retainedMarkup.get(old) === retainedMarkup.get(candidate)) node = old;
      } else if (old && SELF_DRAWN.some(name => candidate.hasAttribute(name) && old.getAttribute(name) === candidate.getAttribute(name))) {
        node = old;
      } else if (old?.hasAttribute("data-home-inking") && old.getAttribute("data-home-ink") === candidate.getAttribute("data-home-ink")) node = old;
      else if (old?.isEqualNode(candidate)) node = old;
      else if (old && id !== null && candidate.matches(branch)) {
        for (const attr of [...old.attributes]) if (!candidate.hasAttribute(attr.name)) old.removeAttribute(attr.name);
        for (const attr of [...candidate.attributes]) if (old.getAttribute(attr.name) !== attr.value) old.setAttribute(attr.name, attr.value);
        patch(old, candidate.children); node = old;
      }
      // What is no longer there goes first, so what stays need not move: a frame that is moved loads again and loses what was in it.
      while (node === old && next && next !== node && (key(next) === null || !wanted.has(key(next)))) { const gone: Element = next; next = gone.nextElementSibling; gone.remove(); }
      if (node !== next) {
        const mover = parent as Element & { moveBefore?(node: Element, before: Element | null): void };
        if (node === old && mover.moveBefore) mover.moveBefore(node, next); else parent.insertBefore(node, next);
      }
      next = node.nextElementSibling;
    }
    while (next) { const stale = next; next = next.nextElementSibling; stale.remove(); }
  }
  patch(root, template.content.children);
  if (rowKey && doc.activeElement === doc.body) {
    if (focus?.isConnected && "focus" in focus) (focus as HTMLElement).focus({ preventScroll: true });
    else {
      const row = root.querySelector<HTMLElement>('[data-home-row="' + CSS.escape(rowKey) + '"]');
      const replacement = action ? row?.querySelector<HTMLElement>('[data-presentation-action="' + CSS.escape(action) + '"]')
        : title ? row?.querySelector<HTMLElement>(".mw-presentation__row-title") : menu ? row?.querySelector<HTMLElement>(".mw-presentation__more summary") : undefined;
      (replacement ?? row?.querySelector<HTMLElement>("button,summary,[tabindex]"))?.focus({ preventScroll: true });
    }
  }
}

// ---- position display corrections --------------------------------------------------------------------------------------------------

export function createPositionCorrections(root: HTMLElement, ports: {
  send(input: SurfaceDisplayCorrection, signal: AbortSignal): Promise<unknown>;
  changed(): void;
  note(message: string): void;
  defaults?: boolean;
  headerOnly?: boolean;
}) {
  const doc = root.ownerDocument, controls: CorrectionControls = new Map();
  let recovery: SurfaceDisplayCorrection["subject"], position: SurfaceHomeDisplay["position"];
  let task: AbortController | undefined, valid = false;
  let prompt: { dialog: HTMLDialogElement; revision: string; anchor: HTMLElement } | undefined;
  let focusAfter: { anchor: HTMLElement; selector: string } | undefined;
  const resetFocus = "button.surface-correction-default";
  function dismiss() { const current = prompt; prompt = undefined; current?.dialog.close(); current?.dialog.remove(); }
  function suspend() { valid = false; task?.abort(); task = undefined; dismiss(); }
  function clear() { suspend(); controls.clear(); recovery = position = focusAfter = undefined; }
  function rendering(data: SurfaceHomeDisplay): CorrectionRender {
    if (prompt && (!data.position?.forms.length || data.position.kind !== position?.kind || data.corrections_revision !== prompt.revision)) {
      focusAfter = { anchor: prompt.anchor, selector: resetFocus }; dismiss();
    }
    position = data.position; valid = true;
    return { controls, recovery: data.object_restore_available ? recovery : undefined, defaults: ports.defaults, headerOnly: ports.headerOnly };
  }
  function afterPaint() {
    const focus = focusAfter;
    if (!focus) return;
    const next = root.querySelector<HTMLElement>(focus.selector) ?? root.querySelector<HTMLElement>(resetFocus);
    if (!next && recovery) return;
    focusAfter = undefined;
    if (doc.activeElement === focus.anchor || doc.activeElement === doc.body) next?.focus({ preventScroll: true });
  }
  async function apply(input: SurfaceDisplayCorrection, anchor: HTMLElement, row: string | null) {
    if (!valid || task) return;
    const work = task = new AbortController();
    try {
      await ports.send(input, work.signal);
      if (work.signal.aborted || task !== work) return;
      if (input.correction === "remove" && position?.kind !== "home") recovery = input.subject;
      else if (input.correction === "reset") recovery = undefined;
      const selector = input.correction === "remove" && recovery ? '[data-presentation-action="' + restoreObject + '"]'
        : row ? '[data-home-row="' + CSS.escape(row) + '"] .mw-presentation__more summary' : resetFocus;
      focusAfter = { anchor, selector }; ports.note(surfaceCorrectionWord("saved"));
    } catch {
      if (work.signal.aborted || task !== work) return;
      recovery = undefined; ports.note(surfaceCorrectionWord("failed"));
    } finally {
      if (task === work) { task = undefined; valid = false; ports.changed(); }
    }
  }
  function confirm(input: SurfaceDisplayCorrection, anchor: HTMLElement) {
    if (!hasCorrectionScope(position)) return;
    dismiss();
    const dialog = doc.createElement("dialog"), current = prompt = { dialog, revision: input.expected_revision ?? "", anchor };
    dialog.className = "mw-dialog home-peek"; dialog.dataset.positionDialog = "";
    const label = surfaceCorrectionWord("confirm-reset");
    dialog.setAttribute("aria-label", label);
    dialog.innerHTML = '<div class="mw-dialog__shell"><h2>' + e(label) + "</h2><p>" + e(surfaceCorrectionWord(position.kind)) + "</p>"
      + renderButton({ label: uiText.text("common.control.cancel"), variant: "secondary", attrs: { "data-position-reset": "cancel" } })
      + renderButton({ label: uiText.text("workbench.position.confirm"), variant: "primary", attrs: { "data-position-reset": "confirm" } }) + "</div>";
    (root.parentElement ?? doc.body).append(dialog);
    dialog.addEventListener("close", () => {
      dialog.remove(); if (prompt === current) prompt = undefined;
      if (valid && anchor.checkVisibility() && (doc.activeElement === doc.body || doc.activeElement === anchor)) anchor.focus({ preventScroll: true });
    });
    dialog.addEventListener("click", event => {
      const choice = (event.target as Element)?.closest<HTMLElement>("[data-position-reset]")?.dataset.positionReset;
      if (!event.isTrusted || !choice || prompt !== current) return;
      dismiss(); if (choice === "confirm") void apply(input, anchor, null);
    });
    dialog.showModal();
    dialog.querySelector("button")?.focus({ preventScroll: true });
  }
  return { rendering, afterPaint, clear, suspend, recovery: () => recovery,
    handle(key: string, hit: HTMLElement, event: Event) {
      const input = controls.get(key);
      if (!input) return false;
      if (!event.isTrusted || !valid || task) return true;
      const menu = hit.closest<HTMLDetailsElement>("details"), anchor = menu?.querySelector<HTMLElement>("summary") ?? hit;
      if (menu) { menu.open = false; anchor.focus({ preventScroll: true }); }
      if (key === restorePosition) confirm(input, anchor);
      else void apply(input, anchor, hit.closest<HTMLElement>("[data-home-row]")?.dataset.homeRow ?? null);
      return true;
    },
  };
}

// ---- position peek & placement offers ----------------------------------------------------------------------------------------------

type Choice = { key: string; label: string; consequence: string[] };
type Prepared = { prepared: string; choices: Choice[] };
type PeekResult = { kind: "peek"; row: SurfaceHomeRowDisplay; offers?: Prepared } | { kind: "placement"; title: string; description: string; offers?: Prepared };
type Selection = { key: string; original: HTMLElement; source: Record<string, unknown> };

function choicesHtml(offers: Prepared | undefined, choice: Choice | undefined) {
  if (!offers) return "";
  if (choice) return '<div class="home-offers-controls"><strong>' + e(choice.label) + "</strong>"
    + choice.consequence.map(word => "<small>" + e(presentationWord(word)) + "</small>").join("")
    + renderButton({ label: uiText.text("common.control.cancel"), variant: "secondary", attrs: { "data-position-offer": "cancel" } })
    + renderButton({ label: uiText.text("workbench.position.confirm"), variant: "primary", attrs: { "data-position-offer": "confirm" } }) + "</div>";
  return '<div class="home-offers-controls">' + offers.choices.map(item => renderButton({ label: item.label, variant: "secondary",
    attrs: { "data-position-offer": item.key } }) + item.consequence.map(word => "<small>" + e(presentationWord(word)) + "</small>").join("")).join("") + "</div>";
}

/** An open peek is only the current position's selected row, read again after each list generation. */
export function createPositionPeek(root: HTMLElement, read: ReadPosition, host: PositionHost, ports: {
  source(): Record<string, unknown>; expanded(): boolean; visible(): boolean;
  displayed(): SurfaceHomeDisplay | undefined;
  lookup(key: string): HomeControl | undefined;
  navigate(click: HomeControl, trigger: HTMLElement): Promise<void>;
}) {
  const doc = root.ownerDocument;
  let dialog: HTMLDialogElement | undefined, content: HTMLElement | undefined, footer: HTMLElement | undefined;
  let selection: Selection | undefined, pending: AbortController | undefined, prepared: Prepared | undefined, confirming: Choice | undefined;
  const peekControls = new Map<string, HomeControl>(), unsettled = unsettledSurfaceActions(doc.location.pathname + doc.location.search);
  let refocusOpen = false, executing = false;
  const button = () => dialog?.querySelector<HTMLElement>('[data-home-control="close"]');
  const cancel = (source: Selection["source"], id: string) => {
    void read({ ...source, offer: { intent: "cancel", prepared: id } }, new AbortController().signal).catch(() => {});
  };
  const release = () => { if (prepared && selection) cancel(selection.source, prepared.prepared); prepared = confirming = undefined; };
  const scrub = () => {
    if (dialog?.open) {
      refocusOpen ||= peekControls.has(doc.activeElement?.getAttribute("data-presentation-action") ?? "");
      button()?.focus({ preventScroll: true });
    }
    pending?.abort(); pending = undefined; executing = false;
    release(); peekControls.clear(); content?.replaceChildren(); footer?.replaceChildren();
  };
  function close(restore = true) {
    const before = selection, opened = dialog?.open;
    scrub(); selection = undefined; refocusOpen = false;
    if (!opened) return;
    dialog!.close();
    if (!restore) return;
    if (before?.original.isConnected && before.original.checkVisibility()) before.original.focus({ preventScroll: true });
    else if (root.isConnected && ports.visible()) [...root.querySelectorAll<HTMLElement>("button,summary,[tabindex='0']")]
      .find(control => control.checkVisibility() && !control.matches(":disabled"))?.focus({ preventScroll: true });
  }
  function setup() {
    if (dialog) return;
    dialog = doc.createElement("dialog");
    dialog.className = "mw-dialog home-peek"; dialog.dataset.positionDialog = ""; dialog.setAttribute("aria-label", presentationWord("peek"));
    dialog.innerHTML = '<div class="mw-dialog__shell"><div class="home-peek__bar">' + homeButton("close", uiText.text("common.control.close")) + "</div><div data-position-peek></div><div data-position-offers></div></div>";
    content = dialog.querySelector<HTMLElement>("[data-position-peek]")!; footer = dialog.querySelector<HTMLElement>("[data-position-offers]")!;
    (root.parentElement ?? doc.body).append(dialog);
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
    dialog.addEventListener("close", () => { if (!dialog?.open) close(); });
    dialog.addEventListener("click", event => {
      const hit = (event.target as Element)?.closest<HTMLElement>("button");
      if (!hit || !event.isTrusted) return;
      if (hit.dataset.homeControl === "close") { close(); return; }
      if (hit.dataset.positionRetry !== undefined) { if (!pending) void refresh(true); return; }
      const target = peekControls.get(hit.dataset.presentationAction ?? "");
      if (target) {
        void ports.navigate(target, hit).catch(error => { if (hit.isConnected && ports.visible()) showReadError(error); });
        return;
      }
      const id = hit.dataset.positionOffer;
      if (!id || pending || !prepared || !selection) return;
      if (id === "confirm" && confirming) { void execute(selection, prepared, confirming); return; }
      if (id === "cancel") { release(); drawChoices(); button()?.focus(); void refresh(); return; }
      confirming = prepared.choices.find(choice => choice.key === id);
      drawChoices(); footer?.querySelector<HTMLElement>('[data-position-offer="cancel"]')?.focus();
    });
  }
  function drawChoices() {
    if (!footer) return;
    footer.innerHTML = executing || selection && unsettled.has(selection.key) ? '<p role="status">' + e(uiText.text(executing ? "workbench.position.running" : "workbench.position.unknown")) + "</p>"
      : choicesHtml(prepared, confirming);
  }
  async function execute(open: Selection, offer: Prepared, choice: Choice) {
    const task = pending = new AbortController();
    executing = true; unsettled.keep(open.key, offer.prepared); drawChoices(); button()?.focus();
    try {
      const result = await read<{ title: string }>({ ...open.source, offer: { intent: "confirm", prepared: offer.prepared, choice: choice.key } }, task.signal);
      if (pending !== task || task.signal.aborted) return;
      unsettled.clear(open.key); prepared = confirming = undefined; close();
      const control = ports.lookup(open.key);
      host.receipt(control && isPlacementControl(control.target.kind) ? result.title : uiText.text("common.presentation.done") + " · " + result.title);
      host.changed();
    } catch (error) {
      if (pending !== task || task.signal.aborted) return;
      executing = false; prepared = confirming = undefined;
      const code = (error as { code?: string } | null)?.code;
      // It may have been done (`check_result`, a lost answer among them) or been stopped on the way: then it is not offered again.
      if (code && code !== "actions.cancelled" && stepOf(error) !== "check_result") {
        unsettled.clear(open.key); host.receipt(uiText.text("workbench.position.changed")); host.changed();
      }
      drawChoices();
    } finally { if (pending === task) pending = undefined; }
  }
  async function refresh(retry = false) {
    if (!selection) return;
    const open = selection, click = ports.lookup(open.key), data = ports.displayed();
    if (!click || !data || !ports.visible()) { close(); return; }
    if (isPlacementControl(click.target.kind) && dialog?.open && !retry) { close(); return; }
    const task = pending = new AbortController();
    try {
      const result = await read<PeekResult>({ ...open.source, click, ...(ports.expanded() ? { expanded: true } : {}) }, task.signal);
      if (pending !== task || task.signal.aborted || !ports.visible()) { if (result.offers) cancel(open.source, result.offers.prepared); return; }
      setup();
      if (unsettled.has(open.key) && result.offers) cancel(open.source, result.offers.prepared); else prepared = result.offers;
      dialog!.setAttribute("aria-label", result.kind === "placement" ? result.title : presentationWord("peek"));
      content!.innerHTML = result.kind === "peek" ? renderHomePeek(data, result.row, peekControls)
        : "<h2>" + e(result.title) + "</h2><p>" + e(result.description) + "</p>"
          + (!result.offers ? '<p role="status">' + e(uiText.text("workbench.position.no-actions")) + "</p>" : "");
      drawChoices();
      if (!dialog!.open) dialog!.showModal();
      (refocusOpen ? content!.querySelector<HTMLElement>("[data-presentation-action]") : button())?.focus({ preventScroll: true });
      refocusOpen = false;
    } catch (error) {
      if (pending !== task || task.signal.aborted || !ports.visible()) return;
      showReadError(error);
    } finally { if (pending === task) pending = undefined; }
  }
  function showReadError(error: unknown) {
    setup(); dialog!.setAttribute("aria-label", presentationWord("peek"));
    content!.innerHTML = '<p role="alert" data-position-error></p>'
      + renderButton({ label: uiText.text("common.control.retry"), variant: "secondary", attrs: { "data-position-retry": "" } });
    molisWorkRequest.show(content!.querySelector<HTMLElement>("[data-position-error]")!, error, uiText.text("workbench.position.could-not-read"));
    drawChoices(); if (!dialog!.open) dialog!.showModal();
    content!.querySelector<HTMLElement>("[data-position-retry]")?.focus();
  }
  return { scrub, refresh, close, showing: () => selection !== undefined,
    open(key: string, original: HTMLElement, signal?: AbortSignal) {
      close();
      const opened = selection = { key, original, source: ports.source() };
      // A later choice can supersede a preview before its dialog appears.
      signal?.addEventListener("abort", () => { if (opened === selection && !dialog?.open) close(false); }, { once: true });
      void refresh();
    },
    destroy() { close(); dialog?.remove(); },
  };
}

// ---- shared error banner helper ----------------------------------------------------------------------------------------------------

function paintPositionError(
  root: HTMLElement, error: unknown, hasData: boolean, errorAttr: string, retryAttr: string, retryClass: string,
  retry: () => void,
): HTMLElement {
  const doc = root.ownerDocument;
  root.querySelector(`[${errorAttr}]`)?.remove();
  const box = doc.createElement("div");
  box.className = "mw-empty mw-empty--error"; box.setAttribute(errorAttr, ""); box.setAttribute("role", "alert");
  const msg = doc.createElement("p");
  molisWorkRequest.show(msg, error, uiText.text("workbench.position.could-not-read"), { retry });
  box.append(msg);
  if (!stepOf(error)) {
    const btn = doc.createElement("button");
    btn.type = "button"; btn.className = retryClass; btn.setAttribute(retryAttr, "");
    btn.textContent = uiText.text("common.control.retry");
    box.append(btn);
  }
  if (hasData) root.prepend(box); else root.replaceChildren(box);
  return box;
}

// ---- discussion object-chip bridge (BLIND-25) --------------------------------------------------------------------------------------

type NamedObjects = { items: Array<ActionSubject & { label: string; owner?: string }> };
export interface DiscussionObjectBridge {
  /** `more`: not everything that matches is among them. */
  search(room: string, query: string, signal: AbortSignal): Promise<{ items: Array<ActionSubject & { label: string; owner?: string; updated_at?: string }>; more: boolean }>;
  /** What these are called now, for those that can go into a message. */
  named(room: string, objects: readonly ActionSubject[], signal: AbortSignal): Promise<NamedObjects>;
  /** Where words taken from these come from, one answer for each. */
  sources(room: string, subjects: readonly ActionSubject[], signal: AbortSignal): Promise<{ sources: ImExcerptOrigin[] }>;
  update(room: string, stream: HTMLElement, shown: boolean): void;
  clear(): void;
}

type DiscussionPart = "message" | "quote" | "share";
/**
 * What one part of a message brings along. `read`: what it says is current; `painted`: how many objects are drawn; `failed`: not asked about again
 * until someone asks for it; `slow`: time ran out on it before, or it could not be drawn, so it is asked about alone and keeps nothing else waiting.
 */
type DiscussionPartEntry = { part: DiscussionPart; id: string; root: HTMLElement; view: PositionView; read: boolean; painted: number; failed: boolean; slow: boolean };
type DiscussionDefaults = { root: HTMLElement; view: PositionView; source?: Pick<DiscussionPartEntry, "id" | "part"> };
type DiscussionState = { room: string; stream: HTMLElement | null; request?: AbortController; defaults?: DiscussionDefaults };
type DiscussionApi = <Result>(path: string, body: object, signal?: AbortSignal) => Promise<Result>;

const discussionSurfacePath = (id: string) => "/im/api/rooms/" + encodeURIComponent(id) + "/surfaces";

/** Time ran out before all of it was read: what is missing is not gone, and can be asked for again. */
const readLate = (answer: unknown, index = 0) => (answer as Partial<SurfaceHomeDisplay> | null)?.groups?.[index]?.state === "unreadable";

function discussionParts(row: HTMLElement, room: string, api: DiscussionApi, mount: PositionMount): DiscussionPartEntry[] {
  const id = row.dataset.message!;
  return ([["message", ".mw-disc-msg-body"], ["quote", ".mw-disc-msg-quote"], ["share", ".mw-disc-msg-share"]] as const).flatMap(([part, selector]) => {
    const anchor = row.querySelector(selector);
    if (!anchor) return [];
    const root = row.ownerDocument.createElement("div"); root.dataset.imObjectPart = part; anchor.after(root);
    // Asked for by a press on this one card, so what goes wrong is said there.
    const view = mount(root, async <Result>({ expanded, ...input }: Record<string, unknown>, signal: AbortSignal) => {
      const answer = await api<Result>(discussionSurfacePath(room), { ...input, views: [{ message_id: id, part, ...(expanded ? { expanded: true } : {}) }] }, signal);
      if (readLate(answer)) throw new Error("");
      return answer;
    }, { source: () => ({}), batched: true, defaults: false });
    return [{ part, id, root, view, read: false, painted: 0, failed: false, slow: false }];
  });
}

/** How the whole stream shows its objects is set once, above it. */
function paintDiscussionDefaults(st: DiscussionState, stream: HTMLElement, data: SurfaceHomeDisplay, { id, part }: DiscussionPartEntry, api: DiscussionApi, mount: PositionMount) {
  let { defaults } = st;
  if (!defaults) {
    const root = stream.ownerDocument.createElement("div");
    root.className = "discussion-display-defaults";
    (stream.closest("[data-scroll]") ?? stream).before(root);
    const made: DiscussionDefaults = { root, view: mount(root, (input, signal) => made.source
      ? api(discussionSurfacePath(st.room), { ...input, views: [{ message_id: made.source.id, part: made.source.part }] }, signal)
      : Promise.reject(new DOMException("Message changed", "AbortError")), { source: () => ({}), batched: true, headerOnly: true }) };
    st.defaults = defaults = made;
  }
  defaults.source = { id, part };
  defaults.view.paint(data, 0);
}

/** So many fit one request, whatever their ids. */
const SOURCES_AT_ONCE = 50;

/** Under words quoted from outside: where they came from, as far as it may be read now. Nothing at all when there was nowhere to look. */
function excerptSources(api: DiscussionApi, open: (subject: ActionSubject) => void) {
  const LINE = "[data-discussion-excerpt]";
  let request: AbortController | undefined;
  const said = (line: HTMLElement, text: string, run?: () => void) => {
    const node = line.ownerDocument.createElement(run ? "button" : "span");
    node.textContent = node.title = text;
    if (run) { (node as HTMLButtonElement).type = "button"; node.addEventListener("click", run); }
    const held = line.contains(line.ownerDocument.activeElement);
    line.hidden = !text;
    line.replaceChildren(node);
    if (held) node.focus({ preventScroll: true });
  };
  const forget = (line: HTMLElement) => { delete line.dataset.read; line.hidden = false; line.replaceChildren(); };
  const linesIn = (rows: Iterable<HTMLElement>) => [...rows].flatMap(row => [...row.querySelectorAll<HTMLElement>(LINE)]);
  const read = async (room: string, lines: readonly HTMLElement[]) => {
    const { signal } = request ??= new AbortController(), unread = (line: HTMLElement) => said(line, uiText.text("workbench.discussion.excerpt-unread"), () => void read(room, [line]));
    for (const line of lines) line.dataset.read = "";
    try {
      const { sources } = await api<{ sources: ImExcerptOrigin[] }>(discussionSurfacePath(room), { excerpts: lines.map(line =>
        ({ message_id: line.closest<HTMLElement>("[data-message]")!.dataset.message, part: "message", excerpt: Number(line.dataset.discussionExcerpt) })) }, signal);
      if (signal.aborted) return;
      lines.forEach((line, index) => {
        const source = sources[index]!;
        if (source.state === "unread") unread(line);
        else if (source.state !== "read") said(line, source.state === "gone" ? uiText.text("workbench.discussion.excerpt-gone") : "");
        else said(line, source.title ? uiText.text("workbench.discussion.excerpt-from", { title: source.title }) : uiText.text("workbench.discussion.excerpt-unnamed"), () => open(source.subject));
      });
    } catch {
      if (!signal.aborted) lines.forEach(unread);
    }
  };
  return {
    read(room: string, rows: Iterable<HTMLElement>) {
      const waiting = linesIn(rows).filter(line => line.dataset.read === undefined);
      for (let at = 0; at < waiting.length; at += SOURCES_AT_ONCE) void read(room, waiting.slice(at, at + SOURCES_AT_ONCE));
    },
    /** What is in sight keeps what it says until it is read again; anything else says nothing until it comes into sight. */
    stale(rows: Iterable<HTMLElement>, inSight: (row: HTMLElement) => boolean) {
      request?.abort(); request = undefined;
      for (const row of rows) for (const line of linesIn([row])) { if (inSight(row)) delete line.dataset.read; else forget(line); }
    },
    clear(rows: Iterable<HTMLElement>) { request?.abort(); request = undefined; for (const line of linesIn(rows)) forget(line); },
  };
}

/** So many parts of messages are read in one request. */
const PARTS_AT_ONCE = 6;

/** Translate visible, actual message parts into bounded reads; the shared view owns rendering and navigation. */
export function mountDiscussionObjects(container: HTMLElement, api: DiscussionApi, mount: PositionMount, visible: (root: HTMLElement) => boolean, open: (subject: ActionSubject) => void = () => undefined) {
  const quoted = excerptSources(api, open);
  const entries = new Map<HTMLElement, DiscussionPartEntry[]>();
  const st: DiscussionState = { room: "", stream: null };
  let frameId = 0, scroller: HTMLElement | null = null, unread: HTMLElement | undefined;
  const docOf = () => container instanceof HTMLIFrameElement ? container.contentDocument : container.ownerDocument;
  const schedule = () => { if (!frameId) frameId = requestAnimationFrame(() => { frameId = 0; refresh(); }); };
  const every = () => [...entries.values()].flat();
  const dropUnread = () => {
    const held = unread?.contains(unread.ownerDocument.activeElement);
    unread?.remove(); unread = undefined;
    if (held) scroller?.focus({ preventScroll: true });
  };
  /** Only once nothing is on its way: said again a moment later, it would come and go under the person's hands. */
  const settleUnread = () => { if (unread && !st.request && !every().some(entry => entry.failed)) dropUnread(); };
  const retry = () => {
    for (const entry of every()) entry.failed = false;
    dropUnread(); refresh();
  };
  /**
   * Said once above the messages, however many of them it is about. Which of them bring something along is told to nobody (S-im-discussion-objects),
   * so said under each it would stand under those that bring nothing too, and read as if they had not gone out.
   */
  const fail = (parts: readonly DiscussionPartEntry[], error?: unknown) => {
    for (const entry of parts) { entry.read = false; entry.failed = true; }
    if (!scroller) return;
    const doc = scroller.ownerDocument, what = doc.createElement("span"), why = doc.createElement("span"), said = [what, why];
    what.textContent = uiText.text("workbench.discussion.objects-unread");
    if (error !== undefined) molisWorkRequest.show(why, error, "", { retry });
    if (stepOf(error) !== "retry") {
      const again = doc.createElement("button");
      again.type = "button"; again.className = "mw-btn mw-btn--ghost mw-btn--sm"; again.dataset.imObjectRetry = "";
      again.textContent = uiText.text("common.control.retry"); again.addEventListener("click", retry);
      said.push(again);
    }
    // Already said in the same words: it is not said, nor read out, again.
    if (unread?.textContent === said.map(node => node.textContent).join("")) return;
    const held = unread?.contains(doc.activeElement);
    if (!unread) {
      unread = doc.createElement("div");
      unread.className = "mw-disc-status is-error"; unread.dataset.imObjectError = ""; unread.setAttribute("role", "alert");
      scroller.before(unread);
    }
    unread.replaceChildren(...said);
    if (held) unread.querySelector<HTMLElement>("[data-im-object-retry], [data-molis-failure-step=retry]")?.focus({ preventScroll: true });
  };
  const clear = () => {
    st.request?.abort(); st.request = undefined; cancelAnimationFrame(frameId); frameId = 0;
    scroller?.removeEventListener("scroll", schedule); scroller = null;
    for (const entry of every()) { entry.view.destroy(); entry.root.remove(); }
    st.defaults?.view.destroy(); st.defaults?.root.remove(); st.defaults = undefined;
    unread?.remove(); unread = undefined;
    quoted.clear(entries.keys());
    entries.clear(); st.stream = null;
  };
  const inViewport = (row: HTMLElement) => {
    if (!st.stream?.contains(row)) return false;
    const bounds = (st.stream.closest("[data-scroll]") ?? st.stream).getBoundingClientRect(), box = row.getBoundingClientRect();
    return box.bottom > bounds.top && box.top < bounds.bottom && box.width > 0;
  };
  /** What is in sight now and has not been read. */
  const waiting = () => {
    const found: [HTMLElement, DiscussionPartEntry][] = [];
    for (const row of st.stream?.querySelectorAll<HTMLElement>("[data-message]") ?? []) {
      if (!row.dataset.message || !inViewport(row)) continue;
      if (!entries.has(row)) entries.set(row, discussionParts(row, st.room, api, mount));
      for (const entry of entries.get(row)!) if (!entry.read && !entry.failed) found.push([row, entry]);
    }
    return found;
  };
  const paint = (batch: readonly [HTMLElement, DiscussionPartEntry][], data: SurfaceHomeDisplay) => {
    const focusedRow = scroller?.ownerDocument.activeElement?.closest<HTMLElement>("[data-message]");
    const anchor = focusedRow && inViewport(focusedRow) ? focusedRow : null, anchorTop = anchor?.getBoundingClientRect().top;
    const late: DiscussionPartEntry[] = [];
    // Measured before any of them is drawn: what one of them adds takes the next out of sight.
    const shown = batch.map(([row, { root }]) => visible(root) && inViewport(row));
    for (const [index, [, entry]] of batch.entries()) {
      if (!shown[index]) continue;
      const missing = readLate(data, index), count = data.groups[index]?.items.length ?? 0;
      entry.slow = missing;
      if (missing) late.push(entry);
      // What was read before stays: that there was no time to read it again says nothing against it.
      if (missing && count < entry.painted) continue;
      entry.view.paint(data, index); entry.painted = count; entry.read = !missing;
      if (!missing && entry.view.recovery()) void entry.view.update();
    }
    if (late.length) fail(late);
    if (scroller && anchor?.isConnected && anchorTop !== undefined) scroller.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
  };
  /** One request at a time, each for what is in sight as it goes out: scrolling neither takes back what was asked nor asks for it twice. */
  const readOn = async () => {
    const request = st.request = new AbortController(), current = () => st.request === request && !request.signal.aborted;
    // A page may be asked for just before it counts as shown, and is by the time of the answer. What could not be drawn even then is not asked for over and over.
    const asked = new Set<DiscussionPartEntry>();
    const next = () => {
      const left = waiting().filter(([, entry]) => !asked.has(entry) || visible(entry.root)), quick = left.filter(([, entry]) => !entry.slow);
      return quick.length ? quick.slice(0, PARTS_AT_ONCE) : left.slice(0, 1);
    };
    try {
      for (let first = true, batch = next(); batch.length; first = false, batch = next()) {
        for (const [, entry] of batch) asked.add(entry);
        let answered = false;
        try {
          const data = await api<SurfaceHomeDisplay>(discussionSurfacePath(st.room), { views: batch.map(([, { id, part, view }]) =>
            ({ message_id: id, part, ...(view.expanded() ? { expanded: true } : {}) })) }, request.signal);
          if (!current() || !st.stream) return;
          answered = true;
          if (first) paintDiscussionDefaults(st, st.stream, data, batch[0]![1], api, mount);
          paint(batch, data);
        } catch (error) {
          if (!current()) return;
          // One of these cannot be drawn: asked about alone, it keeps no other back. Where there was no answer, the rest in sight would go the same way.
          if (answered) for (const [, entry] of batch) entry.slow = true;
          fail([...batch, ...answered ? [] : waiting()].map(([, entry]) => entry), error);
        }
      }
    } finally {
      if (st.request === request) { st.request = undefined; settleUnread(); }
    }
  };
  const refresh = () => {
    if (!st.stream?.isConnected || docOf() !== st.stream.ownerDocument || container.closest("[hidden]")) { clear(); return; }
    const rows = [...st.stream.querySelectorAll<HTMLElement>("[data-message]")];
    for (const [row, parts] of entries) if (!rows.includes(row)) {
      for (const entry of parts) entry.view.destroy();
      entries.delete(row);
    }
    quoted.read(st.room, rows.filter(inViewport));
    if (st.request) return;
    if (waiting().length) void readOn(); else settleUnread();
  };
  if (container instanceof HTMLIFrameElement) container.contentWindow?.addEventListener("pagehide", clear, { once: true });
  const bridge: DiscussionObjectBridge = {
    search(roomId, query, signal) { return api(discussionSurfacePath(roomId), { query }, signal); },
    named(roomId, objects, signal) { return api(discussionSurfacePath(roomId), { objects }, signal); },
    sources(roomId, sources, signal) { return api(discussionSurfacePath(roomId), { sources }, signal); },
    update(id, node, shown) {
      if (!shown || docOf() !== node.ownerDocument) { clear(); return; }
      if (st.room !== id || st.stream !== node) {
        clear(); st.room = id; st.stream = node;
        scroller = node.closest<HTMLElement>("[data-scroll]") ?? node; scroller.addEventListener("scroll", schedule, { passive: true });
      }
      schedule();
    },
    clear,
  };
  return { bridge, clear, invalidate() {
    // What is on its way was asked before this.
    st.request?.abort(); st.request = undefined;
    quoted.stale(entries.keys(), inViewport);
    st.defaults?.view.suspend();
    for (const [row, parts] of entries) for (const entry of parts) {
      if (inViewport(row)) entry.view.suspend(); else { entry.view.clear(); entry.painted = 0; }
      entry.read = entry.failed = false;
    }
    refresh();
  } };
}

// ---- shared position views controller ----------------------------------------------------------------------------------------------

export type PositionView = {
  paint(data: SurfaceHomeDisplay, index?: number): void; clear(): void; destroy(): void; expanded(): boolean; suspend(): void;
  recovery(): ReturnType<ReturnType<typeof createPositionCorrections>["recovery"]>; update(): Promise<void>;
};
/** What can be done to one object where it is listed, besides opening it. */
export type ObjectAct = "peek" | "place" | "hand_off";
const OBJECT_ACTS: readonly ObjectAct[] = ["peek", "place", "hand_off"];
export interface PositionObjects {
  /** What this object can be asked for here now. */
  offers(subject: ActionSubject): Promise<ObjectAct[]>;
  /** False when it is not offered (any more). A look opens beside `trigger`, which gets the focus back. */
  act(kind: ObjectAct, subject: ActionSubject, trigger: HTMLElement, signal?: AbortSignal): Promise<boolean>;
  /** The object in a line, as its owner has it now; `null` when it cannot be seen here (any more). */
  row(subject: ActionSubject): Promise<string | null>;
  invalidate(): void; clear(): void; destroy(): void;
}
type PositionOptions = { source(): Record<string, unknown>; group?: number; batched?: boolean; defaults?: boolean; headerOnly?: boolean; visibilityRoot?: HTMLElement; onPaint?(): void; onNavigate?(): void;
  /** What was read may no longer be so. */
  onChange?(): void };
export type ReadPosition = <Result>(body: Record<string, unknown>, signal: AbortSignal) => Promise<Result>;
export type PositionMount = (root: HTMLElement, read: ReadPosition, options: PositionOptions) => PositionView;
export interface PositionHost {
  navigationFrom(source: HTMLElement): (result: unknown) => boolean;
  changed(): void;
  receipt(message: string): void;
  /** Reads and keeps the plugins' words an answer draws. */
  words(text: NonNullable<SurfaceHomeDisplay["surface_text"]>, signal: AbortSignal): Promise<void>;
}

/** An answer is handed on once its plugins' words are here; one whose words cannot be read is still drawn, each such word saying so itself. */
export async function withAnswerWords<Answer>(answer: Answer, words: PositionHost["words"], signal: AbortSignal): Promise<Answer> {
  const text = (answer as { surface_text?: SurfaceHomeDisplay["surface_text"] } | null | undefined)?.surface_text;
  if (text?.length) await words(text, signal).catch(() => undefined);
  return answer;
}

/** `shown`: whether the page holding the positions is shown, as its own lifetime says, so nothing here reads the page around it. */
export function createPositionViews(host: PositionHost & { shown(): boolean; openObject?(subject: ActionSubject): unknown }) {
  const visible = (root: HTMLElement) => root.isConnected && !root.closest("[hidden]") && host.shown();
  const mounts = new Set<ReturnType<typeof mountRead>>(), lists = new Set<PositionObjects>();
  const discussionObjects = new Map<HTMLElement, ReturnType<typeof mountDiscussionObjects>>();
  const mount = (root: HTMLElement, read: ReadPosition, options: PositionOptions) => mountRead(root, async <Result>(body: Record<string, unknown>, signal: AbortSignal) =>
    withAnswerWords(await read<Result>(body, signal), host.words, signal), options);
  function mountRead(root: HTMLElement, read: ReadPosition, options: PositionOptions) {
    const { source, group = 0 } = options, doc = root.ownerDocument;
    const onShow = () => root.isConnected && visible(options.visibilityRoot ?? root);
    const markup = new WeakMap<Element, string>(), controls = new Map<string, HomeControl>();
    let reading: AbortController | undefined, clicking: AbortController | undefined, data: SurfaceHomeDisplay | undefined;
    let expanded = false, dirty = true, destroyed = false;
    const peek = createPositionPeek(root, read, host, { source, expanded: () => expanded, visible: () => visible(root),
      displayed: () => data, lookup: key => controls.get(key), navigate: open });
    const corrections = createPositionCorrections(root, { defaults: options.defaults, headerOnly: options.headerOnly,
      send: (correct, signal) => read({ ...source(), correct, ...(expanded ? { expanded: true } : {}) }, signal), changed: host.changed, note: host.receipt });
    const suspend = () => { peek.scrub(); corrections.suspend(); };
    const clearStateNodes = () => { root.querySelector("[data-home-position-loading]")?.remove(); root.querySelector("[data-home-position-error]")?.remove(); };
    const paintLoading = () => {
      if (data || root.querySelector("[data-home-position-error]") || root.querySelector("[data-home-position-loading]")) return;
      const note = doc.createElement("p");
      note.className = "mw-loading"; note.dataset.homePositionLoading = ""; note.setAttribute("role", "status");
      note.textContent = uiText.text("workbench.assistant-tabs.loading"); root.replaceChildren(note);
    };
    const paint = (value: SurfaceHomeDisplay, index = group) => {
      peek.scrub(); clearStateNodes(); data = value; controls.clear();
      const { html, overflow } = renderPositionGroup(value, index, controls, undefined, corrections.rendering(value));
      reconcileSurfaceRows(root, html + (overflow ? homeButton("expand", uiText.text("workbench.position.more", { count: overflow })) : ""), markup);
      corrections.afterPaint(); options.onPaint?.(); void peek.refresh();
    };
    const clear = () => {
      reading?.abort(); clicking?.abort(); reading = clicking = undefined;
      controls.clear(); data = undefined; corrections.clear(); root.replaceChildren(); dirty = true; peek.close();
    };
    const update = async (force = true) => {
      if (destroyed || !onShow() || (!force && (!dirty || reading))) return;
      reading?.abort(); peek.scrub();
      const task = reading = new AbortController();
      if (!data) paintLoading();
      try {
        const recovery = corrections.recovery();
        const value = await read<SurfaceHomeDisplay>({ ...source(), ...(expanded ? { expanded: true } : {}), ...(recovery ? { recovery } : {}) }, task.signal);
        if (task.signal.aborted || reading !== task || !onShow()) return;
        const expand = root.querySelector<HTMLElement>('[data-home-control="expand"]');
        const following = expand === doc.activeElement ? root.querySelectorAll("[data-home-row]").length : -1;
        paint(value); dirty = false;
        if (following >= 0 && doc.activeElement === doc.body) root.querySelectorAll("[data-home-row]")[following]?.querySelector<HTMLElement>("button,summary")?.focus();
      } catch (error) {
        if (task.signal.aborted || reading !== task) return;
        dirty = true; clearStateNodes();
        paintPositionError(root, error, Boolean(data), "data-home-position-error", "data-home-position-retry", "mw-btn mw-btn--secondary mw-btn--sm", () => void update(true));
      } finally { if (reading === task) reading = undefined; }
    };
    async function open(click: HomeControl, focus: HTMLElement) {
      if (clicking || !visible(root)) return;
      const task = clicking = new AbortController(), navigate = host.navigationFrom(root);
      focus.setAttribute("aria-busy", "true");
      try {
        const result = await read({ ...source(), click, ...(expanded ? { expanded: true } : {}) }, task.signal);
        if (task.signal.aborted || clicking !== task || !visible(root)) return;
        if (navigate(result)) { peek.close(false); options.onNavigate?.(); }
      } catch { if (!task.signal.aborted && clicking === task) await update(); }
      finally { focus.removeAttribute("aria-busy"); if (clicking === task) clicking = undefined; }
    }
    const onClick = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-home-position-retry]") && root.contains(target)) { void update(true); return; }
      const hit = target?.closest<HTMLElement>("[data-home-control],[data-presentation-action],.mw-presentation__row-title[aria-haspopup]");
      if (!hit || !root.contains(hit)) return;
      const key = hit.dataset.homeControl ?? hit.dataset.presentationAction ?? hit.closest<HTMLElement>("[data-home-row-peek]")?.dataset.homeRowPeek;
      if (!key) return;
      if (corrections.handle(key, hit, event)) return;
      const menu = hit.closest("details"), focus = menu?.querySelector("summary") ?? hit;
      menu?.removeAttribute("open");
      if (key === "expand") { expanded = true; void update(); return; }
      const click = controls.get(key);
      if (click && (click.target.kind === "peek" || isPlacementControl(click.target.kind))) peek.open(key, focus);
      else if (click) void open(click, focus);
    };
    const keydown = (event: KeyboardEvent) => {
      positionMenuKey(event);
      if ((event.key === "Enter" || event.key === " ") && (event.target as Element)?.matches(".mw-presentation__row-title[aria-haspopup]")) {
        event.preventDefault(); onClick(event);
      }
    };
    root.addEventListener("click", onClick); root.addEventListener("keydown", keydown);
    const entry = { paint, update, clear, recovery: corrections.recovery, expanded: () => expanded, suspend, invalidate() { dirty = true; if (onShow()) void update(); else clear(); },
      destroy() { destroyed = true; clear(); peek.destroy(); root.removeEventListener("click", onClick); root.removeEventListener("keydown", keydown); mounts.delete(entry); } };
    if (!options.batched) mounts.add(entry);
    return entry;
  }
  /**
   * The objects of a position one at a time, for a page that draws them itself where they belong (a conversation's rows and attachments). It reads
   * the position's own list, so what may be looked at, placed or handed over, and with whose authority, is the same as in that list.
   */
  function objects(root: HTMLElement, read: ReadPosition, { source, onNavigate, onChange }: Pick<PositionOptions, "source" | "onNavigate" | "onChange">): PositionObjects {
    const worded: ReadPosition = async <Result>(body: Record<string, unknown>, signal: AbortSignal) => withAnswerWords(await read<Result>(body, signal), host.words, signal);
    const controls = new Map<string, HomeControl>();
    let data: SurfaceHomeDisplay | undefined, reading: Promise<void> | undefined, stop = new AbortController(), turn = 0;
    const shown = () => root.isConnected && host.shown();
    const forget = () => { stop.abort(); stop = new AbortController(); reading = data = undefined; controls.clear(); };
    const ready = () => reading ??= (async () => {
      const { signal } = stop, value = await worded<SurfaceHomeDisplay>({ ...source(), expanded: true }, signal);
      signal.throwIfAborted();
      data = value; controls.clear();
      value.groups.forEach((_group, index) => renderPositionGroup(value, index, controls));
    })().catch(error => { if (!stop.signal.aborted) reading = undefined; throw error; });
    /** False when the position was left meanwhile. A change that comes while it is being read has it read again. */
    const settle = async () => {
      for (const mine = turn; ;) {
        const { signal } = stop;
        try { await ready(); return mine === turn; } catch (error) { if (!signal.aborted) throw error; if (mine !== turn) return false; }
      }
    };
    const leave = () => { turn++; forget(); };
    const keyOf = (subject: ActionSubject, kind: ObjectAct) => [...controls].find(([, { target }]) => target.kind === kind && "subject" in target && target.subject.kind === subject.kind && target.subject.id === subject.id)?.[0];
    const peek = createPositionPeek(root, worded, host, { source, expanded: () => true, visible: shown, displayed: () => data, lookup: key => controls.get(key),
      async navigate(click, trigger) {
        if (trigger.hasAttribute("aria-busy")) return;
        const navigate = host.navigationFrom(root), { signal } = stop;
        trigger.setAttribute("aria-busy", "true");
        try {
          const result = await worded({ ...source(), click, expanded: true }, signal);
          // Closing or replacing the peek removes this button, even if the conversation stays open.
          if (signal.aborted || !trigger.isConnected || !shown()) return;
          if (navigate(result)) { peek.close(false); onNavigate?.(); }
        } finally { trigger.removeAttribute("aria-busy"); }
      } });
    const entry = {
      async offers(subject: ActionSubject) { return await settle() ? OBJECT_ACTS.filter(kind => keyOf(subject, kind)) : []; },
      async act(kind: ObjectAct, subject: ActionSubject, trigger: HTMLElement, signal?: AbortSignal) {
        const key = await settle() ? keyOf(subject, kind) : undefined;
        if (!key || !shown() || signal?.aborted) return false;
        peek.open(key, trigger, signal);
        return true;
      },
      async row(subject: ActionSubject) {
        if (!await settle() || !data) return null;
        const row = data.display.rows.find(found => found.subject.kind === subject.kind && found.subject.id === subject.id);
        return row && row.read.state !== "forbidden" && row.read.state !== "deleted" ? renderObjectRow(data, row) : null;
      },
      // What is open shows nothing older than the change: its content goes at once and is read again, or it closes when it may no longer be seen.
      invalidate() { forget(); onChange?.(); if (!peek.showing()) return; peek.scrub(); void settle().then(here => { if (here) void peek.refresh(); }, () => peek.close()); },
      clear() { peek.close(); leave(); }, destroy() { peek.destroy(); leave(); lists.delete(entry); },
    };
    lists.add(entry);
    return entry;
  }
  function discussion(container: HTMLElement, api: DiscussionApi) {
    discussionObjects.get(container)?.clear();
    // A batch is read once for several messages, so its words are read here and not by each of the views it is drawn in.
    const worded: DiscussionApi = async <Result>(path: string, body: object, signal?: AbortSignal) =>
      withAnswerWords(await api<Result>(path, body, signal), host.words, signal ?? new AbortController().signal);
    const mounted = mountDiscussionObjects(container, worded, mountRead, visible, subject => void host.openObject?.(subject));
    discussionObjects.set(container, mounted);
    return mounted.bridge;
  }
  const invalidate = () => { for (const entry of mounts) entry.invalidate(); for (const entry of lists) entry.invalidate(); for (const mounted of discussionObjects.values()) mounted.invalidate(); };
  /** A card of several things (decision 132). Its figures' words are read with them, as an object's are. */
  const workCard = (root: HTMLElement, port: WorkCardPort): WorkCardView => mountWorkCard(root, { open: subject => open(subject), ...port,
    figures: async (asked, signal) => (await withAnswerWords(await port.figures(asked, signal), host.words, signal)) });
  /** An object on its own page. */
  const open = (subject: ActionSubject): void => { void host.openObject?.(subject); };
  return { mount, objects, workCard, open, invalidate, discussion };
}
