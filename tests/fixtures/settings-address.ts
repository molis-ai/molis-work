import { browserExport } from "./workbench-browser-module.js";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { pageText } from "./page-text.js";

const SETTINGS_DIRECTORY_FACTORY_SCRIPT = browserExport("shell/settings-directory", "createSettingsDirectory");

type Event = { type: string; detail?: { href?: string; read?: Promise<void>; root?: Panel }; [key: string]: unknown };
type Listener = (event: Event) => void;
export type SettingsAddressSection = string | { id: string; query?: string; hash?: string; pluginPage?: boolean };

// Lower import() to an asynchronous require so the VM can control just the module delivery.
let loaders: string[] | undefined;
function settingsLoaders() {
  return loaders ??= ["loader", "models/loader", "reread"].map(name => buildSync({
    entryPoints: [fileURLToPath(new URL(`../../apps/workbench/src/browser/settings/${name}.ts`, import.meta.url))],
    bundle: true, platform: "browser", supported: { "dynamic-import": false }, write: false,
  }).outputFiles[0]!.text);
}

class Panel {
  dataset: Record<string, string> = {};
  children: Panel[] = [];
  parentElement?: Panel;
  hidden = false;
  handlers = new Map<string, Listener>();
  classList = { contains: () => false };
  constructor(readonly ownerDocument: object, readonly html = "") {}
  get isConnected() { return !!this.parentElement; }
  append(child: Panel) { this.children.push(child); child.parentElement = this; }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
    this.parentElement = undefined;
  }
  contains(child: Panel) { return child === this || this.children.includes(child); }
  matches(selector: string) {
    return selector === "[data-settings-panel]" ? !!this.dataset.settingsPanel :
      selector === "[data-model-settings]" ? this.html.includes(" data-model-settings") :
      selector === "[data-subscription-settings]" && this.html.includes(" data-subscription-settings");
  }
  querySelector(selector: string): Panel | null {
    return ["strong", "p"].includes(selector) ? new Panel(this.ownerDocument) : null;
  }
  querySelectorAll() { return []; }
  setAttribute() {}
  toggleAttribute() {}
  addEventListener(type: string, listener: Listener) { this.handlers.set(type, listener); }
}

interface PageDelivery {
  read(path: string): Promise<string>;
  download?(path: string): void;
  subscriptionReady?: Promise<void>;
}

