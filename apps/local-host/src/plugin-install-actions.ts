import { ActionError, bindActionHandler, inputSchemaFor, type ActionDefinition, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import { PLUGIN_RETAINED_KINDS, PLUGIN_RETAINED_REASONS, type PluginInstalledView, type PluginUninstallResult, type PluginUninstallTarget, type ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PLUGIN_INSTALL_PERMISSIONS, PLUGIN_INSTALL_PROVIDER_ID, PLUGIN_INSTALL_READ, PLUGIN_INSTALL_WRITE } from "./local-provider-permissions.js";
export { PLUGIN_INSTALL_PERMISSIONS, PLUGIN_INSTALL_PROVIDER_ID, PLUGIN_INSTALL_READ, PLUGIN_INSTALL_WRITE };
import { SKILL_INSTALL_PREVIEW_SCHEMA, SKILL_SCENE_CHOICE_SCHEMA, skillAuthoringActions, skillImportActions, type SkillFieldsProposal } from "@molis-ai/molis-work-contracts/services/skills";
import { PROJECT_INSTALLATION } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { pluginPermissionSettingsDoor } from "./settings-entry-doors.js";
import type { BundledPluginList, PluginInstallConfirmInput, PluginInstallConfirmResult, PluginInstallPreviewInput, PluginInstallPreviewResult, PluginInstallService, ProjectPackageControl } from "./plugin-install-service.js";
import type { ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { saveOwnSkill, type SkillAuthoringService } from "./skill-authoring.js";
import type { SkillCaseStore } from "./agent-definitions/skill-cases.js";
import type { SkillImportService } from "./skill-import.js";

// Installing a plugin from a package, as the person's own act (ac-trust T2, specs/archive/repository-anti-corruption/slices/ac-trust-install.md
// §3.1, S-84). The audience is `user` and the writing handlers want the protected entry's `user_action`, so an Agent, MCP, a workflow
// or a plugin can neither start an install nor confirm one. The package is verified at the preview
// and not trusted again after it: confirming takes only a preview the Host made for this person in this project.

/** Plugin install permissions (defined in `local-provider-permissions.ts` to keep `local-owner-permissions.ts` cycle-free). */

const metadata = { audiences: ["user"], subject_kinds: [] } as const;
const text = { type: "string" } as const;
/** One permission an installation holds: every one its Manifest declares is in effect once installed (install means grant). */
const permissionView = { type: "object", required: ["permission", "reason"], properties: { permission: text, reason: text } };
const consentRow = {
  type: "object", required: ["consent_id", "plugin_id", "kind", "subject", "manifest_digest", "granted_at", "granted_by", "revoked_at"],
  properties: { consent_id: text, plugin_id: text, kind: { enum: ["default_wiring", "default_group", "local_directory"] }, subject: text, manifest_digest: text,
    granted_at: text, granted_by: { enum: ["user", "host_build"] }, revoked_at: { type: ["string", "null"] } },
};
/** The installation an uninstall names (BL-915): the `uninstall_target` of the row the person acted on, checked against the trusted row under its lock. */
const uninstallTarget = { type: "object", required: ["install_id", "installation_generation", "manifest_digest"],
  properties: { install_id: { type: "string", minLength: 1, maxLength: 200 }, installation_generation: { type: "string", minLength: 1, maxLength: 200 }, manifest_digest: { type: "string", minLength: 1, maxLength: 200 } } } as const;
const installedView = {
  type: "object",
  required: ["install_id", "plugin_id", "name", "state", "manifest_available", "permissions", "jobs", "consents", "pending_defaults", "recovery_error"],
  properties: { install_id: text, plugin_id: text, name: text, state: text, manifest_available: { type: "boolean" }, permissions: { type: "array", items: permissionView },
    jobs: { type: "array", items: { type: "object", required: ["job_id", "reason", "permissions"], properties: { job_id: text, reason: text, permissions: { type: "array", items: text } } } },
    consents: { type: "array", items: consentRow },
    pending_defaults: { type: "array", items: { type: "object", required: ["port", "source_plugin_id", "source_name", "source_port"],
      properties: { port: text, source_plugin_id: text, source_name: text, source_port: text } } },
    recovery_error: { type: ["string", "null"] }, uninstall_target: uninstallTarget, pending_keep_data: { type: "boolean" } },
};

export const pluginInstallActions = {
  preview: { capability_id: "plugins.install.preview", operation: "command", action: { ...metadata, scope: "project",
    title: "预览插件包的安装", description: "检查一个插件包（带代码的代码包，或只有声明的内容包）：包的完整性、ID 有没有被占用、包的格式，并说明装上它意味着什么（它要的权限、它带的技能与依赖、升级时每个技能变了什么）；不安装。包可以整个交进来（`bundle`），也可以是这个安装包随带的一个（`bundled`：plugins.bundled.list 列出的 ID 和内容摘要），两者使用同一个预览入口。包不合格在这里就被拒，什么也不写。",
    kind: "operation", effect: "local_write", permissions: [PLUGIN_INSTALL_WRITE],
    input_schema: { type: "object", properties: { bundle: { type: "object" },
      bundled: { type: "object", properties: { plugin_id: { type: "string", pattern: UUID_PATTERN }, package_digest: { type: "string", minLength: 64, maxLength: 64 } }, required: ["plugin_id", "package_digest"] } },
    oneOf: [{ required: ["bundle"] }, { required: ["bundled"] }] },
    output_schema: { type: "object", required: ["preview_id", "name", "runtime_scope", "preview", "publisher", "already_installed", "already_installed_here", "replacing"], properties: { already_installed: { type: "boolean" }, already_installed_here: { type: "boolean" }, replacing: { type: "boolean" }, replacing_author: text,
      takes_over_uninstalled: { type: "object", required: ["data_kept", "agreements_kept"], properties: { data_kept: { type: "boolean" }, agreements_kept: { type: "boolean" } } },
      preview_id: text, name: text, runtime_scope: { enum: ["home", "project"] },
      publisher: { type: "object", required: ["publisher_id"], properties: { publisher_id: text } },
      // The package declares a memory scene this running Molis Work lists only after a restart (BL-b44-coding-scene-enum).
      memory_scene_after_restart: { const: true },
      skills: { type: "array", items: SKILL_INSTALL_PREVIEW_SCHEMA },
      skill_scenes: { type: "array", maxItems: 200, items: SKILL_SCENE_CHOICE_SCHEMA },
      requires: { type: "array", items: { type: "object", required: ["capability_id", "optional", "reason", "satisfied"], properties: {
        capability_id: text, optional: { type: "boolean" }, reason: text, satisfied: { type: "boolean" } } } },
      // An integration package's own services: where its requests with the person's account may go (S-95, C7).
      origins: { type: "array", items: { type: "object", required: ["service_id", "title", "origins"], properties: { service_id: text, title: text, origins: { type: "array", items: text } } } },
      auth_pins: { type: "array", items: { type: "object", required: ["title", "method", "addresses"], properties: { title: text, method: text,
        addresses: { type: "array", items: text }, added: { type: "array", items: text } } } },
      // The package's own code uses this computer's files or network (Manifest `local_access`, spec §3.4): asked on the same sheet.
      local_access: { type: "object", required: ["files", "network", "reason"], properties: { files: { type: "boolean" }, network: { type: "boolean" }, reason: { type: "string" } } },
      // Predecessor plugin declared by `supersedes` (S14): read-only consent on install, optional grant inheritance.
      predecessor: { type: "object", required: ["plugin_id", "name", "can_inherit_grants"], properties: { plugin_id: text, name: { type: ["string", "null"] }, can_inherit_grants: { type: "boolean" } } },
      preview: { type: "object", required: ["plugin_id", "permissions", "declarations", "jobs"], properties: {
        plugin_id: text,
        permissions: { type: "array", items: permissionView },
        artifact_reads: { type: "array", items: { type: "object", required: ["kind", "artifact_type_id", "schema_version"], properties: {
          kind: { enum: ["artifact", "process_item"] }, artifact_type_id: text, schema_version: { type: "integer", minimum: 1 } } } },
        jobs: { type: "array", items: { type: "object", required: ["job_id", "reason", "permissions"], properties: { job_id: text, reason: text, permissions: { type: "array", items: text } } } },
        declarations: { type: "array", items: { type: "object", required: ["kind", "subject", "summary"], properties: { kind: text, subject: text, summary: text } } } } } } } } } as ActionDefinition<PluginInstallPreviewInput, PluginInstallPreviewResult>,
  bundled: { capability_id: "plugins.bundled.list", operation: "query", action: { ...metadata, scope: "home",
    title: "查看随安装包带上的插件", description: "列出这个安装包随带的插件包（如官方技能包）：ID、版本、名称、说明、装到个人空间还是项目，以及它的发布者。每次都重新读、重新核对；读不了或核对不过的单列出原因。只读：不安装、不登记技能、不留设置；要装，就把 ID 和内容摘要交给 plugins.install.preview 的 bundled，和别的包同一条预览、确认的路。装没装看 plugins.installed.list 与 plugins.home.installed.list。",
    kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ],
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", required: ["plugins", "refused"], properties: {
      plugins: { type: "array", items: { type: "object", required: ["plugin_id", "package_digest", "name", "summary", "runtime_scope", "publisher"], properties: {
        plugin_id: text, package_digest: text, name: text, summary: { type: ["string", "null"] }, runtime_scope: { enum: ["home", "project"] },
        publisher: { type: "object", required: ["publisher_id"], properties: { publisher_id: text } } } } },
      refused: { type: "array", items: { type: "object", required: ["file", "code", "message"], properties: { file: text, code: text, message: text } } } } } } } as ActionDefinition<Record<string, never>, BundledPluginList>,
  confirm: { capability_id: "plugins.install.confirm", operation: "command", action: { ...metadata, scope: "project",
    title: "确认安装插件包", description: "安装一次预览里看过的包：确认它要的权限：这一次同意就是允许它使用预览里列出的全部权限，装好后都生效，不想用就停用或卸载。预览提示无法读取旧数据时，只有本人明确选择放弃旧数据才能安装。预览用过一次就作废。",
    kind: "operation", effect: "local_write", permissions: [PLUGIN_INSTALL_WRITE],
    input_schema: { type: "object", properties: { preview_id: { type: "string", minLength: 1, maxLength: 80 }, consent: { type: "boolean" }, inherit_predecessor_grants: { type: "boolean" } },
      required: ["preview_id", "consent"] },
    output_schema: { type: "object", required: ["plugin_id"], properties: { plugin_id: text } } } } as ActionDefinition<PluginInstallConfirmInput, PluginInstallConfirmResult>,
  homeInstalled: { capability_id: "plugins.home.installed.list", operation: "query", action: { ...metadata, scope: "home",
    title: "查看个人空间里的插件", description: "列出运行在个人空间（所有项目共用）的插件：包里写的作者、它要了哪些权限（装上即全部生效）、它在后台常做的事和本人给过的同意，以及它没能启动时的原因。",
    kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ],
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", required: ["plugins"], properties: { plugins: { type: "array", items: installedView } } } } } as ActionDefinition<Record<string, never>, { plugins: PluginInstalledView[] }>,
  installed: { capability_id: "plugins.installed.list", operation: "query", action: { ...metadata, scope: "project",
    title: "查看项目里装的插件", description: "列出这个项目里装着的插件：包里写的作者、它要了哪些权限（含插件自己写的理由和平台对权限的说明）、它在后台常做的事，以及本人给过它的同意（含已撤回的），以及它没能启动时的原因。",
    kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ],
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", required: ["plugins"], properties: { plugins: { type: "array", items: {
      ...installedView, required: [...installedView.required, "installation_generation", "manifest_digest"],
      properties: { ...installedView.properties, installation_generation: text, manifest_digest: text },
    } } } } } } as ActionDefinition<Record<string, never>, { plugins: ProjectPluginInstalledView[] }>,
};

