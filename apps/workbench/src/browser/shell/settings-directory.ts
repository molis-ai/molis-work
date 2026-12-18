import type { DirectoryHost } from "./ports.js";
import { PROJECT_ID_HASH_SECTION, PROJECT_SETTINGS_QUERY_EXTRAS, SETTINGS_ADDRESS_DEFAULTS } from "../../settings-address-params.js";

import { settingsContentOf } from "../../settings-content.js";
import {
  KIT_SETTINGS_SECTIONS,
  MOVED_SETTINGS_ADDRESSES,
  PLATFORM_PROJECT_SETTINGS_REGISTRY,
  PLATFORM_SETTINGS_HASHES,
  PLATFORM_SETTINGS_QUERY,
  UNLISTED_SETTINGS_ROWS,
} from "../../platform-settings-registry.js";

interface PanelOptions {
  kind: string;
  preset: string;
  sectionPath(section: string): string;
  local?(section: string): HTMLElement | null;
}
interface PanelLifetime {
  dispose(): void;
  beforeReplace(): Promise<boolean>;
}
type PanelChange = { history?: string };

/**
 * Global and project settings: directory holds categories; exclusive work surfaces hold the document.
 *
 * - `pageOf`: Where a loaded page was opened from. Pages that keep their state in the address (the open rule, a filter) read and update this; the cover remembers it, so a reload comes back to it.
 * - `ensurePageScripts`: Load the section’s scripts before showing its controls.
 * - `ensureStyleSheets`: A plugin's settings page brings its own sheet (PG-070); the fetched page's head is dropped, so its links are put in this page's head, after the shared sheet, once.
 * - `bindEmbed`: Pages whose script reads where it was opened from (a Character's prompts, the diagnostics anchor) get the address the cover loaded, not the workbench's.
 * - `showNode`: A plugin's own surface shown as a settings page (角色) goes back where it lives, still bound.
 * - `loadSection (local sections)`: A section a plugin already renders in this page (角色) is shown as it is, with its state.
 * - `loadSection (nested pages)`: A page inside the section (one method's detail) is kept only until the section itself is asked for.
 * - `loadSection (failure)`: The reason and a way to try again, where the section would be.
 * - `reread`: A page that changed something asks to be read again (`molisWorkRereadSettings`, browser/settings/reread.ts): that page is fetched and swapped where it stands, quietly (no turn, the same scroll), keeping the address it had; nothing else on the page moves.
 * - `bindGlobal`: A plugin that renders its settings page into this workbench marks it; that page is shown in place.
 * - `globalSectionFromPath (pages without a row)`: 全部能力, 提示词, 判断规则 and 调用记录 open under the row they sit under.
 * - `globalSectionFromPath (projects)`: Every project on this machine: reached from its links (onboarding, a page with no project), not listed as a category.
 * - `reopen`: History and the bar reopen a settings cover on the section it last showed. A place is "<section>" or "<section> <address>" (a nested page such as one role's prompts).
 * - `openGlobalSettingsFromUrl`: A project page draws root links under its own prefix; a global page named there is still the global page.
 * - `openGlobalSettingsFromUrl (moved pages)`: A settings address that moved opens the page it moved to.
 * - `molis-work:model-ready` (models): `modelSaved` below sends it, when the model settings page reports the first model that can run, after the return trip on these settings (settings-return.ts) was read and, when met, settled and taken back. What it means, who hears it and how it reaches other tabs is written once, in that event's entry in `packages/contracts/src/platform/dom-events.ts`, not here.
 * - `returns`: the window's return trips (specs/draft-and-return). A request or a link from outside the settings opens one; a page inside them reports a save through `saved`.
 * - `molis-work:open-settings-section`: A plugin whose page lives in settings (角色) is opened there, from search, a link or an old tab.
 * - `?settings=`: “?settings=<section>” on the workbench address opens that settings page once the workbench has landed.
 * - `?settingsPath=`: “?settingsPath=<address>” is a settings page that was opened directly; the server sent it here to open in place.
 * - `link clicks`: A page that holds its own link back (a planning editor while it saves) keeps the person where they are.
 * - `GET forms`: A page's own filters (能力's scope and search) are GET forms: they load the filtered page in place, not a new page.
 * - `leave`: A section whose row went with its plugin (Coding's): its cached page is dropped, and a list that was showing it goes back to its first.
 */
