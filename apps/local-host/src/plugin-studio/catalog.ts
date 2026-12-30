import { ACTION_RECOVERY_SETTINGS, type ActionCallContext, actionReachesAudience, type ActionView, DUE_REMINDERS_OUTPUT_TYPE, intakeMaterial, isDeliveredIntake, PERSONAL_SPACE_PROJECT_ID, platformErrorRecovery, takesSelectedText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { StudioCapability, StudioCatalogPort, StudioOffer } from "@molis-ai/molis-work-plugin-studio";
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
  /** The person as they call from their own page: what they may do is what decides whether something can be used now. */
  readonly person: (space: LocalHostProjectReference, signal?: AbortSignal) => Promise<ActionCallContext>;
}): StudioCatalogPort {
  /** The actions of the personal space that `picked` lets through, as the person sees them named. */
  const worded = async ({ locale, signal }: Parameters<StudioCatalogPort["actions"]>[0], picked: (view: ActionView) => boolean) => {
    const reference = await ports.personalSpace();
    if (!reference) return { views: [], words: undefined };
    const person = { ...await ports.person(reference, signal), ...(locale === null ? {} : { locale }) };
    const views = (await ports.host.inspectActions(person, reference)).filter(picked);
    return { views, words: resolveActionLibraryWords(views, { host: ports.host, homeDirectory: ports.home, locale }) };
  };
  return {
    async actions(call) {
      // What a plugin installed in the personal space could reach, whoever the action is listed for.
      const { views, words } = await worded(call, view => actionReachesAudience(view.action, "plugin"));
      return views.map((view): StudioCapability => {
        const recovery = view.availability.available ? undefined : platformErrorRecovery(view.availability.code);
        return {
          capability_id: view.capability_id, provider_id: view.provider.provider_id, provider: words!.providers.get(view) ?? view.provider.title, title: words!.titles.get(view) ?? view.action.title,
          description: view.action.description ?? "", effect: view.action.effect, available: view.availability.available, input_schema: view.action.input_schema,
          ...(recovery && Object.hasOwn(ACTION_RECOVERY_SETTINGS, recovery) ? { settings: ACTION_RECOVERY_SETTINGS[recovery as keyof typeof ACTION_RECOVERY_SETTINGS] } : {}),
        };
      });
    },
    async offers(pluginUuid, call) {
      const { views, words } = await worded(call, view => view.provider.plugin_id === pluginUuid && view.availability.available);
      const tells = homeInstallationDirectory(ports.home).get(pluginUuid)?.manifest?.permissions.some(({ permission }) => permission === "notifications:write") || views.some(view => view.action.output_type === DUE_REMINDERS_OUTPUT_TYPE);
      const takes = (material: "file" | "text") => views.some(({ action: { intake } }) => !!intake && !isDeliveredIntake(intake) && (material === "file" ? intakeMaterial(intake, "file") !== undefined : takesSelectedText(intake)));
      // What it makes comes first, then the rest it does, then what it can be asked; what only answers the platform or takes something back is no use of its own.
      const undoes = new Set(views.flatMap(({ action }) => action.undo?.capability_id ?? [])), rank = ({ action }: ActionView) => action.intake ? 0 : action.kind === "query" ? 2 : 1;
      const does = views.filter(view => view.action.input_type === undefined && !undoes.has(view.capability_id)).sort((a, b) => rank(a) - rank(b));
      const by = (at: "assistant" | "workflow", audience: "agent" | "workflow"): StudioOffer[] => {
        const names = does.filter(view => actionReachesAudience(view.action, audience)).map(view => words!.titles.get(view) ?? view.action.title);
        return names.length ? [{ at, names: [...new Set(names)] }] : [];
      };
      const there = (at: Exclude<StudioOffer["at"], "assistant" | "workflow">, is: boolean): StudioOffer[] => is ? [{ at, names: [] }] : [];
      return [...by("assistant", "agent"), ...there("file", takes("file")), ...there("words", takes("text")), ...there("reminder", tells), ...there("search", views.some(({ action }) => !!action.search_source?.kinds.length)), ...by("workflow", "workflow")];
    },
    permission: name => hostServiceEffect(name) === undefined && !DECLARED_SERVICES.has(name) ? undefined : { asked: HELD_SERVICES.includes(name) || DECLARED_SERVICES.has(name) },
    installed(pluginUuid) {
      const entry = homeInstallationDirectory(ports.home).get(pluginUuid), service = ports.permissions();
      if (!entry?.manifest || !entry.record || entry.record.state === "uninstalled") return undefined;
      return { manifest: entry.manifest, trial: entry.record.trial !== undefined, content: entry.record.package_digest ?? entry.record.manifest_digest, off: service ? closedPluginPermissions(service, entry.manifest, PERSONAL_SPACE_PROJECT_ID).map(({ permission }) => permission) : [] };
    },
  };
}
