import type {
  SpaceSyncPolicy,
  SpaceSyncProgress,
  SyncDevicePreference,
  SyncQuotaStatus,
  SyncSelectionIdentity,
} from "@molis-ai/molis-work-contracts/modules/sync-replication";
import type { SyncConflictPosition } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
declare global {
  var molisWorkSubscribeShellEvents: typeof import("../../shell-event-stream.js").subscribeShellEvents | undefined;
  var numberArg: typeof import("@molis-ai/molis-work-plugin-sdk/ui").numberArg;
  var molisBusy: NonNullable<Window["molisBusy"]>;
}
export interface Indicator {
  available: boolean;
  expired?: boolean;
  running?: boolean;
  transfer?: { done: number; total: number };
  progress: SpaceSyncProgress;
  lastSuccess?: string;
  error?: string;
}
export interface Conflict {
  key: string;
  title?: string;
  reason: string;
  waiting?: boolean;
}
export type Cursor = SyncConflictPosition & { snapshot: string };
export interface ConflictPage {
  available?: true;
  conflicts: Conflict[];
  nextConflict: Cursor | null;
  restarted?: boolean;
}
export interface Collection extends ConflictPage {
  selection: SyncSelectionIdentity;
  title: string;
  group: string;
  follows?: SyncSelectionIdentity;
  pending: number;
  decisionCount: number;
  waitingCount: number;
  partitions?: { id: string; title: string }[];
  failures?: { key: string; direction: string; reason: string }[];
}
export interface Available extends Indicator {
  available: true;
  device: SyncDevicePreference;
  device_label?: string;
  copyAvailable?: boolean;
  policy: SpaceSyncPolicy;
  quota?: SyncQuotaStatus;
  unavailable: SyncSelectionIdentity[];
  collections: Collection[];
}
export interface Unavailable {
  available: false;
  reason: string;
  copyAvailable?: boolean;
  policy?: never;
}
export type State = Available | Unavailable;
export type Request = <T = State>(
  path: string,
  body?: object,
  method?: UiRequestInit["method"],
  base?: string,
) => Promise<T>;
export type Action = [string, () => unknown];
export interface SyncPage {
  root: HTMLElement;
  error: HTMLElement;
  space: () => string | undefined;
  request: Request;
  act: (work: () => Promise<State>, deviceOnly?: boolean, propagate?: boolean, onRetry?: () => void) => Promise<void>;
}
export interface Comparison {
  local: unknown;
  remote: unknown;
  revision: number;
  state?: string;
  location?: string;
}