const controlOutput = { type: "object", required: ["plugin_id", "state"], properties: { plugin_id: text, state: text } };
/** What an uninstall kept that it would otherwise have taken off, and why (BL-915); present only when something stayed behind. No path, reference or secret. */
const retainedItem = { type: "object", required: ["kind", "reason"], properties: {
  kind: { enum: [...PLUGIN_RETAINED_KINDS] }, reason: { enum: [...PLUGIN_RETAINED_REASONS] }, label: { type: "string", maxLength: 200 } } };
const uninstallOutput = { ...controlOutput, properties: { ...controlOutput.properties, retained: { type: "array", minItems: 1, items: retainedItem } } };
const controlInput = { plugin_id: { type: "string", pattern: UUID_PATTERN } } as const;
type EnableInput = Pick<Extract<ProjectPackageControl, { action: "enable" }>, "plugin_id" | "expected_installation">;
const controlled = (title: string, description: string) => ({ ...metadata, scope: "project", title, description, kind: "operation", effect: "local_write", permissions: [PLUGIN_INSTALL_WRITE] }) as const;

/**
 * What the person does with a plugin installed from a package once it is installed (ac-trust BL-623): switch it off, switch it on,
 * take it off. Upgrading is confirming different contents for the same UUID (`preview`, then `confirm`). Each is the person's act
 * in a project, like the install: `user` audience and the protected entry's `user_action`. A package is installed in a partition and
 * nowhere else (batch 109-3), so these have no Home counterpart.
 */
