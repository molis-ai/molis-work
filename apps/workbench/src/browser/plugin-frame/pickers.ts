import type { ComposerPickItem } from "@molis-ai/molis-work-contracts/platform/composer";
import type { UiPageInstructionSettings, UiPageWorkspaces } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SearchHit, SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import type { SkillPick } from "@molis-ai/molis-work-contracts/services/skills";
import { mentionSearchHits, searchHitCaption } from "@molis-ai/molis-work-design-system/browser";
import { createImeGuard, type ImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ComposerDown, ComposerSourcePickItem, ComposerSourcePickerUp } from "./composer-bridge.js";
import { pageDialogs } from "./dialogs.js";
import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import { checkPageGrant, createPortRpc, errorMessage, isSafePositiveId, plainRecord } from "./port-rpc.js";
import type { FrameDown, FramePack, FrameScope, FrameUp } from "./types.js";
import { readCreated, showIntakeReceipts, type IntakeReceipt } from "./intake-receipts.js";

/* ─── Parent-hosted composer `+` source / `@` mention picker ─── */

interface ListedSource {
  readonly capability_id: string;
  readonly provider_id: string;
  readonly provider: string;
  readonly title: string;
}

const MAX_PICKER_TEXT = 200;
const pickerText = (value: unknown, fallback: string): string =>
  typeof value === "string" && value.trim() ? value.slice(0, MAX_PICKER_TEXT) : fallback;
const sourceLabel = (source: ListedSource): string =>
  source.provider === source.title ? source.title : `${source.provider} · ${source.title}`;

function clampAnchor(
  frame: HTMLIFrameElement,
  anchor: { readonly left?: unknown; readonly top?: unknown; readonly width?: unknown; readonly height?: unknown } | undefined,
): { left: number; top: number } {
  const box = typeof frame.getBoundingClientRect === "function"
    ? frame.getBoundingClientRect()
    : { left: 0, top: 0, width: 400, height: 300 };
  const relLeft = typeof anchor?.left === "number" && Number.isFinite(anchor.left) ? Math.max(0, Math.min(anchor.left, box.width)) : 12;
  const relTop = typeof anchor?.top === "number" && Number.isFinite(anchor.top) ? Math.max(0, Math.min(anchor.top, box.height)) : 12;
  const vw = typeof window !== "undefined" && Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" && Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 800;
  return {
    left: Math.max(8, Math.min(Math.round(box.left + relLeft), Math.max(8, vw - 300))),
    top: Math.max(8, Math.min(Math.round(box.top + relTop), Math.max(8, vh - 260))),
  };
}

function sanitizeNear(raw: unknown, pluginId: string): { kind: string; id: string; plugin_id: string } | undefined {
  const input = plainRecord(raw);
  if (!input) return undefined;
  const { kind, id } = input;
  if (typeof kind !== "string" || !kind || kind.length > MAX_PICKER_TEXT || typeof id !== "string" || !id || id.length > MAX_PICKER_TEXT) return undefined;
  // Always stamp the frame's own plugin_id so a framed page can never claim another owner's near object (S-composer-source-call).
  return { kind, id, plugin_id: pluginId };
}

function makePickerLine(value: string): HTMLParagraphElement {
  const p = document.createElement("p");
  p.className = "mw-composer__line";
  p.setAttribute("role", "status");
  p.textContent = value;
  return p;
}

function makePickerMenuItem(label: string, description: string | undefined, onChoose: () => void, attrs: Record<string, string>): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mw-menu__item";
  button.setAttribute("role", "menuitem");
  for (const [k, v] of Object.entries(attrs)) button.setAttribute(k, v);
  const titleSpan = document.createElement("span");
  titleSpan.className = "mw-menu__item-label";
  titleSpan.textContent = label;
  button.append(titleSpan);
  if (description) {
    const descSpan = document.createElement("span");
    descSpan.className = "mw-menu__item-description";
    descSpan.textContent = description;
    button.append(descSpan);
  }
  button.addEventListener("click", onChoose);
  return button;
}

interface PickerLabels { searching: string; nothing: string; unavailable: string; title: string; back: string }
interface PickerSession {
  readonly call: number;
  readonly controller: AbortController;
  readonly sessionSignal: AbortSignal;
  readonly labels: PickerLabels;
  readonly debounceMs: number;
  readonly imeTail: ImeGuard;
  readonly isClosed: () => boolean;
  readonly clearQuery: () => void;
  readonly runQuery: <T>(work: (signal: AbortSignal) => Promise<T>, onResult: (value: T) => void, onError: () => void, wait: number) => void;
  readonly confirmPick: (picked: ComposerSourcePickItem) => void;
  close(picked: ComposerSourcePickItem | null): void;
}

