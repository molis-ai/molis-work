import { SURFACE_LANDING_AT_EVENT, SURFACE_PUT_EVENT, type ContextActionChosen, type SurfaceLanding, type SurfaceLandingAt, type SurfacePut } from "@molis-ai/molis-work-contracts/services/contextual";
import { carriesWords, CARRY_EDGE_EVENT, fileField, filesFromOutside, filesOf, isCarryStep, isDroppedFiles, putIn, reportCarry, stepIn, type CarriedLink, type CarryDetail, type CarryStep } from "../contextual/carry-source.js";
import { playToEditor } from "./editor-playback.js";
import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import { createPortRpc, errorMessage, plainRecord } from "./port-rpc.js";
import type { FrameConfig, FrameDown, FrameScope, FrameUp } from "./types.js";

/* ─── Shortcut normalization & navigation ─── */

export function isMacPlatform(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  if (typeof nav.userAgentData?.platform === "string" && nav.userAgentData.platform.length > 0) return nav.userAgentData.platform === "macOS";
  return /Mac|iPhone|iPad|iPod/.test(nav.platform || "");
}

const KEY_DESCRIPTOR: Record<string, { key: string; code: string }> = {
  Backslash: { key: "\\", code: "Backslash" },
  BracketLeft: { key: "[", code: "BracketLeft" },
  BracketRight: { key: "]", code: "BracketRight" },
  Period: { key: ".", code: "Period" },
  Comma: { key: ",", code: "Comma" },
  Enter: { key: "Enter", code: "Enter" },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft" },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight" },
};

/** Synthesizes a platform-aware KeyboardEvent matching a normalized plugin-frame shortcut chord. */
export function shortcutKeyboardEventInit(chord: string, mac = isMacPlatform()): KeyboardEventInit {
  const parts = chord.split("+");
  const token = parts.at(-1)!;
  const hasMod = parts.includes("Mod");
  const descriptor = KEY_DESCRIPTOR[token] ?? (/^Digit\d$/.test(token) ? { key: token.slice(5), code: token }
    : { key: token, code: token.length === 1 ? "Key" + token : token });
  return {
    key: descriptor.key,
    code: descriptor.code,
    metaKey: hasMod && mac,
    ctrlKey: hasMod && !mac,
    shiftKey: parts.includes("Shift"),
    altKey: parts.includes("Alt"),
    bubbles: true,
    cancelable: true,
  };
}

/**
 * Normalizes a child-frame keydown into a portable chord name.
 * macOS strictly binds `Mod` to `metaKey` (never hijacking readline `ctrlKey` chords like `^K`/`^F`/`^B`).
 * Non-macOS binds `Mod` to `ctrlKey` and also accepts mutually exclusive `metaKey` chords dispatched by host shortcuts or cross-platform tests.
 */
export function normalizeChildShortcut(key: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, mac = isMacPlatform()): string {
  if (mac && key.ctrlKey) return "";
  if (key.ctrlKey && key.metaKey) return "";
  const mod = mac ? key.metaKey : (key.ctrlKey || key.metaKey);
  let named: string;
  if (key.key === "\\") named = "Backslash";
  else if (key.code === "Backslash") named = "";
  else if (key.key === "[") named = "BracketLeft";
  else if (key.key === "]") named = "BracketRight";
  else if (key.key === ".") named = "Period";
  else if (key.key === "Enter" || key.code === "Enter") named = "Enter";
  else if (key.key === "ArrowLeft" || key.key === "ArrowRight") named = key.key;
  else named = key.code.replace(/^Key/, "");
  if (!named) return "";
  return (mod ? "Mod+" : "") + (key.shiftKey ? "Shift+" : "") + (key.altKey ? "Alt+" : "") + named;
}

