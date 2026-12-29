import { type ActionCallContext, actionReachesAudience, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { StudioCapability, StudioCatalogPort } from "@molis-ai/molis-work-plugin-studio";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { resolveActionLibraryWords } from "../action-words.js";
import { homeInstallationDirectory } from "../effective-plugin-manifests.js";
import type { HostActionDirectory, HostHomeParts } from "../project-host-ports.js";
import { closedPluginPermissions } from "../permission-host.js";
import { DECLARED_SERVICES, HELD_SERVICES, hostServiceEffect } from "../plugin-callers.js";

/** What the Studio may look up of the rest of Molis Work (S-studio-sandbox-contained): the names and shapes of what is offered. Nothing here runs an action. */
export function pluginStudioCatalog(ports: {
  readonly home: string;
  readonly host: Pick<HostActionDirectory, "inspectActions"> & HostHomeParts;
  readonly permissions: () => LocalPermissionService | undefined;
  readonly personalSpace: () => Promise<LocalHostProjectReference | null>;
}): StudioCatalogPort {
  return {
    async actions({ locale, signal }) {
      const reference = await ports.personalSpace();
      if (!reference) return [];
      const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PERSONAL_SPACE_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], ...(locale === null ? {} : { locale }), ...(signal ? { signal } : {}) };
      // What a plugin installed in the personal space could reach, whoever the action is listed for.
      const views = (await ports.host.inspectActions(person, reference)).filter(view => actionReachesAudience(view.action, "plugin"));
      const words = resolveActionLibraryWords(views, { host: ports.host, homeDirectory: ports.home, locale });
      return views.map((view): StudioCapability => ({
        capability_id: view.capability_id, provider_id: view.provider.provider_id, provider: words.providers.get(view) ?? view.provider.title, title: words.titles.get(view) ?? view.action.title,
        description: view.action.description ?? "", effect: view.action.effect, available: view.availability.available, input_schema: view.action.input_schema,
      }));
    },
    permission: name => hostServiceEffect(name) === undefined && !DECLARED_SERVICES.has(name) ? undefined : { asked: HELD_SERVICES.includes(name) || DECLARED_SERVICES.has(name) },
    installed(pluginUuid) {
      const entry = homeInstallationDirectory(ports.home).get(pluginUuid), service = ports.permissions();
      if (!entry?.manifest || !entry.record || entry.record.state === "uninstalled") return undefined;
      return { manifest: entry.manifest, trial: entry.record.trial !== undefined, content: entry.record.package_digest ?? entry.record.manifest_digest, off: service ? closedPluginPermissions(service, entry.manifest, PERSONAL_SPACE_PROJECT_ID).map(({ permission }) => permission) : [] };
    },
  };
}