function renderPickerSearchable(
  session: PickerSession,
  root: HTMLDivElement,
  placeholder: string,
  preset: string,
  onBack: (() => void) | null,
  search: (query: string, signal: AbortSignal) => Promise<readonly { title: string; hint?: string; choose(): void }[]>,
  runWhenEmpty: boolean,
): void {
  const { labels, debounceMs, imeTail, sessionSignal } = session;
  root.replaceChildren();
  const header = document.createElement("div");
  header.className = "mw-composer__query";
  if (onBack) {
    const back = document.createElement("button");
    back.type = "button"; back.className = "mw-btn mw-btn--ghost mw-btn--sm";
    back.setAttribute("data-composer-picker-back", ""); back.setAttribute("aria-label", labels.back); back.setAttribute("title", labels.back);
    back.textContent = "←"; back.addEventListener("click", onBack);
    header.append(back);
  }
  const input = document.createElement("input");
  input.type = "search"; input.className = "mw-input";
  input.setAttribute("data-composer-picker-query", ""); input.setAttribute("aria-label", placeholder);
  input.placeholder = placeholder; input.value = preset;
  header.append(input);
  const group = document.createElement("div");
  group.className = "mw-menu__group"; group.setAttribute("role", "menu");
  root.append(header, group);

  let activeIndex = 0;
  const items = () => [...group.querySelectorAll<HTMLButtonElement>("[role='menuitem']")];
  const highlight = (index: number) => {
    const buttons = items();
    activeIndex = buttons.length ? ((index % buttons.length) + buttons.length) % buttons.length : 0;
    buttons.forEach((btn, idx) => {
      if (idx === activeIndex) btn.setAttribute("data-active", ""); else btn.removeAttribute("data-active");
    });
  };
  const trigger = (query: string, wait: number) => {
    if (!runWhenEmpty && !query.trim()) { session.clearQuery(); group.replaceChildren(makePickerLine(labels.nothing)); return; }
    group.replaceChildren(makePickerLine(labels.searching));
    session.runQuery(
      signal => search(query, signal),
      rows => {
        group.replaceChildren();
        if (!rows.length) { group.append(makePickerLine(labels.nothing)); return; }
        rows.forEach((row, idx) => group.append(makePickerMenuItem(row.title, row.hint, row.choose, { "data-composer-picker-item": String(idx) })));
        highlight(0);
      },
      () => { group.replaceChildren(makePickerLine(labels.unavailable)); },
      wait,
    );
  };
  imeTail.reset();
  imeTail.bind(input, sessionSignal);
  input.addEventListener("input", () => trigger(input.value, debounceMs));
  input.addEventListener("keydown", (event: Event) => {
    if (imeTail.isActive(event as KeyboardEvent)) return;
    const key = (event as KeyboardEvent).key;
    if (key === "ArrowDown") { event.preventDefault?.(); highlight(activeIndex + 1); }
    else if (key === "ArrowUp") { event.preventDefault?.(); highlight(activeIndex - 1); }
    else if (key === "Enter") {
      const current = items()[activeIndex];
      if (current) { event.preventDefault?.(); current.click(); }
    }
  });
  input.focus?.();
  trigger(preset, 0);
}

function renderSourcePickView(
  session: PickerSession,
  root: HTMLDivElement,
  source: ListedSource,
  ctx: { layer: "ai" | "plain"; initialQuery: string; near?: { kind: string; id: string; plugin_id: string }; route: (p: string) => string; scope: FrameScope },
  backToSources: () => void,
): void {
  const label = sourceLabel(source);
  renderPickerSearchable(session, root, label, ctx.initialQuery, backToSources, async (query, signal) => {
    const found = await molisWorkRequest<{ items?: ComposerPickItem[] }>(ctx.route("/api/composer/pick"), {
      body: { layer: ctx.layer, capability_id: source.capability_id, provider_id: source.provider_id, query, limit: 20, ...(ctx.near ? { near: ctx.near } : {}) },
      scope: ctx.scope, signal,
    });
    return (Array.isArray(found?.items) ? found.items : []).map(item => ({
      title: item.title,
      ...(item.hint ? { hint: item.hint } : {}),
      choose: () => session.confirmPick({
        title: item.title, from: label,
        material: { kind: "material", ref: item.ref, title: item.title, source: { capability_id: source.capability_id, provider_id: source.provider_id } },
      }),
    }));
  }, true);
}

function renderSourcesListView(
  session: PickerSession,
  root: HTMLDivElement,
  ctx: { layer: "ai" | "plain"; initialQuery: string; near?: { kind: string; id: string; plugin_id: string }; route: (p: string) => string; scope: FrameScope },
): void {
  root.replaceChildren(makePickerLine(session.labels.searching));
  session.runQuery(
    signal => molisWorkRequest<{ sources?: ListedSource[] }>(ctx.route("/api/composer/sources"), { body: { layer: ctx.layer }, scope: ctx.scope, signal }),
    found => {
      const sources = Array.isArray(found?.sources) ? found.sources : [];
      root.replaceChildren();
      if (!sources.length) { root.append(makePickerLine(session.labels.nothing)); return; }
      const group = document.createElement("div");
      group.className = "mw-menu__group"; group.setAttribute("role", "menu");
      sources.forEach((source, idx) => group.append(makePickerMenuItem(sourceLabel(source), undefined, () => renderSourcePickView(session, root, source, ctx, () => renderSourcesListView(session, root, ctx)), {
        "data-composer-picker-source": String(idx),
      })));
      root.append(group);
      group.querySelector<HTMLButtonElement>("[role='menuitem']")?.focus?.();
    },
    () => { root.replaceChildren(makePickerLine(session.labels.unavailable)); },
    0,
  );
}