// The pages' own address declarations (settings-address-params.ts): a page that hands over a settings address can only keep what the
// page being opened reads. A page adds its own variables to the defaults of its kind; a plugin page has the defaults only.
export const GLOBAL_DEFAULTS = SETTINGS_ADDRESS_DEFAULTS.global;
export const PROJECT_DEFAULTS = SETTINGS_ADDRESS_DEFAULTS.project;
export const GLOBAL_QUERY_EXTRAS = PLATFORM_SETTINGS_QUERY;
export const PROJECT_QUERY_EXTRAS = PROJECT_SETTINGS_QUERY_EXTRAS;
export const ADDRESS_HASHES = PLATFORM_SETTINGS_HASHES;

export { PROJECT_ID_HASH_SECTION };

export const createSettingsDirectory = (host: DirectoryHost) => {
  const { setDirectory, setExclusive, hideDirectory } = host;
  const projectId = host.projectId || document.body.dataset.projectId || "";
  const projectPrefix = projectId ? "/projects/" + encodeURIComponent(projectId) : "";
  const declared = <T>(table: Readonly<Record<string, T>>, key: string) =>
    Object.prototype.hasOwnProperty.call(table, key) ? table[key] : "";
  // A plugin settings page's own address parameters (BL-543) come from its directory row: the Manifest declares them, the server
  // renders them as data-settings-address-*, and only the pages that declared some have them.
  const settingsRows = () => [...document.querySelectorAll<HTMLElement>("[data-directory-panel=settings] [data-settings-section]")];
  const settingsRow = (section: string) => settingsRows().find((row) => row.dataset.settingsSection === section);
  const addressOf = (section: string) => {
    const row = settingsRow(section);
    return { query: row?.dataset.settingsAddressQuery || "", hash: row?.dataset.settingsAddressHash || "" };
  };
  const keptQuery = (search: string, defaults: string, extras: Readonly<Record<string, string>>, section: string) => {
    const allowed = (defaults + " " + (declared(extras, section) || addressOf(section).query)).trim().split(/ +/).filter(Boolean);
    const kept = new URLSearchParams();
    for (const [key, value] of new URLSearchParams(search || "")) if (allowed.includes(key)) kept.append(key, value);
    const text = kept.toString();
    return text ? "?" + text : "";
  };
  const keptHash = (hash: string, section: string) =>
    !hash
      ? ""
      : (declared(ADDRESS_HASHES, section) + " " + addressOf(section).hash).split(" ").includes(hash) ||
          (section === PROJECT_ID_HASH_SECTION && /^#[A-Za-z0-9][A-Za-z0-9._~-]{0,199}$/u.test(hash))
        ? hash
        : "";
  const keptAddress = (url: URL, defaults: string, extras: Readonly<Record<string, string>>, section: string) =>
    keptQuery(url.search, defaults, extras, section) + keptHash(url.hash, section);
  const UNLISTED_ROWS = UNLISTED_SETTINGS_ROWS;
  // 能力包 and its pages are the bar's 能力包 key's: 设置 reopens on the last page of its own, never on one of these.
  const KIT_SECTIONS = KIT_SETTINGS_SECTIONS;
  const MOVED = MOVED_SETTINGS_ADDRESSES;
  const PROJECT_SECTIONS: string[] = PLATFORM_PROJECT_SETTINGS_REGISTRY.map((section) => section.id);
  let lastSettingsSection = "appearance";
  const retained = new WeakMap<HTMLElement, PanelLifetime>();
  const disposePage = (root: HTMLElement) => {
    retained.get(root)?.dispose();
    retained.delete(root);
  };
  const pageOf = (root: HTMLElement, options: PanelOptions) => ({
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
      // A panel opened from the directory keeps its cached form when it changes its own address.
      if (!nested) delete root.dataset.settingsAddress;
      else if (root.dataset.settingsAddress) root.dataset.settingsAddress = path;
      if (root.isConnected && root.closest<HTMLElement>("[data-work-surface]")?.dataset.workSurface === options.kind) {
        host.noteCover?.(options.kind, root.dataset.settingsPanel + (nested ? " " + path : ""), change?.history === "replace");
      }
    },
  });
  // A form can be submitted as soon as it is visible. Load its code before showNode so the
  // first bind is synchronous. A leading space distinguishes attributes from script selectors.
  const ensurePageScripts = (html: string) => {
    const pending = [];
    if (html.includes(" data-connectors-settings")) pending.push(globalThis.molisWorkBindConnectorsSettings.prepare());
    if (html.includes(" data-model-settings")) pending.push(globalThis.molisWorkBindModelSettings.prepare());
    if (html.includes(" data-storage-settings")) pending.push(globalThis.molisWorkBindStorageSettings.prepare());
    if (/data-functions=|data-mcp-access|data-functions-settings|data-authorization-settings/.test(html)) {
      pending.push(globalThis.molisWorkLoadCapabilities());
    }
    return Promise.all(pending);
  };
  const stylesheets = new Set<string>();
  const ensureStyleSheets = (html: string) => {
    const sources = settingsSheets(html);
    return Promise.all(
      sources.map(
        (href) =>
          new Promise<void>((resolve) => {
            if (stylesheets.has(href) || document.querySelector<HTMLElement>('link[rel="stylesheet"][href="' + href + '"]'))
              return resolve();
            const link = document.createElement("link");
            link.rel = "stylesheet";
            link.href = href;
            link.onload = () => {
              stylesheets.add(href);
              resolve();
            };
            link.onerror = () => {
              link.remove();
              resolve();
            };
            document.head.append(link);
          }),
      ),
    );
  };
  const returns = host.returns;
  // A save whose answer already says this provider can run is not read again (specs/draft-and-return §3.4).
  const modelSaved = async ({ first, ready }: { first?: boolean; ready?: boolean } = {}) => {
    try {
      await returns?.saved("model", ready === true);
    } finally {
      if (first) document.dispatchEvent(new CustomEvent("molis-work:model-ready"));
    }
  };
  const bindEmbed = (root: HTMLElement, options: PanelOptions) => {
    let owner = root;
    const page = {
      address: () => pageOf(owner, options).address(),
      replace: (next: URL, change?: PanelChange) => pageOf(owner, options).replace(next, change),
      saved: (kind: Parameters<DirectoryHost["returns"]["saved"]>[0]) => returns?.saved(kind),
      retain: (lifetime: PanelLifetime) => retained.set(owner, lifetime),
      replaced: (before: HTMLElement, after: HTMLElement) => {
        for (const panel of [globalSettings, projectSettings]) panel?.replaceRoot(before, after);
        if (owner === before) owner = after;
      },
    };
    globalThis.molisWorkBindSettingsPage(root, { page, saved: modelSaved });
  };
  const extractContent = settingsContentOf;
  const modifiedClick = (event: MouseEvent) => event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1;
  const bindPanel = (navRoot: HTMLElement, bodyRoot: HTMLElement, options: PanelOptions) => {
    if (!navRoot || !bodyRoot) return null;
    const nav = navRoot.querySelector<HTMLElement>("[data-settings-directory-nav]");
    const body = bodyRoot.querySelector<HTMLElement>("[data-settings-stage-body]") || bodyRoot;
    const caches = new Map<string, HTMLElement>();
    const preset = body.querySelector<HTMLElement>("[data-settings-panel='" + options.preset + "']");
    if (preset) caches.set(options.preset, preset);
    let active = options.preset;
    let loading: { path: string; section: string } | null = null;
    const markNav = (section: string) => {
      if (options.kind === "settings" && section && !KIT_SECTIONS.includes(section)) lastSettingsSection = section;
      nav?.querySelectorAll<HTMLElement>("[data-settings-section]").forEach((button) => {
        const current = button.dataset.settingsSection === section;
        if (current) {
          button.setAttribute("aria-current", "page");
          button.classList.add("is-selected");
        } else {
          button.removeAttribute("aria-current");
          button.classList.remove("is-selected");
        }
      });
    };
    const pool = document.querySelector<HTMLElement>("[data-surface-pool]");
    const showNode = (node: HTMLElement, direction?: string, quiet = false) => showSettingsPanel(body, pool, node, direction, quiet);
    const sectionOrder = () =>
      [...(nav?.querySelectorAll<HTMLElement>("[data-settings-section]") || [])].map((item) => item.dataset.settingsSection);
    const navRow = (section: string) =>
      [...(nav?.querySelectorAll<HTMLElement>("[data-settings-section]") || [])].find((row) => row.dataset.settingsSection === section) ||
      null;
    const stampOf = (section: string) => {
      const row = navRow(section);
      return row && (row.dataset.settingsGeneration || row.dataset.settingsDigest)
        ? (row.dataset.settingsGeneration || "") + "\0" + (row.dataset.settingsDigest || "")
        : "";
    };
    const directionTo = (nextSection: string) => {
      const order = sectionOrder();
      const fromIndex = order.indexOf(active);
      const toIndex = order.indexOf(nextSection);
      return fromIndex >= 0 && toIndex >= 0 && toIndex < fromIndex ? "back" : "forward";
    };
    const loadFromHtml = (
      section: string,
      html: string,
      fetchPath?: string,
      quiet = false,
      keep: Record<string, string | undefined> | null = null,
    ) => {
      const page = new DOMParser().parseFromString(html, "text/html");
      const wrap = extractContent(page);
      (wrap as HTMLElement).dataset.settingsPanel = section;
      (wrap as HTMLElement).dataset.settingsSource = fetchPath || options.sectionPath(section);
      const stamp = stampOf(section);
      if (stamp) (wrap as HTMLElement).dataset.settingsStamp = stamp;
      if (fetchPath) {
        const address = new URL(fetchPath, location.origin);
        (wrap as HTMLElement).dataset.settingsAddress = fetchPath;
        (wrap as HTMLElement).dataset.settingsSearch = address.search;
        (wrap as HTMLElement).dataset.settingsHash = address.hash;
      }
      if (keep) for (const [key, value] of Object.entries(keep)) if (value !== undefined) (wrap as HTMLElement).dataset[key] = value;
      const before = caches.get(section);
      if (before) disposePage(before);
      caches.set(section, wrap as HTMLElement);
      globalThis.molisWorkInstallSettingsText?.(wrap as HTMLElement, page);
      const dir = directionTo(section);
      showNode(wrap as HTMLElement, dir, quiet);
      active = section;
      markNav(section);
      bindEmbed(wrap as HTMLElement, options);
    };
    const loadSection = async (section: string, fetchPath?: string, fresh = false) => {
      if (!body) return;
      const dir = directionTo(section);
      const local = options.local?.(section);
      if (local) {
        loading = null;
        host.noteCover?.(options.kind, section);
        showNode(local, dir);
        active = section;
        markNav(section);
        return;
      }
      const cached = caches.get(section);
      const currentStamp = stampOf(section);
      const staleStamp = Boolean(cached && currentStamp && cached.dataset.settingsStamp !== currentStamp);
      const staleFrame = Boolean(
        cached &&
          (cached.matches('[data-plugin-slot="workbench.settings"]') ||
            cached.querySelector<HTMLElement>('[data-plugin-slot="workbench.settings"]')) &&
          !cached.querySelector<HTMLIFrameElement>("iframe[data-plugin-frame]"),
      );
      if (!fresh && !fetchPath && cached && !staleFrame && !staleStamp && !cached.dataset.settingsAddress) {
        loading = null;
        host.noteCover?.(options.kind, section);
        showNode(cached, dir);
        bindEmbed(cached, options);
        active = section;
        markNav(section);
        return;
      }
      const requestKey = fetchPath || section;
      // The same page is still loading (the cover was closed and opened again meanwhile): it is the place shown, so the cover says so.
      if (loading?.path === requestKey) {
        host.noteCover?.(options.kind, section + (fetchPath ? " " + fetchPath : ""));
        return;
      }
      const request = { section, path: requestKey };
      loading = request;
      host.noteCover?.(options.kind, section + (fetchPath ? " " + fetchPath : ""));
      const status = document.createElement("p");
      status.dataset.settingsLoading = "1";
      status.className = "mw-loading";
      status.setAttribute("role", "status");
      status.textContent = globalThis.t.text("workbench.settings-directory.loading-settings");
      showNode(status);
      try {
        const path = fetchPath || options.sectionPath(section);
        while (loading === request) {
          const locale = document.documentElement.dataset.uiLanguageTag;
          const html = await molisWorkRequest<string>(path, {
            as: "text",
            headers: { Accept: "text/html" },
            fallback: globalThis.t.text("workbench.settings-directory.try-again-moment"),
          });
          await ensurePageScripts(html);
          if (html.includes("data-kit-settings")) await globalThis.molisWorkLoadKit();
          await ensureStyleSheets(html);
          if (loading !== request) return;
          if (locale === document.documentElement.dataset.uiLanguageTag) {
            loadFromHtml(section, html, fetchPath);
            return;
          }
        }
      } catch (error) {
        if (loading !== request) return;
        const failed = document.createElement("div");
        failed.className = "mw-empty mw-empty--error";
        failed.dataset.settingsLoading = "1";
        failed.setAttribute("role", "alert");
        failed.innerHTML =
          '<span class="mw-empty__mark"><svg aria-hidden="true"><use href="#icon-circle-alert"></use></svg></span><strong></strong><p></p><button class="mw-btn mw-btn--secondary" type="button"></button>';
        // A page that is not there is not fixed by trying again (F-20): say so, and offer the settings' first page instead.
        const missing = (error as { status?: number })?.status === 404 && section !== options.preset;
        failed.querySelector("strong")!.textContent = missing
          ? globalThis.t.text("workbench.settings-directory.page-missing")
          : globalThis.t.text("workbench.settings-directory.couldn-t-load-settings");
        if (missing) failed.querySelector("p")!.textContent = globalThis.t.text("workbench.settings-directory.page-missing-detail");
        else molisWorkRequest.show(failed.querySelector("p")!, error);
        const retry = failed.querySelector("button")!;
        retry.textContent = missing
          ? globalThis.t.text("workbench.settings-directory.back-to-settings")
          : globalThis.t.text("common.control.retry");
        retry.addEventListener("click", () => {
          if (!body.contains(failed)) return;
          retry.disabled = true;
          if (loading === request) loading = null;
          void (missing ? loadSection(options.preset) : loadSection(section, fetchPath));
        });
        showNode(failed);
      } finally {
        if (loading === request) loading = null;
      }
    };
    // A page asks to be read again after a change it made (molisWorkRereadSettings): only that page, where it stands, with its own
    // address and scroll; a page that could not be read again shows why and a way to try again, as loading it does.
    const reread = async (root: HTMLElement) => {
      const section = root.dataset.settingsPanel,
        source = root.dataset.settingsSource || options.sectionPath(section!);
      const keep = {
        settingsSource: root.dataset.settingsSource,
        settingsSearch: root.dataset.settingsSearch,
        settingsHash: root.dataset.settingsHash,
      };
      const lifetime = retained.get(root);
      if (lifetime && !(await lifetime.beforeReplace())) return;
      try {
        const html = await molisWorkRequest<string>(source, { as: "text", headers: { Accept: "text/html" } });
        await ensurePageScripts(html);
        if (html.includes("data-kit-settings")) await globalThis.molisWorkLoadKit();
        await ensureStyleSheets(html);
        if (caches.get(section!) !== root || !root.isConnected) return;
        const scroll = body.scrollTop;
        loadFromHtml(section!, html, root.dataset.settingsAddress, true, keep);
        body.scrollTop = scroll;
      } catch {
        if (caches.get(section!) === root) void loadSection(section!, root.dataset.settingsAddress, true);
      }
    };
    body.addEventListener("molis-work:settings-reread", (event) => {
      const root = [...caches.values()].find((page) => page.contains(event.target as HTMLElement));
      if (!root) return;
      event.preventDefault();
      if ((event as CustomEvent).detail && typeof (event as CustomEvent).detail === "object")
        (event as CustomEvent).detail.read = reread(root);
    });
    nav?.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>("[data-settings-section]");
      if (!button) return;
      event.preventDefault();
      void loadSection(button.dataset.settingsSection || options.preset);
      hideDirectory?.();
    });
    const replaceRoot = (before: HTMLElement, after: HTMLElement) => {
      const section = before.dataset.settingsPanel;
      if (caches.get(section!) !== before) return;
      for (const key of ["settingsPanel", "settingsSource", "settingsAddress", "settingsSearch", "settingsHash"]) {
        if (before.dataset[key] !== undefined) after.dataset[key] = before.dataset[key];
      }
      disposePage(before);
      caches.set(section!, after);
    };
    const drop = (section: string) => {
      if (loading?.section === section) loading = null;
      const before = caches.get(section);
      if (before) {
        disposePage(before);
        if (before.parentElement === body) before.remove();
      }
      caches.delete(section);
    };
    return { loadSection, loadFromHtml, getActive: () => active, caches, replaceRoot, drop };
  };
  const bindGlobal = () =>
    bindPanel(
      document.querySelector<HTMLElement>("[data-directory-panel=settings]")!,
      document.querySelector<HTMLElement>("[data-work-surface=settings]")!,
      {
        kind: "settings",
        preset: "appearance",
        sectionPath: (section: string) => {
          const path = "/settings/" + section;
          return projectId ? path + "?project=" + encodeURIComponent(projectId) : path;
        },
        local: (section: string) => document.querySelector<HTMLElement>('[data-settings-page="' + CSS.escape(section) + '"]'),
      },
    );
  const bindProject = () =>
    bindPanel(
      document.querySelector<HTMLElement>("[data-directory-panel=project-settings]")!,
      document.querySelector<HTMLElement>("[data-work-surface=project-settings]")!,
      {
        kind: "project-settings",
        preset: "general",
        sectionPath: (section: string) => {
          const path = section === "general" ? projectPrefix + "/settings" : projectPrefix + "/settings/" + section;
          return path + "?embed=1";
        },
      },
    );
  let globalSettings = bindGlobal();
  let projectSettings = bindProject();
  const projectSectionFromPath = (pathname: string) => {
    if (!projectPrefix || !pathname.startsWith(projectPrefix + "/settings")) return "";
    const rest = pathname.slice((projectPrefix + "/settings").length).replace(/\/+$/, "") || "";
    if (!rest) return "general";
    const section = rest.split("/")[1];
    return PROJECT_SECTIONS.includes(section) ? section : "";
  };
  const globalSectionFromPath = (pathname: string) => {
    if (pathname === "/settings") return "appearance";
    const slug = pathname.replace(/^\/settings\//, "").split("/")[0];
    if (!slug || slug === pathname) return "";
    if (declared(UNLISTED_ROWS, slug)) return UNLISTED_ROWS[slug];
    const rows = settingsRows();
    if (rows.some((row) => row.dataset.settingsSection === slug)) return slug;
    // A plugin's short address can pick a form only if this project has just one matching installation.
    const forms = rows.filter((row) => row.dataset.settingsFormOwner === slug);
    return forms.length === 1 ? forms[0].dataset.settingsSection : "";
  };
  // The URL openers set the destination synchronously before accepting a return trip.
  let opened: { kind: string; section: string } | null = null;
  const openedPlace = () => opened!.kind + " " + opened!.section;
  const covered = () => ["settings", "project-settings"].includes(host.coverKind?.() || "");
  const openShell = (kind: string, section: string, fetchPath?: string) => {
    opened = { kind, section: section || (kind === "project-settings" ? "general" : "appearance") };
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
  const openProjectSettings = (section: string, fetchPath?: string) => openShell("project-settings", section, fetchPath);
  const reopen = (kind: string, panel: () => ReturnType<typeof bindPanel>, fallback: string) => (place?: string) => {
    const [section, ...address] = String(place || "").split(" ");
    const fetchPath = address.join(" ");
    openShell(kind, section || panel()?.getActive() || fallback, fetchPath || undefined);
  };
  host.registerCover?.(
    "settings",
    reopen("settings", () => globalSettings, "appearance"),
  );
  host.registerCover?.(
    "project-settings",
    reopen("project-settings", () => projectSettings, "general"),
  );
  // fromPage: a page handed this address over (filtered to what the page being opened reads); the server's boot address and a page's
  // own GET form keep the address they built, as before.
  const openProjectSettingsFromUrl = (href: string, fromPage?: boolean) => {
    const url = new URL(href, location.origin);
    if (url.origin !== location.origin) return false;
    const projectSection = projectSectionFromPath(url.pathname);
    if (!projectSection) return false;
    const extra = keptAddress(url, PROJECT_DEFAULTS, PROJECT_QUERY_EXTRAS, projectSection);
    projectSettings ||= bindProject();
    // A memory session or a linked catalog item the address names is opened with the address; other pages open as they are.
    const linkedItem = projectSection === "kit" && new URLSearchParams(extra).has("install");
    const memoryTarget =
      projectSection === "memory" &&
      ["memory_session_kind", "memory_session_id", "memory_session_plugin", "memory_session_provider"].some((name) =>
        url.searchParams.has(name),
      );
    const guidanceTarget = projectSection === "guidance" && url.searchParams.has("draft_ref");
    openProjectSettings(
      projectSection,
      linkedItem || memoryTarget || guidanceTarget ? url.pathname + (linkedItem || fromPage === true ? extra : url.search) : undefined,
    );
    return true;
  };
  const openGlobalSettingsFromUrl = (href: string, fromPage?: boolean) => {
    const url = new URL(href, location.origin);
    if (url.origin !== location.origin) return false;
    const global = (path: string) => /^\/settings\//.test(path);
    const unprefixed = projectPrefix && url.pathname.startsWith(projectPrefix + "/") ? url.pathname.slice(projectPrefix.length) : "";
    let pathname = global(unprefixed) ? unprefixed : url.pathname;
    if (!global(pathname)) return false;
    const moved = declared(MOVED, pathname);
    if (moved) {
      for (const [key, value] of Object.entries(moved.query)) url.searchParams.set(key, value);
      pathname = moved.path;
    }
    const section = globalSectionFromPath(pathname);
    if (!section || !globalSettings) {
      globalSettings ||= bindGlobal();
      if (!section || !globalSettings) return false;
    }
    opened = { kind: "settings", section };
    setDirectory?.("settings", true, true);
    setExclusive?.("settings");
    if (settingsRow(section)?.dataset.settingsFormOwner || (section === "appearance" && pathname === "/settings/appearance")) {
      // A form always loads with the workbench's own project, including after a direct address was redirected here.
      void globalSettings.loadSection(section);
      return true;
    }
    // A direct settings address has already picked a workbench. Its plugin page belongs to that project.
    if (projectId && settingsRow(section)?.dataset.settingsPluginPage !== undefined) url.searchParams.set("project", projectId);
    // A page without a row (全部能力, 调用记录) opens under another's row but keeps what it reads itself.
    const page = pathname.replace(/^\/settings\//, "").split("/")[0];
    void globalSettings.loadSection(
      section,
      pathname + (fromPage === true ? keptAddress(url, GLOBAL_DEFAULTS, GLOBAL_QUERY_EXTRAS, page) : url.search + url.hash),
    );
    return true;
  };
  // The request may carry a return trip's need, source and carry (specs/draft-and-return §2.4); the owner checks and keeps them.
  document.addEventListener("molis-work:open-settings-path", (event) => {
    const detail = (event as CustomEvent).detail && typeof (event as CustomEvent).detail === "object" ? (event as CustomEvent).detail : {};
    const href = typeof detail.href === "string" ? detail.href : "",
      wasOpen = covered();
    opened = null;
    if (openProjectSettingsFromUrl(href, true) || openGlobalSettingsFromUrl(href, true)) {
      event.preventDefault?.();
      returns?.open(detail, openedPlace(), wasOpen);
    } else returns?.refuse(detail.return_id);
  });
  const knownGlobalSection = (section: string) => Boolean(settingsRow(section));
  document.addEventListener("molis-work:open-settings-section", (event) => {
    const section = (event as CustomEvent).detail?.section;
    if ((event as CustomEvent).detail?.scope === "project") {
      if (projectId && PROJECT_SECTIONS.includes(section)) {
        event.preventDefault?.();
        openProjectSettings(section);
      }
      return;
    }
    if (typeof section === "string" && knownGlobalSection(section)) {
      event.preventDefault?.();
      openShell("settings", section);
    }
  });
  const requestedSection = new URLSearchParams(location.search).get("settings");
  if (requestedSection)
    setTimeout(() => {
      const address = new URL(location.href);
      address.searchParams.delete("settings");
      history.replaceState(history.state, "", address);
      if (knownGlobalSection(requestedSection)) openShell("settings", requestedSection);
    }, 0);
  const requestedPath = new URLSearchParams(location.search).get("settingsPath");
  if (requestedPath)
    setTimeout(() => {
      const address = new URL(location.href);
      address.searchParams.delete("settingsPath");
      history.replaceState(history.state, "", address);
      const asked = new URL(requestedPath, location.origin);
      if (openProjectSettingsFromUrl(asked.href) || openGlobalSettingsFromUrl(asked.href, false)) return;
      openShell("settings", "appearance");
    }, 0);
  // After the boot address opened the settings (the two timers above): the return trips are judged against the cover as it is then.
  // A host without return trips (the standalone settings page) schedules nothing.
  if (returns) setTimeout(returns.start, 0);
  // The settings entry and ⌘, / Ctrl+, open the same place: the section last read, else 外观.
  const openGlobalSettings = () => {
    const active = globalSettings?.getActive() || "";
    openShell("settings", active && !KIT_SECTIONS.includes(active) ? active : lastSettingsSection);
  };
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  // ⌘, / Ctrl+, (user 12-06, BLIND-23), where this page draws the settings entry; a terminal and an open dialog keep the key.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "," || event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.altKey) return;
    if (!(MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
    if (!document.querySelector<HTMLElement>('[data-directory-open="settings"]')) return;
    if (document.querySelector<HTMLElement>("dialog[open]") || (event.target as HTMLElement)?.closest?.<HTMLElement>(".xterm")) return;
    event.preventDefault();
    openGlobalSettings();
  });
  document.addEventListener("click", (event) => {
    const projectOpener = (event.target as HTMLElement).closest<HTMLElement>("[data-directory-open=project-settings]");
    if (projectOpener) {
      if (projectOpener.tagName === "A" && modifiedClick(event)) return;
      if (projectOpener.tagName === "A") event.preventDefault();
      openProjectSettings(projectSettings?.getActive() || "general");
      return;
    }
    const globalOpener = (event.target as HTMLElement).closest<HTMLElement>("[data-directory-open=settings]");
    if (globalOpener) {
      openGlobalSettings();
      return;
    }
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
    if (!link || modifiedClick(event) || event.defaultPrevented) return;
    const url = new URL(link.href, location.origin);
    if (url.origin !== location.origin) return;
    if (url.pathname === "/locale" || url.pathname.startsWith("/locale?")) return;
    // A link clicked outside the settings shell is treated like a page address too: its address is filtered before opening, so a
    // link that is not in the shell cannot carry parameters or fragments the target page does not read. Such a link is where the
    // person came from (a return trip); one inside the settings opens none.
    const inSettingsShell = link.closest<HTMLElement>(
      "[data-work-surface=settings], [data-work-surface=project-settings], [data-directory-panel=settings], [data-directory-panel=project-settings]",
    );
    const wasOpen = covered();
    opened = null;
    if (openProjectSettingsFromUrl(link.href, !inSettingsShell) || openGlobalSettingsFromUrl(link.href, !inSettingsShell)) {
      event.preventDefault();
      if (!inSettingsShell) returns?.link(link, link.href, openedPlace(), wasOpen);
      return;
    }
    if (!inSettingsShell) return;
    if (link.matches(".settings-nav-back") && url.pathname === projectPrefix + "/") {
      event.preventDefault();
      if (!host.closeCover?.()) {
        setDirectory?.("root", true, false);
        setExclusive?.(null);
      }
      return;
    }
  });
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (
      event.defaultPrevented ||
      !(form as HTMLFormElement).closest?.<HTMLElement>("[data-work-surface=settings], [data-work-surface=project-settings]")
    )
      return;
    if (((form as HTMLFormElement).getAttribute("method") || "get").toLowerCase() !== "get") return;
    const url = new URL(
      (form as HTMLFormElement).getAttribute("action") ||
        (form as HTMLFormElement).closest<HTMLElement>("[data-settings-source]")?.dataset.settingsSource ||
        location.href,
      location.origin,
    );
    url.search = new URLSearchParams(
      [...new FormData(form as HTMLFormElement, event.submitter)].map(([key, value]) => [key, String(value)]),
    ).toString();
    if (openProjectSettingsFromUrl(url.href) || openGlobalSettingsFromUrl(url.href)) event.preventDefault();
  });
  const rowIn = (kind: string, section: string) =>
    [...document.querySelectorAll<HTMLElement>('[data-directory-panel="' + kind + '"] [data-settings-section]')].find(
      (row) => row.dataset.settingsSection === section,
    ) || null;
  const leave = (section: string) => {
    if (lastSettingsSection === section && !rowIn("settings", section)) lastSettingsSection = "appearance";
    for (const [panel, first, kind] of [
      [globalSettings, "appearance", "settings"],
      [projectSettings, "general", "project-settings"],
    ] as const) {
      if (!panel) continue;
      panel.drop(section);
      if (panel.getActive() !== section) continue;
      if (rowIn(kind, section)) {
        if (!host.coverKind || host.coverKind() === kind) void panel.loadSection(section, undefined, true);
      } else {
        void panel.loadSection(first);
      }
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

export const settingsSheets = (html: string) => [
  ...new Set(
    [...html.matchAll(/<link\b[^>]*>/g)]
      .map((tag) => /href="([^"]*\.css)"/.exec(tag[0])?.[1])
      .filter((href): href is string => Boolean(href?.includes("/assets/molis-work-plugins/"))),
  ),
];

export function showSettingsPanel(body: HTMLElement, pool: HTMLElement | null, node: HTMLElement, turnDirection?: string, quiet = false) {
  if (!body || !node) return;
  if (node.ownerDocument !== document) document.adoptNode(node);
  const hadPanel = [...body.children].some((child) => child !== node && child.matches("[data-settings-panel]"));
  [...body.children].forEach((child) => {
    if (child === node || child.matches("[data-settings-return-bar]")) return;
    if (child.matches("[data-work-surface]") && pool) {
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
  const resetScroll = () => {
    body.scrollTop = 0;
    body.scrollLeft = 0;
  };
  resetScroll();
  requestAnimationFrame(resetScroll);
}
