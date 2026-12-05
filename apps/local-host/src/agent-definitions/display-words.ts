import type { PromptPlaceText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { TextArg, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentDefinitionRegistration, AgentDefinitionSource, AgentPromptRegistration, AgentPromptView, AgentRoleView } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { createTextReader, localeMessageArguments, textArgs, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchDisplayReader, workbenchPlatformText, type AgentDisplayModel as DisplayModel } from "../ui-text-provider.js";

interface DisplaySource { reader: PluginTextReader; namespace: string; source: AgentDefinitionSource }

// Only the current trusted construction binds these objects. JSON declarations, signatures and user edits carry no marker.
const sources = new WeakMap<object, DisplaySource>();
const compositions = new WeakMap<object, readonly string[]>();

export function rememberComposedRoles(prompt: object, roleIds: readonly string[]): void {
  compositions.set(prompt, roleIds);
}

export function bindAgentDisplayWords(registration: AgentDefinitionRegistration, reader: PluginTextReader, namespace = ""): AgentDefinitionRegistration {
  const source = { reader, namespace, source: registration.source };
  for (const row of [...registration.roles, ...registration.prompts]) sources.set(row, source);
  return registration;
}

/** Keep the provenance of each selected object across the register's normal copies, without adding serialized fields. */
export function cloneAgentRegistration(registration: AgentDefinitionRegistration): AgentDefinitionRegistration {
  const clone = structuredClone(registration);
  for (const field of ["roles", "prompts"] as const) registration[field].forEach((row, index) => {
    const source = sources.get(row);
    if (source) sources.set(clone[field][index]!, source);
    const composition = compositions.get(row);
    if (composition) compositions.set(clone[field][index]!, composition);
  });
  return clone;
}

function sameSource(a: AgentDefinitionSource, b: AgentDefinitionSource): boolean {
  if (a.kind === "system") return b.kind === "system" && a.module === b.module;
  return b.kind === "plugin" && a.plugin_id === b.plugin_id && a.plugin_version === b.plugin_version
    && a.publisher_signature === b.publisher_signature;
}

function words(source: DisplaySource, kind: "role" | "prompt", id: string, original: Record<string, string>, locale?: string): Record<string, string> {
  const { reader, namespace } = source, selected = locale ? reader.pack(locale) : null, fallback = reader.pack(reader.default);
  const prefix = reader.textOwner.prefix, group = namespace ? `agent-${namespace}-${kind}` : `agent-${kind}`;
  const result = { ...original };
  for (const field of Object.keys(original)) {
    const key = `${prefix}.${group}.${id.replaceAll(".", "-")}.${field}`;
    const message = selected?.messages[key] ?? fallback?.messages[key];
    if (typeof message === "string" && localeMessageArguments(message).length === 0) result[field] = message;
  }
  return result;
}

function roleComposition(locale = workbenchPlatformText.default) {
  const { owner } = workbenchPlatformText, reader = workbenchDisplayReader(locale);
  const separator = reader.text({ owner, key: "common.list.separator" });
  return (roles: readonly string[]) => reader.text({ owner,
    key: roles.length === 1 ? "workbench.settings-prompts.composes-role" : "workbench.settings-prompts.composes-roles",
    args: textArgs({ roles: roles.join(separator) }) });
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
  let compose: ReturnType<typeof roleComposition> | undefined;
  for (const owner of registrations) {
    const roles: DisplayModel[string]["roles"] = {}, prompts: DisplayModel[string]["prompts"] = {};
    for (const role of owner.roles) {
      const source = sources.get(role);
      if (!source || !sameSource(source.source, owner.source)) continue;
      const shown = words(source, "role", role.role_id, { name: role.name, purpose: role.purpose }, locale);
      roles[role.role_id] = { version: role.version, name: shown.name!, purpose: shown.purpose! };
    }
    if (kind !== "role") for (const prompt of owner.prompts) {
      const source = sources.get(prompt);
      if (!source || !sameSource(source.source, owner.source)) continue;
      const names = compositions.get(prompt)?.map(id => roles[id]?.name);
      const composedNames = names?.length && names.every((name): name is string => name !== undefined) ? names : undefined;
      const purpose = composedNames ? (compose ??= roleComposition(locale))(composedNames) : undefined;
      const shown = words(source, "prompt", prompt.prompt_id, { title: prompt.title, ...(purpose === undefined ? { purpose: prompt.purpose } : {}) }, locale);
      const usedBy = composedNames ?? resolvePromptPlaces(source, owner.source, prompt.used_by, locale);
      prompts[prompt.prompt_id] = { version: prompt.version, title: shown.title!, purpose: purpose ?? shown.purpose!, used_by: usedBy };
    }
    if ((kind !== "prompt" && Object.keys(roles).length) || Object.keys(prompts).length) result[owner.owner_id] = {
      source: structuredClone(owner.source), roles: kind === "prompt" ? {} : roles, prompts,
    };
  }
  return result;
}

/**
 * Where one registered prompt is used, resolved in the reader's language: the roles it makes up by their shown names,
 * else each declared `PromptPlaceText` entry in `used_by` (falling back to its `literal` or `fallback` when no source matches).
 */
export function promptPlaces(owner: AgentDefinitionRegistration, prompt: AgentPromptRegistration, locale?: string): string[] {
  const source = sources.get(prompt);
  const roleIds = compositions.get(prompt);
  if (roleIds?.length && source && sameSource(source.source, owner.source)) {
    const names = roleIds.map(id => {
      const role = owner.roles.find(item => item.role_id === id);
      return role ? words(source, "role", role.role_id, { name: role.name }, locale).name : undefined;
    });
    if (names.every((name): name is string => name !== undefined)) return names;
  }
  return resolvePromptPlaces(source, owner.source, prompt.used_by, locale);
}

/** A platform owner's own name (`source.title`) in the reader's language: its `agent-<module>.source-title` words; a plugin's, or one without words, as registered. */
export function agentSourceTitle(owner: AgentDefinitionRegistration, locale?: string): string {
  const source = [...owner.roles, ...owner.prompts].map(row => sources.get(row)).find(row => row && sameSource(row.source, owner.source));
  if (!source?.namespace) return owner.source.title;
  const { reader, namespace } = source, key = `${reader.textOwner.prefix}.agent-${namespace}.source-title`;
  const message = (locale ? reader.pack(locale)?.messages[key] : undefined) ?? reader.pack(reader.default)?.messages[key];
  return typeof message === "string" && localeMessageArguments(message).length === 0 ? message : owner.source.title;
}

export function displayAgentRole(role: AgentRoleView, model: DisplayModel): AgentRoleView {
  const owner = model[role.owner_id], words = owner?.roles[role.role_id];
  return owner && words?.version === role.version && sameSource(owner.source, role.source) ? { ...role, name: words.name, purpose: words.purpose } : role;
}

export function displayAgentPrompt(prompt: AgentPromptView, model: DisplayModel): AgentPromptView {
  const owner = model[prompt.owner_id], words = owner?.prompts[prompt.prompt_id];
  return owner && words?.version === prompt.default_version && sameSource(owner.source, prompt.source)
    ? { ...prompt, title: words.title, purpose: words.purpose, ...(words.used_by ? { used_by: words.used_by } : {}) } : prompt;
}
