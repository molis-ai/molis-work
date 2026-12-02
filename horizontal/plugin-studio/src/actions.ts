import type { ActionAudience, ActionDefinition, ActionMetadata, ActionProviderRegistration, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { createActionDefinition, defineAction } from "@molis-ai/molis-work-plugin-sdk";
import type { StudioBuildResult } from "./build.js";
import { StudioDrafts, type StudioDraft } from "./drafts.js";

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
const buildUuid = { type: "object", properties: { build_uuid: { type: "string", minLength: 1 } }, required: ["build_uuid"] } as const;

const EVERY_CALLER: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
/** Deleting a draft removes the person's work for good, and nothing yet tells an Agent's, workflow's or MCP's call to it apart from a
 * reversible one (the effect declarations of batch 113-3 W1-d); until they do, only the person deletes. */
const PERSON_ONLY: readonly ActionAudience[] = ["user"];

/**
 * A Home-wide action whose input type is read from its schema; only the output is written by hand. Each states its effect (113-3 W1-d):
 * reading the drafts reads; creating a draft and building it write this Home's own files (the build only replaces the draft's own build
 * folder, nothing leaves the Home); deleting a draft removes the person's work with no way to get it back.
 */
const define = <Output>(effect: NonNullable<ActionMetadata["effect"]>, audiences = EVERY_CALLER, scheduling?: ActionMetadata["scheduling"]) => <const Input extends Record<string, unknown>>(id: string, operation: ActionDefinition["operation"], title: string,
  description: string, input: Input, output: Record<string, unknown>): ActionDefinition<InferActionInput<Input>, Output> =>
  createActionDefinition<InferActionInput<Input>, Output>(id, operation, {
    title, description, scope: "home", effect, audiences, permissions: [], subject_kinds: [],
    input_schema: input, output_schema: output, ...(scheduling ? { scheduling } : {}),
  }, 1);

export const pluginStudioActions = {
  create: define<{ draft: StudioDraft }>("write")("plugin_builder.drafts.create", "command", "新建插件草稿",
    "为本人新建一份插件草稿，草稿属于个人、不属于项目；插件的唯一 ID 在新建时确定。",
    { type: "object", properties: { title: { type: "string", minLength: 1, pattern: "\\S" } }, required: ["title"] },
    { type: "object", properties: { draft }, required: ["draft"] }),
  list: define<{ drafts: StudioDraft[] }>("read")("plugin_builder.drafts.list", "query", "列出插件草稿",
    "列出本人的插件草稿，最近改动的在前。",
    { type: "object", properties: {} }, { type: "object", properties: { drafts: { type: "array", items: draft } }, required: ["drafts"] }),
  get: define<{ draft: StudioDraft }>("read")("plugin_builder.drafts.get", "query", "读取插件草稿",
    "按草稿 ID 读取一份插件草稿。", buildUuid, { type: "object", properties: { draft }, required: ["draft"] }),
  delete: define<{ removed: boolean }>("irreversible", PERSON_ONLY)("plugin_builder.drafts.delete", "command", "删除插件草稿",
    "删除本人的一份插件草稿；已经不在的草稿返回 removed: false。",
    buildUuid, { type: "object", properties: { removed: { type: "boolean" } }, required: ["removed"] }),
  // Building waits on esbuild; it runs beside other calls and commits its output only after `beforeEffect` (cancel, revoke: nothing is swapped in).
  build: define<StudioBuildResult>("write", EVERY_CALLER, "concurrent")("plugin_builder.build", "command", "构建插件草稿",
    "用 esbuild 把草稿打包到草稿旁边的构建目录，返回产物与错误、提示；草稿里声明的脚本从不执行。",
    buildUuid, { type: "object", properties: {
      ok: { type: "boolean" }, outputs: { type: "array", items: { type: "string" } },
      errors: { type: "array", items: message }, warnings: { type: "array", items: message },
    }, required: ["ok", "outputs", "errors", "warnings"] }),
} as const;

/** The Studio's provider for one Home. */
export function pluginStudioActionProvider(home: string, personalPartitionRoot: () => string): ActionProviderRegistration {
  const drafts = new StudioDrafts(home, personalPartitionRoot);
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
    defineAction(pluginStudioActions.build, (caller, input) => {
      caller.signal?.throwIfAborted();
      return drafts.build(input.build_uuid, { signal: caller.signal, beforeEffect: caller.beforeEffect });
    }),
  ];
  return {
    provider: { provider_id: PLUGIN_STUDIO_PROVIDER_ID, title: "插件创作台", kind: "system" },
    definitions: bound.map(item => item.definition as ActionDefinition),
    handlers: bound.map(item => item.handler),
  };
}
