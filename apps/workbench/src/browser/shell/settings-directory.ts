import type { SettingsReread } from "../settings/reread.js";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import {
  KIT_SETTINGS_SECTION,
  PLATFORM_PROJECT_SETTINGS_REGISTRY,
  PLATFORM_SETTINGS_HASHES,
  PLATFORM_SETTINGS_QUERY,
  PROJECT_ID_HASH_SECTION,
  PROJECT_SETTINGS_QUERY_EXTRAS,
  SETTINGS_ADDRESS_DEFAULTS,
  UNLISTED_SETTINGS_ROWS,
  settingsContentOf,
} from "../../platform-settings-registry.js";
import type { PanelLifetime } from "../settings/elements.js";
import type { DirectoryHost } from "./ports.js";

interface PanelOptions {
  kind: string;
  preset: string;
  sectionPath(section: string): string;
  local?(section: string): HTMLElement | null;
}
type PanelChange = { history?: string };
type SectionLoad = { fresh?: boolean };

// The pages' own address declarations (settings-address-params.ts): a page that hands over a settings address can only keep what the
// page being opened reads. A page adds its own variables to the defaults of its kind; a plugin page has the defaults only.
export const GLOBAL_DEFAULTS = SETTINGS_ADDRESS_DEFAULTS.global;
export const PROJECT_DEFAULTS = SETTINGS_ADDRESS_DEFAULTS.project;
export const GLOBAL_QUERY_EXTRAS = PLATFORM_SETTINGS_QUERY;
export const PROJECT_QUERY_EXTRAS = PROJECT_SETTINGS_QUERY_EXTRAS;
export const ADDRESS_HASHES = PLATFORM_SETTINGS_HASHES;
export { PROJECT_ID_HASH_SECTION };

const declared = <T>(table: Readonly<Record<string, T>>, key: string) =>
  Object.prototype.hasOwnProperty.call(table, key) ? table[key] : "";
// A plugin settings page's own address parameters (BL-543) come from its directory row: the Manifest declares them, the server
// renders them as data-settings-address-*, and only the pages that declared some have them.
const settingsRows = (kind = "settings") => [
  ...document.querySelectorAll<HTMLElement>('[data-directory-panel="' + kind + '"] [data-settings-section]'),
];
const settingsRow = (section: string, kind = "settings") =>
  settingsRows(kind).find((row) => row.dataset.settingsSection === section) || null;
const modifiedClick = (event: MouseEvent) =>
  event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1;

function keptAddress(url: URL, defaults: string, extras: Readonly<Record<string, string>>, section: string) {
  const row = settingsRow(section);
  const allowed = (defaults + " " + (declared(extras, section) || row?.dataset.settingsAddressQuery || ""))
    .trim()
    .split(/ +/)
    .filter(Boolean);
  const kept = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(url.search || "")) if (allowed.includes(key)) kept.append(key, value);
  const queryText = kept.toString();
  const hash = !url.hash
    ? ""
    : (declared(ADDRESS_HASHES, section) + " " + (row?.dataset.settingsAddressHash || ""))
          .split(" ")
          .includes(url.hash) ||
        (section === PROJECT_ID_HASH_SECTION && /^#[A-Za-z0-9][A-Za-z0-9._~-]{0,199}$/u.test(url.hash))
      ? url.hash
      : "";
  return (queryText ? "?" + queryText : "") + hash;
}

interface EmbeddedSection {
  page: Document;
  wrap: HTMLElement;
}

// Prepare controls before showing the panel. Standalone scripts in the same
// document mention other pages' selectors, even when those controls are absent.
function ensurePageScripts(wrap: HTMLElement, prepared: string) {
  const has = (selector: string) => wrap.matches(selector) || !!wrap.querySelector(selector);
  const pending = [];
  if (has("[data-connectors-settings]")) pending.push(globalThis.molisWorkBindConnectorsSettings.prepare());
  if (prepared !== "models" && has("[data-model-settings]"))
    pending.push(globalThis.molisWorkBindModelSettings.prepare());
  if (prepared !== "subscription" && has("[data-subscription-settings]"))
    pending.push(globalThis.molisWorkBindSubscriptionSettings.prepare());
  if (has("[data-storage-settings]")) pending.push(globalThis.molisWorkBindStorageSettings.prepare());
  if (has("[data-functions], [data-mcp-access], [data-authorization-settings]"))
    pending.push(globalThis.molisWorkLoadCapabilities());
  if (has("[data-kit-settings]")) pending.push(globalThis.molisWorkLoadKit());
  return pending.length ? Promise.all(pending) : undefined;
}

function prepareSection(section: string) {
  if (section === "models") return globalThis.molisWorkBindModelSettings.prepare();
  if (section === "subscription") return globalThis.molisWorkBindSubscriptionSettings.prepare();
}