/** The trusted shell chooses which search, workspace navigation, work line, and declared tool chords can cross this boundary. */
export function pageNavigation(scope: FrameScope, port: MessagePort, side: boolean, frame?: HTMLIFrameElement, isReady: () => boolean = () => true, settingsForm = false) {
  let owner = document;
  if (parent !== window) {
    try { owner = parent.document; } catch { /* A foreign parent supplies no shell shortcuts. */ }
  }
  const shortcuts = [...owner.querySelectorAll<HTMLElement>("[data-side-keys]")].map(node => node.dataset.sideKeys!).filter(Boolean);
  if (owner.querySelector("[data-global-search-dialog]")) shortcuts.push("Mod+K", "Mod+F");
  if (owner.querySelector("[data-side-tools]")) shortcuts.push("Mod+Backslash");
  const WORKSPACE_SHORTCUTS = ["Mod+BracketLeft", "Mod+BracketRight", "Alt+ArrowLeft", "Alt+ArrowRight", "Mod+Shift+T", "Mod+Shift+Enter"];
  const ownsWorkspace = Boolean(document.querySelector("[data-tab-workspace], .workspace-history"));
  const local = [
    ...(ownsWorkspace ? [...WORKSPACE_SHORTCUTS, "Mod+W", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => "Mod+Digit" + n)] : []),
    ...(document.querySelector("[data-project-matters]") ? ["Alt+BracketLeft"] : []),
    ...(document.querySelector("[data-work-bar]") ? ["Alt+L"] : []),
    ...(document.querySelector('[data-directory-open="settings"]') ? ["Mod+Comma"] : []),
  ];
  if (settingsForm && ownsWorkspace) local.push("Escape");
  shortcuts.push(...local);
  const targeted = () => {
    if (document.hasFocus()) return true;
    try { return frameElement !== null && parent.document.activeElement === frameElement; } catch { return false; }
  };
  const elsewhere = () => {
    const here = document.activeElement;
    return here !== null && here !== document.body && here !== frame;
  };
  const focus = () => {
    if (!side || !scope.visible || !isReady() || !targeted() || elsewhere()) return;
    if (frame && frame.isConnected) {
      if (document.activeElement !== frame) frame.focus({ preventScroll: true });
      try { frame.contentWindow?.focus(); } catch { /* Ignore cross-origin focus handoff refusal. */ }
    }
    port.postMessage({ type: "focus" } satisfies FrameDown);
  };
  let pending: (() => void) | null = null;
  const settle = () => {
    const stop = pending;
    pending = null;
    stop?.();
  };
  scope.own(settle);
  const handOver = () => {
    const timer = setTimeout(() => {
      pending = null;
      focus();
    });
    pending = () => clearTimeout(timer);
  };
  scope.listen(window, "focus", () => {
    settle();
    if (!side || !scope.visible) return;
    let shell: Document | null = null;
    try { if (frameElement !== null) shell = parent.document; } catch { /* An unreachable shell is no target. */ }
    if (!shell || shell.activeElement === frameElement) return handOver();
    const landed = (event: Event) => {
      if (event.target !== frameElement) return;
      settle();
      handOver();
    };
    shell.addEventListener("focusin", landed, true);
    const hidden = scope.whenVisible(() => settle);
    pending = () => {
      shell.removeEventListener("focusin", landed, true);
      hidden();
    };
  });
  return { shortcuts, focus, receive(message: Extract<FrameUp, { type: "shortcut" | "close-side" }>) {
    if (!scope.visible) return;
    if (message.type === "close-side") {
      if (side && parent !== window) parent.postMessage({ type: "molis:side-close" }, location.origin);
    } else if (shortcuts.includes(message.keys)) {
      if (parent !== window && !local.includes(message.keys)) parent.postMessage({ type: "molis:side-key", keys: message.keys }, location.origin);
      else document.dispatchEvent(new KeyboardEvent("keydown", shortcutKeyboardEventInit(message.keys)));
    }
  } };
}

/** The object a page lists where `target` is, by the row its Manifest declares; not when that is a control inside the row. */
function recordRowAt(target: Element | null, spec: FrameConfig["recordRow"]) {
  if (!target || !spec || target.closest("a[href]")) return null;
  let row: HTMLElement | null = null;
  try { row = target.closest<HTMLElement>(spec.selector); } catch { return null; }
  const id = row?.dataset[spec.idDataset];
  if (!row || !id) return null;
  const control = target.closest('button,a[href],input,select,textarea,summary,[contenteditable="true"],[role="button"]');
  return { element: row, id, title: rowTitle(row) || id, control: !!control && control !== row && row.contains(control) };
}
const rowTitle = (row: HTMLElement) => row.getAttribute("data-frame-asset-title") || row.querySelector("strong")?.textContent?.trim() || row.getAttribute("aria-label");
/** One of several picked in its list (`aria-selected`, on the row or around it) brings the others along. A list may draw one thing twice, in a group of its own and in its place. */
export function pickedWith(row: HTMLElement, spec: NonNullable<FrameConfig["recordRow"]>) {
  const list = row.closest('[aria-multiselectable="true"]'), picked = (one: Element) => { const option = one.closest("[aria-selected]"); return option?.getAttribute("aria-selected") === "true" && !!list?.contains(option); };
  const seen = new Set([row.dataset[spec.idDataset]]);
  return !list || !picked(row) ? [] : [...list.querySelectorAll<HTMLElement>(spec.selector)].flatMap(other => {
    const id = other.dataset[spec.idDataset];
    if (!id || seen.has(id) || !picked(other)) return [];
    seen.add(id);
    return [{ id, title: rowTitle(other) || id }];
  });
}
/** The row the keyboard is on: the one it declares, or the only one it holds. */
export function rowWithFocus(target: EventTarget | null, spec: FrameConfig["recordRow"]) {
  if (!(target instanceof Element) || !spec) return null;
  const at = recordRowAt(target, spec);
  if (at) return at.element === target ? at : null;
  const [inside, more] = target.matches('[role="option"], [role="row"], [role="treeitem"], li') ? target.querySelectorAll(spec.selector) : [];
  return inside && !more ? recordRowAt(inside, spec) : null;
}

