import type { ActionAudience, ActionDefinition, ActionMetadata, ActionProviderRegistration, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import { createActionDefinition, defineAction, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioBuildResult } from "./build.js";
import { StudioDrafts, type StudioDraft } from "./drafts.js";
import { effectiveStudioSettings, renderStudioStandardsPrompt, StudioSettingsStore, type EffectiveStudioSettings, type PluginStudioAdvancedSettings } from "./settings.js";

// The Studio's capabilities, registered once in the action catalog (113 K2-a, the action chain): the Studio page, the Assistant, MCP and
// the CLI all call these, and nothing else reaches the drafts. Each is Home-wide: drafts are the person's, not a project's.

export const PLUGIN_STUDIO_PROVIDER_ID = "system.plugin-studio";

const draft = {
  type: "object",
  properties: {
    build_uuid: { type: "string" }, plugin_uuid: { type: "string" }, title: { type: "string" },
    created_at: { type: "string" }, updated_at: { type: "string" },
  },
  required: ["build_uuid", "plugin_uuid", "title", "created_at", "updated_at"],
} as const;
const message = {
  type: "object", properties: { code: { type: "string" }, file: { type: "string" }, line: { type: "number" }, text: { type: "string" } }, required: ["code", "text"],
} as const;
const warning = {
  anyOf: [message, {
    type: "object", properties: { ...message.properties, path: { type: "string" }, message: OWNED_TEXT_REF_SCHEMA }, required: ["code", "file", "path", "message"],
  }],
} as const;
const settingsView = {
  type: "object",
  properties: { settings: { type: "object" }, updated_at: { type: ["string", "null"] }, effective: { type: "object" }, prompt: { type: "string" } },
  required: ["settings", "updated_at", "effective", "prompt"],
} as const;
const buildUuid = { type: "object", properties: { build_uuid: { type: "string", minLength: 1 } }, required: ["build_uuid"] } as const;

const EVERY_CALLER: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
/**
 * The user decided (12-03) that the Assistant, workflows and external AI tools may delete a draft, asking the person first each time. Today
 * only the Assistant's own round asks before a destructive action: a workflow step runs it at once, and an MCP or gateway client (an
 * `agent:` one too) holds every permission-free system action without any grant and runs it at once. So deleting stays the person's until
 * the unified ask before destructive actions lands (113-3 P3, `check()` step 5); then it opens to every caller and this list goes.
 */
const PERSON_ONLY: readonly ActionAudience[] = ["user"];

/**
 * A Home-wide action whose input type is read from its schema; only the output is written by hand. Its shape says what calling it does
 * (113-3 W1-d): reading the drafts is a query; creating a draft and building it write this Home's own files (the build only replaces the
 * draft's own build folder, nothing leaves the Home); deleting a draft removes the person's work with no way to get it back.
 */
const define = <Output>(audiences = EVERY_CALLER, scheduling?: ActionMetadata["scheduling"]) => <const Input extends Record<string, unknown>>(id: string, shape: ActionShape, title: string,
  description: string, input: Input, output: Record<string, unknown>): ActionDefinition<InferActionInput<Input>, Output> =>
  createActionDefinition<InferActionInput<Input>, Output>(id, shape, {
    title, description, scope: "home", audiences, permissions: [], subject_kinds: [],
    input_schema: input, output_schema: output, ...(scheduling ? { scheduling } : {}),
  }, 1);

export const pluginStudioActions = {
  create: define<{ draft: StudioDraft }>()("plugin_builder.drafts.create", "local_write", "新建插件草稿",
    "为本人新建一份插件草稿，草稿属于个人、不属于项目；插件的唯一 ID 在新建时确定。",
    { type: "object", properties: { title: { type: "string", minLength: 1, pattern: "\\S" } }, required: ["title"] },
    { type: "object", properties: { draft }, required: ["draft"] }),
  list: define<{ drafts: StudioDraft[] }>()("plugin_builder.drafts.list", "query", "列出插件草稿",
    "列出本人的插件草稿，最近改动的在前。",
    { type: "object", properties: {} }, { type: "object", properties: { drafts: { type: "array", items: draft } }, required: ["drafts"] }),
  get: define<{ draft: StudioDraft }>()("plugin_builder.drafts.get", "query", "读取插件草稿",
    "按草稿 ID 读取一份插件草稿。", buildUuid, { type: "object", properties: { draft }, required: ["draft"] }),
  delete: define<{ removed: boolean }>(PERSON_ONLY)("plugin_builder.drafts.delete", "destructive", "删除插件草稿",
    "删除本人的一份插件草稿；已经不在的草稿返回 removed: false。",
    buildUuid, { type: "object", properties: { removed: { type: "boolean" } }, required: ["removed"] }),
  // Building waits on esbuild; it runs beside other calls and commits its output only after `beforeEffect` (cancel, revoke: nothing is swapped in).
  build: define<StudioBuildResult>(EVERY_CALLER, "concurrent")("plugin_builder.build", "local_write", "构建插件草稿",
    "用 esbuild 把草稿打包到草稿旁边的构建目录，返回产物与错误、提示；草稿里声明的脚本从不执行。",
    buildUuid, { type: "object", properties: {
      ok: { type: "boolean" }, outputs: { type: "array", items: { type: "string" } },
      errors: { type: "array", items: message }, warnings: { type: "array", items: warning },
    }, required: ["ok", "outputs", "errors", "warnings"] }),
  // Advanced Settings (pillar two): read with what they come to for a role and the prompt section they give, so nothing about the
  // guidance the Agent works by is hidden; saving takes any shape and takes effect on the next round, nothing is refused.
  settingsGet: define<StudioSettingsView>()("plugin_builder.settings.get", "query", "读取创作台高级设置",
    "读取本人的创作台高级设置、对某个角色生效的开发标准，以及注入给创作助理的提示词段。",
    { type: "object", properties: { role_id: { type: "string" } } }, settingsView),
  settingsSave: define<StudioSettingsView>()("plugin_builder.settings.save", "local_write", "保存创作台高级设置",
    "整份保存本人的创作台高级设置（开关、档位、改写的标准与自己追加的规则），下一轮起生效；都是软指引，不拦任何构建或安装。",
    { type: "object", properties: { settings: { type: "object" } }, required: ["settings"] }, settingsView),
  settingsReset: define<StudioSettingsView>()("plugin_builder.settings.reset", "local_write", "恢复默认创作标准",
    "把本人的创作台高级设置恢复为内置的开发标准。", { type: "object", properties: {} }, settingsView),
} as const;

/** What the settings actions return. */
export interface StudioSettingsView {
  readonly settings: PluginStudioAdvancedSettings;
  readonly updated_at: string | null;
  readonly effective: EffectiveStudioSettings;
  readonly prompt: string;
}

/** The Studio's provider for one Home. */
export function pluginStudioActionProvider(home: string, personalPartitionRoot: () => string): ActionProviderRegistration {
  const drafts = new StudioDrafts(home, personalPartitionRoot);
  const settings = new StudioSettingsStore(home);
  const view = (saved: { settings: PluginStudioAdvancedSettings; updated_at: string | null }, roleId?: string): StudioSettingsView =>
    ({ ...saved, effective: effectiveStudioSettings(saved.settings, roleId), prompt: renderStudioStandardsPrompt(saved.settings, roleId) });
  const bound = [
    defineAction(pluginStudioActions.create, async (caller, input) => {
      caller.signal?.throwIfAborted();
      return { draft: await drafts.create(input.title) };
    }),
    defineAction(pluginStudioActions.list, () => ({ drafts: drafts.list() })),
    defineAction(pluginStudioActions.get, (_caller, input) => ({ draft: drafts.get(input.build_uuid) })),
    defineAction(pluginStudioActions.delete, (caller, input) => {
      caller.signal?.throwIfAborted();
      return drafts.remove(input.build_uuid);
    }),
    defineAction(pluginStudioActions.build, async (caller, input) => {
      caller.signal?.throwIfAborted();
      const result = await drafts.build(input.build_uuid, { signal: caller.signal, beforeEffect: caller.beforeEffect });
      // Keep the reference in build-result.json; resolve it for the person reading this action's response.
      return { ...result, warnings: result.warnings.map(item => {
        if (!("message" in item)) return item;
        try { return { ...item, text: say.text(item.message, { locale: caller.locale ?? null }) }; }
        catch { return item; } // Headless authors can resolve the same reference with their own language pack.
      }) };
    }),
    defineAction(pluginStudioActions.settingsGet, (_caller, input) => view(settings.read(), input.role_id)),
    defineAction(pluginStudioActions.settingsSave, (caller, input) => {
      caller.signal?.throwIfAborted();
      return view(settings.save(input.settings as PluginStudioAdvancedSettings));
    }),
    defineAction(pluginStudioActions.settingsReset, caller => {
      caller.signal?.throwIfAborted();
      settings.reset();
      return view(settings.read());
    }),
  ];
  return {
    provider: { provider_id: PLUGIN_STUDIO_PROVIDER_ID, title: "插件创作台", title_text: { owner: "workbench", key: "workbench.provider.plugin-studio" }, kind: "system" },
    definitions: bound.map(item => item.definition as ActionDefinition),
    handlers: bound.map(item => item.handler),
  };
}
