import { localEnvironmentName } from "./active-release-profile.js";
import { installHostUiText, projectTextPacks, registeredBuiltinText } from "./ui-text-provider.js";
import { INSTALLED_PLUGIN_PAGE_CLASS, createWorkbenchRenderer, renderPluginDocumentShell, hostSettingsSectionLabel, renderOwnerUnavailablePage, renderPluginFrameSurface,
  type OwnerUnavailableCard, type PluginDirectoryEntry, type UnavailablePluginStage, type WorkbenchRenderer, type WorkbenchRendererPorts } from "@molis-ai/molis-work-app-workbench";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { installedStagePath } from "./installed-stage-identity.js";
import { readText, currentLocale, htmlLang, dateTimeLocale, localeSwitchHref } from "./web-locale.js";

export const catalogTextPacks: WorkbenchRendererPorts["catalogTextPacks"] = manifest => {
  const reader = registeredBuiltinText(manifest), locale = currentLocale();
  return reader ? projectTextPacks(reader, locale, reader.available.includes(locale)) : [];
};

/** Bind Workbench to this Host's request scope; Desktop supplies its own optional-shell behavior. */
export function createLocalHostWorkbenchRenderer(desktop: WorkbenchRendererPorts["desktop"], accountRegistration=false, appearance?: WorkbenchRendererPorts["appearance"], projectDeletionLabels?: WorkbenchRendererPorts["projectDeletionLabels"]): WorkbenchRenderer {
  installHostUiText();
  return createWorkbenchRenderer({
    locale: { readText, currentLocale, htmlLang, dateTimeLocale, localeSwitchHref },
    desktop, accountRegistration, appearance, projectDeletionLabels, environmentName: localEnvironmentName,
    catalogTextPacks,
  });
}

/**
 * The workbench loads the page data for this exact installation when the stage opens.
 * Its module mounts in the same opaque frame as every other plugin.
 */
export function installedStageSection(input: { pluginId: string; label: string; prefix: string; installation: SurfaceInstallationRef }): string {
  return renderPluginFrameSurface({
    id: input.pluginId, title: input.label,
    installed: { owner: input.pluginId, page: installedStagePath(input.prefix, input.pluginId, input.installation) },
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
