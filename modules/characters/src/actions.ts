import { createActionDefinition, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginFolderBusyNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { defineActionUsagesAction, defineSearchEntriesAction, defineSubjectContextAction, type ActionAudience, type ActionDefinition, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineKitReportAction } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { characterArtifactPreviewAction, characterRoleActions, type CharacterDraft, type CharacterState } from "@molis-ai/molis-work-contracts/modules/characters";
import type { CharacterCreateInput, CharacterLaunchInput, CharacterUpdateInput } from "./action-handlers.js";
import type { CharacterNativeRun } from "./runs.js";

const text = { type: "string" };
const id = { type: "string", minLength: 1, maxLength: 200 };
const revision = { type: "integer", minimum: 1 };
const reference = { type: "object", properties: { artifact_id: id, version: { type: "integer", minimum: 1 } }, required: ["artifact_id", "version"] };
const exact = { type: "object", properties: { capability_id: id, version: { type: "integer", minimum: 1 }, provider_id: id }, required: ["capability_id", "version", "provider_id"] };
/** Local files and processes on this computer: imports read Agent configuration folders, launch starts a native Agent. */
const LOCAL: readonly ActionAudience[] = ["user"];
const SHARED: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
const draft = { type: "object", required: ["character_id", "revision", "state", "title"] };
/** A native run as Characters records it (`CharacterNativeRun`); the terminal's output is not part of it. */
const run = object({ run_id: id, panel_id: id, title: text, created_at: text, reference, workspace_path: text,
  status: { enum: ["starting", "dispatched", "failed"] }, status_message: { anyOf: [text, { type: "null" }] } });
function define<I, O>(name: string, version: number, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema,
  permissions: readonly string[], audiences: readonly ActionAudience[] = SHARED): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`characters.${name}`, operation, {
    title, description, audiences, permissions, subject_kinds: ["character"], input_schema: input, output_schema: output,
  }, version);
}

