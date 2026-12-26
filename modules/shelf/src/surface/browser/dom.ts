import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { MATERIAL_PASTED_FIELD_HEADER, type UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { SHELF_PREFERENCE_FIELDS, type ShelfDeviceSettings, type ShelfPreferenceKey, type ShelfSettingsPatch } from "../../contract.js";
import type { ShelfPage, Snapshot } from "./model.js";

const uiText = globalThis.t;

export const escText = escapeHtml;
export const escapeAttr = escapeHtml;

export function bufferToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  return btoa(binary);
}

/** The nearest element of the event's target that matches `selector`. */
export const closest = (event: Event, selector: string): HTMLElement | null => {
  const node = event.target as Element | null;
  return node?.closest?.(selector) as HTMLElement | null ?? null;
};

export function setText(root: ParentNode, selector: string, value: string): void {
  const node = root.querySelector(selector);
  if (node) node.textContent = value;
}

/** Shared drag-reorder wiring for both the action bar and the settings action list. */
export function bindDragReorder(options: {
  container: HTMLElement;
  selector: string;
  listen?: (target: EventTarget, name: string, callback: (event: Event) => void | Promise<void>) => void;
  canStart(row: HTMLElement): boolean;
  initialOrder(row: HTMLElement): string[];
  onStart?(row: HTMLElement): void;
  onDrop(order: string[], restore: () => void): Promise<void> | void;
  onCancel?(restore: () => void): void;
  reflow?(list: HTMLElement, move: () => void): void;
}): void {
  const { container, selector } = options;
  const attach = options.listen ?? ((target, name, cb) => target.addEventListener(name, cb));
  let dragSlot = "";
  let dragOrder: string[] | null = null;
  let list: HTMLElement | null = null;
  let originalNodes: HTMLElement[] | null = null;
  const reset = (restore: boolean): void => {
    const dragged = container.querySelector<HTMLElement>('[data-dragging="1"]');
    if (dragged) delete dragged.dataset.dragging;
    if (restore && list && originalNodes) list.replaceChildren(...originalNodes);
    dragSlot = "";
    dragOrder = null;
    list = null;
    originalNodes = null;
  };
  attach(container, "dragstart", (event) => {
    const row = closest(event, selector);
    const transfer = (event as DragEvent).dataTransfer;
    if (!row || !container.contains(row) || !transfer || !options.canStart(row)) return;
    const slot = row.dataset.shelfActSlot ?? row.dataset.shelfActionSlot ?? "";
    if (!slot) return;
    event.stopPropagation();
    dragSlot = slot;
    list = row.parentElement;
    originalNodes = list ? [...list.children] as HTMLElement[] : null;
    dragOrder = options.initialOrder(row);
    options.onStart?.(row);
    row.dataset.dragging = "1";
    transfer.effectAllowed = "move";
    transfer.setData("application/x-shelf-action", slot);
  });
  attach(container, "dragover", (event) => {
    const transfer = (event as DragEvent).dataTransfer;
    if (!dragSlot || !dragOrder || !transfer) return;
    event.preventDefault();
    event.stopPropagation();
    transfer.dropEffect = "move";
    const target = closest(event, selector);
    const dragged = container.querySelector<HTMLElement>('[data-dragging="1"]');
    if (!target || !container.contains(target) || !dragged || target === dragged) return;
    const from = dragOrder.indexOf(dragSlot);
    const to = dragOrder.indexOf(target.dataset.shelfActSlot ?? target.dataset.shelfActionSlot ?? "");
    if (from < 0 || to < 0 || from === to) return;
    dragOrder.splice(to, 0, ...dragOrder.splice(from, 1));
    const parent = target.parentElement!;
    const move = () => parent.insertBefore(dragged, from < to ? target.nextSibling : target);
    if (options.reflow) options.reflow(parent, move);
    else move();
  });
  attach(container, "drop", async (event) => {
    if (!dragSlot || !dragOrder) return;
    event.preventDefault();
    event.stopPropagation();
    const order = dragOrder;
    const prevList = list;
    const prevNodes = originalNodes;
    const restore = () => { if (prevList && prevNodes) prevList.replaceChildren(...prevNodes); };
    reset(false);
    await options.onDrop(order, restore);
  });
  attach(container, "dragend", () => {
    if (!dragSlot) return;
    const prevList = list;
    const prevNodes = originalNodes;
    reset(false);
    options.onCancel?.(() => { if (prevList && prevNodes) prevList.replaceChildren(...prevNodes); });
  });
}