const repairContract = {
  input_schema: { type: "object", required: ["plugin_id", "target"],
    properties: { plugin_id: { type: "string", pattern: UUID_PATTERN }, target: uninstallTarget, bundle: { type: "object" } } },
  output_schema: { type: "object", required: ["plugin_id"], properties: { plugin_id: text } },
} as const;
type RepairAction = ActionDefinition<InferActionInput<typeof repairContract.input_schema>, { plugin_id: string }>;
const repairTitle = "装回插件的已安装版本";
const repairDescription = "本人在宿主设置入口装回损坏的插件包。核对安装记录与完整包摘要，沿用已授予的权限和现有数据。";

export const pluginControlActions = {
  repair: { capability_id: "plugins.installed.repair", operation: "command",
    action: { ...controlled(repairTitle, repairDescription), ...repairContract } } as RepairAction,
  disable: { capability_id: "plugins.installed.disable", operation: "command", action: { ...controlled("停用从包安装的插件",
    "停用这个项目里一个从包装进来的插件：它的动作停止提供，数据保留，之后可以再启用或卸载。有常开同意的插件不能停用。"),
    input_schema: { type: "object", properties: controlInput, required: ["plugin_id"] }, output_schema: controlOutput } } as ActionDefinition<{ plugin_id: string }, { plugin_id: string; state: string }>,
  enable: { capability_id: "plugins.installed.enable", operation: "command", action: { ...controlled("启用从包安装的插件",
    "启用刚才看到的、已停用的项目插件安装。安装或发行物变化后须重新查看。"),
    input_schema: inputSchemaFor<EnableInput>()({ type: "object", required: ["plugin_id", "expected_installation"], properties: {
      ...controlInput, expected_installation: PROJECT_INSTALLATION,
    } }), output_schema: controlOutput } } as ActionDefinition<EnableInput, { plugin_id: string; state: string }>,
  uninstall: { capability_id: "plugins.installed.uninstall", operation: "command", action: { ...controlled("卸载从包安装的插件",
    "把这个项目里一个从包装进来的插件卸载：`keep_data` 为真时它的数据留下（以后重装可以接上），为假时数据一并删除。有常开同意的插件不能卸载。"),
    effect: "destructive", input_schema: { type: "object", properties: { ...controlInput, keep_data: { type: "boolean" }, target: uninstallTarget }, required: ["plugin_id", "keep_data", "target"] }, output_schema: uninstallOutput } } as ActionDefinition<{ plugin_id: string; keep_data: boolean; target: PluginUninstallTarget }, PluginUninstallResult>,
};

