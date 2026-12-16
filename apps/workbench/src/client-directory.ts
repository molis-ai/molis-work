import type { UiRecordRowDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ClientDirectoryEntry } from "./plugin-directory.js";

/** Frame presentation comes from the directory entry for the mounted owner. */
export function pluginFrameDeclarations(ui?: Pick<ClientDirectoryEntry, "page_routes" | "search_row" | "record_row" | "style_features">) {
  const routes = ui?.page_routes ?? [];
  const pageRoutes = routes.filter((route) => !route.kind || route.kind === "page").map((route) => route.path);
  const fragmentRoutes = routes
    .filter((route) => route.kind === "fragment" || route.kind === "refresh_document")
    .map((route) => route.path);
  const row = (spec: UiRecordRowDeclaration) => ({ selector: spec.selector, idDataset: spec.id_dataset });
  return {
    ...(ui?.search_row ? { searchRow: row(ui.search_row) } : {}),
    ...(ui?.record_row ? { recordRow: row(ui.record_row) } : {}),
    ...(ui?.style_features?.length ? { styleFeatures: ui.style_features } : {}),
    ...(pageRoutes.length ? { pageRoutes } : {}),
    ...(fragmentRoutes.length ? { fragmentRoutes } : {}),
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
