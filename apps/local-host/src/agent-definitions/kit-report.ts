import { randomUUID } from "node:crypto";
import { ActionError, bindActionHandler, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type ActionProviderRegistration, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineKitReportAction, type KitManageLink, type KitReport, type KitReportedEntry, type KitRoleRef, type KitSource, type KitUsage } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/characters";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentDefinitionRegistration, AgentRoleRegistration } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { KIT_AGENT_DEFINITIONS_PROVIDER_ID, KIT_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/kit";
import { PROMPT_HASH_PATTERN, promptErrors, type PromptOverridesFile, type PromptView } from "@molis-ai/molis-work-contracts/services/prompts";
import { compareChange, type DiffView } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { withDefaults } from "@molis-ai/molis-work-service-agent-host";
import { isPromptEditBody, PROMPT_USES_KEPT, type PromptEditor, type PromptRegister } from "@molis-ai/molis-work-service-prompts";
import { ASSISTANT_AGENT, ASSISTANT_ROLE_ID } from "@molis-ai/molis-work-service-assistant";
import type { ProjectPluginHost } from "../project-plugin-ports.js";
import { kitPluginSource, kitPluginWords, scopeInstallations } from "../scope-installations.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { workbenchDisplayReader, workbenchPlatformText } from "../ui-text-provider.js";
import type { AgentDefinitions } from "./agent-definitions.js";
import { builtinAgents, builtinRegistrations } from "./builtin-agents.js";
import { agentDisplayModel, agentSourceTitle } from "./display-words.js";
import { pluginRolesOff } from "../character-runs.js";
import { homeAgentDefinitions, promptEditor } from "./instructions.js";

// ── Prompt overrides export / preview / confirm (specs/archive/capability-pack §4.9) ─

/** `default_changed`: written against another default than this Home ships. It can be brought back all the same, and then shows as “default updated”. */
type OverrideStatus = "applicable" | "default_changed" | "prompt_missing" | "same";
interface PreviewRow { row_id: string; owner_id: string; prompt_id: string; title: string; status: OverrideStatus; diff: DiffView }
interface HeldRow { key: string; body: string; base_hash: string; status: OverrideStatus }
interface Held { actor_id: string; project_id: string | null; rows: Map<string, HeldRow> }

const FORMAT_VERSION = 1;
const idSchema = { type: "string", minLength: 1, maxLength: 200 } as const;
const overridesFileSchema = { type: "object", required: ["format", "format_version", "exported_at", "overrides"], properties: {
  format: { const: "molis.prompt-overrides" }, format_version: { const: FORMAT_VERSION }, exported_at: { type: "string", maxLength: 64 },
  overrides: { type: "array", items: { type: "object", required: ["owner_id", "prompt_id", "title", "base_hash", "body"], properties: {
    owner_id: idSchema, prompt_id: idSchema, title: { type: "string" }, base_hash: { type: "string", pattern: PROMPT_HASH_PATTERN }, body: { type: "string", minLength: 1 } } } } } } as const;
const exportInput = { type: "object", properties: { keys: { type: "array", items: { type: "string", minLength: 1, maxLength: 420 } } } } as const;
const previewInput = { type: "object", required: ["file"], properties: { file: overridesFileSchema } } as const;
const confirmInput = { type: "object", required: ["preview_id", "row_ids"], properties: { preview_id: idSchema, row_ids: { type: "array", minItems: 1, items: idSchema } } } as const;
const overrideActionMeta = { audiences: ["user"], subject_kinds: [], scope: "project", permissions: [] } as const;

