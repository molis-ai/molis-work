import type { IncomingMessage, ServerResponse } from "node:http";
import { cliText } from "./cli-protocol.js";
import { type ActionAvailability, type ActionDefinition, ActionError, type ActionHandlerBinding, type ActionReference, bindActionHandler, type InferActionInput, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PLUGIN_RETAINED_KINDS, PLUGIN_RETAINED_REASONS, type ClosedPluginPermission, type KeptPlugin, type PluginEarlierKept, type PluginEarlierRows, type PluginInstalledView, type PluginInUseBy, type PluginUninstallResult, type ProjectPluginInstalledView, type RestorablePlugin } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { SKILL_INSTALL_PREVIEW_SCHEMA, SKILL_SCENE_CHOICE_SCHEMA, skillAuthoringActions, skillImportActions, type SkillFieldsProposal } from "@molis-ai/molis-work-contracts/services/skills";
import { actionErrorFromResponse } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from "./action-gateway.js";
import type { SkillCaseStore } from "./agent-definitions/skill-settings.js";
import { projectOrNull } from "./catalog-lookup.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { confirmInput, disableInput, enableInput, noInput, permissionsInput, previewInput, repairInput, restoreInput, trialKeepInput, uninstallInput, uninstallTarget, clearEarlierInput, earlierInput, waitInput } from "./installed-plugin-consent-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { PLUGIN_INSTALL_PERMISSIONS, PLUGIN_INSTALL_PROVIDER_ID, PLUGIN_INSTALL_READ, PLUGIN_INSTALL_WRITE } from "./local-provider-permissions.js";
import { localWebActionContext } from "./local-web-actions.js";
import type { BundledPluginList, PluginInstallConfirmResult, PluginInstallPreviewResult, PluginInstallService } from "./plugin-install-service.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { cliAccountUncertain, connectResidentAccount } from "./management-action-client.js";
import { postToResidentHost, RESIDENT_HOST_URL_ENV, residentHostAddress, residentHostOrigin } from "./resident-host-request.js";
import { pluginPermissionSettingsDoor } from "./board-permission.js";
import { saveOwnSkill, type SkillAuthoringService } from "./skill-authoring.js";
import type { SkillImportService } from "./skill-authoring.js";
import { requestAbortSignal, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

export { PLUGIN_INSTALL_PERMISSIONS, PLUGIN_INSTALL_PROVIDER_ID, PLUGIN_INSTALL_READ, PLUGIN_INSTALL_WRITE };

// Installing a plugin from a package, as the person's own act (ac-trust T2, specs/archive/repository-anti-corruption/slices/ac-trust-install.md
// §3.1, S-84). The audience is `user` and the writing handlers want the protected entry's `user_action`, so an Agent, MCP, a workflow
// or a plugin can neither start an install nor confirm one. The package is verified at the preview
// and not trusted again after it: confirming takes only a preview the Host made for this person in this project.

/** Plugin install permissions (defined in `local-provider-permissions.ts` to keep `local-owner-permissions.ts` cycle-free). */

const metadata = { audiences: ["user"], subject_kinds: [] } as const;
const text = { type: "string" } as const, places = { type: "array", items: { type: "integer", minimum: 0 } } as const;
/** One permission an installation holds: every one its Manifest declares is in effect once installed (install means grant). */
const permissionView = { type: "object", required: ["permission", "reason"], properties: { permission: text, reason: text } };
const consentRow = {
  type: "object", required: ["consent_id", "plugin_id", "kind", "subject", "manifest_digest", "granted_at", "granted_by", "revoked_at"],
  properties: { consent_id: text, plugin_id: text, kind: { enum: ["default_wiring", "default_group", "local_directory"] }, subject: text, manifest_digest: text,
    granted_at: text, granted_by: { enum: ["user", "host_build"] }, revoked_at: { type: ["string", "null"] } },
};
const closedPermissions = { type: "array", items: { type: "object", required: ["permission", "scopes", "expected"],
  properties: { permission: text, scopes: { type: "array", items: { enum: ["project", "home"] } }, expected: text } } };
const earlierKept = { type: "object", required: ["spaces", "clears", "held"], properties: {
  previous: { type: "object", required: ["replaced_at"], properties: { replaced_at: text } }, went_back: { const: true }, unopened: { type: "integer" }, clears: { type: "boolean" },
  spaces: { type: "array", items: { type: "object", required: ["project_id", "name", "state", "tables"], properties: { project_id: text, name: text, recycled: { const: true }, state: { enum: ["moved", "left", "waiting", "unreadable"] },
    tables: { type: "array", items: { type: "object", required: ["table", "to", "rows", "left"], properties: { table: text, to: text, rows: { type: "integer" }, left: { type: "integer" }, at: { type: "array", items: { type: "integer" } } } } } } } },
  held: { type: "array", items: { type: "object", required: ["reason"], properties: { reason: { enum: ["went_back", "not_all_moved", "unreadable", "referred_to", "numbered", "not_open"] }, project_id: text, table: text } } } } };
/** Who is in the middle of something with a plugin. */
const inUseBy = { type: "object", required: ["by", "project_id"], properties: {
  by: { enum: ["person", "assistant", "workflow", "outside_tool", "plugin", "background"] }, project_id: { type: ["string", "null"] }, plugin_id: text, session_id: text, work_id: text } };
const installedView = {
  type: "object",
  required: ["install_id", "plugin_id", "name", "state", "manifest_available", "has_views", "permissions", "jobs", "consents", "pending_defaults", "recovery_error"],
  properties: { install_id: text, plugin_id: text, name: text, state: text, manifest_available: { type: "boolean" }, has_views: { type: "boolean" }, mark_uri: text, service_id: text, ui_kind: text, permissions: { type: "array", items: permissionView }, closed_permissions: closedPermissions, unagreed_permissions: { type: "array", items: text },
    previous: { type: "object", required: ["replaced_at"], properties: { replaced_at: text } },
    jobs: { type: "array", items: { type: "object", required: ["job_id", "reason", "permissions"], properties: { job_id: text, reason: text, permissions: { type: "array", items: text } } } },
    consents: { type: "array", items: consentRow },
    pending_defaults: { type: "array", items: { type: "object", required: ["port", "source_plugin_id", "source_name", "source_port"],
      properties: { port: text, source_plugin_id: text, source_name: text, source_port: text } } },
    recovery_error: { type: ["string", "null"] }, unreadable: { enum: ["application", "studio", "package"] }, recovery_holder: { type: "string" }, uninstall_target: uninstallTarget, pending_keep_data: { type: "boolean" },
    local_reason: text, made_here: { type: "object", required: ["href"], properties: { href: text } }, made_elsewhere: { const: true }, puts_back: { type: "object", required: ["name"], properties: { name: text } }, trial: { type: "object", required: ["since"], properties: { since: text } } },
};

export const pluginInstallActions = {
  // It names the person's other spaces and what of theirs uses the plugin: for them alone, and no record of the work keeps it.
  preview: { capability_id: "plugins.install.preview", operation: "command", action: { ...metadata, person_only: true, scope: "project",
    title: "预览插件包的安装", description: "检查一个插件包（带代码的代码包，或只有声明的内容包）：包的完整性、ID 有没有被占用、包的格式，并说明装上它意味着什么（它要的权限、它带的技能与依赖、升级时每个技能变了什么）；不安装。包可以整个交进来（`bundle`），也可以是这个安装包随带的一个（`bundled`：plugins.bundled.list 列出的 ID 和内容摘要），两者使用同一个预览入口。包不合格在这里就被拒，什么也不写。",
    kind: "operation", effect: "local_write", permissions: [PLUGIN_INSTALL_WRITE],
    input_schema: previewInput,
    output_schema: { type: "object", required: ["preview_id", "name", "runtime_scope", "preview", "publisher", "already_installed", "already_installed_here", "replacing"], properties: { already_installed: { type: "boolean" }, already_installed_here: { type: "boolean" }, stopped: { const: true }, replacing: { type: "boolean" }, replacing_author: text,
      takes_over_uninstalled: { type: "object", required: ["data_kept", "agreements_kept"], properties: { data_kept: { type: "boolean" }, agreements_kept: { type: "boolean" } } },
      preview_id: text, name: text, runtime_scope: { enum: ["home", "project"] },
      publisher: { type: "object", required: ["publisher_id"], properties: { publisher_id: text } },
      skills: { type: "array", items: SKILL_INSTALL_PREVIEW_SCHEMA },
      skill_scenes: { type: "array", maxItems: 200, items: SKILL_SCENE_CHOICE_SCHEMA },
      requires: { type: "array", items: { type: "object", required: ["capability_id", "optional", "reason", "satisfied"], properties: {
        capability_id: text, optional: { type: "boolean" }, reason: text, satisfied: { type: "boolean" }, provider: text } } },
      // An integration package's own services: where its requests with the person's account may go (S-95, C7).
      origins: { type: "array", items: { type: "object", required: ["service_id", "title", "origins"], properties: { service_id: text, title: text, origins: { type: "array", items: text } } } },
      auth_pins: { type: "array", items: { type: "object", required: ["title", "method", "addresses"], properties: { title: text, method: text,
        addresses: { type: "array", items: text }, added: { type: "array", items: text } } } },
      // The package's own code uses this computer's files or network (Manifest `local_access`, spec §3.4): asked on the same sheet.
      local_access: { type: "object", required: ["files", "network", "reason"], properties: { files: { type: "boolean" }, network: { type: "boolean" }, reason: { type: "string" } } },
      // The person's memories (Manifest `memory`): the categories it brings, and those of others its AI asks to read.
      memory: { type: "object", required: ["brings", "reads"], properties: { brings: { type: "array", items: { type: "object", required: ["name", "cards"], properties: { name: text, cards: { type: "array", items: text } } } },
        reads: { type: "array", items: { type: "object", required: ["from", "category", "reason"], properties: { from: text, category: text, reason: text } } } } },
      // Predecessor plugin declared by `supersedes` (S14): read-only consent on install, optional grant inheritance.
      predecessor: { type: "object", required: ["plugin_id", "name", "can_inherit_grants"], properties: { plugin_id: text, name: { type: ["string", "null"] }, can_inherit_grants: { type: "boolean" } } },
      closed_permissions: closedPermissions,
      // What installing it does to a trial (batch 114-2): starts one, carries it on, or ends the one that stands.
      trial: { type: "object", required: ["state"], properties: { state: { enum: ["starts", "goes_on", "ends"] }, renews: { type: "boolean" } } },
      goes_back: { type: "object", required: ["replaced_at"], properties: { replaced_at: text, untried: { const: true } } },
      asks_here: { type: "array", items: text },
      effects: { type: "object", required: ["removed", "affected", "spaces", "not_open", "unknown"], properties: {
        removed: { type: "array", items: { type: "object", required: ["kind", "name"], properties: { kind: text, name: text, of: text } } },
        affected: { type: "array", items: { type: "object", required: ["title", "how"], properties: { title: text, detail: text, href: text, space: text, how: { enum: ["gone", "changed"] }, when_gone: text } } },
        spaces: { type: "array", items: text }, not_open: { type: "array", items: text }, unknown: { type: "array", items: text }, numbered: { const: true }, again: { const: true }, kept: { const: true },
        more: { type: "object", required: ["reads", "goes_by", "artifact_reads", "jobs"], properties: { files: { const: true }, network: { const: true }, ai: { const: true }, reads: places, goes_by: places, artifact_reads: places, jobs: { type: "array", items: text } } } } },
      preview: { type: "object", required: ["plugin_id", "permissions", "declarations", "jobs"], properties: {
        plugin_id: text,
        dependencies: { type: "array", items: { type: "object", required: ["reason", "optional", "status"], properties: {
          plugin_id: text, name: text, reason: text, optional: { type: "boolean" }, status: { enum: ["ready", "included", "off", "missing"] } } } },
        state_machines: { type: "array", items: { type: "object", required: ["machine_id", "version", "states", "initial", "terminal"], properties: {
          machine_id: text, version: { type: "integer" }, states: { type: "object", additionalProperties: text }, initial: text, terminal: { type: "array", items: text } } } },
        permissions: { type: "array", items: permissionView },
        artifact_reads: { type: "array", items: { type: "object", required: ["kind", "artifact_type_id", "schema_version"], properties: {
          kind: { enum: ["artifact", "process_item"] }, artifact_type_id: text, schema_version: { type: "integer", minimum: 1 } } } },
        jobs: { type: "array", items: { type: "object", required: ["job_id", "reason", "permissions"], properties: { job_id: text, reason: text, permissions: { type: "array", items: text } } } },
        declarations: { type: "array", items: { type: "object", required: ["kind", "subject", "summary"], properties: { kind: text, subject: text, summary: text } } } } } } } } } as ActionDefinition<InferActionInput<typeof previewInput>, PluginInstallPreviewResult>,
  bundled: { capability_id: "plugins.bundled.list", operation: "query", action: { ...metadata, scope: "home",
    title: "查看随安装包带上的插件", description: "列出这个安装包随带的插件包：ID、名称、说明、装到个人空间还是项目，以及它的发布者。每次都重新读、重新核对；读不了或核对不过的单列出原因。只读：不安装、不登记技能、不留设置；要装，就把 ID 和内容摘要交给 plugins.install.preview 的 bundled，和别的包同一条预览、确认的路。装没装看 plugins.installed.list 与 plugins.home.installed.list。",
    kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ],
    input_schema: noInput,
    output_schema: { type: "object", required: ["plugins", "refused"], properties: {
      plugins: { type: "array", items: { type: "object", required: ["plugin_id", "package_digest", "name", "summary", "runtime_scope", "publisher"], properties: {
        plugin_id: text, package_digest: text, name: text, summary: { type: ["string", "null"] }, runtime_scope: { enum: ["home", "project"] },
        publisher: { type: "object", required: ["publisher_id"], properties: { publisher_id: text } } } } },
      refused: { type: "array", items: { type: "object", required: ["file", "code", "message"], properties: { file: text, code: text, message: text } } } } } } } as ActionDefinition<InferActionInput<typeof noInput>, BundledPluginList>,
  confirm: { capability_id: "plugins.install.confirm", operation: "command", action: { ...metadata, scope: "project",
    title: "确认安装插件包", description: "安装一次预览里看过的包：确认它要的权限：这一次同意就是允许它使用预览里列出的全部权限，装好后都生效，不想用就停用或卸载。预览提示无法读取旧数据时，只有本人明确选择放弃旧数据才能安装。预览用过一次就作废。",
    kind: "operation", effect: "local_write", permissions: [PLUGIN_INSTALL_WRITE],
    input_schema: confirmInput,
    output_schema: { type: "object", required: ["plugin_id"], properties: { plugin_id: text, in_use: { type: "array", items: inUseBy } } } } } as ActionDefinition<InferActionInput<typeof confirmInput>, PluginInstallConfirmResult>,
  wait: { capability_id: "plugins.install.wait", operation: "query", action: { ...metadata, scope: "project", scheduling: "concurrent",
    title: "等正在用它的做完", description: "本人同意换上一版、又有人正在用现在这版时，等到其中一个做完就回答还有谁在用。什么也不改，预览仍然有效；关掉页面就不再等。",
    kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ], input_schema: waitInput,
    output_schema: { type: "object", required: ["in_use"], properties: { in_use: { type: "array", items: inUseBy } } } } } as ActionDefinition<InferActionInput<typeof waitInput>, { in_use: readonly PluginInUseBy[] }>,
  homeInstalled: { capability_id: "plugins.home.installed.list", operation: "query", action: { ...metadata, scope: "home",
    title: "查看个人空间里的插件", description: "列出运行在个人空间（所有项目共用）的插件：包里写的作者、它要了哪些权限（装上即全部生效）、它在后台常做的事和本人给过的同意，以及它没能启动时的原因。",
    kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ],
    input_schema: noInput,
    output_schema: { type: "object", required: ["plugins"], properties: { plugins: { type: "array", items: installedView } } } } } as ActionDefinition<InferActionInput<typeof noInput>, { plugins: PluginInstalledView[] }>,
  installed: { capability_id: "plugins.installed.list", operation: "query", action: { ...metadata, scope: "project",
    title: "查看项目里装的插件", description: "列出这个项目里装着的插件：包里写的作者、它要了哪些权限（含插件自己写的理由和平台对权限的说明）、它在后台常做的事，以及本人给过它的同意（含已撤回的），以及它没能启动时的原因。",
    kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ],
    input_schema: noInput,
    output_schema: { type: "object", required: ["plugins"], properties: { plugins: { type: "array", items: {
      ...installedView, required: [...installedView.required, "installation_generation", "manifest_digest"],
      properties: { ...installedView.properties, installation_generation: text, manifest_digest: text },
    } }, restorable: { type: "array", items: { type: "object",
      required: ["plugin_id", "target", "package_digest", "name", "runtime_scope", "data_kept", "damaged"],
      properties: { plugin_id: text, target: uninstallTarget, package_digest: text, name: text, runtime_scope: { enum: ["home", "project"] },
        data_kept: { type: "boolean" }, damaged: { type: "boolean" } } } },
      kept: { type: "array", items: { type: "object", required: ["plugin_id", "name"], properties: { plugin_id: text, name: text } } } } } } } as ActionDefinition<InferActionInput<typeof noInput>, { plugins: ProjectPluginInstalledView[]; restorable?: RestorablePlugin[]; kept?: KeptPlugin[] }>,
};

