import { pageAssistant } from "./assistant-shown.js";
import { LOOPBACK_BIND_HOST } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { UiFrameLanguage, UiLanguageCatalog, UiLanguageTag, UiLocalePack, UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceHomeText } from "@molis-ai/molis-work-design-system";
import { watchTypedInputs } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import { parseLocalePack, parseUiLanguageCatalog, preferredUiLanguage, t, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { RELOAD_IN_PLACE_KEY, workbenchLanguageAssetTag } from "../language-asset.js";
import type { InlinePageText } from "../language-resource.js";
import type {} from "./account-transition.js";
import { installLanguageText } from "./appearance-view.js";
import { confirmUnsavedLeave, desktopQuit, pageConfirm, pagePrompt } from "./page-dialog.js";
import type {} from "./plugin-frame/types.js";

type Preference = UiLanguageTag | "system";
interface EntryLanguage { preference: Preference; tag: UiLanguageTag; source: string }
interface Request { preference: Preference; tag: UiLanguageTag; save: boolean }
type LanguageAsset = { readonly catalog: UiLanguageCatalog; readonly pack: UiLocalePack };
/** Native trays only use the language's tag and display attributes; no locale-dependent formatting goes over IPC. */
export type NativeDocumentLanguage = Omit<UiFrameLanguage, "intl">;

declare global {
  var molisWorkRequest: UiRequest;
  var molisWorkQuit: ReturnType<typeof desktopQuit> | undefined;
  var molisWorkPageConfirm: typeof pageConfirm;
  var molisWorkPagePrompt: typeof pagePrompt;
  var molisWorkInstallSettingsText: ((root: HTMLElement, page: Document) => void) | undefined;
  var molisWorkLanguageAsset: ((asset: LanguageAsset) => void) | undefined;
  var molisWorkLanguageCatalog: (() => UiLanguageCatalog) | undefined;
  var molisWorkPublishNativeLanguage: ((document: number) => void) | undefined;
  /** The protected home's word grants (surface-composition §14.6); the language entry keeps their packs with the realm's own. */
  var molisWorkSurfaceText: {
    install(route: string, text: readonly SurfaceHomeText[], signal: AbortSignal): Promise<void>;
    /** Words of an answer other than the home's, whose grants are good for one read: they stay for as long as the page does. */
    keep(route: string, text: readonly SurfaceHomeText[], signal: AbortSignal): Promise<void>;
    /** The home released these grants (left, replaced or refused): their words are no longer read. */
    release(refs: readonly string[]): void;
  } | undefined;
}

const assetOf = (page: ParentNode) => page.querySelector<HTMLScriptElement>("script[data-ui-language-resource]")?.getAttribute("src") ?? undefined;
const scriptSource = () => document.currentScript?.getAttribute("src") ?? "";

/** Installs the language this document was rendered in, from the one resource script the Host selected for it. */
export function installLanguageAssets(install: (asset: LanguageAsset) => void): void {
  if (globalThis.molisWorkLanguageAsset) return;
  let installed = false;
  globalThis.molisWorkLanguageAsset = data => {
    const source = scriptSource(), tag = workbenchLanguageAssetTag(source);
    if (installed || assetOf(document) !== source || !tag || !data?.pack || !data.catalog) return;
    const checked = parseUiLanguageCatalog(JSON.stringify(data.catalog), source);
    const pack = parseLocalePack(JSON.stringify(data.pack), { owner: WORKBENCH_TEXT_OWNER, file: source });
    if (!checked.ok || !pack.ok || pack.value.locale !== tag || !checked.value.languages.some(row => row.tag === tag)) return;
    installed = true;
    install({ catalog: checked.value, pack: pack.value });
  };
}

interface SurfaceTextAnswer { readonly texts?: readonly { ref: string; owner: string; packs: readonly UiLocalePack[] }[] }

const sameWords = (prior: UiLocalePack, pack: UiLocalePack) =>
  Object.entries(pack.messages).every(([key, value]) => !Object.hasOwn(prior.messages, key) || prior.messages[key] === value);

/** One language's words for each of these grants, from its own source and no other. */
async function readGrantedPacks(request: UiRequest, route: string, locale: string, text: readonly SurfaceHomeText[], signal: AbortSignal) {
  const parameters = new URLSearchParams({ locale });
  for (const item of text) parameters.append("surface_text", item.ref);
  const answer = await request<SurfaceTextAnswer>(route + "?" + parameters, { control: true, signal });
  return text.map(item => {
    const found = answer.texts?.filter(row => row.ref === item.ref) ?? [];
    if (found.length !== 1 || found[0]!.owner !== item.owner || found[0]!.packs.some(pack => pack.owner !== item.owner)) throw new Error(t.text("workbench.language.window-failed"));
    return { item, packs: found[0]!.packs };
  });
}

/**
 * One language's words for these grants, each from its own source. Two sources of one owner that disagree on a key are never mixed: the later
 * one is left out whole, and the words of everything else in the answer stay.
 */
export async function readSurfaceText(request: UiRequest, route: string, locale: string, text: readonly SurfaceHomeText[], signal: AbortSignal) {
  const packs = new Map<string, UiLocalePack>(), idOf = (pack: UiLocalePack) => pack.owner + "/" + pack.locale;
  for (const row of await readGrantedPacks(request, route, locale, text, signal)) {
    if (!row.packs.every(pack => { const prior = packs.get(idOf(pack)); return !prior || sameWords(prior, pack); })) continue;
    for (const pack of row.packs) packs.set(idOf(pack), { ...pack, messages: { ...packs.get(idOf(pack))?.messages, ...pack.messages } });
  }
  return [...packs.values()];
}

/** What the language entry holds of the home's words: the grants and the packs read for them in the page's language. The request client is
 * read at each use, not here: the language asset runs before the page installs it. */
export function surfaceTextState(request: () => UiRequest, displayed: () => string, reselect: () => void) {
  let current: readonly UiLocalePack[] = [];
  let held: readonly string[] = [];
  const kept = new Map<string, { source: string; pack: UiLocalePack }>();
  globalThis.molisWorkSurfaceText = {
    async install(route, text, signal) {
      const packs = text.length ? await readSurfaceText(request(), route, displayed(), text, signal) : [];
      signal.throwIfAborted();
      current = packs; held = text.map(item => item.ref); reselect();
    },
    async keep(route, text, signal) {
      for (const { item, packs } of await readGrantedPacks(request(), route, displayed(), text, signal)) {
        const source = JSON.stringify([item.owner, item.partition_id ?? null]);
        // The same source read again may run a newer release, whose words win. Another half of the plugin that says one differently is left out.
        if (packs.some(pack => [...kept.values()].some(other => other.source !== source && other.pack.owner === pack.owner && other.pack.locale === pack.locale
          && !sameWords(other.pack, pack)))) continue;
        for (const pack of packs) {
          const id = source + pack.locale;
          kept.set(id, { source, pack: { ...pack, messages: { ...kept.get(id)?.pack.messages, ...pack.messages } } });
        }
      }
      reselect();
    },
    release(refs) {
      if (!held.some(ref => refs.includes(ref))) return;
      current = []; held = []; reselect();
    },
  };
  return { packs: () => [...[...kept.values()].map(({ pack }) => pack), ...current] };
}

/** The native main document publishes this finite projection of its words when the shell asks, once per page load. */
export function nativeLanguagePublisher(language: () => NativeDocumentLanguage): void {
  const invoke = (globalThis as typeof globalThis & {
    __TAURI__?: { core?: { invoke(name: string, input: Record<string, unknown>): Promise<void> } };
  }).__TAURI__?.core?.invoke;
  let generation = -1, sequence = 0, pending = Promise.resolve();
  const alive = () => !globalThis.molisWorkAccountTransition?.preparing;
  const publish = () => {
    if (generation < 0 || !alive() || !invoke) return;
    const document = generation, turn = ++sequence;
    const projection = {
      language: language(),
      words: {
        loading: t.text("workbench.native-tray.loading"), loading_tip: t.text("workbench.native-tray.loading-tip"),
        disconnected: t.text("workbench.native-tray.disconnected"), disconnected_tip: t.text("workbench.native-tray.disconnected-tip"),
        running_tip: t.text("workbench.native-tray.running-tip"),
        open: t.text("workbench.native-tray.open"), quit: t.text("workbench.native-tray.quit"),
        open_logs: t.text("workbench.native-tray.open-logs"),
        opening_logs: t.text("workbench.native-files.opening-logs"),
        quit_keep_service: t.text("workbench.native-tray.quit-keep-service"), restore_appearance: t.text("workbench.native-tray.restore-appearance"),
        stopped: t.text("workbench.native-tray.stopped"), stopped_tip: t.text("workbench.native-tray.stopped-tip"),
        quit_confirm_title: t.text("workbench.native-tray.quit-confirm-title"),
        quit_confirm_active_body: t.text("workbench.native-tray.quit-confirm-active-body"),
        quit_confirm_cancel: t.text("workbench.native-tray.quit-confirm-cancel"),
      },
      wheel: {
        shelf: t.text("workbench.native-wheel.shelf"),
        shelf_hint: t.text("workbench.native-wheel.shelf-hint"),
        assistant: t.text("workbench.native-wheel.assistant"),
        assistant_hint: t.text("workbench.native-wheel.assistant-hint"),
        more: t.text("workbench.native-wheel.more"),
        more_hint: t.text("workbench.native-wheel.more-hint"),
      },
      dialogs: {
        choose_folder_prompt: t.text("workbench.native-dialog.choose-folder-prompt"),
        choose_folder_message: t.text("workbench.native-dialog.choose-folder-message", { folder: "{folder}" }),
        folder_downloads: t.text("workbench.native-dialog.folder-downloads"),
        folder_documents: t.text("workbench.native-dialog.folder-documents"),
        folder_desktop: t.text("workbench.native-dialog.folder-desktop"),
        folder_custom: t.text("workbench.native-dialog.folder-custom"),
      },
      menu: {
        about: t.text("workbench.native-app.menu-about"),
        services: t.text("workbench.native-app.menu-services"),
        hide: t.text("workbench.native-app.menu-hide"),
        hide_others: t.text("workbench.native-app.menu-hide-others"),
        quit: t.text("workbench.native-app.menu-quit"),
        file: t.text("workbench.native-app.menu-file"),
        close_window: t.text("workbench.native-app.menu-close-window"),
        edit: t.text("workbench.native-app.menu-edit"),
        undo: t.text("workbench.native-app.menu-undo"),
        redo: t.text("workbench.native-app.menu-redo"),
        cut: t.text("workbench.native-app.menu-cut"),
        copy: t.text("workbench.native-app.menu-copy"),
        paste: t.text("workbench.native-app.menu-paste"),
        select_all: t.text("workbench.native-app.menu-select-all"),
        view: t.text("workbench.native-app.view"),
        actual_size: t.text("workbench.native-app.actual-size"),
        zoom_in: t.text("workbench.native-app.zoom-in"),
        zoom_out: t.text("workbench.native-app.zoom-out"),
        full_screen: t.text("workbench.native-app.menu-full-screen"),
        window: t.text("workbench.native-app.menu-window"),
        minimize: t.text("workbench.native-app.menu-minimize"),
        zoom: t.text("workbench.native-app.menu-zoom"),
        help: t.text("workbench.native-app.menu-help"),
      },
      unresponsive_quit: {
        title: t.text("workbench.native-app.quit-unresponsive-title"),
        body: t.text("workbench.native-app.quit-unresponsive-body"),
        active_body: t.text("workbench.native-app.quit-unresponsive-active-body"),
        wait: t.text("workbench.native-app.quit-unresponsive-wait"),
        quit: t.text("workbench.native-app.quit-unresponsive-quit"),
      },
      keys: {
        space: t.text("workbench.native-shelf.key-space"),
        esc: t.text("workbench.native-shelf.key-esc"),
        unknown: t.text("workbench.native-shelf.key-unknown", { code: "{code}" }),
      },
    };
    pending = pending.then(() => {
      if (generation === document && turn === sequence && alive()) return invoke("native_set_locale", { document, sequence: turn, projection });
    }).catch(() => undefined);
  };
  if (invoke && window.top === window && location.protocol === "http:" && location.hostname === LOOPBACK_BIND_HOST) {
    globalThis.molisWorkPublishNativeLanguage = document => {
      if (!Number.isSafeInteger(document) || document <= generation) return;
      generation = document; sequence = 0; publish();
    };
    addEventListener("pagehide", () => { sequence += 1; });
  }
}

const localLanguageQuery = () => /^\/__ui\/catalog(?:\/(?:conditions|assistant|navigation|bar))?$/u.test(location.pathname) ? "lang" : null;
const languagePath = (locale: string): string => {
  const address = new URL(location.href);
  address.searchParams.set("lang", locale);
  return address.pathname + address.search + address.hash;
};

/** Additional owner words are selected by the Host for the exact inline views in this document. */
const viewPacks = (page: ParentNode): readonly InlinePageText[] => {
  const data = page.querySelector("script[data-ui-page-text]")?.textContent;
  return data ? JSON.parse(data) as InlinePageText[] : [];
};

/**
 * The browser's own languages, for the Host's "follow the system" choice: the page sends its own language on every request (the shared
 * request helper), which is the wrong answer to "what is the system language".
 */
const systemLanguages = (): Record<string, string> => ({ "accept-language": navigator.languages.join(",") });
const intlLocale = (catalog: UiLanguageCatalog) => (tag: string) => catalog.languages.find(row => row.tag === tag)?.intl;

function paintLanguageControls(preference: Preference): void {
  for (const control of document.querySelectorAll<HTMLElement>("[data-ui-language], [data-board-lang]")) {
    const active = (control.dataset.uiLanguage ?? control.dataset.boardLang) === preference;
    if (control.hasAttribute("data-board-lang")) control.setAttribute("aria-pressed", String(active));
    control.classList.toggle("is-current", active);
    if (active) control.setAttribute("aria-current", "true"); else control.removeAttribute("aria-current");
  }
}

const languageOf = (asset: LanguageAsset) => asset.catalog.languages.find(row => row.tag === asset.pack.locale)!;

function showLanguage(asset: LanguageAsset) {
  const { html_lang, direction, tag } = languageOf(asset);
  document.documentElement.lang = html_lang;
  document.documentElement.dir = direction;
  document.documentElement.dataset.uiLanguageTag = tag;
}

const knownLanguage = (catalog: UiLanguageCatalog, value: string | undefined | null): value is UiLanguageTag =>
  catalog.languages.some(row => row.tag === value);

function watchLanguageControls(local: boolean, catalog: UiLanguageCatalog, choose: (choice: Request, anchor?: Element) => Promise<void>) {
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (local) {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-board-lang]") : null;
      const tag = button?.dataset.boardLang;
      if (knownLanguage(catalog, tag)) { event.preventDefault(); void choose({ preference: tag, tag, save: false }, button ?? undefined); }
      return;
    }
    if (typeof molisWorkRequest !== "function") return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[data-ui-language]") : null;
    const preference = link?.dataset.uiLanguage;
    if (!link || !knownLanguage(catalog, preference) && preference !== "system") return;
    event.preventDefault();
    const tag = preference === "system"
      ? preferredUiLanguage(catalog, navigator.languages)?.tag ?? catalog.default
      : preference;
    void choose({ preference, tag, save: true }, link);
  });
}