function openPickerSession(
  message: Extract<ComposerSourcePickerUp, { type: "composer-picker-open" }>,
  mode: "sources" | "mention",
  layer: "ai" | "plain",
  env: { scope: FrameScope; frame: HTMLIFrameElement; pack: FramePack; pageId: string; route: (p: string) => string; visible: () => boolean; debounceMs: number },
  callbacks: { isCurrent(session: PickerSession): boolean; closeActive(picked: ComposerSourcePickItem | null): void; reply(call: number, picked: ComposerSourcePickItem | null): void },
): PickerSession {
  const { scope, frame, pack, pageId, route, visible, debounceMs } = env;
  const labels: PickerLabels = {
    searching: pickerText(message.labels?.searching, globalThis.t.text("workbench.picker.searching")),
    nothing: pickerText(message.labels?.nothing, globalThis.t.text("workbench.picker.nothing-found")),
    unavailable: pickerText(message.labels?.unavailable, globalThis.t.text("common.error.unavailable")),
    title: pickerText(message.labels?.title, mode === "mention" ? "@" : globalThis.t.text("workbench.picker.add")),
    back: globalThis.t.text("common.control.back"),
  };
  const initialQuery = typeof message.query === "string" ? message.query : "";
  const near = sanitizeNear(message.near, pack.plugin_id);
  const position = clampAnchor(frame, message.anchor);
  const priorFocus = document.activeElement;
  const controller = new AbortController();
  const sessionSignal = AbortSignal.any([scope.signal, controller.signal]);
  const imeTail = createImeGuard();
  let queryAbort: AbortController | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let overlay: HTMLDivElement | null = null;
  let closed = false, dismissedOutside = false;

  const clearQuery = () => {
    if (debounceTimer !== null) { clearTimeout(debounceTimer); debounceTimer = null; }
    queryAbort?.abort(); queryAbort = null;
  };
  const onKeyDown = (event: Event) => {
    if (imeTail.isActive(event as KeyboardEvent)) return;
    if ((event as KeyboardEvent).key === "Escape") { event.preventDefault?.(); callbacks.closeActive(null); }
  };
  const onPointerDown = (event: Event) => {
    const target = event.target as Node | null;
    if (overlay && target && typeof overlay.contains === "function" && !overlay.contains(target)) {
      dismissedOutside = true;
      callbacks.closeActive(null);
    }
  };
  const restoreFocus = () => {
    if (dismissedOutside || !scope.alive || !scope.visible || !visible() || frame.hidden) return;
    const target = priorFocus && priorFocus !== document.body && (!overlay || (priorFocus !== overlay && !overlay.contains?.(priorFocus))) ? priorFocus : frame;
    const focusable = target as { focus?: (options?: FocusOptions) => void; isConnected?: boolean } | null;
    if (focusable && focusable.isConnected !== false && typeof focusable.focus === "function") {
      focusable.focus({ preventScroll: true });
      if (target === frame) frame.contentWindow?.focus?.();
    } else if (typeof frame.focus === "function") {
      frame.focus({ preventScroll: true });
      frame.contentWindow?.focus?.();
    }
  };
  const session: PickerSession = {
    call: message.call, controller, sessionSignal, labels, debounceMs, imeTail,
    isClosed: () => closed, clearQuery,
    runQuery(work, onResult, onError, wait) {
      clearQuery();
      const start = () => {
        if (closed || !callbacks.isCurrent(session)) return;
        const current = new AbortController(); queryAbort = current;
        const combined = AbortSignal.any([sessionSignal, current.signal]);
        void work(combined).then(
          value => { if (!closed && callbacks.isCurrent(session) && queryAbort === current && !combined.aborted) onResult(value); },
          () => { if (!closed && callbacks.isCurrent(session) && queryAbort === current && !combined.aborted) onError(); },
        );
      };
      if (wait <= 0) start(); else debounceTimer = setTimeout(start, wait);
    },
    confirmPick(picked) {
      if (closed || !callbacks.isCurrent(session)) return;
      clearQuery();
      void (async () => {
        try {
          if (!scope.alive || !scope.visible || !visible() || frame.hidden) { callbacks.closeActive(null); return; }
          await checkPageGrant(route, pageId, scope, { signal: sessionSignal });
          scope.assertCurrent(sessionSignal);
          if (callbacks.isCurrent(session) && !closed && scope.visible && visible() && !frame.hidden) callbacks.closeActive(picked);
          else if (callbacks.isCurrent(session)) callbacks.closeActive(null);
        } catch {
          if (callbacks.isCurrent(session)) callbacks.closeActive(null);
        }
      })();
    },
    close(picked) {
      if (closed) return;
      closed = true;
      const hadOverlay = overlay !== null;
      controller.abort();
      clearQuery(); imeTail.reset();
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      overlay?.remove(); overlay = null;
      if (hadOverlay) restoreFocus();
      callbacks.reply(message.call, picked);
    },
  };
  void (async () => {
    try {
      await checkPageGrant(route, pageId, scope, { signal: sessionSignal });
      scope.assertCurrent(sessionSignal);
      if (closed || !callbacks.isCurrent(session)) return;
      if (!scope.visible || !visible() || frame.hidden) { callbacks.closeActive(null); return; }
      const root = document.createElement("div");
      root.className = "mw-menu mw-composer-frame-picker";
      root.setAttribute("role", "dialog"); root.setAttribute("data-composer-frame-picker", mode); root.setAttribute("aria-label", labels.title);
      Object.assign(root.style, { position: "fixed", zIndex: "1200", left: `${position.left}px`, top: `${position.top}px`, minWidth: "240px", maxWidth: "340px", maxHeight: "min(360px, 60vh)", overflow: "auto" });
      document.body.append(root);
      overlay = root;
      document.addEventListener("keydown", onKeyDown, true);
      document.addEventListener("pointerdown", onPointerDown, true);
      if (mode === "sources") renderSourcesListView(session, root, { layer, initialQuery, near, route, scope });
      else renderPickerSearchable(session, root, labels.title, initialQuery, null, async (query, signal) => {
        const hits = await mentionSearchHits(query, signal, body => molisWorkRequest<SearchQueryResponse>(route("/api/search/query"), { body, scope, signal }));
        return hits.map((hit: SearchHit) => ({
          title: hit.title,
          hint: searchHitCaption(hit, globalThis.t.text),
          // Return only the human-selected MaterialRef without private search snippet text (C-11 / S-composer-source-call item 5).
          choose: () => session.confirmPick({
            title: hit.title, from: hit.plugin_title,
            material: { kind: "material", ref: { subject: hit.subject, pin: { mode: "current", read_revision: hit.revision } }, title: hit.title, source: hit.source },
          }),
        }));
      }, false);
    } catch {
      if (callbacks.isCurrent(session)) callbacks.closeActive(null);
    }
  })();
  return session;
}

