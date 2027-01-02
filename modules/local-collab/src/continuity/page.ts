import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { ActionErrorOptions } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiFileResult, UiLanguageCatalog, UiLanguageDescriptor, UiLocalePack, UiMessage } from "@molis-ai/molis-work-contracts/platform/ui";
import { fillMessage } from "@molis-ai/molis-work-plugin-sdk";
import {
  STANDALONE_PAGE_COLORS,
  WORKBENCH_TEXT_OWNER,
  createTextReader,
  escapeHtml,
  inspectLocaleSet,
  parseLocalePack,
  parseUiLanguageCatalog,
  preferredHttpLanguages,
  preferredUiLanguage,
  safeJsonScriptLiteral,
  textArgs,
} from "@molis-ai/molis-work-plugin-sdk/ui";

export interface ContinuityLocales {
  readonly catalog: UiLanguageCatalog;
  readonly pack: (tag: string) => UiLocalePack | null;
}

const CONTINUITY_HTML_KEYS = {
  "page-title": "workbench.local-collab.continuity.page-title",
  "continuity": "workbench.local-collab.continuity.continuity",
  "refresh": "workbench.local-collab.continuity.refresh",
  "login-title": "workbench.local-collab.continuity.login-title",
  "login-help": "workbench.local-collab.continuity.login-help",
  "code": "workbench.local-collab.continuity.code",
  "your-name": "workbench.local-collab.continuity.your-name",
  "device-name": "workbench.local-collab.continuity.device-name",
  "mobile": "workbench.local-collab.continuity.mobile",
  "connect": "workbench.local-collab.continuity.connect",
  "my-projects": "workbench.local-collab.continuity.my-projects",
  "projects": "workbench.local-collab.continuity.projects",
  "pair": "workbench.local-collab.continuity.pair",
  "logout": "workbench.local-collab.continuity.logout",
  "devices": "workbench.local-collab.continuity.devices",
  "loading-project": "workbench.local-collab.continuity.loading-project",
  "loading-state": "workbench.local-collab.continuity.loading-state",
  "export": "workbench.local-collab.continuity.export",
  "no-projects": "workbench.local-collab.continuity.no-projects",
  "no-projects-help": "workbench.local-collab.continuity.no-projects-help",
  "footer": "workbench.local-collab.continuity.footer",
  "artifacts": "workbench.local-collab.continuity.artifacts",
  "members": "workbench.local-collab.continuity.members",
  "permission": "workbench.local-collab.continuity.permission",
  "invite-editor": "workbench.local-collab.continuity.invite-editor",
  "invite-viewer": "workbench.local-collab.continuity.invite-viewer",
  "invite": "workbench.local-collab.continuity.invite",
  "hide-code": "workbench.local-collab.continuity.hide-code",
} as const;

