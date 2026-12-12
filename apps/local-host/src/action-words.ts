import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { localeMessageArguments, providerTextOwner, resolveManifestText, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { actionProviderReaders, manifestWordResolver, registeredBuiltinText, resolveActionProviderTitle, workbenchPlatformText } from "./ui-text-provider.js";
import { shippedParts } from "./plugin-registry.js";
import { activeLocale, currentLocale } from "./web-locale.js";
import type { MolisWorkLocalHost } from "./project-host.js";

export type ActionLocaleReaders = Pick<ReadonlyMap<string, PluginTextReader | null>, "get">;

const SYSTEM_LIBRARY_TITLES: Readonly<Record<string, string>> = {
  "system.account/account.tenant.leave": "workbench.capability-library.system-account--account-tenant-leave.title",
  "system.account/account.tenant.update": "workbench.capability-library.system-account--account-tenant-update.title",
  "system.home/home.events.read": "workbench.capability-library.system-home--home-events-read.title",
  "system.placement/placement.link": "workbench.capability-library.system-placement--placement-link.title",
  "system.placement/placement.unlink": "workbench.capability-library.system-placement--placement-unlink.title",
  "system.project-workspaces/projects.directories.get": "workbench.capability-library.system-project-workspaces--projects-directories-get.title",
  "system.connectors/connectors.project_mcp.usages": "workbench.capability-library.system-connectors--connectors-project_mcp-usages.title",
} as const;

/**
 * Resolve localized action titles, descriptions, provider names and destination buttons (`intake` / `attach` `verb_text`) from `*_text`
 * declarations; a system action that declares no title falls back to its capability-library word (`SYSTEM_LIBRARY_TITLES`), the rest to raw fields.
 */
export function resolveActionLibraryWords(
  actions: readonly ActionView[],
  options: {
    readonly host?: Pick<MolisWorkLocalHost, "shelf">;
    readonly projectReaders?: ActionLocaleReaders;
    readonly locale?: string | null;
    readonly libraryKeyTitles?: boolean;
  } = {},
): {
  readonly titles: ReadonlyMap<ActionView, string>;
  readonly descriptions: ReadonlyMap<ActionView, string>;
  readonly providers: ReadonlyMap<ActionView, string>;
  readonly verbs: ReadonlyMap<ActionView, { readonly intake?: string; readonly attach?: string }>;
} {
  const titles = new Map<ActionView, string>();
  const descriptions = new Map<ActionView, string>();
  const providers = new Map<ActionView, string>();
  const verbs = new Map<ActionView, { intake?: string; attach?: string }>();
  const readers = new Map<string, PluginTextReader | null>();
  const locale = options.locale ?? activeLocale() ?? currentLocale();
  const useLibraryKeyTitles = options.libraryKeyTitles !== false;
  const readerForOwner = actionProviderReaders(owner => options.projectReaders?.get(owner), options.host?.shelf);
  for (const view of actions) {
    const { kind, provider_id, plugin_id } = view.provider;
    const identity = JSON.stringify([kind, provider_id, plugin_id]);
    if (!readers.has(identity)) {
      let reader: PluginTextReader | null = null;
      if (kind === "system") {
        reader = workbenchPlatformText;
      } else if (kind === "plugin" && plugin_id) {
        // Host-built Runtime definitions use their Manifest ID as provider ID; installed packages read from project/Home release packs.
        const manifest = provider_id === plugin_id
          ? shippedParts().find(entry => entry.manifest.plugin_uuid === plugin_id)?.manifest
          : undefined;
        reader = manifest
          ? registeredBuiltinText(manifest)
          : options.projectReaders?.get(plugin_id) ?? null;
      }
      readers.set(identity, reader);
    }
    const reader = readers.get(identity) ?? null;
    // The reader is read from the plugin's Manifest; without one, the Plugin Runtime's stamp on the provider says whose words these are.
    const owner = kind === "system" ? WORKBENCH_TEXT_OWNER : reader?.textOwner ?? providerTextOwner(view.provider);
    const resolve = manifestWordResolver(reader, locale);
    if (view.action.title_text !== undefined) {
      titles.set(view, resolveManifestText(owner, view.action.title, view.action.title_text, resolve));
    } else if (useLibraryKeyTitles && reader && kind === "system") {
      // A plugin titles its actions with `title_text`; only these system actions name a word of the platform's own.
      const key = SYSTEM_LIBRARY_TITLES[`${provider_id}/${view.capability_id}`];
      const selected = locale ? reader.pack(locale) : null;
      const fallback = reader.pack(reader.default);
      const message = key && (selected?.messages[key] ?? fallback?.messages[key]);
      if (typeof message === "string" && localeMessageArguments(message).length === 0) titles.set(view, message);
    }
    if (view.action.description_text !== undefined) {
      descriptions.set(view, resolveManifestText(owner, view.action.description, view.action.description_text, resolve));
    } else if (useLibraryKeyTitles && reader && kind === "system") {
      const scope = provider_id.replaceAll(".", "-") + "--";
      const key = `${reader.textOwner.prefix}.capability-library.${scope}${view.capability_id.replaceAll(".", "-").replaceAll(":", "-")}.description`;
      const message = (locale ? reader.pack(locale)?.messages[key] : undefined) ?? reader.pack(reader.default)?.messages[key];
      if (typeof message === "string" && localeMessageArguments(message).length === 0) descriptions.set(view, message);
    }
    if (view.provider.title_text !== undefined) {
      providers.set(view, resolveActionProviderTitle(view.provider, { locale, readerForOwner }));
    }
    const { intake, attach } = view.action;
    const intakeVerb = intake && "verb_text" in intake && intake.verb_text ? resolveManifestText(owner, intake.verb, intake.verb_text, resolve) : undefined;
    const attachVerb = attach?.verb_text ? resolveManifestText(owner, attach.verb, attach.verb_text, resolve) : undefined;
    if (intakeVerb !== undefined || attachVerb !== undefined) verbs.set(view, { ...(intakeVerb === undefined ? {} : { intake: intakeVerb }), ...(attachVerb === undefined ? {} : { attach: attachVerb }) });
  }
  return { titles, descriptions, providers, verbs };
}