async function readEmbeddedSection(section: string, source: string, current: () => boolean) {
  const url = new URL(source, location.origin);
  url.searchParams.set("embed", "1");
  const path = url.pathname + url.search + url.hash;
  while (current()) {
    const locale = document.documentElement.dataset.uiLanguageTag;
    const [html] = await Promise.all([
      molisWorkRequest<string>(path, {
        as: "text",
        headers: { Accept: "text/html" },
        fallback: globalThis.t.text("workbench.settings-directory.try-again-moment"),
      }),
      prepareSection(section),
    ]);
    if (!current()) return;
    const page = new DOMParser().parseFromString(html, "text/html");
    const wrap = settingsContentOf(page) as HTMLElement;
    const scripts = ensurePageScripts(wrap, section);
    if (scripts) await scripts;
    if (locale === document.documentElement.dataset.uiLanguageTag) return { page, wrap };
  }
}

function defaultAddress(path: string | undefined, sectionPath: string, pluginPage: boolean) {
  if (!path) return true;
  const url = new URL(path, location.origin);
  const base = new URL(sectionPath, location.origin);
  if (url.origin !== base.origin || url.pathname !== base.pathname || url.hash) return false;
  url.searchParams.delete("embed");
  // A plugin's unscoped address opens the project picker. Its scoped address opens the form.
  if (!url.search) return !pluginPage || !base.searchParams.has("project");
  return url.searchParams.size === 1 && url.searchParams.has("project") &&
    url.searchParams.get("project") === base.searchParams.get("project");
}

function setPanelAddress(root: HTMLElement, sectionPath: string, fetchPath?: string) {
  root.dataset.settingsSource = fetchPath || sectionPath;
  if (fetchPath) {
    const address = new URL(fetchPath, location.origin);
    root.dataset.settingsAddress = fetchPath;
    root.dataset.settingsSearch = address.search;
    root.dataset.settingsHash = address.hash;
  } else {
    delete root.dataset.settingsAddress;
    delete root.dataset.settingsSearch;
    delete root.dataset.settingsHash;
  }
}

function renderSettingsError(
  body: HTMLElement,
  error: unknown,
  section: string,
  preset: string,
  onRetry: (missing: boolean) => void,
) {
  const failed = document.createElement("div");
  failed.className = "mw-empty mw-empty--error";
  failed.dataset.settingsLoading = "1";
  failed.setAttribute("role", "alert");
  failed.innerHTML =
    '<span class="mw-empty__mark"><svg aria-hidden="true"><use href="#icon-circle-alert"></use></svg></span><strong></strong><p></p><button class="mw-btn mw-btn--secondary" type="button"></button>';
  // A page that is not there is not fixed by trying again (F-20): say so, and offer the settings' first page instead.
  const missing = (error as { status?: number })?.status === 404 && section !== preset;
  failed.querySelector("strong")!.textContent = missing
    ? globalThis.t.text("workbench.settings-directory.page-missing")
    : globalThis.t.text("workbench.settings-directory.couldn-t-load-settings");
  if (missing)
    failed.querySelector("p")!.textContent = globalThis.t.text("workbench.settings-directory.page-missing-detail");
  else molisWorkRequest.show(failed.querySelector("p")!, error);
  const retry = failed.querySelector("button")!;
  retry.textContent = missing
    ? globalThis.t.text("workbench.settings-directory.back-to-settings")
    : globalThis.t.text("common.control.retry");
  retry.addEventListener("click", () => {
    if (!body.contains(failed)) return;
    retry.disabled = true;
    onRetry(missing);
  });
  return failed;
}

interface PanelEnv {
  host: DirectoryHost;
  retained: WeakMap<HTMLElement, PanelLifetime>;
  disposePage(root: HTMLElement): void;
  bindEmbed(root: HTMLElement, options: PanelOptions): void;
  noteSettingsSection(section: string): void;
}

interface SettingsPanelState {
  body: HTMLElement;
  options: PanelOptions;
  env: PanelEnv;
  caches: Map<string, HTMLElement>;
  active: string;
  loading: { path: string; section: string } | null;
  showNode(node: HTMLElement, direction?: string, quiet?: boolean): void;
  stampOf(section: string): string;
  directionTo(nextSection: string): string;
  markNav(section: string): void;
  mountSection(
    section: string,
    embedded: EmbeddedSection,
    fetchPath?: string,
    quiet?: boolean,
    keep?: Record<string, string | undefined> | null,
  ): void;
}