/** Importing Skills from this machine is installing the content package the import makes, so this provider offers it too (batch 08, 08-8). */
export const pluginInstallDefinitions = (imports?: SkillImportService, authoring?: SkillAuthoring) =>
  [...Object.values(pluginInstallActions), ...Object.values(pluginControlActions), ...imports ? Object.values(skillImportActions) : [],
    ...authoring ? [skillAuthoringActions.save, skillAuthoringActions.remove, skillAuthoringActions.draft] : []] as ActionDefinition[];

/**
 * Writing Skills of one's own (batch 41): saving and removing are installing and taking off the scope's package of own Skills, so this
 * provider offers them; drafting asks the text model and writes nothing. Reading a Skill's fields, its known answers, trying and its
 * sources are the catalog's (`system.skills`).
 */
export interface SkillAuthoring {
  service: SkillAuthoringService;
  /** The known answers and sources a save records and a removal forgets: the catalog owner's store. */
  cases: SkillCaseStore;
  draft(intent: string, caller: Parameters<ActionHandlerBinding["handle"]>[0]): Promise<SkillFieldsProposal>;
  draftAvailability(): ActionAvailability;
}

export function pluginInstallPerson(caller: Parameters<ActionHandlerBinding["handle"]>[0]): { project_id: string; actor_id: string } {
  if (!caller.user_action) throw new ActionError("actions.forbidden", "安装插件只接受本人在界面或命令行里的操作");
  if (!caller.project_id) throw new ActionError("actions.project_required", "请选择要安装到的项目");
  return { project_id: caller.project_id, actor_id: caller.actor_id };
}

