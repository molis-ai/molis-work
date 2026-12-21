import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { matchLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { directoryWordResolver } from "../ui-text-provider.js";
import { exportablePackage, hasPackage } from "../installed-release.js";
import { DEFAULT_WEB_LOCALE } from "../web-locale.js";
import { activeLocale } from "@molis-ai/molis-work-host-base";
import { skillDisplayWords } from "./skill-display-words.js";
import { nativeSkill } from "../skill-portability.js";
import { SKILL_AUTHORED_PLUGIN_UUIDS, skillErrors, type SkillAvailability } from "@molis-ai/molis-work-contracts/services/skills";
import type { HostCompleteText } from "../host-complete-text.js";
import { skillModel, SkillWorkshop } from "./skill-workshop.js";
import { PluginPackageStore } from "../plugin-package-store.js";
import { homeAgentDefinitions } from "./builtin-registrations.js";
import { skillCatalogProvider } from "./skill-catalog-actions.js";
import { scopeInstallations, scopeInstallationsFor } from "../scope-installations.js";
import { activeSkillScenePlugins, type ActiveSkillScene } from "../memory/memory-plugin-scene.js";
import { SkillCatalog, type SkillCatalogPorts } from "./skill-catalog.js";
import { recordSkillStage } from "./skill-round-records.js";
import type { ProjectPluginHost } from "../project-plugin-ports.js";
import { categoryAvailability, homeCategoryAccounts, type CategoryAccounts } from "./skill-connector-categories.js";
import type { CatalogSkill } from "./skill-catalog.js";
import type { AgentDefinitions } from "./agent-definitions.js";
import { pluginReachesPersonalSpace } from "../personal-space.js";
import { systemPackInstallId, systemSkillPacks, type SystemSkillPack } from "./system-skill-packs.js";
import { HOST_METHOD_OWNERS, hostMethodInstallId } from "./host-methods.js";

/** A system pack's name and what it is, in the caller's language: its own words, as an installed package's are read. */
export function systemSkillPackWords(pack: SystemSkillPack, callerLocale?: string): { name: string; summary?: string } {
  const { manifest, localePacks: reader } = pack;
  const locale = matchLocale(callerLocale ?? activeLocale(), manifest.ui.locales?.available ?? [], reader?.default ?? DEFAULT_WEB_LOCALE);
  return pluginNameWords(manifest, reader ? directoryWordResolver(reader, locale) : undefined);
}

/**
 * The catalog over this Home, with the known answers, tries and sources of Skills; it reads existing owners once per call: installations,
 * verified packages, declarations, and scoped settings. `completion`: the Host's injected text model, `null` for none, absent for the
 * person's configured model.
 */
export function skillCatalogProviderFor(home: string, source: ProjectPluginHost, systemSkillsDirectory?: string, completion?: HostCompleteText | null) {
  const definitions = homeAgentDefinitions(home);
  const ports = skillCatalogPorts(home, source, definitions, scopeInstallations, true, systemSkillsDirectory);
  const workshop = new SkillWorkshop({ cases: definitions.skillCases, withSkills: ports.withSkills, model: () => skillModel(home, completion) }, home);
  return skillCatalogProvider(ports, workshop);
}

/** Active plugin scenes registered in the caller's scope (`projectId` non-null for project + Home, `null` for Home only). */
export async function activeScopeSkillScenes(source: ProjectPluginHost, projectId: string | null | undefined, locale?: string): Promise<ReadonlyMap<string, ActiveSkillScene>> {
  const open = projectId ? source.host.projects().some(project => project.project_id === projectId) : false;
  const { installations } = await scopeInstallationsFor(source, open ? projectId : null);
  return activeSkillScenePlugins(installations, locale);
}

export function observedSkillCatalog(home: string, source: ProjectPluginHost, definitions: AgentDefinitions, installations: Awaited<ReturnType<typeof scopeInstallations>>) {
  return new SkillCatalog(skillCatalogPorts(home, source, definitions, async () => installations, false));
}

function skillCatalogPorts(home: string, source: ProjectPluginHost, definitions: AgentDefinitions, list: typeof scopeInstallations, prepare: boolean,
  systemSkillsDirectory?: string): SkillCatalogPorts {
  const packages = new PluginPackageStore(home);
  // The observation catalog is reserved for candidates with a current installation.
  const systemPacks = () => prepare ? systemSkillPacks(systemSkillsDirectory) : [];
  const withSkills: SkillCatalogPorts["withSkills"] = async (caller, use, view) => {
    const listed = await list(source, caller), { reference } = listed;
    // Batch 113 P3: the Home's installations (the person's own Skills and the packs installed at Home) reach a plugin working in another
    // space only where the personal space ticked that space; the Host's own system packs below are everyone's.
    // This scope describes the pack's visibility. SkillCatalog resolves its settings for the caller's partition.
    const installations = pluginReachesPersonalSpace(source.localHost?.permissions?.service, caller, "skills.catalog.list")
      ? listed.installations : listed.installations.filter(row => row.scope !== "home");
    const directory = await source.host.inspectActions(caller, reference, prepare);
    const activeScenes = activeSkillScenePlugins(installations, caller.locale);
    // The person's accounts by connector category, read once and only when a Skill here declares one (ASC-38～40).
    const declaresCategories = installations.some(({ manifest }) => manifest?.methods?.some(method => method.connector_categories?.length))
      || systemPacks().some(pack => pack.manifest.methods?.some(method => method.connector_categories?.length));
    const accounts: CategoryAccounts = declaresCategories ? await homeCategoryAccounts(home) : new Map();
    const categoryFacts = (declared: readonly string[] | undefined) => declared?.length
      ? { category_accounts: new Map(declared.map(category => [category, accounts.get(category) ?? []])) as CategoryAccounts } : {};
    const result: CatalogSkill[] = [];
    for (const { record, manifest, scope, kitEnabled, recoveryCode, readLocalePacks, assertCurrent: assertInstallation } of installations) {
      if (!manifest?.methods?.length) continue;
      // The person's catalog shares the pack header's enablement. Reads and round discovery use the installation lifecycle.
      const enabled = view === "display" ? kitEnabled : record.state === "running";
      let availability: SkillAvailability = { available: true };
      if (recoveryCode) availability = { available: false, reason: "resource_invalid" };
      else if (!enabled) availability = { available: false, reason: "plugin_disabled" };
      const missing = manifest.requires?.find(required => !required.optional && !directory.some(action => action.capability_id === required.capability_id && action.availability.available));
      if (availability.available && missing) availability = { available: false, reason: "requires_unmet", detail: missing.reason };
      const registered = definitions.installation(record.plugin_id, record.install_id);
      let bodies = registered?.methods ?? [];
      // Its bodies, words and whether it exports are read from the package it runs, the one way for every plugin (129-6 ⑤a).
      const packaged = hasPackage(record);
      // The scope's own Skills are the package under its reserved UUID, whoever made it (decision 70: the UUID is the identity); who may
      // change one is the permission service's answer at the editor (`asset:edit:skill:<id>`).
      const authoredHere = record.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS[scope];
      let authoredAt: string | undefined;
      let reader = packaged ? null : readLocalePacks();
      if (packaged) {
        try {
          const { packaged: kept, publishedAt } = packages.installed(record);
          if (authoredHere) authoredAt = publishedAt;
          if (pluginManifestDigest(kept.manifest) === record.manifest_digest) reader = kept.localePacks ?? null;
          bodies = (kept.agentBodies ?? []).map(body => ({
            skill_id: body.entry_id,
            name: body.name,
            summary: body.purpose,
            tools: [],
            body: body.body,
          }));
        } catch { availability = { available: false, reason: "resource_invalid" }; bodies = []; }
      }
      const locale = matchLocale(caller.locale ?? activeLocale(), manifest.ui.locales?.available ?? [], reader?.default ?? DEFAULT_WEB_LOCALE);
      const title = pluginNameWords(manifest, reader ? directoryWordResolver(reader, locale) : undefined).name;
      for (const declaration of manifest.methods) {
        const method = bodies.find(value => value.skill_id === declaration.skill_id);
        const body = method?.body;
        let available = availability;
        if (available.available && body === undefined) available = { available: false, reason: "resource_invalid" };
        // A declared category needs a connected account of a service that declares it; the missing ones are named (ASC-38).
        if (available.available && declaration.connector_categories?.length) available = categoryAvailability(declaration.connector_categories, accounts) ?? available;
        if (available.available && declaration.native_only_reason) available = { available: false, reason: "native_only", detail: declaration.native_only_reason };
        if (available.available && nativeSkill(body ?? "", (declaration.resources ?? []).map(resource => ({ path: resource.path,
          script: resource.role === "script", binary: !/^(text\/|application\/(json|xml)|image\/svg)/.test(resource.media_type) })))) available = { available: false, reason: "native_only" };
        const display = skillDisplayWords(declaration, reader, locale);
        // The person's own Skills are in use as soon as they are saved (user decision 12-05, 「保存就打开」): on until the person turns one off.
        const own = authoredHere && packaged;
        result.push({ declaration, display, exportable: exportablePackage(record, manifest), body: body ?? "", availability: available, ...(own ? { default_state: "auto" as const } : {}),
          ...categoryFacts(declaration.connector_categories),
          ref: { source: { kind: "plugin", plugin_id: record.plugin_id },
            skill_id: declaration.skill_id, install_id: record.install_id },
          pack: { plugin_id: record.plugin_id, title, publisher_label: manifest.publisher?.publisher_id ?? "",
            ...(authoredHere ? { authored_here: true } : {}), scope }, ...(authoredAt && method ? { authoredAt } : {}),
          assertCurrent: assertInstallation });
      }
    }
    // The packs that come with the system: the Host's own content, in every scope, with no installation record.
    for (const pack of systemPacks()) {
      const { manifest, localePacks: reader } = pack;
      const locale = matchLocale(caller.locale ?? activeLocale(), manifest.ui.locales?.available ?? [], reader?.default ?? DEFAULT_WEB_LOCALE);
      const title = systemSkillPackWords(pack, caller.locale).name;
      for (const declaration of manifest.methods ?? []) {
        const body = pack.bodies.find(item => item.entry_id === declaration.skill_id);
        const ready: SkillAvailability = body ? { available: true } : { available: false, reason: "resource_invalid" };
        result.push({ declaration, display: skillDisplayWords(declaration, reader, locale), body: body?.body ?? "",
          availability: ready.available && declaration.connector_categories?.length ? categoryAvailability(declaration.connector_categories, accounts) ?? ready : ready,
          default_state: pack.skill_default_states?.[declaration.skill_id] ?? pack.default_state, ...categoryFacts(declaration.connector_categories),
          ref: { source: { kind: "plugin", plugin_id: manifest.plugin_uuid },
            skill_id: declaration.skill_id, install_id: systemPackInstallId(manifest.plugin_uuid) },
          pack: { plugin_id: manifest.plugin_uuid, title, publisher_label: "Molis Work", scope: "home" },
          assertCurrent: () => {} });
      }
    }
    // The platform's own methods, registered by their owner (`host-methods.ts`): the Host's content too, with no pack and no installation.
    for (const owner of HOST_METHOD_OWNERS) {
      const locale = caller.locale ?? activeLocale();
      for (const method of owner.methods) {
        const { body, ...declaration } = method;
        result.push({ declaration, display: owner.display(method, locale), body, availability: { available: true }, default_state: "manual",
          ref: { source: { kind: "plugin", plugin_id: owner.owner_id }, skill_id: method.skill_id, install_id: hostMethodInstallId(owner.owner_id) },
          pack: { plugin_id: owner.owner_id, title: owner.title(locale), publisher_label: "Molis Work", scope: "home" },
          assertCurrent: () => {} });
      }
    }
    return use(result, activeScenes);
  };
  return { definitions, withSkills, recordStage: (caller, stage, refs) => recordSkillStage(home, caller, stage, refs), resource: (skill, path) => {
    const system = systemPacks().find(pack => systemPackInstallId(pack.manifest.plugin_uuid) === skill.ref.install_id);
    if (!system) return packages.skillResource(skill.ref.source.plugin_id, skill.ref.skill_id, path);
    const bytes = system.file(path);
    if (!bytes) throw skillErrors.read_refused("Skill resource missing or unreadable", { key: "workbench.skill-catalog.error.resource-unavailable" }, { reason: "resource_invalid" });
    return bytes;
  } };
}