export const promptOverrideActions = {
  export: { capability_id: "agent-definitions.prompt-overrides.export", operation: "query",
    action: { ...overrideActionMeta, kind: "query", effect: "read", title: "Export prompt overrides", title_text: { key: "workbench.prompt-overrides.export.title" },
      description: "Export the person's edited prompts as one file containing owner, prompt ID, default body hash, and edited body. Omit keys to export all overrides. User-only.",
      description_text: { key: "workbench.prompt-overrides.export.description" },
      input_schema: exportInput,
      output_schema: overridesFileSchema } } as ActionDefinition<InferActionInput<typeof exportInput>, PromptOverridesFile>,
  preview: { capability_id: "agent-definitions.prompt-overrides.import.preview", operation: "query",
    action: { ...overrideActionMeta, kind: "query", effect: "read", title: "Preview prompt override import", title_text: { key: "workbench.prompt-overrides.import-preview.title" },
      description: "Compare each entry in a prompt override file with current prompts (applicable, default_changed, prompt_missing, or same) and return diffs without writing. Previews are single-use for the caller and project.",
      description_text: { key: "workbench.prompt-overrides.import-preview.description" },
      input_schema: previewInput,
      output_schema: { type: "object", required: ["preview_id", "rows"], properties: { preview_id: idSchema, rows: { type: "array", items: {
        type: "object", required: ["row_id", "owner_id", "prompt_id", "title", "status", "diff"], properties: {
          row_id: idSchema, owner_id: idSchema, prompt_id: idSchema, title: { type: "string" },
          status: { enum: ["applicable", "default_changed", "prompt_missing", "same"] }, diff: { type: "object" } } } } } } } } as ActionDefinition<InferActionInput<typeof previewInput>, { preview_id: string; rows: PreviewRow[] }>,
  confirm: { capability_id: "agent-definitions.prompt-overrides.import.confirm", operation: "command",
    action: { ...overrideActionMeta, kind: "operation", effect: "local_write", title: "Confirm prompt override import", title_text: { key: "workbench.prompt-overrides.import-confirm.title" },
      description: "Save selected applicable rows from a preview as the person's prompt overrides using the same path as the Prompts editor. Other rows are left untouched. Requires a direct user action.",
      description_text: { key: "workbench.prompt-overrides.import-confirm.description" },
      input_schema: confirmInput,
      output_schema: { type: "object", required: ["applied", "skipped"], properties: {
        applied: { type: "array", items: { type: "object", required: ["key", "revision"], properties: { key: { type: "string" }, revision: { type: "integer" } } } },
        skipped: { type: "array", items: { type: "object", required: ["row_id", "reason"], properties: { row_id: idSchema, reason: idSchema } } } } } } } as ActionDefinition<
    InferActionInput<typeof confirmInput>, { applied: Array<{ key: string; revision: number }>; skipped: Array<{ row_id: string; reason: string }> }>,
};

/**
 * The three actions over one register. Previews are held in memory for the person and project that made them, used once, with no clock:
 * a newer preview by the same person in the same project takes the place of the earlier one, so what is held never grows past one each.
 */
