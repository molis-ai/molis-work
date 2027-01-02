import { createActionDefinition, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginFolderBusyNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { defineActionUsagesAction, defineSearchEntriesAction, defineSubjectContextAction, type ActionAudience, type ActionDefinition, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineKitReportAction } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { CHARACTER_CHANGE_SCHEMA, CHARACTER_UNDO, characterRoleActions, type CharacterChange, type CharacterRecord, type CharacterState } from "@molis-ai/molis-work-contracts/modules/characters";
import type { CharacterNativeRun } from "./open.js";

const text = { type: "string" } as const;
const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const exact = object({ capability_id: id, provider_id: id });
const nonblank = { type: "string", pattern: "\\S" } as const;
const fields = { title: nonblank, instructions: text, host_tools: { anyOf: [{ type: "array", items: text }, { type: "null" }] },
  action_tools: { anyOf: [{ type: "array", items: exact }, { type: "null" }] },
  skills: { type: "array", items: object({ source: object({ kind: { const: "plugin" }, plugin_id: id }), skill_id: id }) } } as const;
const required = ["title", "instructions", "host_tools"] as const;

const createInput = object({ ...fields, request_id: nonblank }, required);
export type CharacterCreateInput = InferActionInput<typeof createInput>;
const updateInput = object({ id, ...fields }, ["id", ...required]);
export type CharacterUpdateInput = InferActionInput<typeof updateInput>;
const stateInput = object({ id, state: { enum: ["active", "disabled"] } });
export type CharacterStateInput = InferActionInput<typeof stateInput>;
const deleteInput = object({ id });
export type CharacterDeleteInput = InferActionInput<typeof deleteInput>;
const importFileInput = object({ candidate_id: id, skill_id: text, path: text });
export type CharacterImportFileInput = InferActionInput<typeof importFileInput>;
const importInput = object({ candidate_id: id, selection: object({ rule_paths: { type: "array", items: text }, skill_ids: { type: "array", items: text } }),
  existing: object({ character_id: id }) }, ["candidate_id", "selection"]);
export type CharacterImportInput = InferActionInput<typeof importInput>;
const sourceFileInput = object({ id, skill_id: text, path: text });
export type CharacterSourceFileInput = InferActionInput<typeof sourceFileInput>;
const runsInput = object({ id });
export type CharacterRunsInput = InferActionInput<typeof runsInput>;
const executionInput = object({ character_id: id });
export type CharacterExecutionInput = InferActionInput<typeof executionInput>;
const launchInput = object({ character_id: id, workspace_id: text, task: text, request_id: text });
export type CharacterLaunchInput = InferActionInput<typeof launchInput>;

/** Local files and processes on this computer: imports read Agent configuration folders, launch starts a native Agent. */
const LOCAL: readonly ActionAudience[] = ["user"];
const SHARED: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
const character = { type: "object", required: ["character_id", "state", "title"], properties: { character_id: id } };
/** A native run as Characters records it (`CharacterNativeRun`); the terminal's output is not part of it. */
const run = object({ run_id: id, panel_id: id, title: text, created_at: text, character_id: id, workspace_path: text,
  status: { enum: ["starting", "dispatched", "failed"] }, status_message: { anyOf: [text, { type: "null" }] } });
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: readonly string[], audiences: readonly ActionAudience[] = SHARED) =>
  createActionDefinition<InferActionInput<S>, O>(`characters.${name}`, operation, {
    title, description, audiences, ...(audiences.includes("plugin") ? {} : { plugin: false as const }), permissions, subject_kinds: ["character"], input_schema: input, output_schema: output,
  });

/** `undo`: absent when nothing changed. */
type CharacterChanged = { character: CharacterRecord; undo?: CharacterChange };
const changed = object({ character, undo: CHARACTER_CHANGE_SCHEMA }, ["character"]);
const undoable = <I>(definition: ActionDefinition<I, CharacterChanged>): ActionDefinition<I, CharacterChanged> => ({ ...definition, action: { ...definition.action, undo: CHARACTER_UNDO } });

