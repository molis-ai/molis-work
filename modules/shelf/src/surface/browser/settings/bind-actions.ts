import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { bindDragReorder } from "../dom.js";
import { fresh, invoke, refreshSettings, save, say, showSettingsLoadError, type Settings, type SettingsPage } from "./save.js";

const uiText = globalThis.t;
function bindActionRow(page: SettingsPage, scope: ParentNode, row: HTMLElement, reload: () => Promise<void>): void {
  const slot = row.dataset.shelfActionSlot ?? "";
  const current = async (): Promise<Settings | null> => {
    if (page.settings) return page.settings;
    try { return await refreshSettings(page, scope); }
    catch (error) {
      showSettingsLoadError(scope, error, () => { refreshSettings(page, scope).catch((err) => showSettingsLoadError(scope, err)); });
      return null;
    }
  };
  const change = async (patch: Parameters<typeof save>[2]) => {
    let saved: Settings;
    try { saved = await save(page, scope, patch, row); }
    catch { return; }
    page.settings = saved;
    try { await reload(); }
    catch (error) { showSettingsLoadError(scope, error, reload); }
  };
  row.querySelector("[data-shelf-action-visible]")?.addEventListener("click", async () => {
    const settings = await current();
    if (!settings) return;
    const hidden = new Set(settings.hidden_actions || []);
    if (hidden.has(slot)) hidden.delete(slot); else hidden.add(slot);
    await change({ hidden_actions: [...hidden] });
  });
  row.querySelectorAll<HTMLElement>("[data-shelf-action-move]").forEach((button) => {
    button.addEventListener("click", async () => {
      const settings = await current();
      if (!settings) return;
      const order = [...(settings.action_order || [])];
      const index = order.indexOf(slot);
      const next = button.dataset.shelfActionMove === "up" ? index - 1 : index + 1;
      if (index < 0 || next < 0 || next >= order.length) return;
      order.splice(next, 0, ...order.splice(index, 1));
      await change({ action_order: order });
    });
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
      try { saved = await save(page, scope, { action_order: order }, list); }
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
      say(scope, "[data-shelf-sample-error]");
      sample.textContent = uiText.text("shelf.settings.sample-back");
    } catch (error) {
      say(scope, "[data-shelf-sample-error]", error);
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
    line('[data-shelf-permission="accessibility"]', status.accessibility ? uiText.text("shelf.settings.accessibility-on") : uiText.text("shelf.settings.accessibility-off"));
    if (status.clipboard_readable === false) line('[data-shelf-permission="clipboard"]', uiText.text("shelf.settings.clipboard-blocked"));
    if (Array.isArray(status.browsers)) line('[data-shelf-permission="browsers"]', status.browsers.length ? uiText.text("shelf.settings.browsers-found", { browsers: listArg(status.browsers) }) : uiText.text("shelf.settings.browsers-none"));
  }).catch(() => undefined);
}
