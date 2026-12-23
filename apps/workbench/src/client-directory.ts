import type { UiRecordRowDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { PLATFORM_SURFACE_CLIENT_PATHS, PLATFORM_SURFACE_SEARCH_ROWS } from "@molis-ai/molis-work-ui-host/platform-client-paths";
import type { ClientDirectoryEntry } from "./plugin-directory.js";

export const CHARACTERS_CLIENT_PATH = /* @__PURE__ */ (() => PLATFORM_SURFACE_CLIENT_PATHS.characters)();

/** Platform-owned pages only. Plugin rows come from the current directory. */
export function platformSearchRows(): Array<[string, string, string]> {
  return Object.entries(PLATFORM_SURFACE_SEARCH_ROWS).map(([id, row]) => [id, row.selector, row.attribute]);
}

/**
 * The plugins a page shows. The Host works that out (`shown_plugins`, W5-02 B1) and the shell only reads it; a page drawn with no Host
 * (the spec board, a fixture) shows its enabled plugins, or none when there is no selection (the release profile's defaults belong to the Host, Q5).
 */
export function shownPagePlugins(view: { readonly enabled_plugins?: readonly string[]; readonly shown_plugins?: readonly string[] }): string[] {
  return [...(view.shown_plugins ?? view.enabled_plugins ?? [])];
}

/** Frame presentation comes from the directory entry for the mounted owner. */
export function pluginFrameDeclarations(ui?: Pick<ClientDirectoryEntry, "page_routes" | "search_row" | "record_row" | "style_features">) {
  const pageRoutes = ui?.page_routes?.map(route => route.path) ?? [];
  const row = (spec: UiRecordRowDeclaration) => ({ selector: spec.selector, idDataset: spec.id_dataset });
  return {
    ...(ui?.search_row ? { searchRow: row(ui.search_row) } : {}),
    ...(ui?.record_row ? { recordRow: row(ui.record_row) } : {}),
    ...(ui?.style_features?.length ? { styleFeatures: ui.style_features } : {}),
    ...(pageRoutes.length ? { pageRoutes } : {}),
  };
}

/** Resolve an offered surface from this page. An exact identity takes precedence over an alias. */
export function directorySurface(entries: readonly ClientDirectoryEntry[], surface: string): string {
  const exact = entries.find((entry) => entry.id === surface);
  if (exact) return exact.id;
  // R8, directory data: the shell owns its root and settings panels even without a plugin entry.
  if (surface === "root" || surface === "settings" || surface === "project-settings") return surface;
  const owners = entries.filter((entry) => entry.order !== undefined && entry.deep_link_aliases?.includes(surface));
  return owners.length === 1 ? owners[0]!.id : surface;
}

type ScriptDocument = { querySelector(selector: string): { textContent: string | null } | null };

export function readClientPluginDirectory(doc: ScriptDocument | null): ClientDirectoryEntry[] {
  return JSON.parse(doc?.querySelector("script[data-plugin-directory]")?.textContent || "[]");
}

export function readClientPluginTitles(doc: ScriptDocument): Record<string, string> {
  return JSON.parse(doc.querySelector("#workbench-plugin-titles")?.textContent || "{}");
}
