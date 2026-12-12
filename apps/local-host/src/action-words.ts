import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { providerTextOwner, resolveManifestText, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { actionProviderReaders, manifestWordResolver, registeredBuiltinText, resolveActionProviderTitle, workbenchPlatformText } from "./ui-text-provider.js";
import { SYSTEM_LIBRARY_WORDS } from "./system-action-words.js";
import { shippedParts } from "./plugin-registry.js";
import { activeLocale, currentLocale } from "./web-locale.js";
import type { MolisWorkLocalHost } from "./project-host.js";

export type ActionLocaleReaders = Pick<ReadonlyMap<string, PluginTextReader | null>, "get">;

/** People read the action's declared display words, including those owned by the system library. */
export function resolveActionLibraryWords<T extends Omit<ActionView, "availability">>(
  actions: readonly T[],
  options: {
    readonly host?: Pick<MolisWorkLocalHost, "shelf">;
    readonly projectReaders?: ActionLocaleReaders;
    readonly locale?: string | null;
  } = {},
): {
  readonly titles: ReadonlyMap<T, string>;
  readonly descriptions: ReadonlyMap<T, string>;
  readonly providers: ReadonlyMap<T, string>;
  readonly verbs: ReadonlyMap<T, { readonly intake?: string; readonly attach?: string }>;
} {
  const titles = new Map<T, string>();
  const descriptions = new Map<T, string>();
  const providers = new Map<T, string>();
  const verbs = new Map<T, { intake?: string; attach?: string }>();
  const readers = new Map<string, PluginTextReader | null>();
  const locale = options.locale ?? activeLocale() ?? currentLocale();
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
    const system = kind === "system" ? SYSTEM_LIBRARY_WORDS[`${provider_id}/${view.capability_id}`] : undefined;
    const title = view.action.title_text ?? (system && { key: system.title });
    const description = view.action.description_text ?? (system?.description && { key: system.description });
    if (title) titles.set(view, resolveManifestText(owner, view.action.title, title, resolve));
    if (description) descriptions.set(view, resolveManifestText(owner, view.action.description, description, resolve));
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
