import type { ShelfDeviceSettings, ShelfHotKeyChord, ShelfHotKeys } from "../../../contract.js";
import type { ShelfHost } from "../types.js";

/** The chord tables Shelf uses to map KeyboardEvent codes to Carbon hotkeys. */
export interface HotkeyTables {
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
    refreshPreferences(): Promise<void>;
    notifyRefresh(): void;
  } | undefined;
}

export type Settings = ShelfDeviceSettings;
export type Chord = ShelfHotKeyChord;

/** The row being recorded: a global chord's, or (with `panel`) an in-panel key's. */
export interface Recording { readonly row: HTMLElement; readonly root: ParentNode; readonly panel?: boolean }

/** The settings page's state: the settings last read, and the key being recorded. */
export interface SettingsPage {
  readonly api: string;
  readonly scope: ShelfHost["scope"];
  readonly tables: HotkeyTables;
  settings: Settings | null;
  readonly preferences: Map<string, import("@molis-ai/molis-work-contracts/platform/settings").EffectiveSetting>;
  recording: Recording | null;
}