export function childNavigation(port: MessagePort, scope: FrameScope, config: FrameConfig, itemTab: () => FrameConfig["itemTab"]): void {
  const rows = config.recordRow ?? config.searchRow;
  /** A tab that shows one record keeps it: another one opened from its list, by a click or by Enter, gets a tab of its own. */
  const openOwnTab = (event: Event, { id, title }: { readonly id: string; readonly title: string }) => {
    const current = itemTab();
    if (!current || current.itemId === id) return;
    event.preventDefault(); event.stopImmediatePropagation();
    port.postMessage({ type: "ui", name: "openItem", itemTabId: current.tabId,
      args: [config.surface, id, title] } satisfies FrameUp);
  };
  const openBehind = (raw: Event) => {
    const event = raw as MouseEvent;
    const behind = event.type === "click" ? event.metaKey || event.ctrlKey : event.button === 1;
    const ordinary = event.type === "click" && event.isTrusted && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    if (!behind && !ordinary) return;
    const found = recordRowAt(event.target instanceof Element ? event.target : null, rows);
    if (!found) return;
    const { element: row, id, title } = found;
    if (ordinary) {
      if (!found.control) openOwnTab(event, found);
      return;
    }
    if (event.type === "click" && row.closest('[aria-multiselectable="true"]')) return;
    event.preventDefault(); event.stopImmediatePropagation();
    port.postMessage({ type: "open-behind", itemId: id, title } satisfies FrameUp);
  };
  for (const name of ["click", "auxclick"]) {
    window.addEventListener(name, openBehind, true);
    scope.own(() => window.removeEventListener(name, openBehind, true));
  }
  // Before the page's own handler, as a click is: that one opens the row in place.
  const enterRow = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.key !== "Enter" || event.repeat || event.isComposing || event.defaultPrevented
      || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (document.querySelector("dialog[open],:popover-open:not(.mw-transfer-stage)")) return;
    const found = rowWithFocus(event.target, rows);
    if (found) openOwnTab(event, found);
  };
  window.addEventListener("keydown", enterRow, true);
  scope.own(() => window.removeEventListener("keydown", enterRow, true));
  scope.listen(window, "keydown", event => {
    const key = event as KeyboardEvent;
    if (!key.isTrusted || key.repeat || key.isComposing || key.defaultPrevented) return;
    if (document.querySelector("dialog[open],:popover-open:not(.mw-transfer-stage)")) return;
    const mac = isMacPlatform();
    const chord = normalizeChildShortcut(key, mac);
    const target = key.target instanceof Element ? key.target : null;
    const inTerminal = Boolean(target?.closest(".xterm"));
    const inEditable = inTerminal
      || Boolean(target instanceof HTMLElement && target.isContentEditable)
      || Boolean(target?.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'));
    if (inTerminal && ["Mod+K", "Mod+F", "Mod+BracketLeft", "Mod+BracketRight", "Mod+Shift+T", "Mod+Shift+Enter", "Alt+ArrowLeft", "Alt+ArrowRight", "Alt+BracketLeft", "Alt+L", "Mod+W", "Mod+Comma"].includes(chord)) return;
    if (inTerminal && /^Mod\+Digit[1-9]$/.test(chord)) return;
    if (inEditable && ["Mod+Shift+T", "Mod+Shift+Enter", "Alt+ArrowLeft", "Alt+ArrowRight", "Alt+BracketLeft"].includes(chord)) return;
    if (config.settingsForm && chord === "Escape" && (inEditable || document.querySelector("form button[type=submit]:disabled"))) return;
    if (!mac && (chord === "Mod+BracketLeft" || chord === "Mod+BracketRight")) return;
    if (mac && (chord === "Alt+ArrowLeft" || chord === "Alt+ArrowRight")) return;
    if (chord && config.shortcuts.includes(chord)) { key.preventDefault(); port.postMessage({ type: "shortcut", keys: chord } satisfies FrameUp); }
    else if (config.side && key.key === "Escape") {
      key.preventDefault(); port.postMessage({ type: "close-side" } satisfies FrameUp);
    }
  });
}