const controlOutput = { type: "object", required: ["plugin_id", "state"], properties: { plugin_id: text, state: text } };
/** What an uninstall kept that it would otherwise have taken off, and why (BL-915); present only when something stayed behind. No path, reference or secret. */
const retainedItem = { type: "object", required: ["kind", "reason"], properties: {
  kind: { enum: [...PLUGIN_RETAINED_KINDS] }, reason: { enum: [...PLUGIN_RETAINED_REASONS] }, label: { type: "string", maxLength: 200 } } };
const uninstallOutput = { ...controlOutput, properties: { ...controlOutput.properties, retained: { type: "array", minItems: 1, items: retainedItem } } };
const controlled = (title: string, description: string) => ({ ...metadata, scope: "project", title, description, kind: "operation", effect: "local_write", permissions: [PLUGIN_INSTALL_WRITE] }) as const;

/**
 * What the person does with an installed plugin (ac-trust BL-623), the same for every plugin, preinstalled or installed by them (129-6 ⑤a):
 * switch it off, switch it on, take it off. Upgrading is confirming different contents for the same UUID (`preview`, then `confirm`). Each is the person's act
 * in a project, like the install: `user` audience and the protected entry's `user_action`. A package is installed in a partition and
 * nowhere else (batch 109-3), so these have no Home counterpart.
 */