/**
 * Parent-hosted `+` source and `@` mention picker overlay for local framed (`srcdoc`) composers (`SLIM-17` / `A-12`,
 * `S-composer-source-call` item 5, `C-11`).
 */
export function pageComposerSourcePicker(
  port: MessagePort,
  scope: FrameScope,
  frame: HTMLIFrameElement,
  pack: FramePack,
  pageId: string,
  route: (path: string) => string,
  visible: () => boolean,
  consumeGesture: FrameGestureCheck = fallbackGestureCheck,
  options?: { readonly debounceMs?: number },
): (message: ComposerSourcePickerUp) => void {
  const debounceMs = options?.debounceMs ?? 250;
  let active: PickerSession | null = null;
  const reply = (call: number, picked: ComposerSourcePickItem | null) => {
    if (scope.alive) port.postMessage({ type: "composer-picker-done", call, picked } satisfies ComposerDown);
  };
  const closeActive = (picked: ComposerSourcePickItem | null = null) => {
    const current = active;
    if (!current) return;
    active = null;
    current.close(picked);
  };
  scope.own(() => closeActive(null));
  scope.whenVisible(() => () => closeActive(null));
  return (message: ComposerSourcePickerUp) => {
    const call = message.call;
    if (!isSafePositiveId(call)) return;
    if (message.type === "composer-picker-close") { if (active?.call === call) closeActive(null); return; }
    if (message.type !== "composer-picker-open") return;
    closeActive(null);
    const mode = message.mode === "mention" ? "mention" : message.mode === "sources" ? "sources" : null;
    const layer = message.layer === "plain" ? "plain" : "ai";
    if (!mode || !pageId || !scope.visible || !visible() || frame.hidden || !consumeGesture(message.credential)) {
      reply(call, null); return;
    }
    active = openPickerSession(message, mode, layer, { scope, frame, pack, pageId, route, visible, debounceMs }, {
      isCurrent: session => active === session, closeActive, reply,
    });
  };
}

/* ─── Context intake relay ─── */

type IntakeRequest = Extract<FrameUp, { type: "context-intake" }>;

/** A control that names a creation entry (`data-context-intake`) sends one bounded request; what the entry makes is the Host's to show. */
export function childIntake(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): void {
  showIntakeReceipts(scope, port);
  scope.listen(document, "click", event => {
    const control = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-context-intake]") : null;
    if (!control || control.disabled || event.defaultPrevented) return;
    const data = control.dataset, intake = data.contextIntake, id = data.contextId;
    if (!intake || !id) return;
    event.preventDefault();
    const credential = takeCredential?.();
    const open = control.querySelector<HTMLElement>("[data-context-created]");
    port.postMessage({ type: "context-intake", ...(open ? { receipt: open.hidden ? "create" : "open" } : {}), intake_id: intake, id, title: data.contextTitle ?? "", text: data.contextText ?? "", ...(credential ? { credential } : {}) } satisfies IntakeRequest);
  });
}

