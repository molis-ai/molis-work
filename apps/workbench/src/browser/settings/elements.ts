import { pluginsOn } from "../browser-utils.js";
import { settingsPath, type SettingsEntry } from "./assets.js";

export type SettingsContainer = HTMLElement | Document;

export interface SettingsPage {
  address(): URL;
  replace(next: URL, change?: { history: "replace" }): void;
  own?: boolean;
  saved?(kind: "connection" | "setup"): void;
  replaced?(before: HTMLElement, after: HTMLElement): void;
}

export interface PanelLifetime {
  dispose(): void;
  beforeReplace?(): Promise<boolean>;
  onShow?(): void;
}

export interface RetainedSettingsPage extends SettingsPage {
  retain(lifetime: PanelLifetime): void;
}

export interface SettingsEmbed {
  root: HTMLElement;
  retain?: RetainedSettingsPage["retain"];
}

export interface ModelOptions {
  saved?(status: { first: boolean; ready: boolean }): void | Promise<void>;
}

export const ownPage: SettingsPage = {
  address: () => new URL(location.href),
  replace: (next) => history.replaceState(null, "", next),
  own: true,
};

export function findPage(container: SettingsContainer, selector: string) {
  return "matches" in container && container.matches(selector)
    ? container
    : container.querySelector?.<HTMLElement>(selector);
}

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string | number | null,
  props?: Partial<HTMLElementTagNameMap[K]>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = String(text);
  if (props) Object.assign(node, props);
  return node;
}

export function actionButton(
  label: string,
  variant = "secondary",
  size = "sm",
  ariaLabel?: string,
): HTMLButtonElement {
  const node = element(
    "button",
    "mw-btn mw-btn--" + variant + (size ? " mw-btn--" + size : ""),
    label,
    { type: "button" },
  );
  if (ariaLabel) node.setAttribute("aria-label", ariaLabel);
  return node;
}

interface Clients {
  models: typeof import("./models/entry.js");
  connectors: typeof import("./connectors/entry.js");
  assistant: typeof import("./assistant/entry.js");
  prompts: typeof import("./prompts.js");
  diagnostics: typeof import("./diagnostics.js");
  plugins: typeof import("./plugins/entry.js");
  packageInstall: typeof import("../plugin-frame/install-entry.js");
  guidance: typeof import("./project/guidance.js");
  project: typeof import("./project/entry.js");
  crossSpace: typeof import("./cross-space.js");
  sync: typeof import("./sync/entry.js");
  storage: typeof import("./storage/entry.js");
  deleted: typeof import("./deleted/entry.js");
  usage: typeof import("./usage/entry.js");
  subscription: typeof import("./subscription/entry.js");
  notifications: typeof import("./notifications/entry.js");
  checks: typeof import("./checks/entry.js");
  names: typeof import("./names/entry.js");
  meet: typeof import("../meet/entry.js");
  proactive: typeof import("./proactive/entry.js");
  notices: typeof import("../notifications/entry.js");
  matters: typeof import("../matters/entry.js");
  suggestions: typeof import("../suggestions/entry.js");
}

// Keep the synchronous path for an already opened section. Concurrent requests share
// the module download, while a failed load leaves a later visit free to try again.
const loaded: Partial<Clients> = {};
const loading = new Map<SettingsEntry, Promise<void>>();

export function prepare<K extends SettingsEntry>(name: K): Promise<void> {
  let pending = loading.get(name);
  if (!pending) {
    pending = import(settingsPath(name)).then(
      (client: Clients[K]) => {
        loaded[name] = client;
      },
      () => {
        loading.delete(name);
        throw new Error(globalThis.t.text("workbench.settings-directory.try-again-moment"));
      },
    );
    loading.set(name, pending);
  }
  return pending;
}

export function load<K extends SettingsEntry>(name: K, root: HTMLElement, mount: (client: Clients[K]) => void) {
  const ready = loaded[name];
  if (ready) return mount(ready);
  const connected = root.isConnected;
  void prepare(name).then(
    () => {
      if (!connected || root.isConnected) mount(loaded[name]!);
    },
    (failure) => {
      if (!root.isConnected) return;
      window.molisToast?.(molisWorkRequest.text(failure), { tone: "error" });
    },
  );
}

export function bindPluginEnableSettings(scope: SettingsContainer) {
  scope.querySelectorAll<HTMLElement>("[data-settings-plugin-disabled]").forEach((card) => {
    if (card.dataset.bound === "1") return;
    card.dataset.bound = "1";
    const pluginId = card.dataset.pluginId || "";
    const projectId = card.dataset.projectId || "";
    let expectedRevision = card.dataset.expectedRevision || "";
    const statusEl = card.querySelector<HTMLElement>("[data-settings-plugin-enable-status]")!;
    const button = card.querySelector<HTMLButtonElement>("[data-settings-plugin-enable]")!;
    if (!pluginId || !projectId || !button) return;
    button.addEventListener("click", async () => {
      button.disabled = true;
      const fallback = globalThis.t.text("workbench.settings.plugin-enable-failed");
      try {
        await molisWorkRequest("/api/settings/projects/" + encodeURIComponent(projectId) + "/plugins", {
          method: "POST",
          body: { plugin_id: pluginId, expected_revision: expectedRevision },
          fallback,
        });
        await globalThis.molisWorkRereadSettings?.(card);
      } catch (failure) {
        const error = failure as Error & { body?: { details?: { committed?: boolean } } };
        if (!card.isConnected) return;
        if (error?.body?.details?.committed === true) {
          if (statusEl) molisWorkRequest.show(statusEl, error, fallback);
          button.remove();
          return;
        }
        try {
          const { projects } = await molisWorkRequest<{
            projects: { project_id: string; revision: string; plugins: string[]; switched_off?: string[] }[];
          }>("/api/settings/project-plugins", { fallback });
          if (!card.isConnected) return;
          const observed = (projects || []).find((row) => row.project_id === projectId);
          if (observed && pluginsOn(observed).plugins.includes(pluginId)) {
            await globalThis.molisWorkRereadSettings?.(card);
            return;
          }
          if (observed?.revision) {
            expectedRevision = observed.revision;
            card.dataset.expectedRevision = expectedRevision;
          }
          if (statusEl) molisWorkRequest.show(statusEl, error, fallback);
          button.disabled = false;
        } catch (readError) {
          if (statusEl) molisWorkRequest.show(statusEl, readError, fallback);
          button.disabled = false;
        }
      }
    });
  });
}
