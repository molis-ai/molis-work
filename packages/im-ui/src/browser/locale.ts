import { editedInputs, watchTypedInputs } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import { installUiText, isFrameUiLanguage, matchLocale, parseLocalePack, platformTextOwner, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { IM_DEFAULT_LOCALE, IM_PACK_ID, IM_TEXT_OWNER, imIntlLocale, type ImLanguageProjection } from "../locale-owner.js";

function pageProjection(page: Document): ImLanguageProjection {
  const data = page.getElementById(IM_PACK_ID);
  if (data?.localName !== "script" || data.getAttribute("type") !== "application/json") throw new Error("Missing discussion language");
  const { language, packs: rows } = JSON.parse(data.textContent ?? "") as { language: unknown; packs: unknown };
  if (!isFrameUiLanguage(language) || !Array.isArray(rows) || language.html_lang !== page.documentElement.lang || language.direction !== page.documentElement.dir) {
    throw new Error("Invalid discussion language");
  }
  const seen = new Set<string>();
  const packs = rows.map((row: unknown) => {
    const parsed = parseLocalePack(JSON.stringify(row), { owner: platformTextOwner(IM_TEXT_OWNER) });
    if (!parsed.ok) throw new Error("Invalid discussion locale pack");
    const { locale } = parsed.value;
    if (seen.has(locale) || matchLocale(language.tag, [locale], IM_DEFAULT_LOCALE) !== locale) throw new Error("Unexpected discussion locale pack");
    seen.add(locale);
    return parsed.value;
  });
  if (packs[0]?.locale !== IM_DEFAULT_LOCALE) throw new Error("Missing default discussion locale");
  return { language, packs };
}

const SHARED_COMMON_KEYS: Readonly<Record<string, string>> = {
  "common.control.undo": "im-ui.control.undo",
  "common.control.clear": "im-ui.control.clear",
  "common.confirm-box.action-failed": "im-ui.transport.try-again",
  "common.request-client.copied": "im-ui.invitation.copied",
  "common.request-client.could-not-copy": "im-ui.invitation.copy-failed",
};

/** Installs this document's own words. A language switch reloads the page, so the words never change in place. */
export function installImLanguage(): void {
  const projection = pageProjection(document), intl = imIntlLocale(projection.language);
  const lookup = (key: string, locale: string) => {
    const words = projection.packs.find(pack => pack.locale === locale)?.messages;
    return words && Object.hasOwn(words, key) ? words[key]! : null;
  };
  installUiText({
    locale: () => projection.language.tag, intlLocale: tag => intl(tag), noContext: () => "default",
    ownerOfPrefix: prefix => prefix === IM_TEXT_OWNER ? IM_TEXT_OWNER : null,
    defaultLocale: owner => owner === IM_TEXT_OWNER ? IM_DEFAULT_LOCALE : null,
    message(owner, key, locale) {
      return owner === IM_TEXT_OWNER ? lookup(key, locale) : null;
    },
  });
  const globalPage = globalThis as { t?: { text?: (key: string) => string } };
  if (!globalPage.t) {
    globalPage.t = {
      text(key: string) {
        const mapped = SHARED_COMMON_KEYS[key] ?? key;
        const hit = lookup(mapped, projection.language.tag) ?? lookup(mapped, IM_DEFAULT_LOCALE);
        return typeof hit === "string" ? hit : key;
      },
    };
  }
  // A standalone window follows a switch made elsewhere by reloading; inside the Workbench the page around it reloads.
  if (window.parent === window && typeof BroadcastChannel === "function") followLanguage(projection.language.tag);
}

/**
 * Another window chose a language. The message boxes keep their drafts across a reload; other typed text is asked about once,
 * and a hidden window with typed text waits until the person is back.
 */
function followLanguage(tag: string): void {
  watchTypedInputs();
  const channel = new BroadcastChannel("molis-work-ui-language");
  let waiting = false;
  const follow = () => {
    if (!editedInputs(document)) { location.reload(); return; }
    if (document.visibilityState === "hidden") {
      if (!waiting) { waiting = true; addEventListener("visibilitychange", () => { waiting = false; follow(); }, { once: true }); }
      return;
    }
    if (confirm(uiText.text("im-ui.language.reload-unsaved"))) location.reload();
  };
  channel.addEventListener("message", event => {
    const chosen = (event.data as { tag?: unknown } | null)?.tag;
    if (typeof chosen === "string" && chosen !== tag && !waiting) follow();
  });
  addEventListener("pagehide", event => { if (!event.persisted) channel.close(); });
}
