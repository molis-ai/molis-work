import type { EffectiveSetting, SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import {
  SHELF_PREFERENCE_FIELDS,
  type ShelfDeviceSettings,
  type ShelfHotKeyChord,
  type ShelfHotKeys,
  type ShelfHotKeySlot,
  type ShelfPanelKeyChord,
  type ShelfPanelKeySlot,
  type ShelfPreferenceKey,
  type ShelfSettingsPatch,
} from "../../../contract.js";
import { applyDeviceValues, deviceChange } from "../dom.js";
import type { ShelfHost } from "../model.js";

const uiText = globalThis.t;

interface HotkeyTables {
  readonly codes: Readonly<Record<string, number>>;
  readonly names: Readonly<Record<number, string>>;
  readonly modifierCodes: readonly string[];
  readonly defaults: ShelfHotKeys;
  readonly control: number;
  readonly option: number;
  readonly shift: number;
  readonly cmd: number;
}
declare global {
  var molisShelfSettingsBridge: {
    invoke(name: "shelf_hotkey_status" | "shelf_setup_status"): Promise<unknown>;
    /** No desktop returns undefined. A failed host bridge returns null. */
    refreshPreferences(): Promise<boolean | null | undefined>;
  } | undefined;
}

export type Settings = ShelfDeviceSettings;
export type Chord = ShelfHotKeyChord;
interface Recording { readonly row: HTMLElement; readonly root: ParentNode; readonly panel?: boolean }

export interface SettingsPage {
  readonly api: string;
  readonly scope: ShelfHost["scope"];
  readonly tables: HotkeyTables;
  settings: Settings | null;
  readonly preferences: Map<string, EffectiveSetting>;
  recording: Recording | null;
}

const plain = (code: string, meta = false): ShelfPanelKeyChord => ({ code, meta, ctrl: false, alt: false, shift: false });
const PANEL_DEFAULTS: Readonly<Record<ShelfPanelKeySlot, ShelfPanelKeyChord>> = {
  hide: plain("Escape"), paste: plain("KeyV", true), copy: plain("KeyC", true), delete: plain("Backspace"),
};

function chordFromEvent(page: SettingsPage, event: KeyboardEvent): Chord | null {
  const { tables } = page;
  if (tables.modifierCodes.includes(event.code)) return null;
  const keyCode = tables.codes[event.code];
  if (keyCode == null) return null;
  let mods = 0;
  if (event.ctrlKey) mods |= tables.control;
  if (event.altKey) mods |= tables.option;
  if (event.shiftKey) mods |= tables.shift;
  if (event.metaKey) mods |= tables.cmd;
  return { key_code: keyCode, carbon_modifiers: mods };
}

function labelOf(page: SettingsPage, chord: Chord): string {
  const { tables } = page;
  const mods = chord.carbon_modifiers;
  return (mods & tables.control ? "⌃" : "") + (mods & tables.option ? "⌥" : "") + (mods & tables.shift ? "⇧" : "") + (mods & tables.cmd ? "⌘" : "")
    + (tables.names[chord.key_code] || "Key" + chord.key_code);
}

const sameChord = (left: Chord | undefined, right: Chord | undefined): boolean =>
  Boolean(left && right) && left?.key_code === right?.key_code && left?.carbon_modifiers === right?.carbon_modifiers;

function panelLabel(chord: ShelfPanelKeyChord): string {
  const label = (chord.ctrl ? "⌃" : "") + (chord.alt ? "⌥" : "") + (chord.shift ? "⇧" : "") + (chord.meta ? "⌘" : "");
  const { code } = chord;
  if (code === "Escape") return label + "Esc";
  if (code === "Backspace") return label + "⌫";
  if (code === "Delete") return label + "⌦";
  if (code === "Enter") return label + "↩";
  if (code.startsWith("Key")) return label + code.slice(3);
  if (code.startsWith("Digit")) return label + code.slice(5);
  return label + code;
}

const samePanel = (left: ShelfPanelKeyChord | undefined, right: ShelfPanelKeyChord | undefined): boolean =>
  Boolean(left && right) && left?.code === right?.code && !!left?.meta === !!right?.meta && !!left?.ctrl === !!right?.ctrl
  && !!left?.alt === !!right?.alt && !!left?.shift === !!right?.shift;

const panelChordOf = (button: HTMLElement): ShelfPanelKeyChord => ({
  code: button.dataset.code ?? "", meta: button.dataset.meta === "true", ctrl: button.dataset.ctrl === "true", alt: button.dataset.alt === "true", shift: button.dataset.shift === "true",
});

/** A control is bound once, however often the block is redrawn. */
export const fresh = (node: HTMLElement): boolean => {
  if (node.dataset.shelfSettingsBound === "1") return false;
  node.dataset.shelfSettingsBound = "1";
  return true;
};

export const invoke = (name: "shelf_hotkey_status" | "shelf_setup_status"): Promise<unknown> =>
  globalThis.molisShelfSettingsBridge?.invoke(name) ?? Promise.resolve(null);

export function say(scope: ParentNode, selector: string, error?: unknown): void {
  const node = scope.querySelector<HTMLElement>(selector);
  if (!node || isAbort(error)) return;
  node.hidden = error === undefined;
  if (node.hidden) node.textContent = "";
  else molisWorkRequest.show(node, error, uiText.text("shelf.settings.save-failed"));
}

function clearSettingsLoadError(scope: ParentNode): void {
  const node = scope.querySelector<HTMLElement>("[data-shelf-settings-error]");
  if (!node) return;
  node.hidden = true;
  node.textContent = "";
}

export function showSettingsLoadError(scope: ParentNode, error: unknown, retry?: () => void): void {
  if (isAbort(error)) return;
  let node = scope.querySelector<HTMLElement>("[data-shelf-settings-error]");
  if (!node) {
    node = document.createElement("p");
    node.className = "shelf-settings-line";
    node.dataset.shelfSettingsError = "";
    node.setAttribute("role", "alert");
    const heading = scope.querySelector(".settings-heading");
    const body = scope.querySelector(".shelf-settings-body");
    if (heading) heading.after(node);
    else if (body) body.before(node);
    else (scope as Element).prepend(node);
  }
  node.hidden = false;
  molisWorkRequest.show(node, error, uiText.text("shelf.settings.load-failed"), retry ? { retry } : undefined);
}

function paintChord(page: SettingsPage, row: HTMLElement, chord: Chord | undefined): void {
  const button = row.querySelector<HTMLElement>("[data-shelf-hotkey-record]");
  const reset = row.querySelector<HTMLElement>("[data-shelf-hotkey-reset]");
  if (!button || !chord) return;
  button.dataset.keyCode = String(chord.key_code);
  button.dataset.carbonModifiers = String(chord.carbon_modifiers);
  button.textContent = labelOf(page, chord);
  button.setAttribute("aria-pressed", "false");
  if (reset) reset.hidden = sameChord(chord, page.tables.defaults[row.dataset.shelfHotkeySlot as ShelfHotKeySlot]);
}

function paintHotkeys(page: SettingsPage, root: ParentNode, hotkeys: Settings["hotkeys"] | undefined): void {
  if (!hotkeys) return;
  root.querySelectorAll<HTMLElement>("[data-shelf-hotkey-slot]").forEach((row) => paintChord(page, row, hotkeys[row.dataset.shelfHotkeySlot as ShelfHotKeySlot]));
}

function paintOccupied(root: ParentNode, status: Record<string, boolean> | null): void {
  root.querySelectorAll<HTMLElement>("[data-shelf-hotkey-slot]").forEach((row) => {
    const caption = row.querySelector<HTMLElement>("[data-shelf-hotkey-caption]");
    if (!caption) return;
    const taken = status?.[row.dataset.shelfHotkeySlot ?? ""] === false;
    caption.textContent = taken ? uiText.text("shelf.settings.hotkey-occupied") : (caption.dataset.caption || caption.textContent);
    caption.toggleAttribute("data-occupied", taken);
  });
}

export function markOccupied(page: SettingsPage, root: ParentNode): void {
  invoke("shelf_hotkey_status").then((status) => {
    if (!page.scope.alive) return;
    paintOccupied(root, status as Record<string, boolean> | null);
  }).catch(() => undefined);
}

function paintPanelKeys(page: SettingsPage, scope: ParentNode): void {
  const keys = page.settings?.panel_keys;
  if (!keys) return;
  scope.querySelectorAll<HTMLElement>("[data-shelf-panel-slot]").forEach((row) => {
    const slot = row.dataset.shelfPanelSlot as ShelfPanelKeySlot;
    const chord = keys[slot];
    const button = row.querySelector<HTMLElement>("[data-shelf-panel-record]");
    const reset = row.querySelector<HTMLElement>("[data-shelf-panel-reset]");
    if (!button || !chord) return;
    Object.assign(button.dataset, { code: chord.code, meta: String(Boolean(chord.meta)), ctrl: String(Boolean(chord.ctrl)), alt: String(Boolean(chord.alt)), shift: String(Boolean(chord.shift)) });
    button.textContent = panelLabel(chord);
    button.setAttribute("aria-pressed", "false");
    if (reset) reset.hidden = samePanel(chord, PANEL_DEFAULTS[slot]);
  });
}

function stopRecording(page: SettingsPage): void {
  const { recording } = page;
  if (!recording) return;
  page.recording = null;
  recording.row.classList.remove("is-recording");
  const button = recording.row.querySelector<HTMLElement>(recording.panel ? "[data-shelf-panel-record]" : "[data-shelf-hotkey-record]");
  if (!button) return;
  button.setAttribute("aria-pressed", "false");
  button.textContent = recording.panel
    ? panelLabel(panelChordOf(button))
    : labelOf(page, { key_code: Number(button.dataset.keyCode), carbon_modifiers: Number(button.dataset.carbonModifiers) });
}

function startRecording(page: SettingsPage, row: HTMLElement, scope: ParentNode, record: HTMLElement, panel: boolean): void {
  if (page.recording?.row === row) { stopRecording(page); return; }
  stopRecording(page);
  page.recording = panel ? { row, root: scope, panel: true } : { row, root: scope };
  row.classList.add("is-recording");
  record.setAttribute("aria-pressed", "true");
  record.textContent = uiText.text("shelf.settings.hotkey-recording");
  record.focus();
}

/** A change to the action bar is worked out from the bar as it is kept now: written from what this page once read, it would undo another page's. */
export type SettingsChange = ShelfSettingsPatch | ((now: Settings) => ShelfSettingsPatch);

async function readBar(page: SettingsPage): Promise<Settings> {
  const answer = await molisWorkRequest<SettingsValues>(page.api + "/preferences/read", { method: "POST", body: { keys: ["shelf.action_bar"] }, scope: page.scope, fallback: uiText.text("shelf.settings.save-failed") });
  for (const item of answer.values) page.preferences.set(item.key, item);
  return page.settings = applyDeviceValues(page.settings!, answer);
}

/** Desktop refresh happens after the write is durable. A failed refresh must not roll back the displayed preference or repeat the write. */
async function applyToDesktop(page: SettingsPage, root: ParentNode): Promise<void> {
  if (!page.scope.alive) return;
  const notice = root.querySelector<HTMLElement>("[data-shelf-apply-error]");
  const applied = await globalThis.molisShelfSettingsBridge?.refreshPreferences().catch(() => false);
  if (!page.scope.alive) return;
  if (applied === false || applied === null) {
    if (notice) {
      notice.hidden = false;
      molisWorkRequest.show(notice, { recovery: "retry" }, uiText.text("shelf.settings.saved-not-applied"), { retry: () => applyToDesktop(page, root) });
    }
    return;
  }
  if (notice) notice.hidden = true;
  markOccupied(page, root);
}

export async function savePatch(page: SettingsPage, root: ParentNode, change: SettingsChange): Promise<Settings> {
  if (!page.settings) await refreshSettings(page, root);
  const patch = typeof change === "function" ? change(await readBar(page)) : change;
  const [key] = (Object.keys(SHELF_PREFERENCE_FIELDS) as ShelfPreferenceKey[]).filter(name =>
    SHELF_PREFERENCE_FIELDS[name].some(field => Object.hasOwn(patch, field)));
  const before = key && page.preferences.get(key);
  if (!key || before?.state !== "ok") throw new Error(uiText.text("shelf.settings.save-failed"));
  const response = await molisWorkRequest<SettingsValues>(page.api + "/preferences/write", {
    method: "POST",
    body: { key, layer: "personal", expected_revision: before.revision, request_id: crypto.randomUUID(), change: deviceChange(page.settings!, key, patch) },
    scope: page.scope,
    fallback: uiText.text("shelf.settings.save-failed"),
  });
  page.scope.assertCurrent();
  const saved = response.values[0];
  if (saved?.state !== "ok" || saved.key !== key) throw new Error(uiText.text("shelf.settings.save-failed"));
  page.preferences.set(key, saved);
  const body = applyDeviceValues(page.settings!, { values: [saved] });
  page.settings = body;
  paintHotkeys(page, root, body.hotkeys);
  if (patch.hotkeys || patch.drop_wheel_enabled !== undefined) await applyToDesktop(page, root);
  return page.settings;
}

export async function refreshSettings(page: SettingsPage, scope: ParentNode): Promise<Settings> {
  const fallback = uiText.text("shelf.settings.load-failed");
  const read = await Promise.all([
    molisWorkRequest<Settings>(page.api + "/settings", { scope: page.scope, fallback }),
    molisWorkRequest<SettingsValues>(page.api + "/preferences/read", {
      method: "POST",
      body: { keys: Object.keys(SHELF_PREFERENCE_FIELDS) },
      scope: page.scope,
      fallback,
    }),
  ]);
  page.scope.assertCurrent();
  for (const item of read[1].values) page.preferences.set(item.key, item);
  page.settings = applyDeviceValues(read[0], read[1]);
  clearSettingsLoadError(scope);
  paintPanelKeys(page, scope);
  return page.settings;
}

export async function save(page: SettingsPage, scope: ParentNode, patch: SettingsChange, control: Element): Promise<Settings> {
  const block = control.closest(".shelf-settings-block, .mw-settings-section__rows");
  let line = block?.querySelector<HTMLElement>(":scope > [data-shelf-save-error]") ?? null;
  try {
    const body = await savePatch(page, scope, patch);
    if (line) line.hidden = true;
    return body;
  } catch (error) {
    if (block && !line) {
      line = document.createElement("p");
      line.className = "shelf-settings-line";
      line.dataset.shelfSaveError = "";
      line.setAttribute("role", "alert");
      block.append(line);
    }
    if (line && !isAbort(error)) { molisWorkRequest.show(line, error, uiText.text("shelf.settings.save-failed")); line.hidden = false; }
    throw error;
  }
}

export function bindPanelKeys(page: SettingsPage, scope: ParentNode): void {
  scope.querySelectorAll<HTMLElement>("[data-shelf-panel-slot]").forEach((row) => {
    if (!fresh(row)) return;
    const record = row.querySelector<HTMLElement>("[data-shelf-panel-record]");
    const reset = row.querySelector<HTMLElement>("[data-shelf-panel-reset]");
    record?.addEventListener("click", () => startRecording(page, row, scope, record, true));
    reset?.addEventListener("click", async () => {
      const slot = row.dataset.shelfPanelSlot as ShelfPanelKeySlot | undefined;
      if (!slot) return;
      stopRecording(page);
      try { page.settings = await save(page, scope, { panel_keys: { [slot]: PANEL_DEFAULTS[slot] } }, reset); paintPanelKeys(page, scope); }
      catch { /* reported in block */ }
    });
  });
}

export function bindModel(page: SettingsPage, scope: ParentNode, reload: () => Promise<void>): void {
  scope.querySelectorAll<HTMLInputElement>("[data-shelf-model]").forEach((input) => {
    if (!fresh(input)) return;
    let saved = input.value;
    input.addEventListener("change", async () => {
      try {
        input.disabled = true;
        const value = input.value ? JSON.parse(input.value) as [string, string] : null;
        page.settings = await save(page, scope, { model_selection: value ? { provider_id: value[0], model_id: value[1] } : null }, input);
        saved = input.value;
        await reload().catch((error) => say(scope, "[data-shelf-save-error]", error));
      } catch {
        if (saved !== input.value) input.value = saved;
      } finally { input.disabled = false; }
    });
  });
}

export function bindDropWheel(page: SettingsPage, scope: ParentNode): void {
  scope.querySelectorAll<HTMLInputElement>("[data-shelf-drop-wheel]").forEach((input) => {
    if (!fresh(input)) return;
    input.addEventListener("change", async () => {
      const previous = !input.checked;
      input.disabled = true;
      try { input.checked = (await save(page, scope, { drop_wheel_enabled: input.checked }, input)).drop_wheel_enabled === true; }
      catch { input.checked = previous; }
      finally { input.disabled = false; }
    });
  });
}

export function bindHotkeys(page: SettingsPage, scope: ParentNode): void {
  scope.querySelectorAll<HTMLElement>("[data-shelf-hotkey-slot]").forEach((row) => {
    if (!fresh(row)) return;
    const record = row.querySelector<HTMLElement>("[data-shelf-hotkey-record]");
    const reset = row.querySelector<HTMLElement>("[data-shelf-hotkey-reset]");
    record?.addEventListener("click", () => startRecording(page, row, scope, record, false));
    reset?.addEventListener("click", async () => {
      const slot = row.dataset.shelfHotkeySlot as ShelfHotKeySlot | undefined;
      if (!slot || !page.tables.defaults[slot]) return;
      stopRecording(page);
      try { await save(page, scope, { hotkeys: { [slot]: page.tables.defaults[slot] } }, reset); }
      catch { /* reported in block */ }
    });
  });
}

function takeKey(page: SettingsPage, event: KeyboardEvent): void {
  const { recording } = page;
  if (!recording || !recording.row.isConnected) { page.recording = null; return; }
  if (event.repeat) return;
  const bare = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
  if (!recording.panel && event.code === "Escape" && bare) {
    event.preventDefault();
    event.stopPropagation();
    stopRecording(page);
    return;
  }
  const { row, root } = recording;
  if (recording.panel) {
    if (page.tables.modifierCodes.includes(event.code)) return;
    event.preventDefault();
    event.stopPropagation();
    const slot = row.dataset.shelfPanelSlot as ShelfPanelKeySlot;
    const chord = { code: event.code, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey };
    stopRecording(page);
    save(page, root, { panel_keys: { [slot]: chord } }, row)
      .then((body) => { page.settings = body; paintPanelKeys(page, root); })
      .catch(() => paintPanelKeys(page, root));
    return;
  }
  const chord = chordFromEvent(page, event);
  if (!chord) return;
  event.preventDefault();
  event.stopPropagation();
  if (!chord.carbon_modifiers) return;
  const slot = row.dataset.shelfHotkeySlot as ShelfHotKeySlot;
  stopRecording(page);
  save(page, root, { hotkeys: { [slot]: chord } }, row).then((body) => { page.settings = body; }, () => paintHotkeys(page, root, page.settings?.hotkeys));
}

export function installRecorder(page: SettingsPage, onDispose: (cleanup: () => void) => void): void {
  const listener = (event: KeyboardEvent) => takeKey(page, event);
  window.addEventListener("keydown", listener, true);
  onDispose(() => window.removeEventListener("keydown", listener, true));
}

/** Reads the settings again after a write and redraws the action bar rows. An open Shelf follows by itself: the write says so. */
export async function reloadPage(page: SettingsPage, bind: (root: ParentNode) => void, rows: () => string): Promise<void> {
  const scope = document.querySelector<HTMLElement>("[data-shelf-settings]");
  if (!scope) return;
  await refreshSettings(page, scope);
  const list = scope.querySelector<HTMLElement>("[data-shelf-action-list]");
  if (list) list.innerHTML = rows();
  bind(scope);
}