export const pluginControlActions = {
  restore: { capability_id: "plugins.installed.restore", operation: "command",
    action: { ...controlled("装回已卸载的插件", "本人从设置装回当前应用提供的插件，核对卸载记录和应用包摘要，沿用保留的数据。"),
      input_schema: restoreInput, output_schema: { type: "object", required: ["plugin_id"], properties: { plugin_id: text } } } } as ActionDefinition<InferActionInput<typeof restoreInput>, { plugin_id: string }>,
  permissions: { capability_id: "plugins.installed.permissions", operation: "command",
    action: { ...controlled("重新打开收回过的权限，或补上没同意过的", "本人在宿主设置入口，重新打开自己为一个已装插件关掉的权限，或撤销刚才的打开；也在这里同意新版多要、这个空间还没同意过的权限。只动他看到的那几项。"),
      input_schema: permissionsInput, output_schema: { type: "object", required: ["permissions"], properties: { permissions: closedPermissions, agreed: { type: "array", items: text } } } } } as ActionDefinition<InferActionInput<typeof permissionsInput>, { permissions: readonly ClosedPluginPermission[]; agreed?: readonly string[] }>,
  earlier: { capability_id: "plugins.installed.earlier.read", operation: "query",
    action: { ...metadata, scope: "project", scheduling: "concurrent", title: "查看上一版留下的", description: "说明一个已装插件的上一版还在不在、每个空间的旧数据抄过来了没有、没抄过来的是第几条，以及为什么现在不能清掉旧的。只给本人看。",
      kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ], input_schema: earlierInput, output_schema: earlierKept } } as ActionDefinition<InferActionInput<typeof earlierInput>, PluginEarlierKept>,
  earlierRows: { capability_id: "plugins.installed.earlier.rows", operation: "query",
    action: { ...metadata, scope: "project", scheduling: "concurrent", title: "看没抄过来的那几条", description: "本人在宿主设置入口，看一个已装插件的旧表里，这个空间没抄过来的那几条写了什么。只给本人看。",
      kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ], input_schema: earlierInput, output_schema: { type: "object", required: ["tables"], properties: { tables: { type: "array", items: {
        type: "object", required: ["table", "left", "rows"], properties: { table: text, left: { type: "integer" }, rows: { type: "array", items: { type: "object", additionalProperties: { type: ["string", "number", "null"] } } } } } } } } } } as ActionDefinition<InferActionInput<typeof earlierInput>, PluginEarlierRows>,
  clearEarlier: { capability_id: "plugins.installed.earlier.clear", operation: "command",
    action: { person_only: true, ...controlled("清掉旧的那份", "本人在宿主设置入口，清空一个已装插件上一版的旧表，并删掉上一版的包。不能恢复，之后也不能再换回。有空间没抄完、正用着换回来的那版、旧表还有别的内容连着时不清。"),
      effect: "destructive", scheduling: "concurrent", input_schema: clearEarlierInput, output_schema: earlierKept } } as ActionDefinition<InferActionInput<typeof clearEarlierInput>, PluginEarlierKept>,
  keepTrial: { capability_id: "plugins.trial.keep", operation: "command",
    action: { ...controlled("把试用中的插件转为正式", "本人在平台自己画的确认处，把试用中的插件留下来正式使用。数据、权限和安装都不变；之后的新版本每次都要本人确认。只认看到的那一份安装。"),
      input_schema: trialKeepInput, output_schema: { type: "object", required: ["plugin_id"], properties: { plugin_id: text } } } } as ActionDefinition<InferActionInput<typeof trialKeepInput>, { plugin_id: string }>,
  repair: { capability_id: "plugins.installed.repair", operation: "command",
    action: { ...controlled("装回插件的已安装版本", "本人在宿主设置入口装回损坏的插件包。核对安装记录与完整包摘要，沿用已授予的权限和现有数据。"),
      input_schema: repairInput, output_schema: { type: "object", required: ["plugin_id"], properties: { plugin_id: text } } } } as ActionDefinition<InferActionInput<typeof repairInput>, { plugin_id: string }>,
  disable: { capability_id: "plugins.installed.disable", operation: "command", action: { ...controlled("停用插件",
    "停用这个项目里的一个插件：它的动作停止提供，数据保留，之后可以再启用或卸载。"),
    input_schema: disableInput, output_schema: controlOutput } } as ActionDefinition<InferActionInput<typeof disableInput>, { plugin_id: string; state: string }>,
  enable: { capability_id: "plugins.installed.enable", operation: "command", action: { ...controlled("启用插件",
    "启用刚才看到的、已停用的项目插件安装。安装或发行物变化后须重新查看。"),
    input_schema: enableInput, output_schema: controlOutput } } as ActionDefinition<InferActionInput<typeof enableInput>, { plugin_id: string; state: string }>,
  uninstall: { capability_id: "plugins.installed.uninstall", operation: "command", action: { ...controlled("卸载插件",
    "卸载这个项目里的一个插件：`keep_data` 为真时它的数据留下（以后重装可以接上），为假时数据一并删除。"),
    effect: "destructive", input_schema: uninstallInput, output_schema: uninstallOutput } } as ActionDefinition<InferActionInput<typeof uninstallInput>, PluginUninstallResult>,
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