export function pageIntake(scope: FrameScope, frame: HTMLIFrameElement, root: HTMLElement, consumeGesture: FrameGestureCheck = fallbackGestureCheck,
  receipts?: (intake: string, source: string, openOnly: boolean) => IntakeReceipt): (message: IntakeRequest | Extract<FrameUp, { type: "context-receipt-shown" }>) => void {
  return message => {
    if (!scope.visible || typeof message.intake_id !== "string" || typeof message.id !== "string" || !message.id || message.id.length > 256) return;
    const intake = message.intake_id.slice(0, 40);
    if (message.type === "context-receipt-shown") {
      // No target comes from the page. A failed read must leave the existing receipt alone.
      const receipt = receipts?.(intake, message.id, true), previous = receipt?.previous;
      if (previous) void readCreated(previous, receipt).catch(() => {});
      return;
    }
    if (document.activeElement !== frame || !consumeGesture(message.credential, { requireFocus: true })) return;
    const receipt = message.receipt && receipts?.(intake, message.id, message.receipt === "open");
    if (message.receipt === "open" && !receipt) return;
    root.dispatchEvent(new CustomEvent("molis:context-intake", { bubbles: true,
      detail: { intake_id: intake, id: message.id, title: String(message.title ?? ""), text: String(message.text ?? ""), ...(receipt ? { receipt } : {}) } }));
  };
}

type NewRequest = Extract<FrameUp, { type: "context-new" }>;

/** A page's 「说一句就建」 control (`data-context-new`): the panel opens over the page, where this control is, and says when something was made. */
export function childNew(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): void {
  const asked = new Map<number, HTMLElement>();
  let last = 0;
  scope.listen(document, "click", event => {
    const control = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-context-new]") : null;
    if (!control || control.disabled || event.defaultPrevented) return;
    event.preventDefault();
    const { left, top, bottom } = control.getBoundingClientRect(), credential = takeCredential?.();
    asked.set(++last, control);
    port.postMessage({ type: "context-new", id: last, intake_id: control.dataset.contextNew ?? "", text: control.dataset.contextText ?? "", rect: { left, top, bottom },
      ...(credential ? { credential } : {}) } satisfies NewRequest);
  });
  port.addEventListener("message", ({ data: message }: MessageEvent<FrameDown>) => {
    if (message.type !== "context-made") return;
    asked.get(message.id)?.dispatchEvent(new CustomEvent("molis:context-made", { bubbles: true }));
    asked.delete(message.id);
  });
}

export function pageNew(port: MessagePort, scope: FrameScope, frame: HTMLIFrameElement, root: HTMLElement, plugin_id: string, consumeGesture: FrameGestureCheck = fallbackGestureCheck): (message: NewRequest) => void {
  return message => {
    if (!scope.visible || document.activeElement !== frame || !consumeGesture(message.credential, { requireFocus: true })) return;
    const { id, intake_id, rect } = message;
    if (typeof intake_id !== "string" || !intake_id || typeof id !== "number" || ![rect?.left, rect?.top, rect?.bottom].every(Number.isFinite)) return;
    const at = frame.getBoundingClientRect();
    root.dispatchEvent(new CustomEvent("molis:context-new", { bubbles: true, detail: { plugin_id, intake_id: intake_id.slice(0, 50), text: String(message.text ?? ""),
      rect: { left: at.left + rect.left, top: at.top + rect.top, bottom: at.top + rect.bottom },
      made: () => { if (scope.alive) port.postMessage({ type: "context-made", id } satisfies FrameDown); } } }));
  };
}

/* ─── Project materials picker ─── */

type MaterialPickUp = Extract<FrameUp, { type: "knowledge-pick" | "knowledge-pick-cancel" }>;
type MaterialPicked = Extract<FrameDown, { type: "knowledge-picked" }>;
type MaterialItem = MaterialPicked["items"][number];

const shapedMaterial = (value: unknown): value is MaterialItem => {
  if (!value || typeof value !== "object") return false;
  const { ref, title } = value as { ref?: { subject?: { kind?: unknown; id?: unknown }; pin?: { mode?: unknown } }; title?: unknown };
  try {
    return typeof title === "string" && typeof ref?.subject?.kind === "string" && typeof ref.subject.id === "string"
      && typeof ref.pin?.mode === "string" && JSON.stringify(ref).length <= 4000;
  } catch { return false; }
};