export function promptOverrideHandlers(prompts: () => PromptRegister, permissions: () => UnifiedPermissionService | undefined, now = () => Date.now()): ActionHandlerBinding[] {
  const held = new Map<string, Held>();
  const side = (key: string) => ({ workspace_id: "prompts", workspace_name: readWorkbenchText("workbench.prompt-overrides.workspace-name"), path: key, source_plugin_id: key.slice(0, key.indexOf("/")), content_version: 1 });
  const refuseInternal = (keys: readonly string[]) => {
    for (const key of keys) if (prompts().isInternal(key)) throw promptErrors.internal("Internal prompts cannot be imported", { key: "workbench.prompt-overrides.error.internal" }, { key });
  };
  /** Every picked prompt is one the caller may change, or none is brought back. */
  const refuseUneditable = (keys: readonly string[], by: PromptEditor) => {
    refuseInternal(keys);
    for (const key of keys) if (!by.mayEdit(key)) throw promptErrors.edit_not_allowed("Prompt edit permission denied", { key: "workbench.prompt-overrides.error.denied" }, { key });
  };
  const viewOf = (ownerId: string, promptId: string): PromptView | undefined =>
    prompts().has(ownerId, promptId) ? prompts().view(`${ownerId}/${promptId}`) : undefined;
  return [
    bindActionHandler(promptOverrideActions.export, input => {
      const wanted = input.keys && new Set(input.keys);
      return { format: "molis.prompt-overrides", format_version: FORMAT_VERSION, exported_at: new Date(now()).toISOString(),
        overrides: prompts().views().filter(view => view.user && (!wanted || wanted.has(view.key)))
          .map(view => ({ owner_id: view.owner_id, prompt_id: view.prompt_id, title: view.title, base_hash: view.user!.base_hash, body: view.body })) };
    }),
    bindActionHandler(promptOverrideActions.preview, (input, caller) => {
      const rows: PreviewRow[] = [], kept: Held["rows"] = new Map();
      refuseInternal(input.file.overrides.map(override => `${override.owner_id}/${override.prompt_id}`));
      for (const override of input.file.overrides) {
        if (!isPromptEditBody(override.body)) throw new ActionError("actions.input_invalid", "Empty prompt override", { text_key: "workbench.settings-prompts.prompt-cannot-be-empty-use-restore-default-go" });
        const key = `${override.owner_id}/${override.prompt_id}`, row_id = randomUUID(), view = viewOf(override.owner_id, override.prompt_id);
        const status: OverrideStatus = !view ? "prompt_missing" : view.body === override.body ? "same" : view.default_hash !== override.base_hash ? "default_changed" : "applicable";
        rows.push({ row_id, owner_id: override.owner_id, prompt_id: override.prompt_id, title: view?.title ?? override.title, status,
          diff: compareChange(null, { before: side(key), after: side(key) }, { before: view?.body ?? "", after: override.body, created: !view }) });
        kept.set(row_id, { key, body: override.body, base_hash: override.base_hash, status });
      }
      const preview_id = randomUUID(), project_id = caller.project_id ?? null;
      for (const [earlier, value] of held) if (value.actor_id === caller.actor_id && value.project_id === project_id) held.delete(earlier);
      held.set(preview_id, { actor_id: caller.actor_id, project_id, rows: kept });
      return { preview_id, rows };
    }),
    bindActionHandler(promptOverrideActions.confirm, async (input, caller) => {
      if (!caller.user_action) throw new ActionError("actions.forbidden", "Prompt import requires a user action", { text_key: "workbench.prompt-overrides.error.personal" });
      const preview = held.get(input.preview_id);
      if (!preview || preview.actor_id !== caller.actor_id || preview.project_id !== (caller.project_id ?? null))
        throw promptErrors.overrides_preview_unknown("Prompt import preview is no longer valid", { key: "workbench.prompt-overrides.error.preview-expired" });
      const picked = new Map<string, { row_id: string; row: HeldRow }>();
      for (const row_id of input.row_ids) {
        const row = preview.rows.get(row_id);
        if (row?.status !== "applicable" && row?.status !== "default_changed")
          throw promptErrors.overrides_row_not_applicable("Prompt import row cannot be applied", { key: "workbench.prompt-overrides.error.inapplicable" }, { row_id, status: row?.status ?? "unknown" });
        const prior = picked.get(row.key)?.row;
        if (prior && (prior.body !== row.body || prior.base_hash !== row.base_hash))
          throw new ActionError("actions.input_invalid", "One edit per prompt allowed", { text_key: "workbench.prompt-overrides.error.duplicate" });
        picked.set(row.key, { row_id, row });
      }
      const keys = [...picked.keys()], by = promptEditor(caller, permissions());
      refuseUneditable(keys, by);
      held.delete(input.preview_id);
      await caller.beforeEffect();
      // Asked again after the wait, for every picked row, so a batch never stops halfway at a prompt that became internal, or no longer theirs to change, meanwhile.
      refuseUneditable(keys, by);
      const applied: Array<{ key: string; revision: number }> = [], skipped: Array<{ row_id: string; reason: string }> = [];
      for (const { row_id, row } of picked.values()) {
        // An edit made since the preview is replaced, as a save on the 「提示词」 page would. Which default it was written against is kept.
        try {
          applied.push({ key: row.key, revision: prompts().bringIn(row.key, { body: row.body, base_hash: row.base_hash }, by) });
        } catch (error) {
          if (error instanceof ActionError && (error.code === "prompts.internal" || error.code === "prompts.edit_not_allowed")) throw error;
          skipped.push({ row_id, reason: error instanceof ActionError ? error.code : "failed" });
        }
      }
      return { applied, skipped };
    }),
  ];
}

// ── Prompts and roles AI kit report (specs/archive/capability-pack §4.2, §4.8) ──────

export const agentDefinitionsKitReport = defineKitReportAction("agent-definitions.kit.report",
  "提示词与角色的能力包条目", [KIT_READ_PERMISSION], { title_text: { key: "workbench.kit-report.agent-definitions.title" } });

type Common = Pick<KitReportedEntry, "declares" | "scope" | "availability" | "source" | "pack">;
type Placed = { pack: string; source: KitSource; scope: "home" | "project"; available: boolean; tools: (role: AgentRoleRegistration) => string[];
  /** The person turned this role off in the project the report is for. */
  off?: (role: AgentRoleRegistration) => boolean };
const ASSISTANT: KitRoleRef = { kind: "assistant" };