async function fetchSettingsSection(panel: SettingsPanelState, section: string, fetchPath?: string, load: SectionLoad = {}) {
  const { body, options, env, caches } = panel;
  if (!body) return;
  const dir = panel.directionTo(section);
  const place = section + (fetchPath ? " " + fetchPath : "");
  const local = options.local?.(section);
  if (local) {
    panel.loading = null;
    env.host.noteCover?.(options.kind, place);
    panel.showNode(local, dir);
    panel.active = section;
    panel.markNav(section);
    return;
  }
  const cached = caches.get(section);
  const currentStamp = panel.stampOf(section);
  const staleStamp = Boolean(cached && currentStamp && cached.dataset.settingsStamp !== currentStamp);
  const staleFrame = Boolean(
    cached &&
      (cached.matches('[data-plugin-slot="workbench.settings"]') ||
        cached.querySelector<HTMLElement>('[data-plugin-slot="workbench.settings"]')) &&
      !cached.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]"),
  );
  const sectionPath = options.sectionPath(section);
  const pluginPage = options.kind === "settings" && settingsRow(section)?.dataset.settingsPluginPage !== undefined;
  if (
    cached && !load.fresh && cached.dataset.settingsNeedsRead !== "1" && !staleFrame && !staleStamp &&
    defaultAddress(fetchPath, sectionPath, pluginPage) &&
    defaultAddress(cached.dataset.settingsAddress || cached.dataset.settingsSource, sectionPath, pluginPage)
  ) {
    panel.loading = null;
    env.host.noteCover?.(options.kind, place);
    setPanelAddress(cached, sectionPath, fetchPath);
    panel.showNode(cached, dir);
    env.retained.get(cached)?.onShow?.();
    env.bindEmbed(cached, options);
    panel.active = section;
    panel.markNav(section);
    return;
  }
  const requestKey = fetchPath || section;
  if (panel.loading?.path === requestKey && !load.fresh) {
    env.host.noteCover?.(options.kind, place);
    return;
  }
  const request = { section, path: requestKey };
  panel.loading = request;
  // A linked Skill replaces the cached kit even though it belongs to the same settings section.
  const linkedKit = options.kind === "project-settings" && section === "kit" && !load.fresh && !staleStamp;
  if (cached && linkedKit) {
    const lifetime = env.retained.get(cached);
    if (lifetime?.beforeReplace) {
      const replace = await lifetime.beforeReplace();
      if (panel.loading !== request) return;
      if (!replace) {
        panel.loading = null;
        const previous = cached.dataset.settingsAddress;
        env.host.noteCover?.(options.kind, section + (previous ? " " + previous : ""));
        panel.showNode(cached, dir);
        panel.active = section;
        panel.markNav(section);
        return;
      }
    }
  }
  env.host.noteCover?.(options.kind, place);
  // Start the HTML and script requests before mutating the loading surface so they overlap without waiting on DOM work.
  const embeddedPromise = readEmbeddedSection(section, fetchPath || sectionPath, () => panel.loading === request);
  const status = document.createElement("p");
  status.dataset.settingsLoading = "1";
  status.className = "mw-loading";
  status.setAttribute("role", "status");
  status.textContent = globalThis.t.text("workbench.settings-directory.loading-settings");
  panel.showNode(status);
  // The directory is on the page that was asked for from the start, not on the one it had before while this one is read.
  panel.markNav(section);
  try {
    const embedded = await embeddedPromise;
    if (panel.loading !== request || embedded === undefined) return;
    // Following an item link can replace a cached editor just like a settings reread.
    const lifetime = cached && env.retained.get(cached);
    if (cached && !linkedKit && lifetime?.beforeReplace) {
      const replace = await lifetime.beforeReplace();
      if (panel.loading !== request) return;
      if (!replace) {
        panel.showNode(cached, dir);
        panel.active = section;
        return;
      }
    }
    panel.mountSection(section, embedded, fetchPath);
  } catch (error) {
    if (panel.loading !== request) return;
    panel.showNode(
      renderSettingsError(body, error, section, options.preset, (missing) => {
        if (panel.loading === request) panel.loading = null;
        void (missing ? fetchSettingsSection(panel, options.preset) : fetchSettingsSection(panel, section, fetchPath, load));
      }),
    );
  } finally {
    if (panel.loading === request) panel.loading = null;
  }
}