/** Owner-bound: drafts and publications belong to the person who wrote them; the Host's provider redeems each action (action-bindings.ts). */
export const charactersActions = {
  /** A published character as the 成果库 and side panel show it (artifact-positioning A4): Markdown of its instructions and tools. */
  artifactPreview: characterArtifactPreviewAction,
  /** The roles (role-service-design §3), defined in the contracts where the Assistant, Coding and plugins find them. */
  pluginTemplates: characterRoleActions.pluginTemplates,
  adoptPluginTemplate: characterRoleActions.adoptPluginTemplate,
  fromTemplate: characterRoleActions.fromTemplate,
  rolesRead: characterRoleActions.read,
  rolesList: characterRoleActions.list,
  resolve: characterRoleActions.resolve,
  versions: characterRoleActions.versions,
  memberAdd: characterRoleActions.memberAdd,
  memberSave: characterRoleActions.memberSave,
  memberSection: characterRoleActions.memberSection,
  memberState: characterRoleActions.memberState,
  restore: characterRoleActions.restore,
  defaults: characterRoleActions.defaults,
  actions: define<Record<string, never>, { actions: unknown[] }>("actions.catalog", 1, "角色可选能力", "读取已开放给内置 AI 的能力列表，用于设定角色的可用能力范围",
    "query", object({}), object({ actions: { type: "array" } }), ["artifact:read"]),
  create: define<CharacterCreateInput, { draft: CharacterDraft; version: number }>("create", 1, "新建角色",
    "按给出的名称、做事方式与工具范围新建我的一个角色，并保存成第 1 版；保存后就能选来做任务", "local_write",
    object({ title: text, instructions: text, host_tools: { anyOf: [{ type: "array", items: text }, { type: "null" }] }, action_tools: { anyOf: [{ type: "array", items: exact }, { type: "null" }] } },
      ["title", "instructions", "host_tools"]), object({ draft, version: revision }), []),
  update: define<CharacterUpdateInput, { draft: CharacterDraft; version: number }>("update", 1, "保存角色", "按读取时的修订号保存标题、做事方式与工具范围；内容有变就存成下一版，过期修改被拒绝",
    "local_write", object({ id, expected_revision: revision, title: text, instructions: text, host_tools: { anyOf: [{ type: "array", items: text }, { type: "null" }] },
      action_tools: { anyOf: [{ type: "array", items: exact }, { type: "null" }] } }, ["id", "expected_revision", "title", "instructions", "host_tools"]), object({ draft, version: revision }), []),
  state: define<{ id: string; expected_revision: number; state: CharacterState }, { draft: CharacterDraft }>("state", 1, "启用或停用角色",
    "启用、停用或删除角色；启用前核对所选能力仍可用", "destructive", object({ id, expected_revision: revision, state: { enum: ["active", "disabled", "tombstoned"] } }), object({ draft }), []),
  publish: define<{ id: string; expected_revision: number }, { reference: ArtifactReference; publication: unknown; replayed: boolean }>("publish", 1, "存进成果库",
    "把当前角色存进本项目的成果库，作为可引用的固定成果；选角色做任务不需要这一步。内容未变时返回原版本", "local_write", object({ id, expected_revision: revision }),
    object({ reference, publication: { type: "object" }, replayed: { type: "boolean" } }), ["artifact:read", "artifact:write"]),
  /** Sessions cleanup SC-2: Characters' own records, without the terminal output. */
  runs: define<{ id: string }, { runs: CharacterNativeRun[] }>("runs", 1, "角色运行记录", "查看用外部 AI 工具运行该角色的记录（时间、版本、目录与启动状态，不含终端屏幕输出）",
    "query", object({ id }), object({ runs: { type: "array", items: run } }), [], LOCAL),
  discover: define<Record<string, unknown>, { candidates: unknown[] }>("imports.discover", 1, "扫描可导入的 AI 工具", "在电脑上已安装的 AI 工具设置文件夹中查找可导入的规则与技能",
    "query", { type: "object" }, object({ candidates: { type: "array" } }), [], LOCAL),
  importFile: define<Record<string, unknown>, unknown>("imports.file", 1, "预览导入文件", "预览可导入设定中的单个文件内容", "query",
    { type: "object", required: ["candidate_id"] }, { type: "object" }, [], LOCAL),
  import: define<Record<string, unknown>, { draft: unknown; replayed: boolean }>("imports.import", 1, "导入为角色", "将电脑上 AI 工具的规则与技能导入为新角色或更新现有角色",
    "local_write", { type: "object", required: ["candidate_id", "selection"] }, { type: "object", required: ["draft", "replayed"] }, [], LOCAL),
  draftFile: define<Record<string, unknown>, unknown>("drafts.file", 1, "预览角色来源文件", "预览角色导入备份中的单个文件", "query", { type: "object", required: ["id"] }, { type: "object" }, [], LOCAL),
  publicationFile: define<Record<string, unknown>, unknown>("publications.file", 1, "预览固定版本来源文件", "预览已保存固定版本中的单个来源文件", "query",
    { type: "object", required: ["reference"] }, { type: "object" }, ["artifact:read"], LOCAL),
  execution: define<{ reference: ArtifactReference }, unknown>("execution", 1, "角色运行准备", "查看用外部 AI 工具运行该版本角色所需的程序与项目输出目录",
    "query", object({ reference }), { type: "object" }, ["artifact:read"], LOCAL),
  /** Where a capability sits in this person's Character scopes; the capability library reads it next to other owners' references. */
  usages: defineActionUsagesAction("characters.usages", 1, "角色里的使用位置", []),
  /** The person's Characters as AI kit roles, in the 「你的角色」 pack (specs/capability-pack/contract-design.md §4.8). */
  kitReport: defineKitReportAction("characters.kit.report", 1, "角色的能力包条目", [], { scope: "project", title_text: { key: "workbench.kit-report.characters.title" } }),
  /** Sessions cleanup SC-2: the run is Characters' own record and the terminal is reached by its panel alone, without a Session. */
  launch: define<CharacterLaunchInput, { run: CharacterNativeRun; spawn: { panelId: string; attachOnly: boolean }; folder_busy?: PluginFolderBusyNotice }>("launch", 1, "用外部 AI 工具运行角色", "在项目输出目录启动外部 AI 工具执行任务", "exec",
    { type: "object", properties: { reference, workspace_id: { type: "string" }, task: { type: "string" }, request_id: { type: "string" } },
      required: ["reference", "workspace_id", "task", "request_id"] }, object({ run, spawn: object({ panelId: id, attachOnly: { type: "boolean" } }),
      // A plugin's approved operation changing the folder right now is told, never refused (batch 109-2 B4).
      folder_busy: object({ text: OWNED_TEXT_REF_SCHEMA, plugin_text: OWNED_TEXT_REF_SCHEMA }) }, ["run", "spawn"]), ["artifact:read"], LOCAL),
  /** System search: the person's Characters (not deleted) by title and how they work. */
  searchEntries: defineSearchEntriesAction("characters.search.entries", 1, [{ kind: "character", title: "角色", surface: "characters" }], "角色", []),
  subject: defineSubjectContextAction("characters.subject.read", 1, "character", "角色", []),
};
export const CHARACTERS_ACTIONS: readonly ActionDefinition[] = Object.values(charactersActions);
/** What the person must hold to reach every Characters action (the Host adds them to the local owner's permissions). */
export const CHARACTER_ACTION_PERMISSIONS: readonly string[] = [...new Set(CHARACTERS_ACTIONS.flatMap(definition => definition.action.permissions))];
