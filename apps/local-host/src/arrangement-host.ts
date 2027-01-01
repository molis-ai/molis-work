import { randomUUID } from "node:crypto";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionProviderRegistration, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PermissionCheckRequest } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { sessionsActions } from "@molis-ai/molis-work-contracts/services/sessions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ProjectGuidanceEntryRecord } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { arrangementErrors, type ArrangementMaterial, type ArrangementPlugin, type ArrangementState } from "@molis-ai/molis-work-contracts/services/arrangement";
import { appearanceLocale } from "@molis-ai/molis-work-host-base";
import { arrangementProvider, type ArrangementRecord, type SceneSnapshot } from "@molis-ai/molis-work-service-blueprints";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { ASSISTANT_WORK_KIND, assistantRoleCatalog, type PersonActions } from "@molis-ai/molis-work-service-assistant";
import { adoptedReferences } from "./context-onboarding-adopt.js";
import { conversationReader } from "./conversation-reader.js";
import { readStagedText, withContextJourneys, type ContextJourney } from "./context-onboarding-store.js";
import { installedProjectPlugins, partitionReachesPlugin } from "./effective-plugin-manifests.js";
import { isAvailableInstallState, isPersonalScopePackage } from "./installed-release.js";
import { readPartitionReachSync } from "./partition-plugin-scope.js";
import { projectAccessFor } from "./team-project-scope.js";
import { teamPolicyDenied } from "./team-spaces.js";
import { manifestWordResolver, pluginPackageText } from "./ui-text-provider.js";

export interface ArrangementHost {
  /** The round an arranging entry opened a conversation for, from the conversation's own record. Most conversations have none. */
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

/** A space's own round before anything is kept of it: read like any other, and made a round by its first proposal. */
const UNKEPT = "";

/**
 * The arranging tools over this Home (118-2), which every conversation of the Assistant's holds: the round a call works on, its
 * materials, and what the space already has. A conversation an arranging entry opened works on that entry's round (a new project's is
 * not the conversation's own space); any other arranges the space it is in, and nothing is kept of that until a proposal is saved.
 */
export function hostArrangement(home: string, host: ArrangementHost): ActionProviderRegistration {
  /** Adopting closes the proposal: what the person accepted no longer changes under them. */
  const open = (journey: ContextJourney | null) => journey?.arrangement && journey.phase !== "adopting" && journey.phase !== "complete" ? journey : null;
  const teamAllows = projectAccessFor(home);
  const mayWrite = (projectId: string | null | undefined) => !teamAllows
    || teamAllows({ scope: projectId ? { kind: "partition", partitionId: projectId } : { kind: "home" }, effect: "local_write" } as PermissionCheckRequest);
  const recordOf = (journey: ContextJourney): ArrangementRecord => {
    const { target, proposal, replaced } = journey.arrangement!;
    // One just read has no label until the whole reading is done, and nothing can ask for it before that.
    const materials: ArrangementMaterial[] = adoptedReferences(journey).filter(ref => ref.label).map(({ label, title, text }) => ({ label, title, chars: text.chars }));
    return { id: journey.id, target, project_id: target === "new_project" ? null : journey.project_id, materials, proposal, ...(replaced ? { replaced } : {}) };
  };
  return arrangementProvider({
    home, locale: () => appearanceLocale().tag,
    // As with the person's earlier conversations (`conversationReader`): their own Assistant, speaking for one of its conversations.
    held: caller => {
      if (conversationReader(caller) !== "assistant" || caller.acting_for?.kind !== ASSISTANT_WORK_KIND) {
        return { available: false, code: "actions.forbidden", reason: "Only a conversation of the Assistant's arranges a space", text_key: "common.error.forbidden" };
      }
      if (!teamAllows) return { available: true };
      let id: string | undefined;
      try { id = host.arrangementOf(caller.acting_for.id); }
      catch (error) { if (!(error instanceof ActionError) || error.code !== "assistant.not_found") throw error; }
      const journey = id === undefined ? null : open(withContextJourneys(home, store => store.find(id)));
      if (!mayWrite(id === undefined ? caller.project_id : journey && journey.arrangement!.target !== "new_project" ? journey.project_id : null)) {
        return { available: false, code: "actions.forbidden", reason: "Read-only project members cannot arrange this space", text_key: "common.error.team-policy-denied" };
      }
      return { available: true };
    },
    current: caller => {
      const work = caller.acting_for;
      if (work?.kind !== ASSISTANT_WORK_KIND) throw arrangementErrors.closed("Only a conversation arranges a space", { key: "common.error.conflict" });
      const id = host.arrangementOf(work.id);
      if (id === undefined) {
        // Which space is the conversation's to say, never the call's: the one it is in.
        if (!caller.project_id) throw arrangementErrors.closed("This conversation is in no space to arrange", { key: "common.error.conflict" });
        if (!mayWrite(caller.project_id)) throw teamPolicyDenied();
        const own = withContextJourneys(home, store => store.arrangingIn(caller.project_id!));
        return own ? recordOf(own) : { id: UNKEPT, target: caller.project_id === PERSONAL_SPACE_PROJECT_ID ? "personal" : "project", project_id: caller.project_id, materials: [], proposal: null };
      }
      const journey = open(withContextJourneys(home, store => store.find(id)));
      if (!journey) throw arrangementErrors.closed("This conversation has no open arrangement", { key: "common.error.conflict" });
      const record = recordOf(journey);
      if (!mayWrite(record.project_id)) throw teamPolicyDenied();
      return record;
    },
    changed: change_id => {
      const journey = open(withContextJourneys(home, store => store.proposedBy(change_id)));
      if (!journey) return null;
      const record = recordOf(journey);
      if (!mayWrite(record.project_id)) throw teamPolicyDenied();
      return record;
    },
    plugins: () => openablePlugins(home).map(({ manifest: _manifest, ...plugin }) => plugin),
    packs: caller => host.packs(caller.locale ?? appearanceLocale().tag),
    space: async (_caller, record): Promise<ArrangementState["space"]> => {
      if (!record.project_id) return null;
      const { reference, title } = await host.project(record.project_id);
      return arrangedSpace(home, record.project_id, title, assistantRoleCatalog(host.person(reference)), host.guidance(reference));
    },
    readable: async record => {
      if (record.id === UNKEPT) return record.materials;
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
      if (record.id === UNKEPT) return null;
      const reference = adoptedReferences(withContextJourneys(home, store => store.get(record.id))).find(one => one.label === label);
      return reference ? readStagedText(home, record.id, reference.text) : null;
    },
    keepProposal: (record, proposal, replaced) => {
      if (!mayWrite(record.project_id)) throw teamPolicyDenied();
      withContextJourneys(home, store => {
        // The first proposal of a space's own conversation is what begins its round: one the person can look over, take or leave.
        const journey = record.id === UNKEPT ? store.create(randomUUID(), record.project_id!) : store.get(record.id);
        if (record.id === UNKEPT) journey.phase = "arranging";
        // A new purpose may get only a question or a reply. Bind it to a plan only when there is a plan.
        const wish = journey.wish?.trim() ?? journey.arrangement?.wish;
        journey.arrangement = { ...(journey.arrangement ?? { target: record.target }), wish, proposal, replaced };
        delete journey.wish;
        store.save(journey);
      });
    },
  });
}