/** The project materials picker for a plugin frame (specs/batch-06-shared-tools/materials-ui-contract §3). */
export function pageMaterialsPicker(port: MessagePort, scope: FrameScope, pageId: string, route: (path: string) => string, toast: (text: string) => void, consumeGesture: FrameGestureCheck = fallbackGestureCheck) {
  let open: { id: string; asked: string; stop: AbortController; checking: boolean } | null = null, sequence = 0;
  const reply = (detail: Omit<MaterialPicked, "type">) => { if (scope.alive) port.postMessage({ type: "knowledge-picked", ...detail } satisfies FrameDown); };
  // The request still owns the answer while the Host checks the selected references.
  const end = () => {
    const was = open;
    if (!was) return;
    open = null;
    was.stop.abort();
    reply({ request_id: was.asked, outcome: "cancelled", items: [] });
  };
  scope.own(end);
  scope.whenVisible(() => end);
  const readable = async (item: MaterialItem, signal: AbortSignal): Promise<boolean> => {
    const file = item.ref.subject.kind === "workspace_file" || item.ref.subject.kind === "workspace_folder" || item.ref.pin.mode !== "current";
    if (!file && item.ref.range) return false;
    const [reference, input] = file
      ? [{ capability_id: "materials.read" }, { ref: item.ref, mode: "head" }]
      : [{ capability_id: "knowledge.read" }, { subject: item.ref.subject, max_lines: 1 }];
    try {
      await molisWorkRequest(route("/api/host/plugin-page-actions"), { body: { reference, input }, headers: { "x-molis-plugin-page": pageId }, scope, signal });
      return true;
    } catch { return false; }
  };
  scope.listen(document, "molis-work:knowledge-picked", event => {
    const detail = (event as CustomEvent<{ request_id?: string; outcome?: string; items?: unknown[] }>).detail, asked = open;
    if (!asked || asked.checking || detail?.request_id !== asked.id) return;
    if (detail.outcome !== "confirmed") {
      open = null;
      reply({ request_id: asked.asked, outcome: detail.outcome === "unavailable" ? "unavailable" : "cancelled", items: [] });
      return;
    }
    asked.checking = true;
    let items: MaterialItem[];
    try {
      if (!Array.isArray(detail.items) || !detail.items.every(shapedMaterial)) return end();
      items = structuredClone(detail.items);
    } catch { return end(); }
    void (async () => {
      const checked = await Promise.all(items.map(item => readable(item, asked.stop.signal)));
      if (open !== asked) return;
      if (!scope.alive || !scope.visible) return end();
      open = null;
      const allowed = items.filter((_, index) => checked[index]);
      if (allowed.length < items.length) toast(globalThis.t.text("workbench.materials-picker.unread-n", { count: items.length - allowed.length }));
      // Only a deliberate empty selection can clear a plugin's existing choices.
      reply({ request_id: asked.asked, outcome: items.length && !allowed.length ? "cancelled" : "confirmed", items: allowed });
    })();
  });
  return (message: MaterialPickUp): void => {
    const asked = typeof message.request_id === "string" && message.request_id.length <= 200 ? message.request_id : "";
    if (!asked) return;
    if (message.type === "knowledge-pick-cancel") {
      if (open?.asked === asked) end();
      return;
    }
    end();
    const selected = Array.isArray(message.selected) ? message.selected.filter(shapedMaterial) : [];
    const max = Number.isSafeInteger(message.max) && message.max! > 0 ? message.max : undefined;
    if (!scope.visible || !consumeGesture(message.credential) || document.documentElement.dataset.knowledgePicker !== "1") {
      reply({ request_id: asked, outcome: "unavailable", items: [] });
      return;
    }
    const stop = new AbortController(), id = "frame:" + pageId + ":" + ++sequence;
    open = { id, asked, stop, checking: false };
    document.dispatchEvent(new CustomEvent("molis-work:knowledge-pick", { detail: { request_id: id, selected, max, signal: stop.signal } }));
  };
}

export function childMaterialsPicker(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): void {
  document.documentElement.dataset.knowledgePicker = "1";
  // Reusing a caller's id must not make a new picker accept an earlier answer.
  let sequence = 0;
  let active: { token: string; id: string; detach(): void } | undefined;
  const settle = (outcome: MaterialPicked["outcome"], items: MaterialItem[]) => {
    const was = active;
    if (!was) return;
    active = undefined;
    was.detach();
    document.dispatchEvent(new CustomEvent("molis-work:knowledge-picked", { detail: { request_id: was.id, outcome, items } }));
  };
  const cancel = () => {
    if (!active) return;
    port.postMessage({ type: "knowledge-pick-cancel", request_id: active.token } satisfies FrameUp);
    settle("cancelled", []);
  };
  scope.own(() => { active?.detach(); active = undefined; });
  scope.listen(document, "molis-work:knowledge-pick", event => {
    const detail = (event as CustomEvent<{ request_id?: unknown; selected?: unknown; max?: unknown; signal?: AbortSignal }>).detail;
    if (typeof detail?.request_id !== "string") return;
    const token = String(++sequence), signal = detail.signal;
    cancel();
    if (token !== String(sequence)) {
      document.dispatchEvent(new CustomEvent("molis-work:knowledge-picked", { detail: { request_id: detail.request_id, outcome: "cancelled", items: [] } }));
      return;
    }
    active = { token, id: detail.request_id, detach: () => signal?.removeEventListener("abort", cancel) };
    if (signal?.aborted) return settle("cancelled", []);
    signal?.addEventListener("abort", cancel, { once: true });
    let selected: MaterialItem[] = [];
    try { selected = structuredClone(Array.isArray(detail.selected) ? detail.selected : []); } catch { return settle("unavailable", []); }
    const credential = takeCredential?.();
    port.postMessage({ type: "knowledge-pick", request_id: token, selected, ...(typeof detail.max === "number" ? { max: detail.max } : {}), ...(credential ? { credential } : {}) } satisfies FrameUp);
  });
  scope.listen(port, "message", event => {
    const message = (event as MessageEvent<FrameDown>).data;
    if (message.type === "knowledge-picked" && active?.token === message.request_id) settle(message.outcome, message.items);
  });
}