/** One POST to Shelf's routes (`path` follows the plugin's route). */
export const post = <T = unknown>(page: ShelfPage, path: string, body: Record<string, unknown> = {}, pastedField?: string): Promise<T> =>
  molisWorkRequest<T>(page.api + path, { method: "POST", body, ...(pastedField ? { headers: { [MATERIAL_PASTED_FIELD_HEADER]: pastedField } } : {}), scope: page.lifetime, fallback: uiText.text("shelf.request.shelf-request-failed") });

/** One read of a route as JSON. */
export const read = <T>(page: ShelfPage, path: string, fallback: string, signal?: AbortSignal): Promise<T> =>
  molisWorkRequest<T>(page.api + path, { scope: page.lifetime, fallback, ...(signal ? { signal } : {}) });

/** One read of a copy's file as text, with the answer it came in. A copy in an encoding nobody here knows says so. */
export async function readText(page: ShelfPage, url: string, fallback: string): Promise<{ text: string; response: Response }> {
  const response = await molisWorkRequest<Response>(url, { as: "response", scope: page.lifetime, fallback });
  if (!response.ok) throw new Error(fallback);
  const text = fileText(new Uint8Array(await response.arrayBuffer()));
  if (text === null) throw new Error(uiText.text("shelf.preview.encoding"));
  return { text, response };
}

/** The snapshot a failed job carries in its answer (Shelf keeps the failure as a row), or nothing. */
export const failureSnapshot = (error: unknown): Snapshot | undefined => {
  const body = (error as UiRequestFailure | null)?.body as { snapshot?: Snapshot } | null;
  return body && typeof body === "object" ? body.snapshot : undefined;
};

export const failureCode = (error: unknown): string => (error as UiRequestFailure | null)?.code ?? "";

export interface BatchFailureInfo { readonly batchFailure: true; readonly done: number; readonly error: unknown }
export const batchFailure = (done: number, error: unknown): BatchFailureInfo => ({ batchFailure: true, done, error });
const isBatchFailure = (value: unknown): value is BatchFailureInfo => Boolean(value && typeof value === "object" && "batchFailure" in value);

export function showFailure(target: HTMLElement, failure: unknown): void {
  if (isAbort(failure)) return;
  const fallback = uiText.text("shelf.request.shelf-request-failed");
  if (!isBatchFailure(failure)) { molisWorkRequest.show(target, failure, fallback); return; }
  target.textContent = uiText.text("shelf.clips.done-added-the-rest-could", { done: failure.done });
  const line = document.createElement("span");
  molisWorkRequest.show(line, failure.error, fallback);
  target.append(document.createElement("br"), line);
}

/** The order the person arranged, applied to the bar as it stands now: what came meanwhile follows, what went is left out. */
export const arranged = (order: readonly string[], now: readonly string[]): string[] => [...order.filter(slot => now.includes(slot)), ...now.filter(slot => !order.includes(slot))];

export function deviceChange(current: ShelfDeviceSettings, key: ShelfPreferenceKey, patch: ShelfSettingsPatch) {
  const next: ShelfDeviceSettings = { ...current, ...patch, hotkeys: { ...current.hotkeys, ...patch.hotkeys }, panel_keys: { ...current.panel_keys, ...patch.panel_keys } };
  const fields = SHELF_PREFERENCE_FIELDS[key];
  let value: unknown = fields.length === 1 ? next[fields[0]] : Object.fromEntries(fields.map(field => [field, next[field]]));
  if (key === "shelf.action_bar" && patch.shortcuts) {
    // Words that stand in for a built-in action use its slot.
    const ids = next.shortcuts.filter(action => !action.replaces).map(action => "shortcut:" + action.id);
    const retained = (slot: string) => !slot.startsWith("shortcut:") || ids.includes(slot);
    value = { shortcuts: next.shortcuts, action_order: [...new Set([...next.action_order.filter(retained), ...ids])], hidden_actions: next.hidden_actions.filter(retained) };
  }
  return value == null ? { inherit: true } : { set: value };
}

export function applyDeviceValues(settings: ShelfDeviceSettings, response: SettingsValues): ShelfDeviceSettings {
  const values = { ...settings };
  for (const item of response.values) {
    if (item.state !== "ok" || !Object.hasOwn(SHELF_PREFERENCE_FIELDS, item.key)) continue;
    const fields = SHELF_PREFERENCE_FIELDS[item.key as ShelfPreferenceKey];
    if (fields.length > 1) Object.assign(values, item.value);
    else {
      const inheritedModel = item.key === "shelf.model" && !Object.hasOwn(Object(item.value), "provider_id");
      Object.assign(values, { [fields[0]]: inheritedModel ? null : item.value });
    }
  }
  return values;
}
