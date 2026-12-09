import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentBodyIn } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { matchLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { directoryWordResolver } from "../ui-text-provider.js";
import { activeLocale, DEFAULT_WEB_LOCALE } from "../web-locale.js";
import { skillDisplayWords } from "./skill-display-words.js";
import { nativeSkill } from "../skill-portability.js";
import { localPublisherKeyId } from "../installed-plugin-publisher.js";
import { SKILL_AUTHORED_PLUGIN_UUIDS, SKILLS_PROVIDER_ID, skillErrors, type SkillAvailability } from "@molis-ai/molis-work-contracts/services/skills";
import { hostTextForCommit, type HostCompleteText } from "../host-complete-text.js";
import { resolveModelPrompt } from "./instructions.js";
import { SkillWorkshop } from "./skill-workshop.js";
import { PluginPackageStore } from "../plugin-package-store.js";
import { homeAgentDefinitions } from "./builtin-registrations.js";
import { skillCatalogProvider } from "./skill-catalog-actions.js";
import { scopeInstallations, scopeInstallationsFor } from "../scope-installations.js";
import type { ScopeInstallation } from "../scope-installations.js";
import { activeSkillScenePlugins, type ActiveSkillScene } from "../memory/memory-plugin-scene.js";
import { SkillCatalog, type SkillCatalogPorts } from "./skill-catalog.js";
import type { ProjectPluginHost } from "../project-plugin-ports.js";
import { categoryAvailability, homeCategoryAccounts, type CategoryAccounts } from "./skill-connector-categories.js";
import type { CatalogSkill } from "./skill-catalog.js";
import type { AgentDefinitions } from "./agent-definitions.js";
import { SYSTEM_PACK_SIGNATURE, systemPackInstallId, systemSkillPacks, type SystemSkillPack } from "./system-skill-packs.js";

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
  const model = () => hostTextForCommit(home, completion);
  const workshop = new SkillWorkshop({ cases: definitions.skillCases, withSkills: ports.withSkills, model, resolve: prompt => resolveModelPrompt(home, prompt, SKILLS_PROVIDER_ID) }, home);
  return skillCatalogProvider(ports, workshop);
}

/** Active plugin scenes registered in the caller's scope (`projectId` non-null for project + Home, `null` for Home only). */
export async function activeScopeSkillScenes(source: ProjectPluginHost, projectId: string | null | undefined, locale?: string): Promise<ReadonlyMap<string, ActiveSkillScene>> {
  const open = projectId ? source.host.projects().some(project => project.project_id === projectId) : false;
  const { installations } = await scopeInstallationsFor(source, open ? projectId : null);
  const home = source.options.homeDirectory;
  return activeSkillScenePlugins(home && readStorageSpace(home)?.kind === "team" ? teamProjectSkills(projectId, installations) : installations, locale);
}

/** D-45. Personal packs installed in every partition retain Home scope. */
function teamProjectSkills(project: string | null | undefined, installations: ScopeInstallation[]) {
  return project && project !== PERSONAL_SPACE_PROJECT_ID ? installations.filter(row => row.scope === "project") : [];
}

export function observedSkillCatalog(home: string, source: ProjectPluginHost, definitions: AgentDefinitions, installations: Awaited<ReturnType<typeof scopeInstallations>>) {
  return new SkillCatalog(skillCatalogPorts(home, source, definitions, async () => installations, false));
}

