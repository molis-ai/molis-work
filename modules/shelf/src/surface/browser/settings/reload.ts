import type {} from "@molis-ai/molis-work-plugin-sdk";
import { SHELF_BUTTONS } from "../../../buttons.js";
import { refreshSettings } from "./save.js";
import type { SettingsPage } from "./types.js";

const uiText = globalThis.t;
const shortcutIdFromSlot = (slot: string): string | null => slot.startsWith("shortcut:") ? slot.slice("shortcut:".length) : null;
/** A built-in button's title, from the full key its table entry names. */
const label = (ref: { readonly key: string }) => uiText.text(ref.key);

function buildActionList(page: SettingsPage, list: HTMLElement): void {
  const settings = page.settings;
  if (!settings) return;
  const rows: HTMLLIElement[] = [];
  for (const slot of settings.action_order) {
    const shortcutId = shortcutIdFromSlot(slot);
    const action = shortcutId ? settings.shortcuts.find((entry) => entry.id === shortcutId) : undefined;
    const builtIn = shortcutId ? undefined : SHELF_BUTTONS.find(entry => entry.recipe === slot);
    const title = shortcutId ? action?.name : builtIn && label(builtIn.label);
    if (title === undefined) continue;
    const hidden = settings.hidden_actions.includes(slot);
    const li = document.createElement("li");
    li.className = "shelf-action-row";
    li.dataset.shelfActionSlot = slot;
    li.draggable = true;
    const grip = document.createElement("span");
    grip.className = "shelf-act-grip";
    grip.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "shelf-action-name";
    name.textContent = title;
    li.append(grip, name);
    if (action) {
      const tag = document.createElement("span");
      tag.className = "shelf-action-tag";
      tag.textContent = uiText.text("shelf.settings-ui.my-actions");
      li.append(tag);
    }
    const ops = document.createElement("span");
    ops.className = "shelf-action-ops";
    const button = (label: string, attrs: Record<string, string>, extraClass = ""): HTMLButtonElement => {
      const node = document.createElement("button");
      node.type = "button";
      node.className = extraClass ? `shelf-paper quiet ${extraClass}` : "shelf-paper quiet";
      node.textContent = label;
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
      return node;
    };
    ops.append(
      button("↑", { "data-shelf-action-move": "up", "aria-label": uiText.text("shelf.settings-ui.move-up") }),
      button("↓", { "data-shelf-action-move": "down", "aria-label": uiText.text("shelf.settings-ui.move-down") }),
      button(uiText.text(hidden ? "shelf.settings-ui.hidden" : "shelf.settings-ui.bar"), { "data-shelf-action-visible": "", "aria-pressed": String(!hidden) }),
    );
    if (action) {
      ops.append(
        button(uiText.text("shelf.settings-ui.edit"), { "data-shelf-action-edit": "" }),
        button(uiText.text("shelf.settings-ui.delete"), { "data-shelf-action-delete": "" }, "is-danger"),
      );
    }
    li.append(ops);
    rows.push(li);
  }
  list.replaceChildren(...rows);
}

/** Refreshes the action bar rows and notifies any open Shelf panel after a setting write. */
export async function reloadPage(page: SettingsPage, bind: (root: ParentNode) => void): Promise<void> {
  const scope = document.querySelector<HTMLElement>("[data-shelf-settings]");
  if (!scope) return;
  await refreshSettings(page, scope);
  const list = scope.querySelector<HTMLElement>("[data-shelf-action-list]");
  if (list) buildActionList(page, list);
  const form = scope.querySelector<HTMLFormElement>("[data-shelf-shortcut-form]");
  if (form) {
    form.reset();
    const idField = form.querySelector<HTMLInputElement>("[data-shelf-shortcut-id]");
    if (idField) idField.value = "";
  }
  bind(scope);
  globalThis.molisShelfSettingsBridge?.notifyRefresh();
}