/* ─── Context toolbar & character-run relay ─── */

type Report = "focus" | "landing" | "tools";
export type ContextUp = { type: "context-key" } | { type: "context-report"; report: Report; value: unknown }
  | { type: "context-unreadable"; itemId: unknown }
  | { type: "context-taken"; choice: string; taken: boolean }
  | { type: "context-call"; choice: string; id: number; operation: "prepare" | "run" }
  | { type: "context-landing-answer"; id: number; value: unknown; refused?: unknown }
  /** The first step carries the credential of the press it comes from. */
  | { type: "context-carry"; step: CarryStep; credential?: string }
  | ({ type: "context-put"; x: number; y: number; credential?: string } & (SurfacePut | { link: CarriedLink }))
  | { type: "context-files"; files?: readonly File[]; x: number; y: number }
  | { type: "context-placement-flushed"; id: number; error?: string };
export type ContextDown = { type: "context-choice"; choice: string; value: Omit<ContextActionChosen, "prepare" | "run" | "handled">; runnable: boolean }
  | { type: "context-result"; id: number; value?: unknown; error?: string }
  | { type: "context-tool"; value: unknown } | { type: "context-flash" } | { type: "context-return" }
  | { type: "context-landing-at"; id: number; point: SurfaceLandingAt["point"] }
  | { type: "context-edge" }
  | { type: "context-effect" | "context-placement"; value: unknown }
  | { type: "context-placement-flush"; id: number; mode: string; object: Record<string, unknown> };

function cloneRecord(value: unknown): Record<string, unknown> | null {
  return plainRecord(value) ? (JSON.parse(JSON.stringify(value)) as Record<string, unknown>) : null;
}

function focusInParent(value: Record<string, unknown>, frame: HTMLIFrameElement): void {
  const screen = cloneRecord(value.screen), rect = cloneRecord(screen?.rect);
  if (!rect) return;
  const box = frame.getBoundingClientRect();
  const clamp = (coord: string, max: number) => typeof rect[coord] === "number" && Number.isFinite(rect[coord]) ? Math.max(0, Math.min(max, rect[coord])) : 0;
  const left = box.left + clamp("left", box.width), top = box.top + clamp("top", box.height);
  const right = Math.max(left, box.left + clamp("right", box.width));
  const bottom = Math.max(top, box.top + clamp("bottom", box.height));
  value.screen = { rect: { left, top, right, bottom }, placement: screen?.placement };
}