function createSettingsPanel(navRoot: HTMLElement, bodyRoot: HTMLElement, options: PanelOptions, env: PanelEnv) {
  if (!navRoot || !bodyRoot) return null;
  const { host, retained, disposePage, bindEmbed, noteSettingsSection } = env;
  const nav = navRoot.querySelector<HTMLElement>("[data-settings-directory-nav]");
  const body = bodyRoot.querySelector<HTMLElement>("[data-settings-stage-body]") || bodyRoot;
  const caches = new Map<string, HTMLElement>();
  const preset = body.querySelector<HTMLElement>("[data-settings-panel='" + options.preset + "']");
  if (preset) caches.set(options.preset, preset);
  const pool = document.querySelector<HTMLElement>("[data-surface-pool]");
  const navRows = () => [...(nav?.querySelectorAll<HTMLElement>("[data-settings-section]") || [])];
  // Keep the editor position on the cached model panel, never on a replacement or a different account.
  const editors = new WeakMap<HTMLElement, HTMLElement>();
  body.addEventListener("focusin", e => {
    const target = e.target as HTMLElement;
    const panel = target.closest<HTMLElement>('[data-settings-panel="models"]');
    if (panel) editors.set(panel, target);
  });
  const positions = new WeakMap<HTMLElement, () => void>();
  const panel: SettingsPanelState = {
    body,
    options,
    env,
    caches,
    active: options.preset,
    loading: null,
    showNode(node, direction, quiet = false) {
      const models = caches.get("models");
      if (models && models !== node && models.parentElement === body && models.querySelector("[data-model-detail], [data-model-draft]")) {
        const top = body.scrollTop, left = body.scrollLeft;
        const field = editors.get(models);
        positions.set(models, () => {
          if (field && models.contains(field)) field.focus({ preventScroll: true });
          body.scrollTop = top;
          body.scrollLeft = left;
        });
      }
      showSettingsPanel(body, pool, node, direction, quiet, positions.get(node));
      positions.delete(node);
    },
    stampOf: (section) => {
      const row = navRows().find((item) => item.dataset.settingsSection === section) || null;
      return row && (row.dataset.settingsGeneration || row.dataset.settingsDigest)
        ? (row.dataset.settingsGeneration || "") + "\0" + (row.dataset.settingsDigest || "")
        : "";
    },
    directionTo: (nextSection) => {
      const order = navRows().map((item) => item.dataset.settingsSection);
      const fromIndex = order.indexOf(panel.active),
        toIndex = order.indexOf(nextSection);
      return fromIndex >= 0 && toIndex >= 0 && toIndex < fromIndex ? "back" : "forward";
    },
    markNav: (section) => {
      if (options.kind === "settings" && section && section !== KIT_SETTINGS_SECTION)
        noteSettingsSection(section);
      navRows().forEach((button) => {
        const current = button.dataset.settingsSection === section;
        if (current) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
        button.classList.toggle("is-selected", current);
      });
    },
    mountSection: (section, { page, wrap }, fetchPath, quiet = false, keep = null) => {
      wrap.dataset.settingsPanel = section;
      setPanelAddress(wrap, options.sectionPath(section), fetchPath);
      const stamp = panel.stampOf(section);
      if (stamp) wrap.dataset.settingsStamp = stamp;
      if (keep) for (const [key, value] of Object.entries(keep)) if (value !== undefined) wrap.dataset[key] = value;
      const before = caches.get(section);
      if (before) disposePage(before);
      caches.set(section, wrap);
      globalThis.molisWorkInstallSettingsText?.(wrap, page);
      panel.showNode(wrap, panel.directionTo(section), quiet);
      panel.active = section;
      panel.markNav(section);
      bindEmbed(wrap, options);
    },
  };
  const loadSection = (section: string, fetchPath?: string, load?: SectionLoad) =>
    fetchSettingsSection(panel, section, fetchPath, load);
  const reread = async (root: HTMLElement, replace?: SettingsReread["replace"]) => {
    const section = root.dataset.settingsPanel!,
      source = root.dataset.settingsSource || options.sectionPath(section);
    const keep = {
      settingsSource: root.dataset.settingsSource,
      settingsSearch: root.dataset.settingsSearch,
      settingsHash: root.dataset.settingsHash,
    };
    const current = () => caches.get(section) === root && root.isConnected && !root.hidden &&
      root.dataset.settingsSource === keep.settingsSource;
    const lifetime = retained.get(root);
    if (lifetime?.beforeReplace && !(await lifetime.beforeReplace())) return;
    try {
      const embedded = await readEmbeddedSection(section, source, current);
      if (!current() || embedded === undefined) return;
      if (replace) return replace(embedded.wrap);
      const scroll = body.scrollTop;
      panel.mountSection(section, embedded, root.dataset.settingsAddress, true, keep);
      body.scrollTop = scroll;
    } catch (error) {
      if (!current()) return;
      if (replace) throw error;
      void loadSection(section, root.dataset.settingsAddress, { fresh: true });
    }
  };
  body.addEventListener("molis-work:settings-reread", (event) => {
    const root = [...caches.values()].find((page) => page.contains(event.target as HTMLElement));
    if (!root) return;
    event.preventDefault();
    const { detail } = event as CustomEvent<SettingsReread>;
    if (detail && typeof detail === "object") detail.read = reread(root, detail.replace);
  });
  nav?.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-settings-section]");
    if (!button) return;
    event.preventDefault();
    void loadSection(button.dataset.settingsSection || options.preset);
    host.hideDirectory?.();
  });
  return {
    loadSection,
    getActive: () => panel.active,
    // The directory follows the requested page even while its contents load or show an error.
    selectedSection: () => nav?.querySelector<HTMLElement>("[data-settings-section][aria-current=page]")?.dataset.settingsSection ?? panel.active,
    caches,
    replaceRoot(before: HTMLElement, after: HTMLElement) {
      const section = before.dataset.settingsPanel!;
      if (caches.get(section) !== before) return;
      for (const key of ["settingsPanel", "settingsSource", "settingsAddress", "settingsSearch", "settingsHash"]) {
        if (before.dataset[key] !== undefined) after.dataset[key] = before.dataset[key];
      }
      disposePage(before);
      caches.set(section, after);
    },
    drop(section: string) {
      if (panel.loading?.section === section) panel.loading = null;
      const before = caches.get(section);
      if (before) {
        disposePage(before);
        if (before.parentElement === body) before.remove();
      }
      caches.delete(section);
    },
  };
}

