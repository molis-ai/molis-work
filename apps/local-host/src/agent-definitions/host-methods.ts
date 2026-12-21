import { readFileSync } from "node:fs";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { SHELF_PLUGIN_ID, shelfManifest, shelfMethods } from "@molis-ai/molis-work-module-shelf/surface";
import { platformSurfaceText } from "../ui-text-provider.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { skillDisplayWords, type SkillDisplayWords } from "./skill-display-words.js";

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
  display(method: PluginMethodDefinition, locale: string | null): SkillDisplayWords;
}

export const HOST_METHOD_OWNERS: readonly HostMethodOwner[] = [
  { owner_id: ASSISTANT_PLUGIN_ID, title: locale => readWorkbenchText("workbench.agent-assistant-role.assistant.name", locale), methods: ASSISTANT_METHODS,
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