const CONTINUITY_CLIENT_KEYS = [
  "workbench.local-collab.continuity.access-expired",
  "workbench.local-collab.continuity.actor",
  "workbench.local-collab.continuity.available",
  "workbench.local-collab.continuity.cancelled",
  "workbench.local-collab.continuity.changed",
  "workbench.local-collab.continuity.check-latest",
  "workbench.local-collab.continuity.completed",
  "workbench.local-collab.continuity.conflict",
  "workbench.local-collab.continuity.demo-content",
  "workbench.local-collab.continuity.demo-guide",
  "workbench.local-collab.continuity.demo-item",
  "workbench.local-collab.continuity.demo-member",
  "workbench.local-collab.continuity.demo-next",
  "workbench.local-collab.continuity.demo-outcome",
  "workbench.local-collab.continuity.demo-project",
  "workbench.local-collab.continuity.demo-saved",
  "workbench.local-collab.continuity.demo-summary",
  "workbench.local-collab.continuity.device-current",
  "workbench.local-collab.continuity.discard",
  "workbench.local-collab.continuity.disconnect",
  "workbench.local-collab.continuity.editor",
  "workbench.local-collab.continuity.expired",
  "workbench.local-collab.continuity.export-bundle-full",
  "workbench.local-collab.continuity.export-saved",
  "workbench.local-collab.continuity.export-scope",
  "workbench.local-collab.continuity.export-too-large",
  "workbench.local-collab.continuity.export-unavailable",
  "workbench.local-collab.continuity.invitation",
  "workbench.local-collab.continuity.invite-help",
  "workbench.local-collab.continuity.loading",
  "workbench.local-collab.continuity.next-hint",
  "workbench.local-collab.continuity.next-line",
  "workbench.local-collab.continuity.next-step",
  "workbench.local-collab.continuity.no-artifacts",
  "workbench.local-collab.continuity.no-next",
  "workbench.local-collab.continuity.no-progress",
  "workbench.local-collab.continuity.offline",
  "workbench.local-collab.continuity.open",
  "workbench.local-collab.continuity.owner",
  "workbench.local-collab.continuity.pair",
  "workbench.local-collab.continuity.pair-help",
  "workbench.local-collab.continuity.pending",
  "workbench.local-collab.continuity.plugin-required",
  "workbench.local-collab.continuity.preview",
  "workbench.local-collab.continuity.progress",
  "workbench.local-collab.continuity.progress-hint",
  "workbench.local-collab.continuity.reconnect",
  "workbench.local-collab.continuity.record",
  "workbench.local-collab.continuity.resubmit",
  "workbench.local-collab.continuity.retry",
  "workbench.local-collab.continuity.revoke",
  "workbench.local-collab.continuity.revoked",
  "workbench.local-collab.continuity.revoked-update",
  "workbench.local-collab.continuity.save",
  "workbench.local-collab.continuity.saved",
  "workbench.local-collab.continuity.source-offline",
  "workbench.local-collab.continuity.stale",
  "workbench.local-collab.continuity.sync-hint",
  "workbench.local-collab.continuity.synced",
  "workbench.local-collab.continuity.unassigned",
  "workbench.local-collab.continuity.unconfirmed",
  "workbench.local-collab.continuity.version",
  "workbench.local-collab.continuity.viewer",
  "workbench.local-collab.continuity.waiting",
  "workbench.local-collab.continuity.waiting-project",
  "common.error.invalid",
  "common.error.forbidden",
  "common.error.endpoint-not-found",
  "common.error.method-not-allowed",
  "common.error.timeout",
  "common.error.too-large",
  "common.error.rate-limited",
  "common.error.unavailable",
  "common.request-client.diagnostic-id-id",
  "common.recovery.retry",
  "common.recovery.retry-save",
  "common.recovery.check-result",
  "common.recovery.reconnect",
  "common.recovery.open-model-settings",
  "common.recovery.adjust-materials",
] as const;

type ContinuityHtmlSlot = keyof typeof CONTINUITY_HTML_KEYS;

function mustRead<T>(result: UiFileResult<T>): T {
  if (result.ok) return result.value;
  const issue = result.problems[0];
  throw new Error(issue ? `${issue.file}: ${issue.path}: ${issue.reason}` : "Language resource is invalid");
}

let cachedLocales: ContinuityLocales | undefined;

/** Loads the Workbench language catalog and wrapped `UiLocalePack` files via the SDK parsers when no host port is injected. */
function defaultContinuityLocales(): ContinuityLocales {
  if (cachedLocales) return cachedLocales;
  const candidates = [
    new URL("../../../../apps/workbench/resources/", import.meta.url),
    new URL("../../../molis-work-app-workbench/resources/", import.meta.url),
  ];
  const resourcesRoot = candidates.find(candidate => existsSync(new URL("languages.json", candidate))) ?? candidates[0]!;
  const catalogUrl = new URL("languages.json", resourcesRoot);
  const catalog = mustRead(parseUiLanguageCatalog(readFileSync(catalogUrl, "utf8"), fileURLToPath(catalogUrl)));
  const packs = catalog.languages.map(({ tag }) => {
    const fileUrl = new URL(`locales/${tag}.json`, resourcesRoot);
    return mustRead(parseLocalePack(readFileSync(fileUrl, "utf8"), { owner: WORKBENCH_TEXT_OWNER, file: fileURLToPath(fileUrl) }));
  });
  const problem = inspectLocaleSet(packs, { default: catalog.default, directory: fileURLToPath(new URL("locales/", resourcesRoot)) })
    .find(issue => issue.blocking || issue.code === "ui.locale_missing_key");
  if (problem) throw new Error(`${problem.file}: ${problem.key ?? problem.code}: ${problem.reason}`);
  cachedLocales = {
    catalog,
    pack: tag => packs.find(pack => pack.locale === tag) ?? null,
  };
  return cachedLocales;
}

