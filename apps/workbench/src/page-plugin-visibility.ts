import { shippedDefaultPlugins } from "./plugin-catalog.js";

/**
 * Default plugins when a page has no project selection: derived from the projects module's initial plugin preset data
 * rather than a hardcoded plugin list or built-in registration flag (H9, PEQ-12, D-01).
 */
export function defaultPagePlugins(): string[] {
  return shippedDefaultPlugins();
}

/**
 * The plugins a page shows. The Host works that out (`shown_plugins`, W5-02 B1) and the shell only reads it; a page drawn with no Host
 * (the spec board, a fixture) shows its enabled plugins, or the catalog defaults above when there is no selection.
 */
export function shownPagePlugins(view: { readonly enabled_plugins?: readonly string[]; readonly shown_plugins?: readonly string[] }): string[] {
  return [...(view.shown_plugins ?? view.enabled_plugins ?? defaultPagePlugins())];
}