function words(locale = workbenchPlatformText.default) {
  const { owner } = workbenchPlatformText, { text } = workbenchDisplayReader(locale);
  return { assistant: text({ owner, key: "workbench.kit.report-assistant" }), assistantAbout: text({ owner, key: "workbench.kit.report-assistant-about" }),
    prompts: text({ owner, key: "workbench.kit.report-prompts" }), characters: text({ owner, key: "workbench.kit.report-characters" }) };
}

/** Where a role is managed, for every reporter of roles (these and Characters' own). */
export const charactersManageLink = (locale?: string): KitManageLink => ({ href: "/settings/characters", label: words(locale).characters });

/** The tool names a manifest's role or child role holds (`host_tools`, the platform's default included). */
const manifestTools = (agent: AgentManifest | undefined) => (role: AgentRoleRegistration) =>
  [...[...agent ? withDefaults(agent).roles : [], ...agent?.subagents?.roles ?? []].find(row => row.role_id === role.role_id)?.host_tools ?? []];

/** One owner's prompts and roles in one pack (ids carry the pack: one plugin may be installed in the Home and the project): a role points at its prompts; an instruction at its `role_id`; the rest are the assistant's. */
function ownerEntries(definitions: AgentDefinitions, owner: AgentDefinitionRegistration, placed: Placed, counts: ReadonlyMap<string, { count: number; last_at: string }>, say: ReturnType<typeof words>, locale?: string): KitReportedEntry[] {
  // An internal prompt has no public kit entry.
  const visiblePrompts = owner.prompts.filter(prompt => prompt.class !== "internal" && !definitions.prompts.isInternal(`${owner.owner_id}/${prompt.prompt_id}`));
  const display = agentDisplayModel([owner], locale)[owner.owner_id];
  const usage = (keys: string[]): KitUsage => {
    const used = keys.map(key => counts.get(key)).filter(row => row !== undefined).sort((a, b) => b.count - a.count || b.last_at.localeCompare(a.last_at))[0];
    return used ? { kind: "recent", count: used.count, last_at: used.last_at, kept: { rows_per_key: PROMPT_USES_KEPT } } : { kind: "none" };
  };
  const availability = placed.available ? { available: true as const } : { available: false as const, reason: "plugin_disabled" };
  const common: Common = { declares: { tools: [], permissions: [], connector_categories: [] }, scope: placed.scope, availability, source: placed.source, pack: placed.pack };
  const roleRef = (role: AgentRoleRegistration): KitRoleRef => ({ kind: "plugin", owner_id: owner.owner_id, role_id: role.role_id });
  const rolesOf = (prompt: PromptDefinition): KitRoleRef[] => prompt.kind === "instruction"
    ? prompt.role_id ? [{ kind: "plugin", owner_id: owner.owner_id, role_id: prompt.role_id }] : []
    : owner.roles.filter(role => role.prompt_ids.includes(prompt.prompt_id)).map(roleRef);
  const prompts = visiblePrompts.map((prompt): KitReportedEntry => {
    const view = definitions.prompts.view(`${owner.owner_id}/${prompt.prompt_id}`, locale);
    return { ...common, kind: "prompt", entry_id: `${placed.pack}/${view.key}`, name: view.title, description: view.purpose,
      version: { label: "", ...(view.default_updated ? { change: { kind: "default_updated" as const } } : {}) },
      where: view.used_by, usage: usage([view.key]), manage: { href: "/settings/prompts", label: say.prompts },
      export: view.effective === "user" ? "user_data" : "none", ref: { owner_id: owner.owner_id, prompt_id: prompt.prompt_id },
      prompt: { use: prompt.kind, edited: view.effective === "user", roles: owner.owner_id === ASSISTANT_PLUGIN_ID ? [] : rolesOf(prompt),
        ...(prompt.skills?.length ? { skills: [...prompt.skills] } : {}) } };
  });
  // The assistant's own roles are one: the personal assistant every role-less prompt hangs under (§4.2).
  const roles = owner.owner_id === ASSISTANT_PLUGIN_ID ? [assistantEntry(owner, common, usage, say)] : owner.roles.map((role): KitReportedEntry => {
    const tools = [...placed.tools(role)];
    const copy = display?.roles[role.role_id];
    return { ...common, ...(placed.available && placed.off?.(role) ? { availability: { available: false as const, reason: "disabled" } } : {}), kind: "role", entry_id: `${placed.pack}/${owner.owner_id}/role:${role.role_id}`, name: (copy?.name ?? role.name), description: (copy?.purpose ?? role.purpose),
      declares: { ...common.declares, tools }, where: [], usage: usage(role.prompt_ids.map(id => `${owner.owner_id}/${id}`)),
      manage: charactersManageLink(locale), export: "reference", ref: roleRef(role),
      role: { subagent: Boolean(role.subagent), execution: role.execution, host_tools: tools, ...(role.brings?.skills?.length ? { skills: role.brings.skills } : {}) } };
  });
  return [...roles, ...prompts];
}

