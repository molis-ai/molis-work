import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FrameSurfaceBridge } from "./plugin-frame/types.js";

declare global {
  var molisWorkRefreshShelfPreferences: (() => Promise<void>) | undefined;
}

const SHELF_BRIDGE_EVENTS = ["molis:shelf-refresh", "molis:shelf-notice"] as const;

/** Host-owned event relay capability for Shelf stage and side surfaces; returns undefined for all other plugins. */
export function shelfSurfaceBridge(pluginId: string): FrameSurfaceBridge | undefined {
  return pluginId === PLATFORM_RECEIVE_STATION ? { events: SHELF_BRIDGE_EVENTS } : undefined;
}

/** Host-owned Tauri/settings capability bridge wired solely by the Shelf settings host; never granted to other plugins. */
export function shelfSettingsBridge(pluginId: string): FrameSurfaceBridge | undefined {
  if (pluginId !== PLATFORM_RECEIVE_STATION) return undefined;
  return {
    globalName: "molisShelfSettingsBridge",
    methods: {
      invoke: (name) =>
        name === "shelf_hotkey_status" || name === "shelf_setup_status"
          ? ((
              globalThis as typeof globalThis & {
                __TAURI__?: { core?: { invoke?: (cmd: string, payload?: unknown) => Promise<unknown> } };
              }
            ).__TAURI__?.core?.invoke?.(name) ?? null)
          : null,
      refreshPreferences: () => globalThis.molisWorkRefreshShelfPreferences?.(),
      notifyRefresh: () => {
        window.dispatchEvent(new CustomEvent("molis:shelf-refresh"));
      },
    },
  };
}