function selectLanguage(
  preferredLocale: string | undefined,
  acceptLanguage: string | undefined,
  locales: ContinuityLocales,
): { readonly language: UiLanguageDescriptor; readonly packs: readonly UiLocalePack[] } {
  const preferences = [
    ...(preferredLocale ? [preferredLocale] : []),
    ...preferredHttpLanguages(acceptLanguage),
    Intl.DateTimeFormat().resolvedOptions().locale,
  ];
  const language = preferredUiLanguage(locales.catalog, preferences)
    ?? locales.catalog.languages.find(entry => entry.tag === locales.catalog.default)
    ?? locales.catalog.languages[0];
  if (!language) throw new Error("Continuity has no installed language packs");
  const defaultPack = locales.pack(locales.catalog.default);
  const activePack = language.tag === locales.catalog.default ? null : locales.pack(language.tag);
  // First pack of an owner is its default language (`TextReaderInput` contract).
  const packs = [defaultPack, activePack].filter((pack): pack is UiLocalePack => pack !== null);
  if (!packs.length) throw new Error(`Continuity language pack missing for ${language.tag}`);
  return { language, packs };
}

function lookupRawMessage(packs: readonly UiLocalePack[], key: string): UiMessage | undefined {
  for (let index = packs.length - 1; index >= 0; index -= 1) {
    const pack = packs[index]!;
    if (Object.hasOwn(pack.messages, key)) return pack.messages[key];
  }
  return undefined;
}

/** Resolves a Workbench/common error `text_key` in the request's language when no process-wide Host text context is installed. */
export function createContinuityLocalizer(
  preferredLocale: string | undefined,
  acceptLanguage?: string,
  locales?: ContinuityLocales,
): (text_key: string, args?: ActionErrorOptions["text_args"]) => string | undefined {
  let reader: ReturnType<typeof createTextReader> | undefined;
  let loadedPacks: readonly UiLocalePack[] | undefined;
  return (text_key, args) => {
    try {
      if (!reader) {
        const source = locales ?? defaultContinuityLocales();
        const { language, packs } = selectLanguage(preferredLocale, acceptLanguage, source);
        loadedPacks = packs;
        reader = createTextReader({ packs, locale: language.tag, intlLocale: () => language.intl });
      }
      if (!loadedPacks || lookupRawMessage(loadedPacks, text_key) === undefined) return undefined;
      return reader.text({ owner: WORKBENCH_TEXT_OWNER.owner, key: text_key, ...(args ? { args: textArgs(args) } : {}) });
    } catch {
      return undefined;
    }
  };
}

/** Renders the standalone Continuity page from the unified wrapped Workbench `UiLocalePack` via SDK `createTextReader`. */
export async function renderContinuityPage(
  preferredLocale: string | undefined,
  acceptLanguage?: string,
  locales?: ContinuityLocales,
): Promise<string> {
  const source = locales ?? defaultContinuityLocales();
  const { language, packs } = selectLanguage(preferredLocale, acceptLanguage, source);
  const reader = createTextReader({ packs, locale: language.tag, intlLocale: () => language.intl });
  const readWord = (key: string, values?: Record<string, string | number>): string =>
    reader.text({ owner: WORKBENCH_TEXT_OWNER.owner, key, ...(values ? { args: textArgs(values) } : {}) });
  const projectedMessages: Record<string, UiMessage> = {};
  for (const key of CONTINUITY_CLIENT_KEYS) {
    const raw = lookupRawMessage(packs, key);
    if (raw === undefined) throw new Error("Missing continuity message: " + key);
    projectedMessages[key] = raw;
  }
  const clientPack: UiLocalePack = {
    format_version: 1,
    owner: WORKBENCH_TEXT_OWNER.owner,
    locale: language.tag,
    direction: language.direction,
    messages: projectedMessages,
  };
  const template = await readFile(new URL("../../public/continuity.html", import.meta.url), "utf8");
  return template.replace(/\{\{([a-z-]+)\}\}/gu, (_, slot: string) => {
    if (slot === "html-lang") return escapeHtml(language.html_lang);
    if (slot === "dir") return escapeHtml(language.direction);
    if (slot === "intl") return escapeHtml(language.intl);
    if (slot === "messages") return safeJsonScriptLiteral(clientPack);
    if (!Object.hasOwn(CONTINUITY_HTML_KEYS, slot)) throw new Error("Missing continuity message slot: " + slot);
    return escapeHtml(readWord(CONTINUITY_HTML_KEYS[slot as ContinuityHtmlSlot]));
  });
}

/** The standalone page uses the same message formatter as a plugin page, served by its own origin under the page CSP. */
export async function readContinuityAsset(file: "client.js" | "style.css"): Promise<string> {
  const content = await readFile(new URL("../../public/" + file, import.meta.url), "utf8");
  return file === "client.js" ? `const fillMessage = ${fillMessage.toString()};\n${content}` : STANDALONE_PAGE_COLORS + "\n" + content;
}