/** A settings view and a work surface may project different keys from the same registered owner. */
function packsFor(pack: UiLocalePack, pages: readonly InlinePageText[], surface: readonly UiLocalePack[] = []): readonly UiLocalePack[] {
  const packs = new Map<string, UiLocalePack>();
  for (const value of [pack, ...pages.flatMap(page => page.packs), ...surface]) {
    const id = `${value.owner}/${value.locale}`, found = packs.get(id);
    packs.set(id, found ? { ...found, messages: { ...found.messages, ...value.messages } } : value);
  }
  // An owner's first pack is the language its missing words fall back to: the page's own language comes after it, in whatever order they were read.
  const shown = (value: UiLocalePack) => value.owner !== pack.owner && value.locale === pack.locale;
  return [...packs.values()].sort((a, b) => Number(shown(a)) - Number(shown(b)));
}

/**
 * The page is shown in one language for its whole life. Choosing another saves every view's drafts, asks once when typed text would
 * not survive, saves the preference and reloads at the same address; the Host renders the reloaded page and its views in the new
 * language, and each view reads its drafts back (总规范第 93 条).
 */
function documentLanguage(initial: LanguageAsset) {
  watchTypedInputs();
  const tag = initial.pack.locale, inline = viewPacks(document);
  const settingsText = new Map<HTMLElement, readonly InlinePageText[]>();
  const text = installLanguageText(tag, packsFor(initial.pack, inline), intlLocale(initial.catalog), () => pageAssistant().name);
  globalThis.molisWorkPageConfirm = pageConfirm;
  globalThis.molisWorkPagePrompt = pagePrompt;
  if (window.parent === window && (globalThis as { molisWorkNativeDesktop?: boolean }).molisWorkNativeDesktop) globalThis.molisWorkQuit = desktopQuit();
  const reselect = () => text.select(packsFor(initial.pack, [...inline, ...[...settingsText.values()].flat()], surface.packs()));
  const surface = surfaceTextState(() => molisWorkRequest, () => tag, reselect);
  globalThis.molisWorkInstallSettingsText = (root, page) => {
    const next = viewPacks(page);
    if (!next.length && !settingsText.has(root)) return;
    settingsText.set(root, next);
    reselect();
  };
  showLanguage(initial);
  globalThis.molisWorkLanguageCatalog = () => initial.catalog;
  nativeLanguagePublisher(() => { const { html_lang, direction } = languageOf(initial); return { tag, html_lang, direction }; });
  const local = localLanguageQuery();
  // A pane carried in a window of the same site loads again with that window, which asks about its typed text once.
  const carried = window.parent !== window && (() => { try { return window.parent.location.origin === location.origin; } catch { return false; } })();
  const broadcast = !local && !carried && typeof BroadcastChannel === "function" ? new BroadcastChannel("molis-work-ui-language") : null;
  let busy = false, failure: HTMLElement | undefined;

  function retry(message: "workbench.language.load-failed" | "workbench.language.save-failed", again: () => void, anchor?: Element) {
    failure?.remove();
    const note = failure = document.createElement("p"); note.dataset.uiLanguageStatus = "true"; note.setAttribute("role", "status");
    note.append(t.text(message), " ");
    const button = document.createElement("button"); button.type = "button"; button.className = "mw-btn mw-btn--secondary";
    button.textContent = t.text("workbench.language.retry"); button.onclick = again;
    note.append(button);
    const toolbar = anchor?.closest(".locale-switch, [data-ui-language-options], .mw-catalog-top__tools");
    if (toolbar?.isConnected) toolbar.after(note); else document.body.append(note);
  }

  /** Reloads at the same address; this window's tabs come back as they are, whatever another window saved meanwhile. */
  function reloadInPlace() {
    try { sessionStorage.setItem(RELOAD_IN_PLACE_KEY, "1"); } catch { /* The shared layout is read instead. */ }
    location.reload();
  }

  function resumeReload() {
    const transition = globalThis.molisWorkAccountTransition;
    if (transition?.reloading) transition.resume();
  }

  /** Keep input locked until navigation. A refused leave or failed save gives the page back. */
  async function leave(ask: boolean): Promise<boolean> {
    const transition = globalThis.molisWorkAccountTransition;
    if (transition?.preparing || transition?.quitting) return false;
    const focus = document.activeElement;
    // Panes and plugin frames save their drafts and report what they would lose; none of them is asked about an account.
    const go = await confirmUnsavedLeave({
      transition,
      purpose: "reload",
      ask,
      prompt: () => ({ title: t.text("workbench.language.reload-unsaved") }),
    });
    if (!go) resumeReload();
    // Draft preparation made the original control inert while the dialog was open.
    if (!go && ask && transition && focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
    return go;
  }

  async function choose(choice: Request, anchor?: Element) {
    if (busy) return;
    busy = true; failure?.remove();
    const again = () => void choose(choice, anchor);
    try {
      if (choice.tag !== tag && !await leave(true)) return;
      if (choice.save) {
        const saved = (value: EntryLanguage) => value.preference === choice.preference && value.tag === choice.tag;
        try {
          const reply = await molisWorkRequest<EntryLanguage>("/api/ui/locale", { body: { preference: choice.preference }, headers: systemLanguages() });
          if (!saved(reply)) throw new Error(t.text("workbench.language.save-failed"));
        } catch {
          const found = await molisWorkRequest<EntryLanguage>("/api/ui/locale", { control: true, headers: systemLanguages() }).catch(() => null);
          if (!found || !saved(found)) {
            if (choice.tag !== tag) resumeReload();
            retry("workbench.language.save-failed", again, anchor);
            return;
          }
        }
        broadcast?.postMessage({ tag: choice.tag });
      }
      if (choice.tag === tag) { paintLanguageControls(choice.preference); return; }
      if (local) location.replace(languagePath(choice.tag)); else reloadInPlace();
    } catch {
      resumeReload();
      retry("workbench.language.load-failed", again, anchor);
    } finally { busy = false; }
  }

  /** Another window saved a preference. A visible page follows now; a hidden page with typed text waits until the person is back. */
  async function follow() {
    if (busy) return;
    // Taken before the read, so two notices in a row ask at most once.
    busy = true;
    let later = false;
    try {
      const value = await molisWorkRequest<EntryLanguage>("/api/ui/locale", { control: true, headers: systemLanguages() }).catch(() => null);
      if (!value || !knownLanguage(initial.catalog, value.tag)) return;
      if (value.tag === tag) { paintLanguageControls(value.preference); return; }
      const hidden = document.visibilityState === "hidden";
      if (await leave(!hidden)) { reloadInPlace(); return; }
      later = hidden;
    } catch { resumeReload(); }
    finally { busy = false; }
    if (later) addEventListener("visibilitychange", () => void follow(), { once: true });
  }

  broadcast?.addEventListener("message", () => void follow());
  addEventListener("pagehide", event => { if (!event.persisted) broadcast?.close(); });
  addEventListener("pageshow", event => { if (event.persisted && !local) void follow(); });
  watchLanguageControls(local !== null, initial.catalog, choose);
}

installLanguageAssets(documentLanguage);