/** The real toolbar offers a closure, not an endpoint. Each choice belongs to exactly this mounted page and runs once. */
export function frameContext(
  port: MessagePort,
  scope: FrameScope,
  root: HTMLElement,
  frame: HTMLIFrameElement,
  pluginId: string,
  pageId: string,
  options?: { readonly canFlushPlacement?: () => boolean; readonly consumeGesture?: FrameGestureCheck; /** A row being dragged is at the edge of the window: lets its page take it on as one system drag of its files. False where there is none. */ readonly mayLeave?: () => boolean },
) {
  let chosen: { id: string; value: ContextActionChosen; reply(taken: boolean): void; pending: Partial<Record<"prepare" | "run", Promise<unknown>>> } | undefined;
  let flushSequence = 0;
  const pendingFlushes = new Map<number, { resolve(): void; reject(error: Error): void }>();
  const send = (message: ContextDown) => port.postMessage(message);
  scope.own(() => {
    chosen?.reply(false);
    chosen = undefined;
    for (const pending of pendingFlushes.values()) pending.resolve();
    pendingFlushes.clear();
  });
  const returnFocus = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !(event.target instanceof Element) || !event.target.closest(".mw-ctx")) return;
    setTimeout(() => { if (scope.alive && scope.visible && document.activeElement === frame) send({ type: "context-return" }); }, 0);
  };
  document.addEventListener("keydown", returnFocus, true);
  scope.own(() => document.removeEventListener("keydown", returnFocus, true));
  scope.listen(window, "molis:assistant-context-action-chosen", event => {
    const value = (event as CustomEvent<ContextActionChosen & { _surface?: Element }>).detail;
    if (value?._surface && value._surface !== root) return;
    if (value?.plugin_id !== pluginId || !scope.visible || value.handled || typeof value.prepare !== "function") return;
    if (!value._surface && value.object?.id) {
      try {
        const own = JSON.parse(root.getAttribute("data-assistant-context") || "null") as { object?: { id?: string } } | null;
        if (own?.object?.id && own.object.id !== value.object.id) return;
      } catch { /* Ignore unreadable assistant context while matching target object. */ }
    }
    chosen?.reply(false);
    let reply!: (taken: boolean) => void;
    value.handled = new Promise<boolean>(resolve => { reply = resolve; });
    chosen = { id: crypto.randomUUID(), value, reply, pending: {} };
    const { prepare: _prepare, run: _run, handled: _handled, _surface: _target, ...plain } = value;
    send({ type: "context-choice", choice: chosen.id, value: plain, runnable: typeof value.run === "function" });
  });
  scope.listen(root, "molis:context-tool-invoke", event => send({ type: "context-tool", value: (event as CustomEvent).detail }));
  scope.listen(root, "molis:surface-landing-flash", () => send({ type: "context-flash" }));
  /** A drag of the person's from this page is under way. It ends with the page. */
  let carrying: "words" | "row" | "offered" | false = false;
  scope.own(() => {
    if (carrying) root.dispatchEvent(new CustomEvent<CarryStep>("molis:context-carry", { bubbles: true, detail: { phase: "cancel" } }));
    carrying = false;
  });
  scope.listen(root, CARRY_EDGE_EVENT, () => {
    if (carrying !== "row" || !scope.visible || !options?.mayLeave?.()) return;
    // Once for a drag: a page that does not take it leaves it in the workbench's hand.
    carrying = "offered";
    send({ type: "context-edge" });
  });
  // A drag asks as it moves: only the last question still wants its answer.
  let asked = 0, answer: SurfaceLandingAt["answer"] | undefined;
  scope.own(() => { answer = undefined; });
  scope.listen(root, SURFACE_LANDING_AT_EVENT, event => {
    const at = (event as CustomEvent<SurfaceLandingAt>).detail;
    // A view embedded in this page has taken the question already: the place is in there.
    if (!at || !scope.visible || at.point && event.defaultPrevented) return;
    const box = frame.getBoundingClientRect();
    if (at.point) event.preventDefault();
    answer = at.point ? at.answer : undefined;
    send({ type: "context-landing-at", id: ++asked, point: at.point && { x: at.point.x - box.left, y: at.point.y - box.top } });
  });
  scope.listen(window, "molis:assistant-effect", event => send({ type: "context-effect", value: (event as CustomEvent).detail }));
  scope.listen(window, "molis:placement-changed", event => send({ type: "context-placement", value: (event as CustomEvent).detail }));
  scope.listen(window, "molis:placement-flush", event => {
    if (!scope.alive || !root.isConnected || (options?.canFlushPlacement && !options.canFlushPlacement())) return;
    const detail = (event as CustomEvent<{ mode?: unknown; object?: unknown; settle?: Promise<unknown>[] }>).detail;
    if (!detail || typeof detail.mode !== "string" || !Array.isArray(detail.settle)) return;
    const object = cloneRecord(detail.object);
    if (!object) return;
    const id = ++flushSequence;
    const wait = new Promise<void>((resolve, reject) => { pendingFlushes.set(id, { resolve, reject }); });
    detail.settle.push(wait);
    send({ type: "context-placement-flush", id, mode: detail.mode, object });
  });
  return async (message: ContextUp): Promise<void> => {
    if (!scope.alive) return;
    if (message.type === "context-placement-flushed") {
      const pending = pendingFlushes.get(message.id);
      if (!pending) return;
      pendingFlushes.delete(message.id);
      if (message.error) pending.reject(new Error(message.error)); else pending.resolve();
      return;
    }
    if (message.type === "context-key") {
      if (scope.visible) document.dispatchEvent(new KeyboardEvent("keydown", shortcutKeyboardEventInit("Mod+Period")));
      return;
    }
    if (message.type === "context-unreadable") {
      if (typeof message.itemId === "string" && message.itemId.length > 0 && message.itemId.length <= 1000)
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: message.itemId } }));
      return;
    }
    if (message.type === "context-report") {
      const value = cloneRecord(message.value);
      if (value) { value.plugin_id = pluginId; delete value.place; delete value.side_tab; delete value.pane_id; }
      if (message.report === "focus") {
        if (value) focusInParent(value, frame);
        root.dispatchEvent(new CustomEvent("molis:surface-focus", { bubbles: true, detail: value }));
      } else if (message.report === "landing") root.dispatchEvent(new CustomEvent("molis:surface-landing", { bubbles: true, detail: value }));
      else if (message.report === "tools") root.dispatchEvent(new CustomEvent("molis:context-tools", { bubbles: true, detail: value }));
      return;
    }
    if (message.type === "context-carry") {
      if (!isCarryStep(message.step)) return;
      const { phase } = message.step;
      // Letting go writes for the person: a drag begins with a press of theirs in this page (C-05, C-08), and nothing else a page says is one.
      if (phase === "start") carrying = scope.visible && (options?.consumeGesture ?? fallbackGestureCheck)(message.credential, { requirePress: true }) && ("row" in message.step && message.step.row ? "row" : "words");
      if (!carrying) return;
      if (phase === "drop" || phase === "cancel" || !scope.visible) carrying = false;
      // Out of sight meanwhile: it ends there, and what began is not left behind.
      const step: CarryStep = scope.visible ? stepIn(message.step, frame.getBoundingClientRect()) : { phase: "cancel" }, row = "row" in step ? step.row : undefined;
      // A page's row is an object of that page's own plugin, whatever the page says.
      root.dispatchEvent(new CustomEvent<CarryDetail>("molis:context-carry", { bubbles: true, detail: row && step.phase !== "cancel" ? { phase: step.phase, x: step.x, y: step.y, item: { plugin: pluginId, ...row } } : step }));
      return;
    }
    if (message.type === "context-put") {
      const { credential, type: _type, ...asked } = message, put = putIn(asked, pluginId, frame.getBoundingClientRect());
      // Like a drag, it begins with a press of the person's in this page, and a row it names is that page's own plugin's.
      if (put && scope.visible && (options?.consumeGesture ?? fallbackGestureCheck)(credential, { requirePress: true })) root.dispatchEvent(new CustomEvent<CarryDetail>("molis:context-carry", { bubbles: true, detail: put }));
      return;
    }
    if (message.type === "context-files") {
      const { files, x, y } = message, box = frame.getBoundingClientRect();
      if (!scope.visible || (files === undefined ? !Number.isFinite(x) || !Number.isFinite(y) : !isDroppedFiles(message))) return;
      root.dispatchEvent(new CustomEvent("molis:files", { bubbles: true, detail: files ? { files, x: x + box.left, y: y + box.top } : null }));
      return;
    }
    if (message.type === "context-landing-answer") {
      if (message.id !== asked || !answer) return;
      const reply = answer, value = cloneRecord(message.value);
      answer = undefined;
      // Whose page it is and which pane it is in are the shell's to say.
      if (value) { value.plugin_id = pluginId; value.pane_id = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane || "main"; delete value.screen; }
      reply(value as SurfaceLanding | null, typeof message.refused === "string" ? message.refused : undefined);
      return;
    }
    const current = chosen;
    if (message.type === "context-taken") { if (current?.id === message.choice) current.reply(message.taken === true); return; }
    if (message.type !== "context-call" || !Number.isSafeInteger(message.id)) return;
    try {
      if (!current || current.id !== message.choice || !["prepare", "run"].includes(message.operation)) throw new Error("Choice expired");
      const callback = current.value[message.operation];
      if (typeof callback !== "function") throw new Error("Choice unavailable");
      const value = await (current.pending[message.operation] ??= callback({ signal: scope.signal, page_id: pageId }));
      scope.assertCurrent();
      if (chosen !== current) throw new Error("Choice expired");
      send({ type: "context-result", id: message.id, value });
    } catch (error) {
      if (scope.alive) send({ type: "context-result", id: message.id, error: error instanceof Error ? error.message : "Choice unavailable" });
    }
  };
}

