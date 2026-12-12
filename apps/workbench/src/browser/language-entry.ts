import type { UiLanguageCatalog, UiLanguageTag, UiLocalePack, UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { preferredUiLanguage, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InlinePageText } from "../language-resource.js";
import { installLanguageText } from "./language-text.js";
import { surfaceTextState } from "./surface-text.js";
import { installLanguageAssets } from "./language-asset.js";
import { nativeLanguagePublisher } from "./native-language.js";
import { pageConfirm, pagePrompt } from "./page-dialog.js";
import { watchTypedInputs } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import { confirmUnsavedLeave } from "./unsaved-leave.js";
import { RELOAD_IN_PLACE_KEY } from "../reload-in-place.js";
import type {} from "./plugin-frame/types.js";

type Preference = UiLanguageTag | "system";
interface EntryLanguage { preference: Preference; tag: UiLanguageTag; source: string }
interface Request { preference: Preference; tag: UiLanguageTag; save: boolean }
type LanguageAsset = { readonly catalog: UiLanguageCatalog; readonly pack: UiLocalePack };

declare global {
  var molisWorkRequest: UiRequest;
  var molisWorkPageConfirm: typeof pageConfirm;
  var molisWorkPagePrompt: typeof pagePrompt;
  var molisWorkInstallSettingsText: ((root: HTMLElement, page: Document) => void) | undefined;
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
  return [...packs.values()];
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
  const text = installLanguageText(tag, packsFor(initial.pack, inline), intlLocale(initial.catalog));
  globalThis.molisWorkPageConfirm = pageConfirm;
  globalThis.molisWorkPagePrompt = pagePrompt;
  const reselect = () => text.select(packsFor(initial.pack, [...inline, ...[...settingsText.values()].flat()], surface.packs()));
  const surface = surfaceTextState(() => molisWorkRequest, () => tag, reselect);
  globalThis.molisWorkInstallSettingsText = (root, page) => { settingsText.set(root, viewPacks(page)); reselect(); };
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
    if (transition?.preparing) return false;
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
