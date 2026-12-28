import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { arranged, bindDragReorder } from "../dom.js";
import { fresh, invoke, save, say, showSettingsLoadError, type Settings, type SettingsPage } from "./save.js";

const uiText = globalThis.t;

function bindActionRow(page: SettingsPage, scope: ParentNode, row: HTMLElement, reload: () => Promise<void>): void {
  const slot = row.dataset.shelfActionSlot ?? "";
  const change = async (patch: Parameters<typeof save>[2]) => {
    let saved: Settings;
    try { saved = await save(page, scope, patch, row); }
    catch { return; }
    page.settings = saved;
    try { await reload(); }
    catch (error) { showSettingsLoadError(scope, error, reload); }
  };
  row.querySelector("[data-shelf-action-visible]")?.addEventListener("click", async (event) => {
    const hide = (event.currentTarget as HTMLElement).getAttribute("aria-pressed") === "true";
    await change((now) => ({ hidden_actions: [...now.hidden_actions.filter((entry) => entry !== slot), ...(hide ? [slot] : [])] }));
  });
  row.querySelectorAll<HTMLElement>("[data-shelf-action-move]").forEach((button) => {
    button.addEventListener("click", () => change((now) => {
      const order = [...now.action_order], index = order.indexOf(slot);
      const next = Math.max(0, Math.min(order.length - 1, button.dataset.shelfActionMove === "up" ? index - 1 : index + 1));
      if (index >= 0) order.splice(next, 0, ...order.splice(index, 1));
      return { action_order: order };
    }));
  });
}

function bindActionListDrag(page: SettingsPage, scope: ParentNode, list: HTMLElement, reload: () => Promise<void>): void {
  if (!fresh(list)) return;
  bindDragReorder({
    container: list,
    selector: "[data-shelf-action-slot]",
    canStart: (row) => Boolean(row.dataset.shelfActionSlot),
    initialOrder: () => page.settings
      ? [...page.settings.action_order]
      : ([...list.children] as HTMLElement[]).map((node) => node.dataset.shelfActionSlot ?? "").filter(Boolean),
    reflow: (parent, move) => { if (window.molisReflow) window.molisReflow(parent, move); else move(); },
    onDrop: async (order, restore) => {
      const initialOrder = page.settings?.action_order;
      if (initialOrder && initialOrder.length === order.length && initialOrder.every((slot, index) => slot === order[index])) return;
      let saved: Settings;
      try { saved = await save(page, scope, (now) => ({ action_order: arranged(order, now.action_order) }), list); }
      catch { restore(); return; }
      page.settings = saved;
      try { await reload(); }
      catch (error) { showSettingsLoadError(scope, error, reload); }
    },
    onCancel: (restore) => restore(),
  });
}

export function bindActionRows(page: SettingsPage, scope: ParentNode, reload: () => Promise<void>): void {
  const list = scope.querySelector<HTMLElement>("[data-shelf-action-list]");
  if (list) bindActionListDrag(page, scope, list, reload);
  scope.querySelectorAll<HTMLElement>("[data-shelf-action-slot]").forEach((row) => { if (fresh(row)) bindActionRow(page, scope, row, reload); });
}

export function bindSample(page: SettingsPage, scope: ParentNode): void {
  const sample = scope.querySelector<HTMLButtonElement>("[data-shelf-try-sample]");
  if (!sample || !fresh(sample)) return;
  sample.addEventListener("click", async () => {
    sample.disabled = true;
    try {
      await molisWorkRequest(page.api + "/sample", { method: "POST", body: {}, scope: page.scope });
      if (!page.scope.alive) return;
      say(scope, "[data-shelf-sample-error]");
      sample.textContent = uiText.text("shelf.settings.sample-back");
    } catch (error) {
      if (page.scope.alive) say(scope, "[data-shelf-sample-error]", error);
    } finally {
      sample.disabled = false;
    }
  });
}

interface SetupStatus { accessibility?: boolean; clipboard_readable?: boolean; browsers?: string[] }

export function showPermissions(page: SettingsPage, scope: ParentNode): void {
  invoke("shelf_setup_status").then((raw) => {
    if (!page.scope.alive) return;
    const status = raw as SetupStatus | null;
    if (!status) return;
    const line = (selector: string, text: string) => {
      const node = scope.querySelector(selector);
      if (node && text) node.textContent = text;
    };
    if (typeof status.accessibility === "boolean") line('[data-shelf-permission="accessibility"]', status.accessibility ? uiText.text("shelf.settings.accessibility-on") : uiText.text("shelf.settings.accessibility-off"));
    if (status.clipboard_readable === false) line('[data-shelf-permission="clipboard"]', uiText.text("shelf.settings.clipboard-blocked"));
    if (Array.isArray(status.browsers)) line('[data-shelf-permission="browsers"]', status.browsers.length ? uiText.text("shelf.settings.browsers-found", { browsers: listArg(status.browsers) }) : uiText.text("shelf.settings.browsers-none"));
  }).catch(() => undefined);
}