interface SettingsNavState {
  host: DirectoryHost;
  pid: string;
  pfx: string;
  secs: string[];
  opened: { kind: string; section: string } | null;
  open(kind: string, section: string, fetchPath?: string): void;
  openGlobal(fromProject?: boolean): void;
  openProj(fromGlobal: boolean): void;
  byProjUrl(href: string, fromPage?: boolean): boolean;
  byGlobUrl(href: string, fromPage?: boolean): boolean;
}

function bindSettingsNavigationEvents(s: SettingsNavState) {
  const { host, pid, pfx, secs } = s;
  const known = (section: string) => Boolean(settingsRow(section));
  const covered = () => ["settings", "project-settings"].includes(host.coverKind?.() || "");
  const openedPlace = () => s.opened!.kind + " " + s.opened!.section;
  // The request may carry a return trip's need, source and carry (specs/draft-and-return §2.4); the owner checks and keeps them.
  document.addEventListener("molis-work:open-settings-path", (event) => {
    const detail =
      (event as CustomEvent).detail && typeof (event as CustomEvent).detail === "object"
        ? (event as CustomEvent).detail
        : {};
    const href = typeof detail.href === "string" ? detail.href : "",
      wasOpen = covered();
    s.opened = null;
    if (s.byProjUrl(href, true) || s.byGlobUrl(href, true)) {
      event.preventDefault?.();
      host.returns?.open(detail, openedPlace(), wasOpen);
    } else host.returns?.refuse(detail.return_id);
  });
  document.addEventListener("molis-work:open-settings-section", (event) => {
    const section = (event as CustomEvent).detail?.section;
    if ((event as CustomEvent).detail?.scope === "project") {
      if (pid && secs.includes(section)) {
        event.preventDefault?.();
        s.open("project-settings", section);
      }
      return;
    }
    if (typeof section === "string" && known(section)) {
      event.preventDefault?.();
      s.open("settings", section);
    }
  });
  const requestedSection = new URLSearchParams(location.search).get("settings");
  if (requestedSection)
    setTimeout(() => {
      const address = new URL(location.href);
      address.searchParams.delete("settings");
      history.replaceState(history.state, "", address);
      if (known(requestedSection)) s.open("settings", requestedSection);
    }, 0);
  const requestedPath = new URLSearchParams(location.search).get("settingsPath");
  if (requestedPath)
    setTimeout(() => {
      const address = new URL(location.href);
      address.searchParams.delete("settingsPath");
      history.replaceState(history.state, "", address);
      const asked = new URL(requestedPath, location.origin);
      if (s.byProjUrl(asked.href) || s.byGlobUrl(asked.href, false)) return;
      s.open("settings", "appearance");
    }, 0);
  // After the boot address opened the settings (the two timers above): the return trips are judged against the cover as it is then.
  if (host.returns) setTimeout(host.returns.start, 0);
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  // ⌘, / Ctrl+, (user 12-06, BLIND-23), where this page draws the settings entry; a terminal and an open dialog keep the key.
  document.addEventListener("keydown", (event) => {
    if (
      event.key !== "," ||
      event.defaultPrevented ||
      event.repeat ||
      composing(event) ||
      event.shiftKey ||
      event.altKey
    )
      return;
    if (!(MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
    if (!document.querySelector<HTMLElement>('[data-directory-open="settings"]')) return;
    if (
      document.querySelector<HTMLElement>("dialog[open]") ||
      (event.target as HTMLElement)?.closest?.<HTMLElement>(".xterm")
    )
      return;
    event.preventDefault();
    s.openGlobal();
  });
  document.addEventListener("click", (event) => {
    const projectOpener = (event.target as HTMLElement).closest<HTMLElement>("[data-directory-open=project-settings]");
    if (projectOpener) {
      if (projectOpener.tagName === "A" && modifiedClick(event)) return;
      if (projectOpener.tagName === "A") event.preventDefault();
      // The workspace click handler can already have activated the destination. The button belongs to the source.
      s.openProj(!!projectOpener.closest("[data-plugin-section=settings]"));
      return;
    }
    const globalOpener = (event.target as HTMLElement).closest<HTMLElement>("[data-directory-open=settings]");
    if (globalOpener) {
      s.openGlobal(!!globalOpener.closest("[data-plugin-section=project-settings]"));
      return;
    }
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
    if (!link || modifiedClick(event) || event.defaultPrevented) return;
    const url = new URL(link.href, location.origin);
    if (url.origin !== location.origin || url.pathname === "/locale" || url.pathname.startsWith("/locale?")) return;
    const inSettingsShell = link.closest<HTMLElement>(
      "[data-work-surface=settings], [data-work-surface=project-settings], [data-directory-panel=settings], [data-directory-panel=project-settings]",
    );
    const wasOpen = covered();
    s.opened = null;
    if (s.byProjUrl(link.href, !inSettingsShell) || s.byGlobUrl(link.href, !inSettingsShell)) {
      event.preventDefault();
      if (!inSettingsShell) host.returns?.link(link, link.href, openedPlace(), wasOpen);
      return;
    }
    if (inSettingsShell && link.matches(".settings-nav-back") && url.pathname === pfx + "/") {
      event.preventDefault();
      if (!host.closeCover?.()) {
        host.setDirectory?.("root", true, false);
        host.setExclusive?.(null);
      }
    }
  });
  document.addEventListener("submit", (event) => {
    const form = event.target as HTMLFormElement;
    if (
      event.defaultPrevented ||
      !form.closest?.<HTMLElement>("[data-work-surface=settings], [data-work-surface=project-settings]")
    )
      return;
    if ((form.getAttribute("method") || "get").toLowerCase() !== "get") return;
    const url = new URL(
      form.getAttribute("action") ||
        form.closest<HTMLElement>("[data-settings-source]")?.dataset.settingsSource ||
        location.href,
      location.origin,
    );
    url.search = new URLSearchParams(
      [...new FormData(form, event.submitter)].map(([key, value]) => [key, String(value)]),
    ).toString();
    if (s.byProjUrl(url.href) || s.byGlobUrl(url.href)) event.preventDefault();
  });
}

function settingsPageBridge(host: DirectoryHost, root: HTMLElement, options: PanelOptions) {
  return {
    address: () => new URL(root.dataset.settingsSource || location.href, location.origin),
    replace: (next: URL, change?: PanelChange) => {
      const path = next.pathname + next.search + next.hash;
      root.dataset.settingsSource = path;
      root.dataset.settingsSearch = next.search;
      root.dataset.settingsHash = next.hash;
      const target = new URL(next),
        base = new URL(options.sectionPath(root.dataset.settingsPanel!), location.origin);
      // embed selects the response layout, not a different place in this settings category.
      target.searchParams.delete("embed");
      base.searchParams.delete("embed");
      const nested = target.href !== base.href;
      if (!nested) delete root.dataset.settingsAddress;
      else if (root.dataset.settingsAddress) root.dataset.settingsAddress = path;
      if (root.isConnected && root.closest<HTMLElement>("[data-work-surface]")?.dataset.workSurface === options.kind) {
        host.noteCover?.(
          options.kind,
          root.dataset.settingsPanel + (nested ? " " + path : ""),
          change?.history === "replace",
        );
      }
    },
  };
}

function projectSectionFromPath(pathname: string, projectPrefix: string, projectSections: string[]) {
  if (!projectPrefix || !pathname.startsWith(projectPrefix + "/settings")) return "";
  const rest = pathname.slice((projectPrefix + "/settings").length).replace(/\/+$/, "") || "";
  if (!rest) return "general";
  const section = rest.split("/")[1];
  return projectSections.includes(section) ? section : "";
}

function globalSectionFromPath(pathname: string) {
  if (pathname === "/settings") return "appearance";
  const slug = pathname.replace(/^\/settings\//, "").split("/")[0];
  if (!slug || slug === pathname) return "";
  if (declared(UNLISTED_SETTINGS_ROWS, slug)) return UNLISTED_SETTINGS_ROWS[slug];
  const rows = settingsRows();
  if (rows.some((row) => row.dataset.settingsSection === slug)) return slug;
  // A plugin's short address can pick a form only if this project has just one matching installation.
  const forms = rows.filter((row) => row.dataset.settingsFormOwner === slug);
  return forms.length === 1 ? forms[0].dataset.settingsSection : "";
}

function resolveGlobalSettingsRequest(href: string, projectId: string, projectPrefix: string, fromPage?: boolean) {
  const url = new URL(href, location.origin);
  if (url.origin !== location.origin) return null;
  const isGlobal = (path: string) => /^\/settings\//.test(path);
  const unprefixed =
    projectPrefix && url.pathname.startsWith(projectPrefix + "/") ? url.pathname.slice(projectPrefix.length) : "";
  const pathname = isGlobal(unprefixed) ? unprefixed : url.pathname;
  if (!isGlobal(pathname)) return null;
  const section = globalSectionFromPath(pathname);
  if (!section) return null;
  if (
    settingsRow(section)?.dataset.settingsFormOwner ||
    (section === "appearance" && pathname === "/settings/appearance")
  )
    return { section, fetchPath: undefined };
  if (!fromPage && projectId && settingsRow(section)?.dataset.settingsPluginPage !== undefined)
    url.searchParams.set("project", projectId);
  const page = pathname.replace(/^\/settings\//, "").split("/")[0];
  return {
    section,
    fetchPath:
      pathname +
      (fromPage === true ? keptAddress(url, GLOBAL_DEFAULTS, GLOBAL_QUERY_EXTRAS, page) : url.search + url.hash),
  };
}

function bindSettingsKindPanel(
  kind: "settings" | "project-settings",
  projectId: string,
  projectPrefix: string,
  panelEnv: PanelEnv,
) {
  const options: PanelOptions =
    kind === "settings"
      ? {
          kind,
          preset: "appearance",
          sectionPath: (section) =>
            projectId ? "/settings/" + section + "?project=" + encodeURIComponent(projectId) : "/settings/" + section,
          local: (section) => document.querySelector<HTMLElement>('[data-settings-page="' + CSS.escape(section) + '"]'),
        }
      : {
          kind,
          preset: "general",
          sectionPath: (section) =>
            section === "general" ? projectPrefix + "/settings" : projectPrefix + "/settings/" + section,
        };
  return createSettingsPanel(
    document.querySelector<HTMLElement>("[data-directory-panel=" + kind + "]")!,
    document.querySelector<HTMLElement>("[data-work-surface=" + kind + "]")!,
    options,
    panelEnv,
  );
}

/** Global and project settings: directory holds categories; exclusive work surfaces hold the document. */
export const createSettingsDirectory = (host: DirectoryHost) => {
  const { setDirectory, setExclusive } = host;
  const projectId = host.projectId || document.body.dataset.projectId || "";
  const projectPrefix = projectId ? "/projects/" + encodeURIComponent(projectId) : "";
  const projectSections: string[] = PLATFORM_PROJECT_SETTINGS_REGISTRY.map((section) => section.id);
  let lastSettingsSection = "appearance";
  const retained = new WeakMap<HTMLElement, PanelLifetime>();
  const disposePage = (root: HTMLElement) => {
    retained.get(root)?.dispose();
    retained.delete(root);
  };
  // A save whose answer already says this provider can run is not read again (specs/draft-and-return §3.4).
  const modelSaved = async ({ first, ready }: { first?: boolean; ready?: boolean } = {}) => {
    try {
      await host.returns?.saved("model", ready === true);
    } finally {
      if (first) document.dispatchEvent(new CustomEvent("molis-work:model-ready"));
    }
  };
  const bindEmbed = (root: HTMLElement, options: PanelOptions) => {
    let owner = root;
    const page = {
      address: () => settingsPageBridge(host, owner, options).address(),
      replace: (next: URL, change?: PanelChange) => settingsPageBridge(host, owner, options).replace(next, change),
      saved: (kind: Parameters<DirectoryHost["returns"]["saved"]>[0]) => host.returns?.saved(kind),
      retain: (lifetime: PanelLifetime) => retained.set(owner, lifetime),
      replaced: (before: HTMLElement, after: HTMLElement) => {
        for (const panel of [globalSettings, projectSettings]) panel?.replaceRoot(before, after);
        if (owner === before) owner = after;
      },
    };
    globalThis.molisWorkBindSettingsPage(root, { page, saved: modelSaved });
  };
  const panelEnv: PanelEnv = {
    host,
    retained,
    disposePage,
    bindEmbed,
    noteSettingsSection: (section) => {
      lastSettingsSection = section;
    },
  };
  const bindGlobal = () => bindSettingsKindPanel("settings", projectId, projectPrefix, panelEnv);
  const bindProject = () => bindSettingsKindPanel("project-settings", projectId, projectPrefix, panelEnv);
  let globalSettings = bindGlobal(),
    projectSettings = bindProject();
  const openShell = (kind: string, section: string, fetchPath?: string) => {
    nav.opened = { kind, section: section || (kind === "project-settings" ? "general" : "appearance") };
    setDirectory?.(kind, true, true);
    setExclusive?.(kind);
    if (kind === "project-settings") {
      projectSettings ||= bindProject();
      void projectSettings?.loadSection(section || "general", fetchPath);
    } else {
      globalSettings ||= bindGlobal();
      void globalSettings?.loadSection(section || "appearance", fetchPath);
    }
  };
  const reopen =
    (kind: string, panel: () => ReturnType<typeof createSettingsPanel>, fallback: string) => (place?: string) => {
      const [section, ...address] = String(place || "").split(" ");
      openShell(kind, section || panel()?.getActive() || fallback, address.join(" ") || undefined);
    };
  host.registerCover?.(
    "settings",
    reopen("settings", () => globalSettings, "appearance"),
  );
  host.registerCover?.(
    "project-settings",
    reopen("project-settings", () => projectSettings, "general"),
  );
  const nav: SettingsNavState = {
    host,
    pid: projectId,
    pfx: projectPrefix,
    secs: projectSections,
    opened: null,
    open: openShell,
    openGlobal: (fromProject = host.coverKind?.() === "project-settings") => {
      const selected = fromProject && projectSettings?.selectedSection();
      const peer = selected === "rules" ? "authorizations" : selected;
      if (peer && settingsRow(peer)) return openShell("settings", peer);
      const active = globalSettings?.getActive() || "";
      openShell("settings", active && active !== KIT_SETTINGS_SECTION ? active : lastSettingsSection);
    },
    openProj: (fromGlobal) => {
      const selected = fromGlobal && globalSettings?.selectedSection();
      const peer = selected === "authorizations" ? "rules" : selected;
      openShell("project-settings", peer && projectSections.includes(peer) ? peer : projectSettings?.getActive() || "general");
    },
    byProjUrl: (href, fromPage) => {
      const resolved = resolveProjectSettingsRequest(href, projectPrefix, projectSections, fromPage);
      if (!resolved) return false;
      projectSettings ||= bindProject();
      openShell("project-settings", resolved.section, resolved.fetchPath);
      return true;
    },
    byGlobUrl: (href, fromPage) => {
      const resolved = resolveGlobalSettingsRequest(href, projectId, projectPrefix, fromPage);
      if (!resolved) return false;
      globalSettings ||= bindGlobal();
      if (!globalSettings) return false;
      nav.opened = { kind: "settings", section: resolved.section };
      setDirectory?.("settings", true, true);
      setExclusive?.("settings");
      void globalSettings.loadSection(resolved.section, resolved.fetchPath);
      return true;
    },
  };
  bindSettingsNavigationEvents(nav);
  // A settings page can be detached while the list changes a level or quiet time.
  // Pass the receipt to the cached form, leaving its unsubmitted fields in place.
  document.addEventListener("molis-work:notice-settings-kept", event => {
    const panel = globalSettings?.caches.get("notifications");
    panel?.dispatchEvent(new CustomEvent("notice-settings-kept", { detail: (event as CustomEvent).detail }));
  });
  const leave = (section: string) => {
    if (lastSettingsSection === section && !settingsRow(section, "settings")) lastSettingsSection = "appearance";
    for (const [panel, first, kind] of [
      [globalSettings, "appearance", "settings"],
      [projectSettings, "general", "project-settings"],
    ] as const) {
      if (!panel) continue;
      panel.drop(section);
      if (panel.getActive() !== section) continue;
      if (settingsRow(section, kind)) {
        if (!host.coverKind || host.coverKind() === kind) void panel.loadSection(section, undefined, { fresh: true });
      } else void panel.loadSection(first);
    }
  };
  return {
    loadSection: (section: string, path: string) => globalSettings?.loadSection(section, path),
    loadProjectSection: (section: string, path: string) => projectSettings?.loadSection(section, path),
    getActive: () => globalSettings?.getActive(),
    getProjectActive: () => projectSettings?.getActive(),
    leave,
  };
};

function resolveProjectSettingsRequest(
  href: string,
  projectPrefix: string,
  projectSections: string[],
  fromPage?: boolean,
) {
  const url = new URL(href, location.origin);
  if (url.origin !== location.origin) return null;
  const section = projectSectionFromPath(url.pathname, projectPrefix, projectSections);
  if (!section) return null;
  const extra = keptAddress(url, PROJECT_DEFAULTS, PROJECT_QUERY_EXTRAS, section);
  const linkedItem = section === "kit" && ["install", "draft_ref"].some(name => new URLSearchParams(extra).has(name));
  const guidanceTarget = section === "guidance" && url.searchParams.has("draft_ref");
  const fetchPath =
    linkedItem || guidanceTarget
      ? url.pathname + (linkedItem || fromPage === true ? extra : url.search)
      : undefined;
  return { section, fetchPath };
}

export function showSettingsPanel(
  body: HTMLElement,
  pool: HTMLElement | null,
  node: HTMLElement,
  turnDirection?: string,
  quiet = false,
  restore?: () => void,
) {
  if (!body || !node) return;
  // Reset scroll before mutating DOM when scrolled: preserves synchronous top-reset without forcing style+layout after DOM writes.
  if (!quiet && !restore && (body.scrollTop || body.scrollLeft)) {
    body.scrollTop = 0;
    body.scrollLeft = 0;
  }
  if (node.ownerDocument !== document) document.adoptNode(node);
  const hadPanel = [...body.children].some((child) => child !== node && child.matches("[data-settings-panel]"));
  [...body.children].forEach((child) => {
    if (child === node) return;
    // A declarative settings form has no page grant or plugin client. Keep its inputs with the cached panel.
    if (child.querySelector("[data-settings-editor] > iframe[data-plugin-frame]")) {
      (child as HTMLElement).hidden = true;
    } else if (child.matches("[data-work-surface]") && pool) {
      (child as HTMLElement).hidden = true;
      pool.append(child);
    } else child.remove();
  });
  if (node.parentElement !== body) body.append(node);
  node.hidden = false;
  globalThis.molisWorkPreferences?.sync?.();
  if (quiet) return;
  if (hadPanel && node.matches("[data-settings-panel]")) {
    globalThis.molisCraft?.turn?.(node, turnDirection === "back");
  }
  if (restore) return restore();
  requestAnimationFrame(() => {
    if (node.parentElement !== body || node.hidden) return;
    body.scrollTop = 0;
    body.scrollLeft = 0;
  });
}