function directInstallPerson(caller: Parameters<ActionHandlerBinding["handle"]>[0]): string {
  if (!caller.user_action || !isDirectHuman(caller)) throw new ActionError("actions.forbidden", "Plugin installation requires a direct user action", { text_key: "workbench.plugin-install.error.person-required" });
  return caller.actor_id;
}

export function pluginInstallPerson(caller: Parameters<ActionHandlerBinding["handle"]>[0]): { project_id: string; actor_id: string } {
  const actor_id = directInstallPerson(caller);
  if (!caller.project_id) throw new ActionError("actions.project_required", "Plugin installation requires a target project", { text_key: "workbench.blueprints.error.target-project-required" });
  return { project_id: caller.project_id, actor_id };
}

/**
 * Importing Skills declares `scope: "home"` (specs/archive/skill-packs/contract-design.md §6, §8):
 * absence of `project_id` resolves to `PERSONAL_SPACE_PROJECT_ID`, while keeping direct-human authorization intact.
 */
function skillImportPerson(caller: Parameters<ActionHandlerBinding["handle"]>[0]): { project_id: string; actor_id: string } {
  const actor_id = directInstallPerson(caller);
  const projectId = caller.project_id?.trim();
  return { project_id: projectId || PERSONAL_SPACE_PROJECT_ID, actor_id };
}

