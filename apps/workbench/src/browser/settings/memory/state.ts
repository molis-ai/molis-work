import type { SettingLayer, SettingSource } from "@molis-ai/molis-work-contracts/platform/settings";
import type {
  MemoryCandidate,
  MemoryChange,
  MemoryPageResponse,
  MemoryPair,
  MemoryPrefs,
  MemorySessionTarget,
  MemoryUpkeepReport,
} from "@molis-ai/molis-work-contracts/services/memory";

// The settings wire format lists plugin rules. The Host also returns decoded prefs for the switches.
type PreferenceValue = Omit<MemoryPrefs, "plugins"> & {
  plugins: Array<{ plugin_id: string } & MemoryPrefs["plugins"][string]>;
};

export interface PreferenceSetting {
  key: string;
  revision: string;
  source: SettingSource;
  value: PreferenceValue;
  layers: Partial<Record<SettingSource, PreferenceValue>>;
}

// /overview adds the settings sections to the same bounded page returned by /page.
export interface MemoryData extends MemoryPageResponse {
  labels: { objects: Record<string, { owner: string; title: string }> };
  scenes?: { scene: string; name: string }[];
  session_owner?: { kind: string; plugin_id: string | null; provider_id: string | null; title: string | null };
  plugin_titles?: Record<string, string>;
  candidates?: MemoryCandidate[] | null;
  changes?: MemoryChange[];
  pairs?: MemoryPair[] | null;
  last_upkeep?: MemoryUpkeepReport | null;
  preference_setting?: PreferenceSetting;
  prefs?: MemoryPrefs;
}

export type CommandPath =
  | "/items"
  | "/change"
  | "/batch"
  | "/clear"
  | "/import"
  | `/candidates/${string}/${"accept" | "discard"}`
  | `/changes/${string}/undo`;

export interface Command {
  readonly id: string;
  readonly path: CommandPath;
  readonly base?: string;
  readonly provider?: string | null;
  readonly body: string;
  readonly removal: boolean;
  readonly title: string;
  readonly shortTitle?: string;
}

export type Cursor = string | undefined;
export function createState(scope: SettingLayer, project: string, session?: MemorySessionTarget) {
  return {
    scope,
    project,
    session,
    data: undefined as MemoryData | undefined,
    busy: false,
    removing: false,
    reading: false,
    readFailed: false,
    reader: undefined as AbortController | undefined,
    currentCursor: undefined as Cursor,
    previous: [] as Cursor[],
    pairsOpened: false,
    filters: { scene: "", kind: "", lifecycle: "", source: "", state: "", expired: "", query: "" },
    selected: new Map<string, number>(),
    batchPositions: new Map<string, number>(),
    pendingCommands: new Map<string, Command>(),
    discovered: new Set<string>(),
    operationsCursor: undefined as Cursor,
  };
}
export type MemoryState = ReturnType<typeof createState>;
