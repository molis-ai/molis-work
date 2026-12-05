import type { PromptPlaceText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { TextArg, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentDefinitionRegistration, AgentDefinitionSource, AgentPromptView, AgentRoleView } from "@molis-ai/molis-work-contracts/services/agent-definitions";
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

function resolvePromptPlaces(source: DisplaySource, places: readonly PromptPlaceText[], locale?: string): string[] {
  const say = placeReader(source.reader, locale);
  const resolveRef = (ref: TextRef): string | null => {
    const bound = tryOwnedTextRef(ref, source.reader.textOwner);
    return bound ? say.text(bound) : null;
  };
  const result: string[] = [];
  for (const place of places) {
    if ("literal" in place) {
      if (place.literal.trim()) result.push(place.literal);
      continue;
    }
    const args: TextArg[] | undefined = place.args?.map((arg): TextArg => {
      if (arg.kind !== "ref") return arg;
      const text = resolveRef(arg.ref) ?? ("literal" in arg.ref ? arg.ref.literal : arg.ref.fallback ?? "");
      return { name: arg.name, kind: "text", text };
    });
    const resolved = resolveRef({ key: place.key, ...(args ? { args } : {}), ...(place.fallback ? { fallback: place.fallback } : {}) });
    if (resolved !== null) result.push(resolved);
  }
  return result;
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
      const purpose = names?.every((name): name is string => name !== undefined) ? (compose ??= roleComposition(locale))(names) : undefined;
      const shown = words(source, "prompt", prompt.prompt_id, { title: prompt.title, ...(purpose === undefined ? { purpose: prompt.purpose } : {}) }, locale);
      const usedBy = prompt.used_by_text?.length ? resolvePromptPlaces(source, prompt.used_by_text, locale) : undefined;
      prompts[prompt.prompt_id] = { version: prompt.version, title: shown.title!, purpose: purpose ?? shown.purpose!, ...(usedBy ? { used_by: usedBy } : {}) };
    }
    if ((kind !== "prompt" && Object.keys(roles).length) || Object.keys(prompts).length) result[owner.owner_id] = {
      source: structuredClone(owner.source), roles: kind === "prompt" ? {} : roles, prompts,
    };
  }
  return result;
}

/**
 * Where each of an owner's prompts is used, in the reader's language: declared `used_by_text` refs resolved in the reader's language,
 * else the roles it makes up by their shown names, else each declared place by the owner's `used-by-<n>` words, a place that is the
 * prompt's own title by its shown title. A place without words stays as declared.
 */
export function agentPromptPlaces(owner: AgentDefinitionRegistration, locale?: string): Record<string, string[]> {
  const shown = agentDisplayModel([owner], locale)[owner.owner_id], result: Record<string, string[]> = {};
  for (const prompt of owner.prompts) {
    const source = sources.get(prompt);
    const names = compositions.get(prompt)?.map(id => shown?.roles[id]?.name);
    if (!source || !sameSource(source.source, owner.source)) result[prompt.prompt_id] = [...prompt.used_by];
    else if (prompt.used_by_text?.length) result[prompt.prompt_id] = shown?.prompts[prompt.prompt_id]?.used_by ?? resolvePromptPlaces(source, prompt.used_by_text, locale);
    else if (names?.length && names.every((name): name is string => name !== undefined)) result[prompt.prompt_id] = names;
    else {
      const places = words(source, "prompt", prompt.prompt_id, Object.fromEntries(prompt.used_by.map((place, index) => [`used-by-${index + 1}`, place])), locale);
      const title = shown?.prompts[prompt.prompt_id]?.title;
      result[prompt.prompt_id] = prompt.used_by.map((place, index) => place === prompt.title && title ? title : places[`used-by-${index + 1}`]!);
    }
  }
  return result;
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