/** Surface events stay in the child; only their data and callbacks for a choice the shell actually offered cross the port. */
export function childContext(port: MessagePort, scope: FrameScope, root: HTMLElement, takeCredential?: TakeInteractionCredential, rows?: FrameConfig["recordRow"], origin?: string): void {
  let returnFocus: HTMLElement | null = null, inHand: unknown = null;
  let landing: Element | null = null, tools: Element | null = null;
  const send = (message: ContextUp) => port.postMessage(message);
  const rpc = createPortRpc<unknown>(port, scope, raw => {
    const message = raw as ContextDown;
    if (!message || message.type !== "context-result") return null;
    return { id: message.id, ...(message.error ? { error: new Error(message.error) } : { resolveValue: message.value }) };
  });
  scope.listen(document, "keydown", event => {
    const key = event as KeyboardEvent;
    if (key.repeat || key.isComposing || key.defaultPrevented) return;
    const mac = isMacPlatform();
    const mod = mac ? (key.metaKey && !key.ctrlKey) : (key.ctrlKey !== key.metaKey);
    const inTerminal = key.target instanceof Element && Boolean(key.target.closest(".xterm"));
    if (!inTerminal && !document.querySelector("dialog[open],:popover-open:not(.mw-transfer-stage)") && mod && !key.shiftKey && !key.altKey && key.key === ".") {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      key.preventDefault(); send({ type: "context-key" });
    }
  });
  scope.listen(document, "molis-work:item-unreadable", event => send({ type: "context-unreadable", itemId: (event as CustomEvent<{ itemId?: unknown }>).detail?.itemId }));
  const sayFocus = () => {
    let value = inHand;
    if (value && typeof value === "object" && !("screen" in value)) {
      const selection = getSelection();
      if (selection?.rangeCount && !selection.isCollapsed) value = { ...value, screen: { rect: selection.getRangeAt(0).getBoundingClientRect().toJSON() } };
    }
    send({ type: "context-report", report: "focus", value });
  };
  scope.listen(document, "molis:surface-focus", event => { inHand = (event as CustomEvent).detail; sayFocus(); });
  scope.listen(document, "molis:surface-landing", event => {
    landing = event.target instanceof Element ? event.target : null;
    send({ type: "context-report", report: "landing", value: (event as CustomEvent).detail });
  });
  scope.listen(document, "molis:context-tools", event => {
    tools = event.target instanceof Element ? event.target : null;
    send({ type: "context-report", report: "tools", value: (event as CustomEvent).detail });
  });
  const put = (asked: SurfacePut | { link: CarriedLink }, { x, y }: { readonly x: number; readonly y: number }) => {
    const credential = takeCredential?.();
    send({ type: "context-put", ...asked, x, y, ...(credential ? { credential } : {}) });
  };
  const carried = reportCarry(step => {
    if (step.phase === "put") { put({ link: step.link! }, step.at!); return; }
    if (inHand && carriesWords(step)) sayFocus();
    const credential = step.phase === "start" ? takeCredential?.() : undefined;
    send({ type: "context-carry", step, ...(credential ? { credential } : {}) });
  }, scope.signal, (start, editor) => inHand ? playToEditor(start, editor) : null,
    target => { const row = recordRowAt(target, rows); return row && !row.control ? { ...row, more: pickedWith(row.element, rows!) } : null; },
    id => [...document.querySelectorAll<HTMLElement>(rows!.selector)].find(row => row.dataset[rows!.idDataset] === id) ?? null, origin);
  // The keyboard's way (DESIGN: every drag has one): M on the row itself asks where it can go. A page that uses the key keeps it.
  const under = (from: Element) => { const { left: x, bottom: y } = from.getBoundingClientRect(); return { x, y }; };
  scope.listen(window, "keydown", event => {
    const key = event as KeyboardEvent;
    if (key.key.toLowerCase() !== "m" || key.metaKey || key.ctrlKey || key.altKey || key.shiftKey || key.repeat || key.isComposing || key.defaultPrevented) return;
    const row = rowWithFocus(key.target, rows);
    if (!row) return;
    key.preventDefault();
    put({ items: [{ id: row.id, title: row.title }, ...pickedWith(row.element, rows!)] }, under(row.element));
  });
  scope.listen(document, SURFACE_PUT_EVENT, event => {
    const { items, to } = (event as CustomEvent<SurfacePut>).detail;
    if (event.target instanceof Element) put({ items, to }, under(event.target));
  });
  // Files from another app: a page that wants them takes them. Of the rest the workbench is told, a few times a second while they are over it.
  const files = filesFromOutside(scope.signal), outside = (event: DragEvent) => event.isTrusted && files(event);
  let told = 0;
  scope.listen(window, "dragover", event => {
    const { dataTransfer, clientX: x, clientY: y } = event as DragEvent;
    if (!outside(event as DragEvent)) return;
    if (!event.defaultPrevented && !fileField(event.target)) { event.preventDefault(); dataTransfer!.dropEffect = "copy"; }
    if (event.timeStamp - told < 200) return;
    told = event.timeStamp;
    send({ type: "context-files", x, y });
  });
  scope.listen(window, "drop", event => {
    const { dataTransfer, clientX: x, clientY: y } = event as DragEvent, files = filesOf(dataTransfer);
    if (event.defaultPrevented || fileField(event.target) || !files.length || !outside(event as DragEvent)) return;
    event.preventDefault();
    send({ type: "context-files", files, x, y });
  });
  const invoke = (choice: string, operation: "prepare" | "run") => rpc(id => send({ type: "context-call", id, choice, operation }));
  scope.listen(port, "message", event => {
    const message = (event as MessageEvent<ContextDown>).data;
    if (message.type === "context-return") { if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true }); returnFocus = null; }
    else if (message.type === "context-choice") {
      const detail = { ...message.value, prepare: () => invoke(message.choice, "prepare") as ReturnType<ContextActionChosen["prepare"]>,
        ...(message.runnable ? { run: () => invoke(message.choice, "run") } : {}) };
      const chosen = new CustomEvent("molis:assistant-context-action-chosen", { cancelable: true, detail });
      window.dispatchEvent(chosen);
      send({ type: "context-taken", choice: message.choice, taken: chosen.defaultPrevented });
    } else if (message.type === "context-tool") (tools ?? root).dispatchEvent(new CustomEvent("molis:context-tool-invoke", { bubbles: true, detail: message.value }));
    else if (message.type === "context-edge") carried.edge();
    else if (message.type === "context-flash") landing?.dispatchEvent(new CustomEvent("molis:surface-landing-flash"));
    else if (message.type === "context-landing-at") {
      const { id, point } = message;
      let said = false;
      const answer: SurfaceLandingAt["answer"] = (value, refused) => {
        if (said || !point) return;
        said = true;
        send({ type: "context-landing-answer", id, value, ...(refused === undefined ? {} : { refused }) });
      };
      const under = (point && document.elementFromPoint(point.x, point.y)) || root;
      const asking = new CustomEvent<SurfaceLandingAt>(SURFACE_LANDING_AT_EVENT, { bubbles: true, cancelable: true, detail: { point, answer } });
      // A page that will answer later says so by taking the event.
      if (under.dispatchEvent(asking)) answer(null);
    }
    else if (message.type === "context-effect") window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: message.value }));
    else if (message.type === "context-placement") window.dispatchEvent(new CustomEvent("molis:placement-changed", { detail: message.value }));
    else if (message.type === "context-placement-flush") {
      const settle: unknown[] = [];
      window.dispatchEvent(new CustomEvent("molis:placement-flush", { detail: { mode: message.mode, object: message.object, settle } }));
      if (!settle.length) { send({ type: "context-placement-flushed", id: message.id }); return; }
      void Promise.all(settle).then(
        () => { if (scope.alive) send({ type: "context-placement-flushed", id: message.id }); },
        (error: unknown) => { if (scope.alive) send({ type: "context-placement-flushed", id: message.id, error: errorMessage(error) }); },
      );
    }
  });
}