export function pluginInstallHandlers(service: PluginInstallService, imports?: SkillImportService, authoring?: SkillAuthoring): ActionHandlerBinding[] {
  return [
    bindActionHandler(pluginInstallActions.preview, async (input, caller) => {
      const who = pluginInstallPerson(caller); await caller.beforeEffect();
      return service.preview(input, who, caller);
    }),
    bindActionHandler(pluginInstallActions.bundled, () => service.bundled()),
    bindActionHandler(pluginInstallActions.confirm, async (input, caller) => {
      const who = pluginInstallPerson(caller); await caller.beforeEffect();
      return await service.confirm(input, who, caller);
    }),
    bindActionHandler(pluginInstallActions.wait, (input, caller) => service.waitFree(input, pluginInstallPerson(caller), caller)),
    bindActionHandler(pluginControlActions.disable, async ({ plugin_id }, caller) => {
      const who = pluginInstallPerson(caller); await caller.beforeEffect();
      return { plugin_id, ...await service.control({ action: "disable", plugin_id, keep_data: false }, who, caller) };
    }),
    bindActionHandler(pluginControlActions.uninstall, async (input, caller) => {
      // Taking a plugin off is the project settings door's alone (S-94, BL-915); switching it off and on stays the person's act in the project.
      pluginPermissionSettingsDoor.entryOf(caller);
      const who = pluginInstallPerson(caller); await caller.beforeEffect();
      return { plugin_id: input.plugin_id, ...await service.control({ ...input, action: "uninstall" }, who, caller) };
    }),
    bindActionHandler(pluginControlActions.restore, (input, caller) => {
      pluginPermissionSettingsDoor.entryOf(caller);
      return service.restore(input, pluginInstallPerson(caller).project_id, caller);
    }),
    bindActionHandler(pluginControlActions.permissions, (input, caller) => {
      pluginPermissionSettingsDoor.entryOf(caller);
      return service.permissions(input, pluginInstallPerson(caller).project_id, caller);
    }),
    bindActionHandler(pluginControlActions.earlier, (input, caller) => { pluginInstallPerson(caller); return service.earlier(input); }),
    bindActionHandler(pluginControlActions.earlierRows, (input, caller) => {
      pluginPermissionSettingsDoor.entryOf(caller);
      return service.earlierRows(input, pluginInstallPerson(caller).project_id);
    }),
    bindActionHandler(pluginControlActions.clearEarlier, (input, caller) => {
      pluginPermissionSettingsDoor.entryOf(caller);
      return service.clearEarlier(input, pluginInstallPerson(caller).project_id, caller);
    }),
    bindActionHandler(pluginControlActions.keepTrial, (input, caller) => service.keepTrial(input, pluginInstallPerson(caller).project_id, caller)),
    bindActionHandler(pluginControlActions.repair, async ({ plugin_id, target, bundle }, caller) => {
      pluginPermissionSettingsDoor.entryOf(caller);
      return service.repair({ plugin_id, expected_installation: { scope: "project", ...target }, bundle }, caller);
    }),
    bindActionHandler(pluginControlActions.enable, async (input, caller) => {
      const who = pluginInstallPerson(caller);
      return { plugin_id: input.plugin_id, ...await service.control({ ...input, action: "enable", caller }, who) };
    }),
    bindActionHandler(pluginInstallActions.homeInstalled, async (_input, caller) => ({ plugins: await service.homeInstalled(caller.locale) })),
    bindActionHandler(pluginInstallActions.installed, async (_input, caller) => {
      if (!caller.project_id) throw new ActionError("actions.project_required", "Action requires a project", { text_key: "workbench.project-navigation.choose-molis-work-project-first" });
      const plugins = await service.installed(caller.project_id, caller.locale);
      const restorable = service.restorable(caller.locale), kept = service.keptData(caller.locale);
      return { plugins, ...(restorable.length ? { restorable } : {}), ...(kept.length ? { kept } : {}) };
    }),
    // The person's own, as installing is: a Skill imported here is a package installed here.
    ...imports ? [
      bindActionHandler(skillImportActions.selectDirectory, async (_input, caller) => {
        const who = skillImportPerson(caller);
        return imports.selectDirectory(who, () => caller.beforeEffect(), caller.signal);
      }),
      bindActionHandler(skillImportActions.preview, async (input, caller) => {
        const who = skillImportPerson(caller); await caller.beforeEffect();
        return imports.preview(input, who, caller.locale);
      }),
      bindActionHandler(skillImportActions.confirm, async (input, caller) => {
        const who = skillImportPerson(caller); await caller.beforeEffect();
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

export interface LocalPluginInstallInput {
  /** The package, read from its file or made from a source directory by the command. */
  bundle: unknown;
  project_id: string;
  home?: string;
}

/**
 * Installing a package is asked of this Home's resident Host and of no one else: it is the process that runs the Home's plugins and the
 * only one that may write their installations. When nothing answers, or the answer is lost, the command stops; it never installs in its
 * own process; a lost answer is checked by running it again (the same package already installed is not installed twice).
 */
export async function runLocalPluginInstall(input: LocalPluginInstallInput): Promise<Record<string, unknown>> {
  const home = input.home ?? resolveConfiguredHome();
  const address = residentHostAddress(home);
  const connection = await connectResidentAccount(home, address, cliAccountUncertain);
  // What the install sheet says of every package from elsewhere, before it goes in; stdout keeps the one JSON answer.
  process.stderr.write(`${cliText("workbench.plugins.install.not-fully-separated")}\n`);
  const homeId = actionGatewayHomeId(connection.homeDirectory);
  const answer = await postToResidentHost({ origin: residentHostOrigin(address), homeDirectory: connection.homeDirectory,
    controlToken: connection.controlToken, homeId, path: ACTION_GATEWAY_PATH,
    uncertain: stage => cliText(stage === "interrupted" ? "workbench.cli.plugin-install-interrupted" : "workbench.cli.plugin-install-incomplete"),
    body: { operation: "plugin.install", home_id: homeId, project_id: input.project_id, bundle: input.bundle } });
  if (!answer) throw new ActionError("actions.service_unavailable", "Resident service did not answer the plugin install request", { text_key: "workbench.plugin-install.error.service-unavailable", text_args: { address, variable: RESIDENT_HOST_URL_ENV } });
  if (!answer.ok) throw actionErrorFromResponse(answer.status, answer.body);
  return answer.body;
}

const ref = (action: { capability_id: string }): ActionReference => ({ capability_id: action.capability_id });

/**
 * The command line's way to install a package: the person's own act at this computer, made to the resident Host (the one process
 * that runs this Home's plugins), never in the command's own process. It is the same two actions the interface uses, in one call: the
 * Host previews and confirms what it previewed, so what was confirmed is what was checked (the command is the person's own act).
 The gateway's `plugin.install`, reached only after the resident service's Origin/token/one-time-key gate.
 */
export async function servePluginInstall(request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>, home: string,
  host: HostPersonEntry, withCatalog: LocalWebCatalogRunner, accountCurrent?: () => void): Promise<void> {
  const disconnected = requestAbortSignal(request, response, "Plugin install request disconnected");
  try {
    const fields = ["operation", "home_id", "project_id", "bundle"];
    if (Object.keys(body).some(key => !fields.includes(key))
      || typeof body.project_id !== "string" || !body.project_id.trim() || typeof body.bundle !== "object" || body.bundle === null) {
      throw new ActionError("actions.input_invalid", "Invalid plugin installation request", { text_key: "common.error.invalid" });
    }
    if (body.home_id !== actionGatewayHomeId(home)) throw new ActionError("actions.home_mismatch", "Plugin install request belongs to another Home", { text_key: "common.error.forbidden" });
    const projectId = body.project_id;
    const project = await withCatalog({ homeDirectory: home }, catalog => projectOrNull(catalog, projectId));
    if (!project) throw new ActionError("actions.scope_mismatch", "Install project not found in this Home", { text_key: "workbench.plugin-slots.error.project-not-found" });
    const reference = molisWorkHostProjectReference({ projectId, databasePath: project.database_path });
    const client = host.actionClient(reference, false);
    // The person at this computer, by the command they ran: the Host fixes who acts and where it came from. One context serves the
    // whole call (N42); the steps differ only in the provenance stamped on each, and every call still checks the authority it holds.
    const context = await localWebActionContext(host, reference, LOCAL_OWNER_PERMISSIONS, disconnected.signal, { assertCurrent: accountCurrent });
    const person = (step: string) => ({ ...context,
      user_action: { source: "management" as const, conversation_ref: `management:${reference.project_id}`, message_ref: `management:plugin-install:${step}` } });
    const preview = await client.invoke(person("preview"), ref(pluginInstallActions.preview), { bundle: body.bundle }) as PluginInstallPreviewResult;
    if (preview.already_installed_here) {
      sendJson(response, 200, { preview, installed: { plugin_id: preview.preview.plugin_id } });
      return;
    }
    if (preview.auth_pins?.length && !preview.already_installed) {
      throw new ActionError("plugin.consent_required", "Connector authorization origins require approval in the workbench", { text_key: "workbench.plugin-install.error.confirm-addresses" });
    }
    const installed = await client.invoke(person("confirm"), ref(pluginInstallActions.confirm),
      { preview_id: preview.preview_id, consent: true });
    sendJson(response, 200, { preview, installed });
  } catch (error) { if (!response.destroyed) sendLocalWebRefusal(response, error); }
  finally { disconnected.dispose(); }
}
