import { roleDisplayKeys, SKILL_DISPLAY_FIELDS, skillDisplayKey, type PluginMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { PromptDefinition, PromptPlaceText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { promptHash } from "@molis-ai/molis-work-service-prompts";
import type { TextArg, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentDefinitionRegistration, AgentDefinitionSource, AgentRoleView } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { listArg, createTextReader, localeMessageArguments, textArgs, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchDisplayReader, workbenchPlatformText, type AgentDisplayModel as DisplayModel } from "../ui-text-provider.js";

export type SkillDisplayWords = Pick<PluginMethodDeclaration, (typeof SKILL_DISPLAY_FIELDS)[number]>;

interface DisplaySource { reader: PluginTextReader; namespace: string; source: AgentDefinitionSource }

// Only the current trusted construction binds these objects. JSON declarations and user edits carry no marker.
const sources = new WeakMap<object, DisplaySource>();

/** Lookup a zero-argument localized string from selected/fallback packs. */
function plainMessage(selected: ReturnType<PluginTextReader["pack"]> | null, fallback: ReturnType<PluginTextReader["pack"]>, key: string): string | undefined {
  const message = selected?.messages[key] ?? fallback?.messages[key];
  return typeof message === "string" && localeMessageArguments(message).length === 0 ? message : undefined;
}

/**
 * The caller supplies the reader for this exact registration or verified package. Optional keys only project fields it declares. The keys
 * start with the prefix the reader carries (its Manifest's), installed or only previewed alike.
 */
export function skillDisplayWords(declaration: PluginMethodDeclaration, reader: PluginTextReader | null, locale: string | null): SkillDisplayWords {
  if (!reader) return declaration;
  const selected = locale === null ? null : reader.pack(locale);
  const fallback = reader.pack(reader.default);
  const projected: SkillDisplayWords = { ...declaration };
  for (const field of SKILL_DISPLAY_FIELDS) {
    if (declaration[field] === undefined) continue;
    const message = plainMessage(selected, fallback, skillDisplayKey(reader.textOwner.prefix, declaration.skill_id, field));
    if (message !== undefined) projected[field] = message;
  }
  return projected;
}

/**
 * Says whose words a declaration's rows are read in. Each prompt also takes its owner's default-language words along as the fallback of its
 * keys: a declaration remembered for a plugin that is not running has no reader, and would otherwise be listed by its ids.
 */
export function bindAgentDisplayWords(registration: AgentDefinitionRegistration, reader: PluginTextReader, namespace = ""): AgentDefinitionRegistration {
  const source = { reader, namespace, source: registration.source };
  const kept = <Ref extends PromptPlaceText>(ref: Ref): Ref => {
    if (!("key" in ref) || ref.fallback !== undefined) return ref;
    const [text] = resolvePromptPlaces(source, registration.source, [ref]);
    return text === undefined ? ref : { ...ref, fallback: text };
  };
  const prompts = registration.prompts.map(prompt => ({ ...prompt, title: kept(prompt.title as PromptPlaceText) as TextRef,
    ...(prompt.purpose ? { purpose: kept(prompt.purpose as PromptPlaceText) as TextRef } : {}), ...(prompt.used_by ? { used_by: prompt.used_by.map(kept) } : {}) }));
  for (const row of [...registration.roles, ...prompts]) sources.set(row, source);
  return { ...registration, prompts };
}

/** Keep the provenance of each selected object across the register's normal copies, without adding serialized fields. */
export function cloneAgentRegistration(registration: AgentDefinitionRegistration): AgentDefinitionRegistration {
  const clone = structuredClone(registration);
  for (const field of ["roles", "prompts"] as const) registration[field].forEach((row, index) => {
    const source = sources.get(row);
    if (source) sources.set(clone[field][index]!, source);
  });
  return clone;
}

function sameSource(a: AgentDefinitionSource, b: AgentDefinitionSource): boolean {
  if (a.kind === "system") return b.kind === "system" && a.module === b.module;
  return b.kind === "plugin" && a.plugin_id === b.plugin_id;
}

const ASSISTANT_ROLES = {
  "assistant-arrange": { name: "workbench.agent-assistant-role.assistant-arrange.name", purpose: "workbench.agent-assistant-role.assistant-arrange.purpose" },
  "assistant-delegated": { name: "workbench.agent-assistant-role.assistant-delegated.name", purpose: "workbench.agent-assistant-role.assistant-delegated.purpose" },
  "assistant-report": { name: "workbench.agent-assistant-role.assistant-report.name", purpose: "workbench.agent-assistant-role.assistant-report.purpose" },
  "assistant-scheduled": { name: "workbench.agent-assistant-role.assistant-scheduled.name", purpose: "workbench.agent-assistant-role.assistant-scheduled.purpose" },
  assistant: { name: "workbench.agent-assistant-role.assistant.name", purpose: "workbench.agent-assistant-role.assistant.purpose" },
  "thread-reply": { name: "workbench.agent-assistant-role.thread-reply.name", purpose: "workbench.agent-assistant-role.thread-reply.purpose" },
} as const;

const PLUGIN_STUDIO_ROLES = {
  "plugin-builder": { name: "workbench.agent-plugin-studio-role.plugin-builder.name", purpose: "workbench.agent-plugin-studio-role.plugin-builder.purpose" },
  "plugin-reviewer": { name: "workbench.agent-plugin-studio-role.plugin-reviewer.name", purpose: "workbench.agent-plugin-studio-role.plugin-reviewer.purpose" },
} as const;

function words(source: DisplaySource, id: string, original: { name: string; purpose?: string }, locale?: string): Record<string, string> {
  const { reader, namespace } = source, selected = locale ? reader.pack(locale) : null, fallback = reader.pack(reader.default);
  const role = namespace
    ? namespace === "assistant" ? ASSISTANT_ROLES[id as keyof typeof ASSISTANT_ROLES]
      : namespace === "plugin-studio" ? PLUGIN_STUDIO_ROLES[id as keyof typeof PLUGIN_STUDIO_ROLES]
        : undefined
    : roleDisplayKeys(reader.textOwner.prefix, id);
  const result = { ...original };
  if (!role) return result;
  for (const field of Object.keys(original) as (keyof typeof original)[]) {
    const message = plainMessage(selected, fallback, role[field]);
    if (message !== undefined) result[field] = message;
  }
  return result;
}

function roleComposition(locale = workbenchPlatformText.default) {
  const { owner } = workbenchPlatformText, reader = workbenchDisplayReader(locale);
  return (roles: readonly string[]) => reader.text({ owner,
    key: roles.length === 1 ? "workbench.settings-prompts.composes-role" : "workbench.settings-prompts.composes-roles",
    args: textArgs({ roles: listArg(roles) }) });
}

function placeReader(reader: PluginTextReader, locale?: string) {
  const requested = locale ?? reader.default;
  const packs = (source: PluginTextReader) => {
    const def = source.pack(source.default);
    const sel = requested !== source.default ? source.pack(requested) : null;
    return [...(def ? [def] : []), ...(sel && sel !== def ? [sel] : [])];
  };
  const combined = reader.owner === workbenchPlatformText.owner ? packs(reader) : [...packs(reader), ...packs(workbenchPlatformText)];
  return createTextReader({ locale: requested, packs: combined });
}

function resolvePromptPlaces(source: DisplaySource | undefined, ownerSource: AgentDefinitionSource, places: readonly PromptPlaceText[], locale?: string): string[] {
  const reader = source && sameSource(source.source, ownerSource) ? source.reader : undefined;
  const say = reader && placeReader(reader, locale);
  const resolveRef = (ref: TextRef): string => {
    if ("literal" in ref) return ref.literal;
    const bound = reader && tryOwnedTextRef(ref, reader.textOwner);
    return bound && say ? say.text(bound) : ref.fallback ?? "";
  };
  return places.map(place => {
    if ("literal" in place) return place.literal;
    const args = place.args?.map((arg): TextArg => arg.kind === "ref"
      ? { name: arg.name, kind: "text", text: resolveRef(arg.ref) } : arg);
    return resolveRef({ ...place, args });
  }).filter(text => text.trim());
}

/** Only display fields, grouped by their actual current source; no prompt body or edited content leaves this projection. */
export function agentDisplayModel(registrations: readonly AgentDefinitionRegistration[], locale?: string, kind?: "role" | "prompt"): DisplayModel {
  const result: DisplayModel = {};
  for (const owner of registrations) {
    const roles: DisplayModel[string]["roles"] = {}, prompts: DisplayModel[string]["prompts"] = {};
    for (const role of owner.roles) {
      const source = sources.get(role);
      if (!source || !sameSource(source.source, owner.source)) continue;
      const shown = words(source, role.role_id, { name: role.name, purpose: role.purpose }, locale);
      roles[role.role_id] = { name: shown.name!, purpose: shown.purpose! };
    }
    if (kind !== "role") for (const prompt of owner.prompts) {
      const source = sources.get(prompt);
      if (prompt.class === "internal" || !source || !sameSource(source.source, owner.source)) continue;
      prompts[prompt.prompt_id] = { hash: promptHash(prompt.body), ...promptWords(owner, prompt, locale) };
    }
    if ((kind !== "prompt" && Object.keys(roles).length) || Object.keys(prompts).length) result[owner.owner_id] = {
      source: structuredClone(owner.source), roles: kind === "prompt" ? {} : roles, prompts,
    };
  }
  return result;
}

/** The roles that name a prompt, by the names the reader sees. */
function composedRoles(owner: AgentDefinitionRegistration, prompt: PromptDefinition, locale?: string): string[] {
  return owner.roles.filter(role => role.prompt_ids.includes(prompt.prompt_id)).map(role => {
    const source = sources.get(role);
    return source && sameSource(source.source, owner.source) ? words(source, role.role_id, { name: role.name }, locale).name! : role.name;
  });
}

/**
 * What settings call one prompt and where it is used, in the reader's language: its declared title, purpose and places, and for a role's
 * prompt the roles it makes up. A key its owner has no words for shows the key's fallback, else the prompt's id.
 */
export function promptWords(owner: AgentDefinitionRegistration, prompt: PromptDefinition, locale?: string): { title: string; purpose: string; used_by: string[] } {
  const source = sources.get(prompt), roles = prompt.kind === "agent" ? composedRoles(owner, prompt, locale) : [];
  const [title] = resolvePromptPlaces(source, owner.source, [prompt.title], locale);
  const [purpose] = prompt.purpose ? resolvePromptPlaces(source, owner.source, [prompt.purpose], locale) : [];
  const places = resolvePromptPlaces(source, owner.source, prompt.used_by ?? [], locale);
  return { title: title ?? prompt.prompt_id, purpose: purpose ?? (roles.length ? roleComposition(locale)(roles) : ""), used_by: places.length ? places : roles };
}

const SOURCE_TITLES: Readonly<Record<string, string>> = {
  memory: "workbench.agent-memory.source-title",
  contextual: "workbench.agent-contextual.source-title",
  knowledge: "workbench.agent-knowledge.source-title",
  skills: "workbench.agent-skills.source-title",
  sessions: "workbench.agent-sessions.source-title",
  automation: "workbench.agent-automation.source-title", calendar: "workbench.agent-calendar.source-title",
  "agent-host": "workbench.agent-agent-host.source-title",
  assistant: "workbench.agent-assistant.source-title",
  "team-ai": "workbench.agent-team-ai.source-title",
  "judgment-rules": "workbench.agent-judgment-rules.source-title",
  characters: "workbench.agent-characters.source-title",
  evaluation: "workbench.agent-evaluation.source-title",
  projects: "workbench.agent-projects.source-title",
  computer: "workbench.agent-computer.source-title",
  "plugin-studio": "workbench.provider.plugin-studio",
} as const;

/** A platform owner's own name (`source.title`) in the reader's language: its `agent-<module>.source-title` words; a plugin's, or one without words, as registered. */
export function agentSourceTitle(owner: AgentDefinitionRegistration, locale?: string): string {
  const source = [...owner.roles, ...owner.prompts].map(row => sources.get(row)).find(row => row && sameSource(row.source, owner.source));
  const key = source?.namespace ? SOURCE_TITLES[source.namespace] : owner.source.kind === "system" ? SOURCE_TITLES[owner.source.module] : undefined;
  if (!key) return owner.source.title;
  const reader = source?.namespace ? source.reader : workbenchPlatformText;
  return plainMessage(locale ? reader.pack(locale) : null, reader.pack(reader.default), key) ?? owner.source.title;
}

export function displayAgentRole(role: AgentRoleView, model: DisplayModel): AgentRoleView {
  const owner = model[role.owner_id], words = owner?.roles[role.role_id];
  return owner && words && sameSource(owner.source, role.source) ? { ...role, name: words.name, purpose: words.purpose } : role;
}