function plainCharacterRunDetail(value: unknown): { character_id: string; title?: string; task?: string; workspace_id?: string; skill_ids?: string[] } | null {
  const input = plainRecord(value);
  if (!input || typeof input.character_id !== "string" || !input.character_id) return null;
  return {
    character_id: input.character_id,
    ...(typeof input.title === "string" ? { title: input.title } : {}),
    ...(typeof input.task === "string" ? { task: input.task } : {}),
    ...(typeof input.workspace_id === "string" ? { workspace_id: input.workspace_id } : {}),
    ...(Array.isArray(input.skill_ids) ? { skill_ids: input.skill_ids.filter((item): item is string => typeof item === "string") } : {}),
  };
}

/**
 * Mirrors an isolated main-workbench surface's `data-character-run-target` declaration onto its parent container
 * and relays `molis-work:character-run-open` announcements across the `MessagePort` as plain sanitized data (M6, 129-2).
 */
export function pageCharacterRun(port: MessagePort, scope: FrameScope, root: HTMLElement, enabled: boolean): (active: boolean) => void {
  if (!enabled) return () => {};
  scope.own(() => { root.removeAttribute("data-character-run-target"); });
  scope.listen(window, "molis-work:character-run-open", event => {
    if (!scope.alive || !root.isConnected || !root.hasAttribute("data-character-run-target") || event.defaultPrevented) return;
    if (document.querySelector("[data-character-run-target]") !== root) return;
    const detail = plainCharacterRunDetail((event as CustomEvent).detail);
    if (!detail) return;
    if (event.cancelable) event.preventDefault();
    port.postMessage({ type: "character-run-open", detail });
  });
  return (active: boolean) => {
    if (!scope.alive || !root.isConnected) return;
    if (active === true) root.setAttribute("data-character-run-target", "");
    else root.removeAttribute("data-character-run-target");
  };
}
