import { DEFAULT_SHORTCUT_KINDS } from "./contract.js";
import { shelfErrors, type ShelfFailure } from "./errors.js";
import type {
  ShelfModelSelection,
  ShelfDeviceSettings,
  ShelfHotKeys,
  ShelfItemKind,
  ShelfPanelKeyChord,
  ShelfPanelKeys,
  ShelfPanelKeySlot,
  ShelfSettingsPatch,
  ShelfShortcutAction,
} from "./contract.js";
import { defaultShelfHotKeys, normalizeHotKeys, parseHotkeysPatch, SHELF_HOTKEY_SLOTS } from "./hotkeys.js";
import { SHELF_BUTTONS } from "./buttons.js";
import { newId } from "./ids.js";

export const SHORTCUT_PREFIX = "shortcut:";

export const SHELF_PANEL_KEY_SLOTS = ["hide", "paste", "copy", "delete"] as const satisfies readonly ShelfPanelKeySlot[];

/** DropAgent's in-panel keys: Esc hides, ⌘V shelves, ⌘C copies, ⌫ removes. */
const PANEL_KEY_DEFAULTS: ShelfPanelKeys = {
  hide: { code: "Escape", meta: false, ctrl: false, alt: false, shift: false },
  paste: { code: "KeyV", meta: true, ctrl: false, alt: false, shift: false },
  copy: { code: "KeyC", meta: true, ctrl: false, alt: false, shift: false },
  delete: { code: "Backspace", meta: false, ctrl: false, alt: false, shift: false },
};

export function defaultPanelKeys(): ShelfPanelKeys {
  return { ...PANEL_KEY_DEFAULTS };
}

export function defaultPanelKey(slot: ShelfPanelKeySlot): ShelfPanelKeyChord {
  return PANEL_KEY_DEFAULTS[slot];
}

export function panelKeyLabel(chord: ShelfPanelKeyChord): string {
  let label = "";
  if (chord.ctrl) label += "⌃";
  if (chord.alt) label += "⌥";
  if (chord.shift) label += "⇧";
  if (chord.meta) label += "⌘";
  return label + panelKeyName(chord.code);
}

export function panelKeysEqual(left: ShelfPanelKeyChord, right: ShelfPanelKeyChord): boolean {
  return left.code === right.code
    && left.meta === right.meta
    && left.ctrl === right.ctrl
    && left.alt === right.alt
    && left.shift === right.shift;
}

function panelKeyName(code: string): string {
  if (code === "Escape") return "Esc";
  if (code === "Backspace") return "⌫";
  if (code === "Delete") return "⌦";
  if (code === "Space") return "Space";
  if (code === "Enter") return "↩";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  return code;
}

function parsePanelKey(raw: unknown): ShelfPanelKeyChord | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const code = String(record.code ?? "").trim();
  if (!code || code.length > 24) return null;
  return {
    code,
    meta: record.meta === true,
    ctrl: record.ctrl === true,
    alt: record.alt === true,
    shift: record.shift === true,
  };
}

function normalizePanelKeys(raw: unknown): ShelfPanelKeys {
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const keys = { ...PANEL_KEY_DEFAULTS } as Record<ShelfPanelKeySlot, ShelfPanelKeyChord>;
  for (const slot of SHELF_PANEL_KEY_SLOTS) {
    const parsed = parsePanelKey(record[slot]);
    if (parsed) keys[slot] = parsed;
  }
  return keys;
}

function parsePanelKeysPatch(raw: unknown): { ok: Partial<ShelfPanelKeys> } | { error: ShelfFailure } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: shelfErrors.invalid("Invalid panel key map", { key: "common.error.invalid" }) };
  const record = raw as Record<string, unknown>;
  const patch: Record<string, ShelfPanelKeyChord> = {};
  for (const slot of SHELF_PANEL_KEY_SLOTS) {
    if (!(slot in record)) continue;
    const parsed = parsePanelKey(record[slot]);
    if (!parsed) return { error: shelfErrors.invalid("Invalid panel key", { key: "workbench.shelf.error.hotkey-invalid" }) };
    patch[slot] = parsed;
  }
  return { ok: patch as Partial<ShelfPanelKeys> };
}

const ITEM_KINDS: readonly ShelfItemKind[] = [
  "pdf", "image", "text", "markdown", "url", "website", "file", "folder",
];