/** One production factory and its listeners survive replacement of the navigation rows. */
export function createSettingsAddressHarness(pluginSections: readonly SettingsAddressSection[] = [], delivery?: PageDelivery) {
  let rows = pluginSections;
  const listeners = new Map<string, Listener[]>();
  const opened: string[] = [];
  const requests: string[] = [], downloads: string[] = [], mounts: Panel[] = [], bindings: Panel[] = [];
  let retry: Panel | undefined;
  const document = {
    documentElement: { dataset: { uiLanguageTag: "zh" } },
    querySelector: (selector: string): Panel | null => {
      if (selector.includes("data-directory-panel")) return new Panel(document);
      if (selector.includes("data-work-surface")) return selector.includes("project-settings") ? project : body;
      return null;
    },
    querySelectorAll: (selector: string) => selector.includes("[data-settings-section]")
      ? [...["appearance", "directories", "memory", "models", "subscription", "assistant", "characters", "kit", "prompts", "runtimes", "library", "connections", "access", "history", "diagnostics", "projects", "work-records", "judgment-rules", "evaluation"], ...rows].map((entry) => typeof entry === "string"
        ? { dataset: { settingsSection: entry } }
        : { dataset: { settingsSection: entry.id, settingsPluginPage: entry.pluginPage ? "" : undefined, settingsAddressQuery: entry.query, settingsAddressHash: entry.hash } })
      : [],
    createElement: (): Panel => {
      const node = new Panel(document);
      const query = node.querySelector.bind(node);
      node.querySelector = selector => selector === "button" ? (retry = new Panel(document)) : query(selector);
      return node;
    },
    adoptNode: (node: unknown) => node,
    addEventListener: (type: string, listener: Listener) => { const list = listeners.get(type) ?? []; list.push(listener); listeners.set(type, list); },
    dispatchEvent: (event: Event) => { for (const listener of listeners.get(event.type) ?? []) listener(event); return true; },
  };
  const body = new Panel(document), project = new Panel(document);
  const host = { translate: (text: string) => text, projectId: "p1", setDirectory: () => {}, setExclusive: () => {}, hideDirectory: () => {},
    closeCover: () => false, openCover: () => {}, registerCover: () => {}, showToast: () => {},
    noteCover: (kind: string, place: string) => { opened.push(`${kind} ${place}`); } };
  const realm = vm.createContext({
    host, document, t: { text: pageText("zh") }, location: { origin: "http://127.0.0.1:4173", href: "http://127.0.0.1:4173/projects/p1/" }, URL, URLSearchParams,
    molisWorkRequest: Object.assign((path: string) => {
      requests.push(path);
      return delivery?.read(path) ?? new Promise(() => {});
    }, { show() {} }),
    molisWorkBindModelSettings: delivery ? undefined : { prepare: async () => {} },
    molisWorkBindSubscriptionSettings: delivery ? undefined : { prepare: async () => {} },
    DOMParser: class {
      parseFromString(html: string) {
        const node = new Panel(document, html);
        return { querySelector: (selector: string) => selector === ".settings-document" ? node : null };
      }
    },
    require(path: string) {
      downloads.push(path);
      delivery?.download?.(path);
      return { mount: (node: Panel) => mounts.push(node) };
    },
    CustomEvent, requestAnimationFrame: () => {}, CSS: { escape: (text: string) => text },
    // The settings shell reads the platform once for its keyboard shortcuts (⌘ or Ctrl).
    navigator: { platform: "MacIntel" },
  });
  if (delivery) {
    for (const loader of settingsLoaders()) vm.runInContext(loader, realm);
    if (delivery.subscriptionReady) {
      const subscription = realm.molisWorkBindSubscriptionSettings;
      const prepare = subscription.prepare;
      subscription.prepare = async () => { await prepare(); await delivery.subscriptionReady; };
    }
    document.addEventListener("molis-work:settings-embed", event => bindings.push(event.detail!.root!));
  }
  const directory = vm.runInContext(`(${SETTINGS_DIRECTORY_FACTORY_SCRIPT})(host)`, realm) as {
    loadSection(section: string, path?: string): Promise<void>;
    loadProjectSection(section: string, path?: string): Promise<void>;
  };
  return {
    ...directory, requests, downloads, bindings, mounts, opened, language: document.documentElement.dataset,
    retry() {
      const click = retry?.handlers.get("click");
      if (!click) throw new Error("No settings retry offered");
      retry = undefined;
      click({ type: "click" });
    },
    reread(root: Panel, replace?: (fresh: Panel) => void) {
      return realm.molisWorkRereadSettings({
        isConnected: root.isConnected,
        dispatchEvent(event: CustomEvent) {
          root.parentElement?.handlers.get(event.type)?.({
            type: event.type, target: root, detail: event.detail, preventDefault() { event.preventDefault(); },
          });
          if (!event.defaultPrevented || !event.detail?.read) throw new Error("No settings reread handled");
          return false;
        },
      }, replace) as Promise<void>;
    },
    replaceNavigation(next: readonly SettingsAddressSection[]) { rows = next; },
    open(href: string, via: "event" | "link" = "event"): string | null {
      const before = opened.length;
      if (via === "event") document.dispatchEvent({ type: "molis-work:open-settings-path", detail: { href } });
      else {
        // A plugin page draws a plain link to the settings address; the shell's own click handling opens it (from outside the settings shell).
        const anchor = { href, tagName: "A", closest: (selector: string) => selector === "a[href]" ? anchor : null, hasAttribute: () => false, matches: () => false };
        document.dispatchEvent({ type: "click", target: anchor, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, button: 0, defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; } });
      }
      const latest = opened.slice(before);
      if (latest.length > 1) throw new Error("one request opened multiple settings pages");
      return latest[0]?.split(" ").slice(2).join(" ") ?? null;
    },
  };
}
