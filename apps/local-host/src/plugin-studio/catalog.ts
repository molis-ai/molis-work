import { ACTION_RECOVERY_SETTINGS, type ActionCallContext, actionReachesAudience, type ActionView, DUE_REMINDERS_OUTPUT_TYPE, intakeMaterial, isDeliveredIntake, PERSONAL_SPACE_PROJECT_ID, platformErrorRecovery, takesSelectedText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { partsOf, type StudioCapability, type StudioCatalogPort, type StudioOffer } from "@molis-ai/molis-work-plugin-studio";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { resolveActionLibraryWords } from "../action-words.js";
import { homeInstallationDirectory } from "../effective-plugin-manifests.js";
import { isAvailableInstallState } from "../installed-release.js";
import { existingPartitionPluginHost } from "../partition-plugin-hosts.js";
import { declarationText } from "../ui-text-provider.js";
import type { HostActionDirectory, HostHomeParts } from "../project-host-ports.js";
import { closedPluginPermissions } from "../permission-host.js";
import { PluginPackageStore } from "../plugin-package-store.js";
import { packageWords } from "./package-words.js";
import { keptCopy } from "./sandbox-copy.js";
import { DECLARED_SERVICES, HELD_SERVICES, hostServiceEffect } from "../plugin-callers.js";
import { untriedInRoom } from "../room-reach.js";

interface Offered { readonly capability_id: string; readonly action: ActionView["action"]; readonly title: string }
/** What it makes comes first, then the rest it does, then what it can be asked; what only answers the platform or takes something back is no use of its own. */
function doesOf(list: readonly Offered[]): Offered[] {
  const undoes = new Set(list.flatMap(({ action }) => action.undo?.capability_id ?? [])), rank = ({ action }: Offered) => action.intake ? 0 : action.kind === "query" ? 2 : 1;
  return list.filter(({ capability_id, action }) => action.input_type === undefined && !undoes.has(capability_id)).sort((a, b) => rank(a) - rank(b));
}
/** Where in the workbench there is a use for it, by what its actions declare. */
function offersOf(list: readonly Offered[], manifest: PluginManifest | null | undefined): StudioOffer[] {
  const tells = manifest?.permissions.some(({ permission }) => permission === "notifications:write") || list.some(({ action }) => action.output_type === DUE_REMINDERS_OUTPUT_TYPE);
  const takes = (material: "file" | "text") => list.some(({ action: { intake } }) => !!intake && !isDeliveredIntake(intake) && (material === "file" ? intakeMaterial(intake, "file") !== undefined : takesSelectedText(intake)));
  // Another plugin can call most of what the assistant can; only what was made for that is named.
  const by = (at: "assistant" | "workflow" | "plugin", audience: "agent" | "workflow" | "plugin"): StudioOffer[] => {
    const names = doesOf(list).filter(({ action }) => action.audiences.includes(audience) && actionReachesAudience(action, audience)).map(({ title }) => title);
    return names.length ? [{ at, names: [...new Set(names)] }] : [];
  };
  const there = (at: Exclude<StudioOffer["at"], "assistant" | "workflow" | "plugin">, is: boolean): StudioOffer[] => is ? [{ at, names: [] }] : [];
  return [...by("assistant", "agent"), ...there("file", takes("file")), ...there("words", takes("text")), ...there("reminder", tells), ...there("search", list.some(({ action }) => !!action.search_source?.kinds.length)), ...by("workflow", "workflow"), ...by("plugin", "plugin")];
}

/**
 * It is switched on in the personal space, where the person uses what they make, and does not start there. Each space knows both of its own; the Home's row
 * need not.
 */
const stopsHere = (home: string, { plugin_id, state }: PluginInstanceRecord) => {
  const space = existingPartitionPluginHost(home);
  return space?.isOn(plugin_id, PERSONAL_SPACE_PROJECT_ID) !== false && (state === "crashed" || state === "quarantined" || space?.failure(plugin_id, PERSONAL_SPACE_PROJECT_ID) !== undefined);
};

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
          description: view.action.description ?? "", effect: view.action.effect, available: view.availability.available, input_schema: view.action.input_schema, ...(untriedInRoom(view) ? { untried: true as const } : {}),
          ...(recovery && Object.hasOwn(ACTION_RECOVERY_SETTINGS, recovery) ? { settings: ACTION_RECOVERY_SETTINGS[recovery as keyof typeof ACTION_RECOVERY_SETTINGS] } : {}),
        };
      });
    },
    elsewhere(capabilityIds, { locale }) {
      const wanted = capabilityIds && new Set(capabilityIds);
      return wanted?.size === 0 ? [] : [...homeInstallationDirectory(ports.home).values()].flatMap((entry): StudioCapability[] => {
        const { manifest, record } = entry;
        if (!manifest || !record || !isAvailableInstallState(record)) return [];
        const mine = (manifest.actions ?? []).filter(({ capability_id, action }) => wanted ? wanted.has(capability_id) : actionReachesAudience(action, "plugin"));
        if (!mine.length) return [];
        const words = packageWords(manifest, declarationText(entry, ports.home), locale), provider = words(manifest.name, manifest.name_text);
        return mine.map(({ capability_id, operation, action }) => ({ capability_id, provider_id: manifest.plugin_uuid, provider, title: words(action?.title ?? capability_id, action?.title_text),
          description: action?.description ?? "", effect: action?.effect ?? "read", available: false, input_schema: action?.input_schema, elsewhere: true,
          ...(untriedInRoom({ capability_id, operation, action, provider: { provider_id: manifest.plugin_uuid, title: manifest.name, kind: "plugin" }, availability: { available: true } }) ? { untried: true as const } : {}) }));
      });
    },
    async offers(pluginUuid, call) {
      const { views, words } = await worded(call, view => view.provider.plugin_id === pluginUuid && view.availability.available);
      return offersOf(views.map(view => ({ capability_id: view.capability_id, action: view.action, title: words!.titles.get(view) ?? view.action.title })), homeInstallationDirectory(ports.home).get(pluginUuid)?.manifest);
    },
    made(manifest, read, { locale }) {
      const words = packageWords(manifest, pluginLocaleReader(manifest, read), locale);
      const list = (manifest.actions ?? []).flatMap(({ capability_id, action }): Offered[] => action ? [{ capability_id, action, title: words(action.title, action.title_text) }] : []);
      return { pages: (manifest.ui?.views ?? []).filter(({ slot }) => slot === "stage").map(view => words(view.title, view.title_text)),
        reasons: Object.fromEntries(manifest.permissions.map(({ permission, reason, reason_text }) => [permission, words(reason, reason_text)])),
        titles: Object.fromEntries(list.map(({ capability_id, title }) => [capability_id, title])),
        does: [...new Set(doesOf(list).filter(({ action }) => actionReachesAudience(action, "user") || actionReachesAudience(action, "agent")).map(({ title }) => title))], offers: offersOf(list, manifest) };
    },
    permission: name => hostServiceEffect(name) === undefined && !DECLARED_SERVICES.has(name) ? undefined : { asked: HELD_SERVICES.includes(name) || DECLARED_SERVICES.has(name) },
    parts(pluginUuid, { locale }) {
      const entry = homeInstallationDirectory(ports.home).get(pluginUuid);
      return !entry?.manifest || entry.record?.state === "uninstalled" ? [] : partsOf(entry.manifest, packageWords(entry.manifest, declarationText(entry, ports.home), locale));
    },
    package(pluginUuid) {
      const entry = homeInstallationDirectory(ports.home).get(pluginUuid), digest = entry?.record?.package_digest;
      if (!entry?.manifest || !digest || entry.record!.state === "uninstalled") return undefined;
      return { name: packageWords(entry.manifest, declarationText(entry, ports.home), null)(entry.manifest.name, entry.manifest.name_text), bundle: new PluginPackageStore(ports.home).bundleOf(pluginUuid, digest) };
    },
    left(pluginUuid) {
      const { record } = homeInstallationDirectory(ports.home).get(pluginUuid) ?? {};
      return record?.package_digest && keptCopy(ports.home, record) ? { content: record.package_digest, trial: false } : undefined;
    },
    installed(pluginUuid) {
      const entry = homeInstallationDirectory(ports.home).get(pluginUuid), service = ports.permissions();
      if (!entry?.manifest || !entry.record || entry.record.state === "uninstalled") return undefined;
      return { manifest: entry.manifest, trial: entry.record.trial !== undefined, ...(stopsHere(ports.home, entry.record) ? { stopped: true as const } : {}), content: entry.record.package_digest ?? entry.record.manifest_digest, off: service ? closedPluginPermissions(service, entry.manifest, PERSONAL_SPACE_PROJECT_ID).map(({ permission }) => permission) : [] };
    },
  };
}
