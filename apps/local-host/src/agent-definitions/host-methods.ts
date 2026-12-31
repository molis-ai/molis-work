import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { declaresOnly, type PluginAgentBody, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { SHELF_PLUGIN_ID, shelfManifest, shelfMethods } from "@molis-ai/molis-work-module-shelf/surface";
import { pluginPackageDigest } from "@molis-ai/molis-work-plugin-runtime";
import { completeContentPackagePayload, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { readKeptPackage, type ContentKeptPackage, type KeptPackage } from "../plugin-package.js";
import { platformSurfaceText } from "../ui-text-provider.js";
import { skillDisplayWords, type SkillDisplayWords } from "./display-words.js";

const methodBody = (id: string) => readFileSync(new URL(`../../methods/${id}.md`, import.meta.url), "utf8").trimEnd();

/** The Assistant's own methods, which its roles carry and the Skill-drafting instructions follow. Bodies are `methods/<skill_id>.md`. */
const ASSISTANT_METHODS: readonly PluginMethodDefinition[] = [
  { skill_id: "project-materials", name: "Project materials",
    summary: "Find project materials step by step and read the original before relying on it.",
    description: "Narrow down imported documents, plugin outputs and linked working-folder files through the materials directory, search and outlines, then read and cite the original. Use it when the task needs facts kept in the project.",
    when_to_use: "The answer, quotation or deliverable depends on requirements, agreements, designs or background kept in the project rather than in this conversation.",
    when_not_to_use: "Code and files inside the authorized workspace, which you read and search directly; text the person pasted this round that already answers the question.",
    applies_to: "both", tools: [], body: methodBody("project-materials") },
  { skill_id: "connecting-services", name: "Connecting services",
    summary: "Reuse, set up or repair a service connection, and wait for the person's part.",
    description: "Find or set up a connection to an external service through the connector capabilities, and wait on the board while the person finishes a setup step. Use it when a task needs a service or account that is not connected or not ready.",
    when_to_use: "A task needs a service account, a connection is missing or broken, or the person asks to connect a service.",
    when_not_to_use: "The connection the task needs is ready and only its actions are used.",
    applies_to: "assistant", tools: [], body: methodBody("connecting-services") },
  { skill_id: "skill-authoring", name: "Writing Skills",
    summary: "Write or improve a Skill so an AI picks it at the right time and can follow it.",
    description: "Shape a Skill's name, when to use it and when not to, and a body of what to find out first, numbered steps, the result and checkable done criteria. Use it when drafting, revising or reviewing a Skill.",
    when_to_use: "Someone wants to write a new Skill, improve one, or understand why a Skill is not picked or not followed.",
    when_not_to_use: "Carrying out the work a Skill describes.",
    applies_to: "assistant", tools: [], body: methodBody("skill-authoring") },
  { skill_id: "noticing", name: "Notice what matters",
    summary: "Look over current work from several sides and pick the few things worth telling the person, each with its source.",
    description: "How to look over someone's work with nobody asking: find what changed and what hangs together, test each finding against its source, and say at most a few things that would change what the person does.",
    when_to_use: "A look the Host started over a project or the personal space, or the person asks what they may be missing or what needs attention.",
    when_not_to_use: "A question about one known item, a report on a period, or work the person already asked for.",
    applies_to: "assistant", tools: [], body: methodBody("noticing") },
  // How a place to work is set up, in whichever conversation it comes up: the arranging tools are every conversation's (`system.arrangement`).
  { skill_id: "space-setup", name: "Setting up a space",
    summary: "Work out what a project or the personal space is for, and propose its plugins, roles and first task.",
    description: "Read the space being set up, take a ready-made scene or the fewest plugins and roles that carry the work, ask only what changes the setup, and save one proposal the person looks over and accepts themselves. Use it when a new project, the personal space or a project with nothing in it is being set up.",
    when_to_use: "The person is setting up a new project or their personal space; a project has nothing set up yet and they say what it is for or give it its first task; or they ask which plugins and roles a kind of work needs.",
    when_not_to_use: "Work in a space that is already set up. Tidying or slimming down an existing project's setup has its own page (arrangement.tidy.open).",
    applies_to: "assistant", tools: [], body: methodBody("space-setup") },
];

/** Their words in the Workbench's language files, each key written out so the translation check sees it read. */
const assistantMethodWords = (skillId: string, locale: string | null): SkillDisplayWords | undefined => {
  const t = (key: string) => readWorkbenchText(key, locale);
  if (skillId === "project-materials") return { name: t("workbench.skill.project-materials.name"), description: t("workbench.skill.project-materials.description"),
    when_to_use: t("workbench.skill.project-materials.when-to-use"), when_not_to_use: t("workbench.skill.project-materials.when-not-to-use") };
  if (skillId === "connecting-services") return { name: t("workbench.skill.connecting-services.name"), description: t("workbench.skill.connecting-services.description"),
    when_to_use: t("workbench.skill.connecting-services.when-to-use"), when_not_to_use: t("workbench.skill.connecting-services.when-not-to-use") };
  if (skillId === "skill-authoring") return { name: t("workbench.skill.skill-authoring.name"), description: t("workbench.skill.skill-authoring.description"),
    when_to_use: t("workbench.skill.skill-authoring.when-to-use"), when_not_to_use: t("workbench.skill.skill-authoring.when-not-to-use") };
  if (skillId === "noticing") return { name: t("workbench.skill.noticing.name"), description: t("workbench.skill.noticing.description"),
    when_to_use: t("workbench.skill.noticing.when-to-use"), when_not_to_use: t("workbench.skill.noticing.when-not-to-use") };
  if (skillId === "space-setup") return { name: t("workbench.skill.space-setup.name"), description: t("workbench.skill.space-setup.description"),
    when_to_use: t("workbench.skill.space-setup.when-to-use"), when_not_to_use: t("workbench.skill.space-setup.when-not-to-use") };
  return undefined;
};

/**
 * Methods the platform's own modules write, registered by their owner (user decision 2026-12-13): the Skill catalog lists them as the
 * Host's content, built-in roles carry them and the Host's instructions follow them, with no content pack the platform would have to name.
 */
export interface HostMethodOwner {
  readonly owner_id: string;
  /** The owner's name as the catalog shows it, in the caller's language. */
  title(locale: string | null): string;
  readonly methods: readonly PluginMethodDefinition[];
  /** As a system pack's: the methods a round may take up by itself, from its Methods directory. Every other is `manual`: a role carries it, or the person names it. */
  readonly skill_default_states?: Readonly<Record<string, "auto" | "manual">>;
  display(method: PluginMethodDefinition, locale: string | null): SkillDisplayWords;
}

export const HOST_METHOD_OWNERS: readonly HostMethodOwner[] = [
  { owner_id: ASSISTANT_PLUGIN_ID, title: locale => readWorkbenchText("workbench.agent-assistant-role.assistant.name", locale), methods: ASSISTANT_METHODS,
    skill_default_states: { "skill-authoring": "auto", "space-setup": "auto", "noticing": "auto" },
    display: (method, locale) => ({ ...method, ...assistantMethodWords(method.skill_id, locale) }) },
  { owner_id: SHELF_PLUGIN_ID, title: locale => skillOwnerName(locale), methods: shelfMethods,
    display: (method, locale) => skillDisplayWords(method, platformSurfaceText(shelfManifest), locale) },
];

function skillOwnerName(locale: string | null): string {
  const reader = platformSurfaceText(shelfManifest), text = shelfManifest.name_text, key = text && "key" in text ? text.key : undefined;
  const message = key ? (locale ? reader?.pack(locale) : null)?.messages[key] ?? reader?.pack(reader.default)?.messages[key] : undefined;
  return typeof message === "string" ? message : shelfManifest.name;
}

/** A host owner's place in a `SkillSelection`: there is no installation, so the id is the owner's. */
export const hostMethodInstallId = (ownerId: string) => `host:${ownerId}`;

/** One host method by its reference, for an instruction that follows it. */
export function hostMethod(ownerId: string, skillId: string): PluginMethodDefinition | undefined {
  return HOST_METHOD_OWNERS.find(owner => owner.owner_id === ownerId)?.methods.find(method => method.skill_id === skillId);
}

// ── System Skill packs ────────────────────────────────────────────────────────
// Packs under `plugins/content/` whose `pack-content.json` writes `system`, packed by `pnpm build` into `system-skills/`.

/** A system pack's place in a `SkillSelection`: there is no installation, so its id is the pack's. */
export const systemPackInstallId = (pluginId: string) => `system:${pluginId}`;

export interface SystemSkillPack {
  manifest: PluginManifest;
  digest: string;
  bodies: readonly PluginAgentBody[];
  localePacks: KeptPackage["localePacks"];
  /** The scene the pack carries, when it has one. */
  blueprint?: ContentKeptPackage["blueprint"];
  default_state: "auto" | "manual";
  skill_default_states?: Readonly<Record<string, "auto" | "manual">>;
  /** A declared resource's bytes, by its package path. */
  file(path: string): Uint8Array | undefined;
}

export function systemSkillsDirectory(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "system-skills");
}

const readPacks = new Map<string, readonly SystemSkillPack[]>();

/** Every pack in the folder, read once per process: the folder is build output and does not change under a running Host. */
export function systemSkillPacks(directory = systemSkillsDirectory()): readonly SystemSkillPack[] {
  const held = readPacks.get(directory);
  if (held) return held;
  const packs: SystemSkillPack[] = [];
  let names: string[] = [];
  try { names = readdirSync(directory).filter(name => name.endsWith(".json")).sort(); } catch { /* A build without system packs has no folder. */ }
  for (const name of names) {
    try {
      const { default_state, skill_default_states: rawOverrides, manifest: declared, files } = JSON.parse(readFileSync(path.join(directory, name), "utf8")) as {
        default_state?: unknown; skill_default_states?: unknown; manifest: Record<string, unknown>; files: Array<{ path: string; content_base64: string }> };
      if (default_state !== "auto" && default_state !== "manual") throw new Error("Skill default_state must be auto or manual");
      let skill_default_states: Record<string, "auto" | "manual"> | undefined;
      if (rawOverrides !== undefined) {
        if (!isRecord(rawOverrides)) {
          throw new Error("Skill skill_default_states must be an object");
        }
        skill_default_states = {};
        for (const [skillId, state] of Object.entries(rawOverrides as Record<string, unknown>)) {
          if (state !== "auto" && state !== "manual") throw new Error(`Skill default state for ${skillId} must be auto or manual`);
          skill_default_states[skillId] = state;
        }
      }
      const payload = completeContentPackagePayload({ manifest: declared, files }, { publisher_id: "molis-work" });
      const kept = readKeptPackage(payload);
      if (!declaresOnly(kept.manifest) || name !== `${kept.manifest.plugin_uuid}.json`) throw new Error("Expected a content-only system skill pack named by plugin UUID");
      const bytes = new Map(files.map(file => [file.path, Buffer.from(file.content_base64, "base64")]));
      packs.push({ manifest: kept.manifest, digest: pluginPackageDigest(payload), bodies: "agentBodies" in kept ? kept.agentBodies : [], localePacks: kept.localePacks, ...("blueprint" in kept && kept.blueprint ? { blueprint: kept.blueprint } : {}), default_state,
        ...(skill_default_states ? { skill_default_states } : {}), file: at => bytes.get(at) });
    } catch (error) { hostLog.warn("skills", "system_pack_unreadable", error, { file: name }); }
  }
  readPacks.set(directory, packs);
  return packs;
}