function skillCatalogPorts(home: string, source: ProjectPluginHost, definitions: AgentDefinitions, list: typeof scopeInstallations, prepare: boolean,
  systemSkillsDirectory?: string): SkillCatalogPorts {
  const packages = new PluginPackageStore(home);
  // The observation catalog is reserved for candidates with a current installation.
  const team = readStorageSpace(home)?.kind === "team";
  const systemPacks = () => prepare && !team ? systemSkillPacks(systemSkillsDirectory) : [];
  const withSkills: SkillCatalogPorts["withSkills"] = async (caller, use, view) => {
    const snapshot = await list(source, caller);
    const { reference } = snapshot;
    // D-45 also applies to direct resource reads and explicitly named round skills.
    const installations = team ? teamProjectSkills(reference?.project_id, snapshot.installations) : snapshot.installations;
    const directory = await source.host.inspectActions(caller, reference, prepare);
    const localKey = localPublisherKeyId(home);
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
      const missing = manifest.requires?.find(required => !required.optional && !directory.some(action => action.capability_id === required.capability_id
        && action.version === required.version && action.availability.available));
      if (availability.available && missing) availability = { available: false, reason: "requires_unmet", detail: missing.reason };
      const registered = definitions.installation(record.plugin_id, record.install_id);
      let bodies = registered?.methods ?? [];
      const sandboxed = record.execution === "sandbox";
      let reader = sandboxed ? null : readLocalePacks();
      if (sandboxed) {
        try {
          const kept = packages.load(record.plugin_id, record.publisher_signature, record.version).packaged;
          if (kept?.manifest.kind === "content" && pluginManifestDigest(kept.manifest) === record.manifest_digest) reader = kept.localePacks ?? null;
          bodies = (kept?.agentBodies ?? []).map(body => ({ skill_id: body.entry_id, version: manifest.methods!.find(method => method.skill_id === body.entry_id)!.version,
            name: body.name, summary: body.purpose, tools: [], body: body.body, ...(body.body_by_locale ? { body_by_locale: body.body_by_locale } : {}) }));
        } catch { availability = { available: false, reason: "resource_invalid" }; bodies = []; }
      }
      const locale = matchLocale(caller.locale ?? activeLocale(), manifest.ui.locales?.available ?? [], reader?.default ?? DEFAULT_WEB_LOCALE);
      const title = pluginNameWords(manifest, reader ? directoryWordResolver(reader, locale) : undefined).name;
      for (const declaration of manifest.methods) {
        const method = bodies.find(value => value.skill_id === declaration.skill_id && value.version === declaration.version);
        const body = method?.body;
        let available = availability;
        if (available.available && body === undefined) available = { available: false, reason: "resource_invalid" };
        // A declared category needs a connected account of a service that declares it; the missing ones are named (ASC-38).
        if (available.available && declaration.connector_categories?.length) available = categoryAvailability(declaration.connector_categories, accounts) ?? available;
        if (available.available && declaration.native_only_reason) available = { available: false, reason: "native_only", detail: declaration.native_only_reason };
        if (available.available && nativeSkill(body ?? "", (declaration.resources ?? []).map(resource => ({ path: resource.path, binary: !/^(text\/|application\/(json|xml)|image\/svg)/.test(resource.media_type) })))) available = { available: false, reason: "native_only" };
        const display = skillDisplayWords(declaration, reader, locale);
        // The person's own Skills are in use as soon as they are saved (user decision 12-05, 「保存就打开」): on until the person turns one off.
        const own = record.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS[scope] && sandboxed && record.publisher_signature === localKey;
        result.push({ declaration, display, body: method ? agentBodyIn(method, caller.locale) : "", availability: available, ...(own ? { default_state: "auto" as const } : {}),
          ...categoryFacts(declaration.connector_categories),
          ref: { source: { kind: "plugin", plugin_id: record.plugin_id, plugin_version: record.version, publisher_signature: record.publisher_signature },
            skill_id: declaration.skill_id, version: declaration.version, install_id: record.install_id, installation_generation: record.installation_generation },
          pack: { plugin_id: record.plugin_id, title, version: record.version, publisher_label: manifest.publisher.publisher_id,
            trust: !sandboxed ? "host" : record.publisher_signature === localKey ? "home_local" : "pinned", scope },
          assertCurrent: assertInstallation });
      }
    }
    // The packs that come with the system: the Host's own content, in every scope, with no installation to check or publisher to pin.
    for (const pack of systemPacks()) {
      const { manifest, localePacks: reader } = pack;
      const locale = matchLocale(caller.locale ?? activeLocale(), manifest.ui.locales?.available ?? [], reader?.default ?? DEFAULT_WEB_LOCALE);
      const title = systemSkillPackWords(pack, caller.locale).name;
      for (const declaration of manifest.methods ?? []) {
        const body = pack.bodies.find(item => item.entry_id === declaration.skill_id);
        const ready: SkillAvailability = body ? { available: true } : { available: false, reason: "resource_invalid" };
        result.push({ declaration, display: skillDisplayWords(declaration, reader, locale), body: body ? agentBodyIn(body, caller.locale) : "",
          availability: ready.available && declaration.connector_categories?.length ? categoryAvailability(declaration.connector_categories, accounts) ?? ready : ready,
          default_state: pack.default_state, ...categoryFacts(declaration.connector_categories),
          ref: { source: { kind: "plugin", plugin_id: manifest.plugin_uuid, plugin_version: manifest.version, publisher_signature: SYSTEM_PACK_SIGNATURE },
            skill_id: declaration.skill_id, version: declaration.version, install_id: systemPackInstallId(manifest.plugin_uuid), installation_generation: manifest.version },
          pack: { plugin_id: manifest.plugin_uuid, title, version: manifest.version, publisher_label: "Molis Work", trust: "host", scope: "home" },
          assertCurrent: () => {} });
      }
    }
    return use(result, activeScenes);
  };
  return { definitions, withSkills, resource: (skill, path) => {
    const system = systemPacks().find(pack => systemPackInstallId(pack.manifest.plugin_uuid) === skill.ref.install_id);
    if (!system) return packages.skillResource(skill.ref.source.plugin_id, skill.ref.source.publisher_signature, skill.ref.source.plugin_version, skill.ref.skill_id, path);
    const bytes = system.file(path);
    if (!bytes) throw skillErrors.read_refused("技能的附带文件缺失", { reason: "resource_invalid" });
    return bytes;
  } };
}
