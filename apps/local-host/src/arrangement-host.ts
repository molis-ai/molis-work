import { ActionError, type ActionProviderRegistration, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { sessionsActions } from "@molis-ai/molis-work-contracts/services/sessions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ProjectGuidanceEntryRecord } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { arrangementErrors, type ArrangementMaterial, type ArrangementPlugin, type ArrangementState } from "@molis-ai/molis-work-contracts/services/arrangement";
import { appearanceLocale } from "@molis-ai/molis-work-host-base";
import { arrangementProvider, type ArrangementRecord, type SceneSnapshot } from "@molis-ai/molis-work-service-blueprints";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { ASSISTANT_WORK_KIND } from "./assistant/assistant-service-shared.js";
import { assistantRoleCatalog } from "./assistant/assistant-service-shared.js";
import type { PersonActions } from "./assistant/assistant-executor.js";
import { adoptedReferences } from "./context-onboarding-adopt.js";
import { readStagedText, withContextJourneys, type ContextJourney } from "./context-onboarding-store.js";
import { installedProjectPlugins, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { isAvailableInstallState, isPersonalScopePackage } from "./installed-release.js";
import { readPartitionReachSync } from "./partition-plugin-scope.js";
import { manifestWordResolver, pluginPackageText } from "./ui-text-provider.js";

export interface ArrangementHost {
  /** The arrangement a conversation belongs to, from its own record. */
  readonly arrangementOf: (workId: string) => string | undefined;
  /** A space's own facts, read as the person whose space it is; the round only learns what the tool answers. */
  readonly person: (reference: LocalHostProjectReference) => PersonActions;
  readonly project: (projectId: string) => Promise<{ reference: LocalHostProjectReference; title: string }>;
  readonly guidance: (reference: LocalHostProjectReference) => Promise<readonly Pick<ProjectGuidanceEntryRecord, "active" | "content">[] | null>;
  readonly packs: (locale: string) => readonly SceneSnapshot[];
  /** The project's own AI over its external sessions, which the person's read permit decides. */
  readonly sessions: (reference: LocalHostProjectReference) => BoundActionClient;
}

/** The plugins on this computer a space can open, in the page's language. Content packages and personal Skill packs are not opened by a space. */
function openablePlugins(home: string): (ArrangementPlugin & { manifest: Parameters<typeof partitionReachesPlugin>[1] })[] {
  return installedProjectPlugins(home).flatMap(({ record, manifest }) => {
    if (!record || !manifest || !isAvailableInstallState(record) || isPersonalScopePackage(manifest)) return [];
    const { name, summary } = pluginNameWords(manifest, manifestWordResolver(pluginPackageText(manifest)));
    return [{ plugin_uuid: manifest.plugin_uuid, name, ...(summary ? { summary } : {}), manifest }];
  });
}

/** What a space already has, for the round that arranges it and for the page beside it: its open plugins, its roles and what it is told. */
export async function arrangedSpace(home: string, projectId: string, title: string, catalog: Promise<CharacterRoleCatalog>,
  guidance: Promise<readonly Pick<ProjectGuidanceEntryRecord, "active" | "content">[] | null>): Promise<NonNullable<ArrangementState["space"]>> {
  const reach = readPartitionReachSync(home, projectId);
  const [roles, told] = await Promise.all([catalog, guidance]);
  return { title,
    plugins: reach && !reach.recycled ? openablePlugins(home).filter(({ plugin_uuid, manifest }) => partitionReachesPlugin(plugin_uuid, manifest, reach.reachable, reach.disabled))
      .map(({ manifest: _manifest, ...plugin }) => plugin) : [],
    roles: (roles.in_project ? roles.members : roles.originals).map(role => role.title), guidance: told && told.flatMap(entry => entry.active ? [entry.content] : []) };
}

/** The arranging conversation's tools over this Home (118-2): its rounds, their materials, and what the space already has. */
export function hostArrangement(home: string, host: ArrangementHost): ActionProviderRegistration {
  /** Adopting closes the proposal: what the person accepted no longer changes under them. */
  const open = (journey: ContextJourney | null) => journey?.arrangement && journey.phase !== "adopting" && journey.phase !== "complete" ? journey : null;
  const recordOf = (journey: ContextJourney): ArrangementRecord => {
    const { target, proposal, replaced } = journey.arrangement!;
    // One just read has no label until the whole reading is done, and nothing can ask for it before that.
    const materials: ArrangementMaterial[] = adoptedReferences(journey).filter(ref => ref.label).map(({ label, title, text }) => ({ label, title, chars: text.chars }));
    return { id: journey.id, target, project_id: target === "new_project" ? null : journey.project_id, materials, proposal, ...(replaced ? { replaced } : {}) };
  };
  return arrangementProvider({
    home, locale: () => appearanceLocale().tag,
    current: caller => {
      const work = caller.acting_for, id = work?.kind === ASSISTANT_WORK_KIND ? host.arrangementOf(work.id) : undefined;
      const journey = id === undefined ? null : open(withContextJourneys(home, store => store.find(id)));
      if (!journey) throw arrangementErrors.closed("This conversation has no open arrangement", { key: "common.error.conflict" });
      return recordOf(journey);
    },
    changed: change_id => {
      const journey = open(withContextJourneys(home, store => store.proposedBy(change_id)));
      return journey && recordOf(journey);
    },
    plugins: () => openablePlugins(home).map(({ manifest: _manifest, ...plugin }) => plugin),
    packs: caller => host.packs(caller.locale ?? appearanceLocale().tag),
    space: async (_caller, record): Promise<ArrangementState["space"]> => {
      if (!record.project_id) return null;
      const { reference, title } = await host.project(record.project_id);
      return arrangedSpace(home, record.project_id, title, assistantRoleCatalog(host.person(reference)), host.guidance(reference));
    },
    readable: async record => {
      const keyed = new Map(adoptedReferences(withContextJourneys(home, store => store.get(record.id))).flatMap(ref => ref.session_key ? [[ref.label, ref.session_key] as const] : []));
      if (!keyed.size) return record.materials;
      const client = record.project_id ? host.sessions((await host.project(record.project_id)).reference) : null, allowed = new Set<string>();
      for (const [label, key] of keyed) {
        // One at a time: a session filed elsewhere or closed to the AI takes only itself out.
        try { if (client) { await client.invoke(sessionsActions.historyAuthorize, { session_keys: [key] }); allowed.add(label); } }
        catch (error) { if (!(error instanceof ActionError)) throw error; }
      }
      return record.materials.filter(({ label }) => !keyed.has(label) || allowed.has(label));
    },
    material: async (record, label) => {
      const reference = adoptedReferences(withContextJourneys(home, store => store.get(record.id))).find(one => one.label === label);
      return reference ? readStagedText(home, record.id, reference.text) : null;
    },
    keepProposal: (record, proposal, replaced) => withContextJourneys(home, store => {
      const journey = store.get(record.id);
      journey.arrangement = { ...journey.arrangement!, proposal, replaced };
      store.save(journey);
    }),
  });
}
