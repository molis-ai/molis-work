import type { SettingsPage, ModelOptions } from "./elements.js";

interface Binding extends ModelOptions {
  page?: SettingsPage & { retain(lifetime: { dispose(): void; beforeReplace?(): Promise<boolean> }): void };
}
/** A section with delegated controls can refresh in place without replacing the other forms. */
export interface SettingsReread {
  read?: Promise<void>;
  replace?: (fresh: Element) => void;
}
declare global {
  var molisWorkRereadSettings: ((node: HTMLElement, replace?: SettingsReread["replace"]) => Promise<void>) | undefined;
  var molisWorkBindSettingsPage: (root: HTMLElement, options?: Binding) => void;
  var molisWorkBindUpdateSettings: ((container: HTMLElement) => void) | undefined;
  var molisWorkBindLocalDirectorySettings: ((root: HTMLElement, context: { search: string }) => void) | undefined;
}

/**
 * A settings page reads itself again after a change it made, in place (no page reload; AGENTS.md, decision 70).
 *
 * - `molisWorkBindSettingsPage(root, { page, saved })`: every settings page program binds to `root`, the one list of them. The
 *   settings area calls it for each page it places (`settings-directory.ts`, with the page's `page` port and the model page's
 *   `saved`); a page read again on its own calls it too.
 * - `molisWorkRereadSettings(node)`: asked from inside a page (after a rename, a confirmed runtime or service change, a lifted
 *   update hold, a saved guidance entry, a demo project made). It raises `molis-work:settings-reread` from `node`; the settings
 *   area takes it (preventDefault, and `detail.read` resolves when the page is in) and reads that one page again where it stands,
 *   keeping its address and scroll. A document that
 *   is the settings page itself (a Home with no project yet, where no settings area is loaded) reads its `.settings-content`
 *   again from the same address and binds it the same way. Nothing else on the page is touched.
 *
 * Loaded by every document that draws settings pages: the workbench, the global settings page and the project settings page.
 */
globalThis.molisWorkBindSettingsPage = (root, { page, saved } = {}) => {
  // The cover names the directory entry (kit), even when it opens the library or a judgment rule inside it.
  if (root.dataset.settingsPanel)
    root.parentElement?.toggleAttribute("data-capabilities", !!root.querySelector(":scope > :is(.capabilities-system-editor, .capability-library)"));
  const search = root.dataset.settingsSearch || "",
    hash = root.dataset.settingsHash || "";
  globalThis.molisWorkBindPromptSettings?.(root, { search });
  globalThis.molisWorkBindAssistantSettings?.(root);
  globalThis.molisWorkBindAuthorizationSettings?.(root);
  globalThis.molisWorkBindLocalDirectorySettings?.(root, { search });
  globalThis.molisWorkBindMemorySettings?.(root);
  globalThis.molisWorkBindAgentDiagnostics?.(root);
  globalThis.molisWorkBindStorageSettings?.(root);
  globalThis.molisWorkBindUpdateSettings?.(root);
  globalThis.molisWorkBindProjectIdentity?.(root);
  globalThis.molisWorkBindProjectManager?.(root, { hash });
  globalThis.molisWorkBindProjectGuidance?.(root, { search, page });
  globalThis.molisWorkMountSettingsFrames?.(root, page);
  globalThis.molisWorkBindPluginEnableSettings?.(root);
  globalThis.molisWorkBindModelSettings?.(root, saved ? { saved } : undefined);
  globalThis.molisWorkBindConnectorsSettings?.(root, page);
  globalThis.molisWorkBindMcpAccess?.(root, page);
  globalThis.molisWorkBindFunctionsRules?.(root, page);
  globalThis.molisWorkBindKit?.(root, page);
  document.dispatchEvent(new CustomEvent("molis-work:settings-embed", { detail: { root } }));
};
globalThis.molisWorkRereadSettings = async (node, replace) => {
  if (!node?.isConnected) return;
  const detail: SettingsReread = { replace };
  if (!node.dispatchEvent(new CustomEvent("molis-work:settings-reread", { detail, bubbles: true, cancelable: true }))) {
    await detail.read;
    return;
  }
  const live = document.querySelector<HTMLElement>("body.settings-page .settings-content");
  if (!live || !live.contains(node)) return;
  const html = await molisWorkRequest<string>(location.pathname + location.search, {
    as: "text",
    headers: { Accept: "text/html" },
  });
  const fresh = new DOMParser().parseFromString(html, "text/html").querySelector(".settings-content");
  if (!fresh || !live.isConnected) return;
  if (replace) return replace(fresh);
  globalThis.molisWorkDisposeSettingsFrames?.(live);
  live.replaceChildren(...[...fresh.childNodes].map((child) => document.importNode(child, true)));
  live.dataset.settingsSearch = location.search;
  live.dataset.settingsHash = location.hash;
  globalThis.molisWorkBindSettingsPage(live);
};
