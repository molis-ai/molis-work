import type { ContextActionChosen } from "@molis-ai/molis-work-contracts/services/contextual";
import { shortcutKeyboardEventInit } from "./navigation.js";
import type { FrameScope } from "./types.js";

type Report = "focus" | "landing" | "tools";
export type ContextUp = { type: "context-key" } | { type: "context-report"; report: Report; value: unknown }
  | { type: "context-unreadable"; itemId: unknown }
  | { type: "context-taken"; choice: string; taken: boolean }
  | { type: "context-call"; choice: string; id: number; operation: "prepare" | "run" }
  | { type: "context-placement-flushed"; id: number; error?: string };
export type ContextDown = { type: "context-choice"; choice: string; value: Omit<ContextActionChosen, "prepare" | "run" | "handled">; runnable: boolean }
  | { type: "context-result"; id: number; value?: unknown; error?: string }
  | { type: "context-tool"; value: unknown } | { type: "context-flash" } | { type: "context-return" }
  | { type: "context-effect" | "context-placement"; value: unknown }
  | { type: "context-placement-flush"; id: number; mode: string; object: Record<string, unknown> };

/**
 * Only a plain, serializable object crosses this channel, copied as data. Its size is the page's own (决定 91): a long selection
 * reaches the context bar whole. The server validates its semantic shape.
 */
function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function focusInParent(value: Record<string, unknown>, frame: HTMLIFrameElement): void {
  const screen = record(value.screen), rect = record(screen?.rect);
  if (!rect) return;
  const box = frame.getBoundingClientRect();
  const number = (key: string, max: number) => typeof rect[key] === "number" && Number.isFinite(rect[key]) ? Math.max(0, Math.min(max, rect[key])) : 0;
  const left = box.left + number("left", box.width), top = box.top + number("top", box.height);
  // SurfaceScreenAnchor carries four edges. A text selection need not include DOMRect's width or height.
  const right = Math.max(left, box.left + number("right", box.width));
  const bottom = Math.max(top, box.top + number("bottom", box.height));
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
  options?: { readonly canFlushPlacement?: () => boolean },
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
    setTimeout(() => { if (scope.alive && scope.visible && document.activeElement === frame) send({type: "context-return"}); }, 0);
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
  scope.listen(window, "molis:assistant-effect", event => send({ type: "context-effect", value: (event as CustomEvent).detail }));
  scope.listen(window, "molis:placement-changed", event => send({ type: "context-placement", value: (event as CustomEvent).detail }));
  scope.listen(window, "molis:placement-flush", event => {
    if (!scope.alive || !root.isConnected) return;
    if (options?.canFlushPlacement && !options.canFlushPlacement()) return;
    const detail = (event as CustomEvent<{ mode?: unknown; object?: unknown; settle?: Promise<unknown>[] }>).detail;
    if (!detail || typeof detail.mode !== "string" || !Array.isArray(detail.settle)) return;
    const object = record(detail.object);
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
      if (message.error) pending.reject(new Error(message.error));
      else pending.resolve();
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
      const value = record(message.value);
      if (value) { value.plugin_id = pluginId; delete value.place; delete value.side_tab; delete value.pane_id; }
      if (message.report === "focus") {
        if (value) focusInParent(value, frame);
        root.dispatchEvent(new CustomEvent("molis:surface-focus", { bubbles: true, detail: value }));
      } else if (message.report === "landing") root.dispatchEvent(new CustomEvent("molis:surface-landing", { bubbles: true, detail: value }));
      else if (message.report === "tools") root.dispatchEvent(new CustomEvent("molis:context-tools", { bubbles: true, detail: value }));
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

function plainCharacterRunDetail(value: unknown): { character_id: string; title?: string; task?: string; workspace_id?: string; skill_ids?: string[] } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (typeof input.character_id !== "string" || !input.character_id) return null;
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