/** Owner-bound: originals and members belong to the person who wrote them; the Host's provider redeems each action (action-handlers.ts). */
export const charactersActions = {
  /** The roles (role-service-design §3), defined in the contracts where the Assistant, Coding and plugins find them. */
  pluginRoleState: characterRoleActions.pluginRoleState,
  adoptPluginTemplate: characterRoleActions.adoptPluginTemplate,
  fromTemplate: characterRoleActions.fromTemplate,
  revertTemplate: characterRoleActions.revertTemplate,
  rolesRead: characterRoleActions.read,
  rolesList: characterRoleActions.list,
  resolve: characterRoleActions.resolve,
  content: characterRoleActions.content,
  memberAdd: characterRoleActions.memberAdd,
  memberSave: characterRoleActions.memberSave,
  memberSection: characterRoleActions.memberSection,
  memberState: characterRoleActions.memberState,
  defaults: characterRoleActions.defaults,
  restore: characterRoleActions.restore,
  actions: define<{ actions: unknown[] }>()("actions.catalog", "角色可选能力", "List capabilities available to built-in AI as choices when setting a role's allowed capabilities.",
    "query", object({}), object({ actions: { type: "array" } }), ["artifact:read"]),
  create: undoable(define<CharacterChanged>()("create", "新建角色",
    "Create a personal role using the supplied name, working instructions and tool scope. It becomes available on save.", "local_write",
    createInput, changed, [])),
  update: undoable(define<CharacterChanged>()("update", "保存角色", "Save a role's title, working instructions and tool scope. New tasks use the changes immediately.",
    "local_write", updateInput, changed, [])),
  state: createActionDefinition<InferActionInput<typeof stateInput>, { character: CharacterRecord; previous_state: CharacterState }>("characters.state", "local_write", {
    title: "启用或停用角色", description: "Enable or disable an original role that the caller may edit. A disabled role takes no new tasks until enabled again.",
    description_text: { key: "workbench.capability-library.system-characters--characters-state.description" },
    audiences: SHARED, plugin: false, permissions: [], subject_kinds: ["character"],
    input_schema: stateInput, output_schema: object({ character, previous_state: { enum: ["active", "disabled"] } }),
    undo: { capability_id: "characters.state.restore", input: { id: "character.character_id", state: "previous_state" } },
  }),
  restoreState: createActionDefinition<InferActionInput<typeof stateInput>, { character: CharacterRecord }>("characters.state.restore", "local_write", {
    title: "恢复角色状态", description: "Put a role back to the state characters.state answered as previous_state.",
    description_text: { key: "workbench.capability-library.system-characters--characters-state-restore.description" },
    audiences: SHARED, plugin: false, permissions: [], subject_kinds: ["character"],
    input_schema: stateInput, output_schema: object({ character }),
  }),
  delete: createActionDefinition<InferActionInput<typeof deleteInput>, { character: CharacterRecord }>("characters.delete", "destructive", {
    title: "删除角色", description: "Permanently delete an original role that the caller may edit. Every space loses access to it. This cannot be undone.",
    description_text: { key: "workbench.capability-library.system-characters--characters-delete.description" },
    audiences: SHARED, plugin: false, permissions: [], subject_kinds: ["character"],
    input_schema: deleteInput, output_schema: object({ character }),
  }),
  /** Sessions cleanup SC-2: Characters' own records, without the terminal output. */
  runs: define<{ runs: CharacterNativeRun[] }>()("runs", "角色运行记录", "View records of running this role with external AI tools (time, folder, and launch status; excludes terminal output).",
    "query", runsInput, object({ runs: { type: "array", items: run } }), [], LOCAL),
  discover: define<{ candidates: unknown[] }>()("imports.discover", "扫描可导入的 AI 工具", "Search configuration folders of installed AI tools on this computer for importable rules and Skills.",
    "query", { type: "object" }, object({ candidates: { type: "array" } }), [], LOCAL),
  importFile: define<unknown>()("imports.file", "预览导入文件", "Preview the contents of a single file from an importable setup.", "query",
    importFileInput, { type: "object" }, [], LOCAL),
  import: define<{ character: unknown; replayed: boolean }>()("imports.import", "导入为角色", "Import rules and Skills from an AI tool on this computer as a new role or update an existing role.",
    "local_write", importInput, { type: "object", required: ["character", "replayed"] }, [], LOCAL),
  sourceFile: define<unknown>()("source.file", "预览角色来源文件", "Preview a single file from the role's imported backup.", "query", sourceFileInput, { type: "object" }, [], LOCAL),
  execution: define<unknown>()("execution", "角色运行准备", "Inspect available external AI tools and project folders.",
    "query", executionInput, { type: "object" }, [], LOCAL),
  /** Where a capability, or a plugin, sits in this project's roles; the capability library reads it next to other owners' references. */
  usages: defineActionUsagesAction("characters.usages", "角色里的使用位置", []),
  /** The person's Characters as AI catalog roles, in the 「你的角色」 group (specs/archive/capability-pack/contract-design.md §4.8). */
  kitReport: defineKitReportAction("characters.kit.report", "角色的 AI 能力目录条目", [], { scope: "project", title_text: { key: "workbench.kit-report.characters.title" } }),
  /** Sessions cleanup SC-2: the run is Characters' own record and the terminal is reached by its panel alone, without a Session. */
  launch: define<{ run: CharacterNativeRun; spawn: { panelId: string; attachOnly: boolean }; folder_busy?: PluginFolderBusyNotice }>()("launch", "用外部 AI 工具运行角色", "Launch an external AI tool in a project folder to run a task.", "exec",
    launchInput, object({ run, spawn: object({ panelId: id, attachOnly: { type: "boolean" } }),
      // A plugin's approved operation changing the folder right now is told, never refused (batch 109-2 B4).
      folder_busy: object({ text: OWNED_TEXT_REF_SCHEMA, plugin_text: OWNED_TEXT_REF_SCHEMA }) }, ["run", "spawn"]), [], LOCAL),
  /** System search: the person's Characters (not deleted) by title and how they work. */
  searchEntries: defineSearchEntriesAction("characters.search.entries", [{ kind: "character", title: "Role", title_text: { key: "workbench.object-kind.character" }, surface: "characters" }], "characters", []),
  /** Subject context stays private from plugins (S-15, matching `characters.content.read`). */
  subject: (() => {
    const defined = defineSubjectContextAction("characters.subject.read", "character", "character", []);
    return {
      ...defined,
      action: {
        ...defined.action,
        audiences: defined.action.audiences.filter(audience => audience !== "plugin"),
        plugin: false as const,
      },
    };
  })(),
};
const originalUsages = defineActionUsagesAction("characters.originals.usages", "本人的角色里的使用位置", [], "home");
/** The same for the person's originals. They are kept once for the Home, so they are answered there, whichever project is open or none. */
export const originalUsagesAction: typeof originalUsages = { ...originalUsages, action: { ...originalUsages.action, space: "home" } };
export const CHARACTERS_ACTIONS: readonly ActionDefinition[] = Object.values(charactersActions);
/** What the person must hold to reach every Characters action (the Host adds them to the local owner's permissions). */
export const CHARACTER_ACTION_PERMISSIONS: readonly string[] = [...new Set(CHARACTERS_ACTIONS.flatMap(definition => definition.action.permissions))];
