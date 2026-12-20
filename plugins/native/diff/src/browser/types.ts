import type { UiClientScope, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";

/** The mounted root's lifetime (packages/ui-host client-lifecycle): what the page uses of it. */
export interface Lifetime extends Pick<UiClientScope, "alive" | "visible" | "signal" | "own" | "whenVisible" | "assertCurrent"> {
  listen(target: EventTarget, name: string, callback: (event: Event) => void): void;
}

/** What the workbench hands Diff's client: the page's root and the shared host fields it uses. */
export interface Host extends Pick<UiPluginClientHost<HTMLElement>, "onRefresh" | "pluginId" | "messages"> {
  readonly root: HTMLElement;
  mountPluginClient(root: Element): Lifetime | null;
  /** A path under this plugin's own routes. */
  pluginRoute(path: string): string;
}

export interface StateAnswer { readonly view: import("../comparison.js").DiffView; readonly sources?: readonly import("../comparison.js").DiffSource[] }
