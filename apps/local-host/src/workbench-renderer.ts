import { localEnvironmentName } from "./active-release-profile.js";
import { installHostUiText, pluginPackageText, projectTextPacks } from "./ui-text-provider.js";
import { INSTALLED_PLUGIN_PAGE_CLASS, createWorkbenchRenderer, renderPluginDocumentShell, hostSettingsSectionLabel, renderOwnerUnavailablePage,
  type OwnerUnavailableCard, type PluginDirectoryEntry, type UnavailablePluginStage, type WorkbenchRenderer, type WorkbenchRendererPorts } from "@molis-ai/molis-work-app-workbench";
import { currentLocale, htmlLang, dateTimeLocale, localeSwitchHref } from "./web-locale.js";
import { readText } from "@molis-ai/molis-work-host-base";

export const catalogTextPacks: WorkbenchRendererPorts["catalogTextPacks"] = manifest => {
  const reader = pluginPackageText(manifest), locale = currentLocale();
  return reader ? projectTextPacks(reader, locale, reader.available.includes(locale)) : [];
};

/** Bind Workbench to this Host's request scope; Desktop supplies its own optional-shell behavior. */
export function createLocalHostWorkbenchRenderer(desktop: WorkbenchRendererPorts["desktop"], accountRegistration=false, appearance?: WorkbenchRendererPorts["appearance"], projectDeletionLabels?: WorkbenchRendererPorts["projectDeletionLabels"], localWorkbench = false): WorkbenchRenderer {
  installHostUiText();
  return createWorkbenchRenderer({
    locale: { readText, currentLocale, htmlLang, dateTimeLocale, localeSwitchHref },
    desktop, accountRegistration, localWorkbench, appearance, projectDeletionLabels, environmentName: localEnvironmentName,
    catalogTextPacks,
  });
}

/**
 * The pages the Host draws outside a project's workbench: the card for a part whose store was refused. Bound here, the one place the Host
 * takes the workbench's renderers, so page recovery does not reach into the workbench on its own.
 */
export const hostRecoveryPages = { ownerUnavailablePage: renderOwnerUnavailablePage, settingsSectionLabel: hostSettingsSectionLabel };
/** The Host’s standalone carrier and recovery page. */
export { INSTALLED_PLUGIN_PAGE_CLASS, renderPluginDocumentShell };
export type { PluginDirectoryEntry, UnavailablePluginStage };
export type { OwnerUnavailableCard };