/* ─── Skill pick panel ─── */

type SkillPickUp = Extract<FrameUp, { type: "skill-pick" }>;
const nonEmptyText = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const shapedSkill = (value: unknown): value is SkillPick => {
  const pick = value as Partial<SkillPick> | null;
  try { return Boolean(pick && nonEmptyText(pick.name, 400) && (pick.picked === "named" || pick.picked === "auto") && pick.ref && typeof pick.ref === "object" && JSON.stringify(pick.ref).length <= 2000); }
  catch { return false; }
};
const finiteNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const pickConsumer = (value: unknown): value is string => value === "assistant" || value === "agent"
  || typeof value === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(value) && value !== "common" && value !== "both";

/** The 「依据」 panel for a plugin frame (specs/prologue-strategies/skill.md §10). */
export function pageSkillPicks(port: MessagePort, scope: FrameScope, frame: HTMLElement, pageId: string, consumeGesture: FrameGestureCheck = fallbackGestureCheck) {
  const asked = new Map<string, string>(); let sequence = 0;
  scope.whenVisible(() => () => asked.clear());
  scope.listen(document, "molis:skill-redo", event => {
    const detail = (event as CustomEvent<{ reply?: string; named?: Array<{ ref: SkillSelection; name: string }> }>).detail, reply = detail?.reply === undefined ? undefined : asked.get(detail.reply);
    if (reply === undefined || !scope.alive || !scope.visible) return;
    asked.delete(detail.reply!);
    port.postMessage({ type: "skill-redo", reply, named: Array.isArray(detail.named) ? detail.named : [] } satisfies FrameDown);
  });
  return (message: SkillPickUp): void => {
    const { box } = message;
    if (!nonEmptyText(message.reply, 200) || !pickConsumer(message.consumer) || !Array.isArray(message.picks) || message.picks.length > 40
      || !message.picks.every(shapedSkill) || !(message.index === null || (Number.isSafeInteger(message.index) && message.index >= 0 && message.index < message.picks.length))
      || !box || ![box.x, box.y, box.width, box.height].every(finiteNumber)) return;
    if (!scope.visible || !consumeGesture(message.credential)) return;
    const at = frame.getBoundingClientRect(), reply = "frame:" + pageId + ":" + ++sequence;
    asked.clear(); asked.set(reply, message.reply);
    document.dispatchEvent(new CustomEvent("molis:skill-pick-open", { cancelable: true, detail: { reply, consumer: message.consumer, picks: message.picks, index: message.index,
      box: { x: at.left + box.x, y: at.top + box.y, width: box.width, height: box.height } } }));
  };
}

export function childSkillPicks(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): void {
  scope.listen(document, "molis:skill-pick-open", event => {
    const detail = (event as CustomEvent<Omit<SkillPickUp, "type">>).detail;
    if (!detail || typeof detail.reply !== "string") return;
    event.preventDefault();
    let picks: SkillPick[] = [];
    try { picks = structuredClone(Array.isArray(detail.picks) ? detail.picks : []); } catch { picks = []; }
    const credential = takeCredential?.();
    port.postMessage({ type: "skill-pick", reply: detail.reply, consumer: detail.consumer, picks, index: detail.index ?? null,
      box: { x: detail.box?.x, y: detail.box?.y, width: detail.box?.width, height: detail.box?.height }, ...(credential ? { credential } : {}) } satisfies FrameUp);
  });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "skill-redo") return;
    document.dispatchEvent(new CustomEvent("molis:skill-redo", { detail: { reply: event.data.reply, named: event.data.named } }));
  });
}

/* ─── Workspaces authorization dialog ─── */

interface WorkspaceAnswer { workspace?: { workspace_id: string }; instructions?: UiPageInstructionSettings }
export function childWorkspaces(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): UiPageWorkspaces {
  const rpc = createPortRpc<WorkspaceAnswer>(port, scope, raw => {
    const message = raw as FrameDown;
    if (!message || message.type !== "workspace-result") return null;
    if (message.error) return { id: message.id, error: Object.assign(new Error(message.error), { status: message.status }) };
    return { id: message.id, resolveValue: { workspace: message.workspace, instructions: message.instructions } };
  });
  const call = (operation: "add" | "set_read_write" | "read_instructions", value: string) => rpc(id => {
    const credential = takeCredential?.();
    port.postMessage({ type: "workspace", id, operation, value, ...(credential ? { credential } : {}) } satisfies FrameUp);
  });
  return {
    add: async () => (await call("add", "")).workspace ?? null,
    setReadWrite: async workspaceId => { await call("set_read_write", workspaceId); },
    readInstructions: async () => {
      const instructions = (await call("read_instructions", "on")).instructions;
      if (!instructions) throw new Error(uiText.text("common.workspaces.workspace-operation-failed"));
      return instructions;
    },
  };
}