export function pluginInstallHandlers(service: PluginInstallService, imports?: SkillImportService, authoring?: SkillAuthoring): ActionHandlerBinding[] {
  return [
    { capability_id: pluginInstallActions.preview.capability_id, handle: async (caller, input) => {
      const who = pluginInstallPerson(caller); await caller.beforeEffect();
      return service.preview(input as PluginInstallPreviewInput, who, caller);
    } },
    bindActionHandler(pluginInstallActions.bundled, () => service.bundled()),
    { capability_id: pluginInstallActions.confirm.capability_id, handle: async (caller, input) => {
      const who = pluginInstallPerson(caller); await caller.beforeEffect();
      return await service.confirm(input as PluginInstallConfirmInput, who, caller);
    } },
    ...(["disable", "uninstall"] as const).map((action): ActionHandlerBinding => ({ capability_id: pluginControlActions[action].capability_id, handle: async (caller, input) => {
      // Taking a plugin off is the project settings door's alone (S-94, BL-915); switching it off and on stays the person's act in the project.
      if (action === "uninstall") pluginPermissionSettingsDoor.entryOf(caller);
      const who = pluginInstallPerson(caller); await caller.beforeEffect();
      const { plugin_id, keep_data, target } = input as { plugin_id: string; keep_data?: boolean; target?: PluginUninstallTarget };
      return { plugin_id, ...await service.control({ action, plugin_id, keep_data: keep_data === true, ...target ? { target } : {} }, who, caller) };
    } })),
    bindActionHandler(pluginControlActions.repair, async ({ plugin_id, target, bundle }, caller) => {
      pluginPermissionSettingsDoor.entryOf(caller);
      return service.repair({ plugin_id, expected_installation: { scope: "project", ...target }, bundle }, caller);
    }),
    bindActionHandler(pluginControlActions.enable, async (input, caller) => {
      const who = pluginInstallPerson(caller);
      return { plugin_id: input.plugin_id, ...await service.control({ ...input, action: "enable", caller }, who) };
    }),
    { capability_id: pluginInstallActions.homeInstalled.capability_id, handle: async caller => ({ plugins: await service.homeInstalled(caller.locale) }) },
    { capability_id: pluginInstallActions.installed.capability_id, handle: async caller => {
      if (!caller.project_id) throw new ActionError("actions.project_required", "请选择一个项目");
      return { plugins: await service.installed(caller.project_id, caller.locale) };
    } },
    // The person's own, as installing is: a Skill imported here is a package installed here.
    ...imports ? [
      bindActionHandler(skillImportActions.selectDirectory, async (_input, caller) => {
        const who = pluginInstallPerson(caller);
        return imports.selectDirectory(who, () => caller.beforeEffect(), caller.signal);
      }),
      bindActionHandler(skillImportActions.preview, async (input, caller) => {
        const who = pluginInstallPerson(caller); await caller.beforeEffect();
        return imports.preview(input, who, caller.locale);
      }),
      bindActionHandler(skillImportActions.confirm, async (input, caller) => {
        const who = pluginInstallPerson(caller); await caller.beforeEffect();
        return imports.confirm(input, who, caller);
      }),
    ] : [],
    ...authoring ? [
      bindActionHandler(skillAuthoringActions.save, async (input, caller) => {
        // The person's own act alone (S-skill-authoring): no Agent, plugin, workflow or MCP caller writes a Skill.
        const who = pluginInstallPerson(caller); await caller.beforeEffect();
        return saveOwnSkill(authoring.service, authoring.cases, input, who, caller);
      }),
      bindActionHandler(skillAuthoringActions.remove, async (input, caller) => {
        // Removing the last one takes the package off, which is the project settings door's alone (S-94); so every removal asks that door.
        pluginPermissionSettingsDoor.entryOf(caller);
        const who = pluginInstallPerson(caller); await caller.beforeEffect();
        const removed = await authoring.service.remove(input, who, caller);
        authoring.cases.forgetSkill(input.scope === "home" ? "home" : who.project_id, input.skill_id);
        return removed;
      }),
      { ...bindActionHandler(skillAuthoringActions.draft, async (input, caller) => { pluginInstallPerson(caller); return authoring.draft(input.intent, caller); }),
        availability: () => authoring.draftAvailability() },
    ] : [],
  ];
}
