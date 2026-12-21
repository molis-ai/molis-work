import { LOCAL_PERSON_ACTOR_ID, isSubjectReader, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { AgentQuestionType } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { SKILL_EXCERPT_CHARS } from "@molis-ai/molis-work-contracts/services/skills";
import type { PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { boundReferenceKinds, type ReferenceKindCandidate, type ReferenceKindsFor } from "@molis-ai/molis-work-service-agent-host";
import { agentRegistration } from "./agent-definitions/agent-definitions.js";
import { bindAgentDisplayWords, promptWords } from "./agent-definitions/display-words.js";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import { pluginPrompts } from "./plugin-instructions.js";
import type { MolisWorkLocalHost } from "./project-host.js";

// ── Question types & reference-kind discovery (S-32) ─────────────────────────────────────────────────────────────────

export const QUESTION_CARD_TYPES: readonly AgentQuestionType[] = ["choice", "text", "number", "date", "datetime", "reference"];

type Declared = Parameters<typeof isSubjectReader>[0] & {
  audiences: readonly string[];
  subject_kinds: readonly string[];
  search_source?: { kinds: ReadonlyArray<{ kind: string; title: string }> };
};

export function pluginReferenceKinds(plugin_id: string, installation: string, actions: readonly Declared[]): ReferenceKindCandidate[] {
  const read = new Set(actions.filter(action => isSubjectReader(action) && action.audiences.includes("agent")).flatMap(action => action.subject_kinds));
  return actions.flatMap(action => action.search_source?.kinds ?? []).filter(entry => read.has(entry.kind)).map(entry => ({ plugin_id, installation, kind: entry.kind, title: entry.title }));
}

export function hostReferenceKinds(manifests: ReadonlyArray<{ plugin_uuid: string; actions?: ReadonlyArray<{ action: Declared }> }> = effectivePluginManifests()): Array<{ kind: string; title: string }> {
  return boundReferenceKinds(manifests.flatMap(manifest => pluginReferenceKinds(manifest.plugin_uuid, manifest.plugin_uuid, (manifest.actions ?? []).map(definition => definition.action)))).kinds;
}

/** Available actions from the installations shown in this project. */
export function projectReferenceKinds(views: readonly ActionView[], shown: ReadonlySet<string> | undefined): ReferenceKindCandidate[] {
  const plugins = new Map<string, { pluginId: string; installation: string; views: ActionView[] }>();
  for (const view of views) {
    const pluginId = view.provider.plugin_id ?? view.provider.provider_id;
    if (!view.availability.available || (shown && isPluginUuid(pluginId) && !shown.has(pluginId))) continue;
    const key = view.provider.plugin_install_id ?? view.provider.provider_id;
    if (!plugins.has(key)) plugins.set(key, { pluginId, installation: key, views: [] });
    plugins.get(key)!.views.push(view);
  }
  return [...plugins.values()].flatMap(plugin => pluginReferenceKinds(plugin.pluginId, plugin.installation, plugin.views.map(view => view.action)));
}

/**
 * The Host's port for each round's kinds: read from the round's project as the local person, who is the one a reference
 * question is searched and read back for (S-26). Another owner, or a project that is not open, lists none, so the round
 * keeps the Runtime's built-in list.
 */
export function referenceKindsPort(localHost: MolisWorkLocalHost, homeDirectory: string): ReferenceKindsFor {
  return async owner => {
    if (owner.actor_id !== LOCAL_PERSON_ACTOR_ID) return [];
    const reference = localHost.projects().find(row => row.project_id === owner.project_id && row.state !== "closing");
    if (!reference) return [];
    const views = await localHost.actionClient(reference).discover(await localWebActionContext(localHost, reference, LOCAL_OWNER_PERMISSIONS));
    const shown = new Set(effectivePluginManifests(owner.project_id, homeDirectory).map(manifest => manifest.plugin_uuid));
    return projectReferenceKinds(views, shown);
  };
}

// ── Install preview for packaged plugin prompts (S-105) ──────────────────────────────────────────────────────────────

export interface AgentPromptInstallPreview {
  prompt_id: string;
  title: string;
  used_by: string[];
  excerpt: string;
  body: string;
  change?: "added" | "body_changed" | "removed";
}

export interface PackagedAgentPrompts {
  readonly manifest: PluginManifest;
  readonly promptBodies?: Readonly<Record<string, string>>;
  readonly localePacks?: PluginLocaleReader | null;
}

type ListedPrompt = { preview: Omit<AgentPromptInstallPreview, "change">; body: string };

function listedPackagedPrompts(pkg: PackagedAgentPrompts, locale: string | undefined): Map<string, ListedPrompt> {
  const { manifest } = pkg;
  if (!manifest.prompts?.length || !pkg.promptBodies) return new Map();
  const declared = agentRegistration(manifest.plugin_uuid, { kind: "plugin", plugin_id: manifest.plugin_uuid, title: manifest.name }, manifest.agent,
    pluginPrompts({ manifest, prompt_bodies: pkg.promptBodies }));
  const owner = pkg.localePacks ? bindAgentDisplayWords(declared, pkg.localePacks) : declared;
  return new Map(owner.prompts.map(prompt => {
    const { title, used_by } = promptWords(owner, prompt, locale);
    return [prompt.prompt_id, { preview: { prompt_id: prompt.prompt_id, title, used_by, excerpt: Array.from(prompt.body).slice(0, SKILL_EXCERPT_CHARS).join(""), body: prompt.body }, body: prompt.body }];
  }));
}

/** The preview's `agent_prompts`: each prompt of `next`, and in an upgrade (`installed` given) each one's change and each one it removes. */
export function agentPromptInstallPreviews(next: PackagedAgentPrompts, installed: PackagedAgentPrompts | undefined, locale: string | undefined): AgentPromptInstallPreview[] {
  const prompts = listedPackagedPrompts(next, locale), before = installed ? listedPackagedPrompts(installed, locale) : undefined;
  const previews: AgentPromptInstallPreview[] = [...prompts.values()].map(({ preview, body }) => {
    if (!before) return preview;
    const held = before.get(preview.prompt_id);
    return !held ? { ...preview, change: "added" } : body === held.body ? preview : { ...preview, change: "body_changed" };
  });
  for (const [id, held] of before ?? []) if (!prompts.has(id)) previews.push({ ...held.preview, change: "removed" });
  return previews;
}