function assistantEntry(owner: AgentDefinitionRegistration, common: Common, usage: (keys: string[]) => KitUsage, say: ReturnType<typeof words>): KitReportedEntry {
  const assistant = ASSISTANT_AGENT.roles.find(role => role.role_id === ASSISTANT_ROLE_ID);
  const tools = [...new Set(ASSISTANT_AGENT.roles.flatMap(role => role.host_tools ?? []))];
  return { ...common, kind: "role", entry_id: "assistant", name: say.assistant, description: say.assistantAbout,
    declares: { ...common.declares, tools }, where: [], usage: usage(owner.prompts.map(prompt => `${owner.owner_id}/${prompt.prompt_id}`)),
    manage: { href: "/settings/assistant", label: say.assistant }, export: "reference", ref: ASSISTANT,
    role: { subagent: false, execution: assistant?.execution ?? "read-only", host_tools: tools, ...(assistant?.skills?.length ? { skills: [...assistant.skills] } : {}) } };
}

/** The register's prompts and roles in the call's scope: each installation's in its pack, the Host's own in Molis Work's. */
export async function agentDefinitionsKitEntries(home: string, source: ProjectPluginHost, caller: ActionCallContext): Promise<KitReport> {
  const definitions = homeAgentDefinitions(home);
  return projectAgentDefinitionEntries(home, definitions, (await scopeInstallations(source, caller)).installations, caller.locale, caller.project_id);
}

export function projectAgentDefinitionEntries(home: string, definitions: AgentDefinitions,
  installations: Awaited<ReturnType<typeof scopeInstallations>>["installations"], locale?: string, projectId?: string | null): KitReport {
  const off = projectId ? pluginRolesOff(home, LOCAL_PERSON_ACTOR_ID, projectId) : new Set<string>();
  const say = words(locale), counts = definitions.prompts.useCounts();
  const entries: KitReportedEntry[] = [];
  for (const row of installations) {
    const { record, manifest, scope } = row;
    const owner = definitions.installation(record.plugin_id, record.install_id);
    if (!owner) continue;
    entries.push(...ownerEntries(definitions, owner, { pack: `plugin:${record.install_id}`, source: kitPluginSource(record, manifest, kitPluginWords(row, locale).name), scope,
      available: row.kitEnabled, tools: manifestTools(manifest?.agent),
      off: role => off.has(characterRefKey({ kind: "plugin", plugin_id: owner.owner_id, role_id: role.role_id })) }, counts, say, locale));
  }
  const registered = new Map(definitions.registrations().map(owner => [owner.owner_id, owner]));
  const builtinManifests = new Map(builtinAgents().map(agent => [agent.owner_id, agent.manifest]));
  for (const { owner_id } of builtinRegistrations()) {
    const owner = registered.get(owner_id);
    if (!owner) continue;
    const title = agentSourceTitle(owner, locale);
    entries.push(...ownerEntries(definitions, owner, { pack: "system:builtin", source: { kind: "system", module: owner_id, title }, scope: "home", available: true,
      tools: manifestTools(builtinManifests.get(owner_id)) }, counts, say, locale));
  }
  return { entries };
}

/** The register's actions for the person: its AI kit report (`kit:read`), and taking their prompt edits out and back (§4.9). */
export function agentDefinitionsActionProvider(home: string, source: ProjectPluginHost, permissions: () => UnifiedPermissionService | undefined): ActionProviderRegistration {
  return { provider: { provider_id: KIT_AGENT_DEFINITIONS_PROVIDER_ID, title: "提示词与角色", title_text: { owner: "workbench", key: "workbench.provider.agent-definitions" }, kind: "system" }, definitions: [agentDefinitionsKitReport, ...Object.values(promptOverrideActions)],
    handlers: [bindActionHandler(agentDefinitionsKitReport, (_input, caller) => agentDefinitionsKitEntries(home, source, caller)), ...promptOverrideHandlers(() => homeAgentDefinitions(home).prompts, permissions)] };
}