/** Default action bar: the recipes, in DropAgent's order. */
export function defaultActionOrder(): string[] {
  return SHELF_BUTTONS.map(button => button.recipe);
}

export function defaultShelfDeviceSettings(): ShelfDeviceSettings {
  return {
    drop_wheel_enabled: true,
    hotkeys: defaultShelfHotKeys(),
    panel_keys: defaultPanelKeys(),
    model_selection: null,
    shortcuts: [],
    action_order: defaultActionOrder(),
    hidden_actions: [],
  };
}

export function normalizeShelfSettings(raw: unknown): ShelfDeviceSettings {
  const record = raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const shortcuts = normalizeShortcuts(record.shortcuts);
  return {
    drop_wheel_enabled: record.drop_wheel_enabled !== false,
    hotkeys: normalizeHotKeys(record.hotkeys),
    panel_keys: normalizePanelKeys(record.panel_keys),
    model_selection: parseModelSelection(record.model_selection),
    shortcuts,
    action_order: normalizeOrder(record.action_order, shortcuts),
    hidden_actions: normalizeStrings(record.hidden_actions),
  };
}

/**
 * Whether stored settings have the current shape: every field and key slot, nothing else, each passing the checks a
 * write passes. Only the shape: a recipe slot this build no longer offers is not a format change, and
 * normalizeShelfSettings still settles it on read.
 */
export function isCurrentShelfSettings(raw: unknown): raw is ShelfDeviceSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const record = raw as Record<string, unknown>;
  const exactly = (value: unknown, keys: readonly string[]) => Boolean(value) && typeof value === "object"
    && Object.keys(value as object).length === keys.length && keys.every(key => Object.hasOwn(value as object, key));
  const texts = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === "string");
  return exactly(record, Object.keys(defaultShelfDeviceSettings()))
    && exactly(record.hotkeys, SHELF_HOTKEY_SLOTS) && exactly(record.panel_keys, SHELF_PANEL_KEY_SLOTS)
    && texts(record.action_order) && texts(record.hidden_actions)
    && "ok" in parseSettingsWriteBody(record);
}

export function mergeShelfSettings(current: ShelfDeviceSettings, patch: ShelfSettingsPatch): ShelfDeviceSettings {
  const shortcuts = patch.shortcuts ?? current.shortcuts;
  return {
    drop_wheel_enabled: patch.drop_wheel_enabled ?? current.drop_wheel_enabled,
    hotkeys: {
      toggle: patch.hotkeys?.toggle ?? current.hotkeys.toggle,
      capture: patch.hotkeys?.capture ?? current.hotkeys.capture,
      files: patch.hotkeys?.files ?? current.hotkeys.files,
    },
    panel_keys: { ...current.panel_keys, ...patch.panel_keys },
    model_selection: patch.model_selection === undefined ? current.model_selection ?? null : patch.model_selection,
    shortcuts,
    action_order: patch.action_order ?? current.action_order,
    hidden_actions: patch.hidden_actions ?? current.hidden_actions,
  };
}

export function parseSettingsWriteBody(body: unknown): { ok: ShelfSettingsPatch } | { error: ShelfFailure } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: shelfErrors.invalid("Empty Shelf settings patch", { key: "workbench.shelf.error.settings-empty" }) };
  }
  const record = body as Record<string, unknown>;
  const patch: {
    drop_wheel_enabled?: boolean;
    hotkeys?: Partial<ShelfHotKeys>;
    panel_keys?: Partial<ShelfPanelKeys>;
    model_selection?: ShelfModelSelection | null;
    shortcuts?: readonly ShelfShortcutAction[];
    action_order?: readonly string[];
    hidden_actions?: readonly string[];
  } = {};
  if ("drop_wheel_enabled" in record) {
    if (typeof record.drop_wheel_enabled !== "boolean") {
      return { error: shelfErrors.invalid("Drop wheel toggle is not a boolean", { key: "common.error.invalid" }) };
    }
    patch.drop_wheel_enabled = record.drop_wheel_enabled;
  }
  if ("hotkeys" in record) {
    const parsed = parseHotkeysPatch(record.hotkeys);
    if ("error" in parsed) return parsed;
    patch.hotkeys = parsed.ok;
  }
  if ("panel_keys" in record) {
    const parsed = parsePanelKeysPatch(record.panel_keys);
    if ("error" in parsed) return parsed;
    patch.panel_keys = parsed.ok;
  }
  if ("model_selection" in record) {
    const selection = parseModelSelection(record.model_selection);
    if (record.model_selection !== null && !selection) return { error: shelfErrors.invalid("Invalid model selection", { key: "workbench.shelf.error.model-invalid" }) };
    patch.model_selection = selection;
  }
  if ("shortcuts" in record) {
    const parsed = parseShortcuts(record.shortcuts);
    if ("error" in parsed) return parsed;
    patch.shortcuts = parsed.ok;
  }
  if ("action_order" in record) {
    if (!Array.isArray(record.action_order)) return { error: shelfErrors.invalid("Invalid action order", { key: "common.error.invalid" }) };
    patch.action_order = normalizeStrings(record.action_order);
  }
  if ("hidden_actions" in record) {
    if (!Array.isArray(record.hidden_actions)) return { error: shelfErrors.invalid("Invalid hidden actions", { key: "common.error.invalid" }) };
    patch.hidden_actions = normalizeStrings(record.hidden_actions);
  }
  if (!Object.keys(patch).length) return { error: shelfErrors.invalid("Empty Shelf settings patch", { key: "workbench.shelf.error.settings-empty" }) };
  return { ok: patch };
}