interface DirectoryRow { workspace_id: string; display_name: string; access: "read" | "read_write"; default: boolean }
interface DirectoriesRead { directories: DirectoryRow[]; revision: string }

/** A page can request a new folder for its project, or read-write access, only through the trusted outer dialog. */
export function pageWorkspaces(port: MessagePort, scope: FrameScope, pageId: string, route: (path: string) => string,
  plugin: string, project: string, consumeGesture: FrameGestureCheck = fallbackGestureCheck) {
  const dialogs = pageDialogs(scope, uiText.text, true);
  let adding = false;
  return async (message: Extract<FrameUp, { type: "workspace" }>): Promise<void> => {
    let ownsAdd = false, submitted = false;
    const visible = new AbortController();
    let stop = () => {};
    try {
      if (!["add", "set_read_write", "read_instructions"].includes(message.operation) || typeof message.value !== "string" || (message.operation === "add") !== !message.value.trim() || message.value.length > 4096)
        throw new Error(uiText.text("common.workspaces.workspace-operation-failed"));
      scope.assertCurrent();
      if (adding || !scope.visible || !consumeGesture(message.credential)) throw new Error(uiText.text("common.workspaces.retry-folder-action"));
      adding = ownsAdd = true;
      stop = scope.whenVisible(() => () => visible.abort());
      let revision: string | undefined, value = message.value;
      const calledOff = () => port.postMessage({ type: "workspace-result", id: message.id } satisfies FrameDown);
      const current = () => {
        scope.assertCurrent();
        if (visible.signal.aborted || !scope.visible) throw new Error(uiText.text("common.workspaces.cancelled"));
      };
      await checkPageGrant(route, pageId, scope, { signal: visible.signal });
      current();
      if (message.operation === "set_read_write") {
        const read = await molisWorkRequest<DirectoriesRead>(route("/api/project-settings/directories"), { method: "GET", scope, signal: visible.signal, fallback: uiText.text("common.workspaces.couldn-t-read-project-s-folders") });
        current();
        revision = read.revision;
        const folder = read.directories.find(item => item.workspace_id === message.value);
        if (!folder) throw new Error(uiText.text("common.workspaces.folder-no-longer-one-project-s-folders"));
        if (folder.access === "read_write") { port.postMessage({ type: "workspace-result", id: message.id, workspace: { workspace_id: folder.workspace_id } } satisfies FrameDown); return; }
        if (!await dialogs.confirm(uiText.text("common.workspaces.allow-plugin-make-folder-read-write", { plugin, project, folder: folder.display_name }))) throw new Error(uiText.text("common.workspaces.cancelled"));
      } else if (message.operation === "read_instructions") {
        if (message.value !== "on") throw new Error(uiText.text("common.workspaces.workspace-operation-failed"));
        const read = await molisWorkRequest<DirectoriesRead>(route("/api/project-settings/directories"), { method: "GET", scope, signal: visible.signal, fallback: uiText.text("common.workspaces.couldn-t-read-project-s-folders") });
        current();
        revision = read.revision;
        const chosen = read.directories.find(item => item.default);
        if (!chosen || !await dialogs.confirm(uiText.text("common.workspaces.allow-plugin-read-instructions", { plugin, project, folder: chosen.display_name }))) throw new Error(uiText.text("common.workspaces.cancelled"));
      } else {
        const picked = await molisWorkRequest<{ path?: string }>(route("/api/workspaces/pick"), { body: {}, scope, signal: visible.signal, fallback: uiText.text("common.workspaces.unable-link-workspace") });
        current();
        if (!picked.path || !await dialogs.confirm(uiText.text("common.workspaces.allow-plugin-link-folder-project-project-path", { plugin, project, path: picked.path }))) { calledOff(); return; }
        value = picked.path;
      }
      current();
      submitted = true;
      const result = await molisWorkRequest<{ workspace?: { workspace_id: string }; instructions?: UiPageInstructionSettings }>(route("/api/host/plugin-page-workspaces"), {
        body: { operation: message.operation, value, expected_revision: revision },
        headers: { "x-molis-context-page": pageId }, scope, signal: visible.signal, fallback: uiText.text("common.workspaces.unable-link-workspace"),
      }).catch((error: { code?: string; message: string }) => {
        if (error?.code === "actions.conflict") error.message = uiText.text("common.workspaces.folders-changed-elsewhere");
        throw error;
      });
      current(); port.postMessage({ type: "workspace-result", id: message.id, workspace: result.workspace, instructions: result.instructions } satisfies FrameDown);
    } catch (error) {
      if (scope.alive) port.postMessage({ type: "workspace-result", id: message.id,
        error: !visible.signal.aborted ? errorMessage(error)
          : submitted ? uiText.text("common.workspaces.check-folder-settings") : uiText.text("common.workspaces.cancelled"),
        ...(error && typeof error === "object" && "status" in error && typeof error.status === "number" ? { status: error.status } : {}),
      } satisfies FrameDown);
    } finally { stop(); if (ownsAdd) adding = false; }
  };
}