export function shortcutSlotId(id: string): string {
  return `${SHORTCUT_PREFIX}${id}`;
}

export function shortcutIdFromSlot(slot: string): string | null {
  if (!slot.startsWith(SHORTCUT_PREFIX)) return null;
  const id = slot.slice(SHORTCUT_PREFIX.length);
  return id || null;
}

/** `报价.pdf` + 「摘要」 → `报价-摘要.md`, DropAgent's shortcut output name. */
export function shortcutOutputName(sourceName: string, actionName: string): string {
  const base = sourceName.replace(/\.[^.]+$/u, "") || "output";
  const action = actionName.replace(/[\\/:*?"<>|]/gu, "").trim() || "动作";
  return `${base}-${action}.md`;
}

function normalizeStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const value = String(entry ?? "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function normalizeOrder(raw: unknown, shortcuts: readonly ShelfShortcutAction[]): string[] {
  const wanted = [...defaultActionOrder(), ...shortcuts.map((action) => shortcutSlotId(action.id))];
  const listed = normalizeStrings(raw).filter((slot) => wanted.includes(slot));
  for (const slot of wanted) {
    if (!listed.includes(slot)) listed.push(slot);
  }
  return listed;
}

function normalizeShortcuts(raw: unknown): ShelfShortcutAction[] {
  const parsed = parseShortcuts(raw);
  return "ok" in parsed ? [...parsed.ok] : [];
}

function parseShortcuts(raw: unknown): { ok: ShelfShortcutAction[] } | { error: ShelfFailure } {
  if (!Array.isArray(raw)) return { error: shelfErrors.invalid("Invalid shortcut list", { key: "common.error.invalid" }) };
  const out: ShelfShortcutAction[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return { error: shelfErrors.invalid("Invalid shortcut list", { key: "common.error.invalid" }) };
    const record = entry as Record<string, unknown>;
    const name = String(record.name ?? "").trim();
    const prompt = String(record.prompt ?? "").trim();
    if (!name) return { error: shelfErrors.invalid("Shortcut name is empty", { key: "workbench.shelf.error.shortcut-name-required" }) };
    if (!prompt) return { error: shelfErrors.invalid("Shortcut instructions are empty", { key: "workbench.shelf.error.shortcut-prompt-required" }) };
    const kinds = Array.isArray(record.kinds)
      ? record.kinds.map(String).filter((kind): kind is ShelfItemKind => (ITEM_KINDS as readonly string[]).includes(kind))
      : [];
    out.push({
      id: String(record.id ?? "").trim() || newId("shortcut"),
      name,
      kinds: kinds.length ? kinds : DEFAULT_SHORTCUT_KINDS,
      prompt,
    });
  }
  return { ok: out };
}

function parseModelSelection(raw: unknown): ShelfModelSelection | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.provider_id !== "string" || !value.provider_id.trim() || value.provider_id.length > 200
    || typeof value.model_id !== "string" || !value.model_id.trim() || value.model_id.length > 200) return null;
  return { provider_id: value.provider_id, model_id: value.model_id };
}
