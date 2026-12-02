import type { ActionAudience, ActionDefinition, ActionProviderRegistration, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { createActionDefinition, defineAction } from "@molis-ai/molis-work-plugin-sdk";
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
const buildUuid = { type: "object", properties: { build_uuid: { type: "string", minLength: 1 } }, required: ["build_uuid"] } as const;

const EVERY_CALLER: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
/** Deleting a draft removes the person's work for good, and nothing yet tells an Agent's, workflow's or MCP's call to it apart from a
 * reversible one (the effect declarations of batch 113-3 W1-d); until they do, only the person deletes. */
const PERSON_ONLY: readonly ActionAudience[] = ["user"];

/** A Home-wide action whose input type is read from its schema; only the output is written by hand. */
const define = <Output>(audiences = EVERY_CALLER) => <const Input extends Record<string, unknown>>(id: string, operation: ActionDefinition["operation"], title: string,
  description: string, input: Input, output: Record<string, unknown>): ActionDefinition<InferActionInput<Input>, Output> =>
  createActionDefinition<InferActionInput<Input>, Output>(id, operation, {
    title, description, scope: "home", audiences, permissions: [], subject_kinds: [],
    input_schema: input, output_schema: output,
  }, 1);

export const pluginStudioActions = {
  create: define<{ draft: StudioDraft }>()("plugin_builder.drafts.create", "command", "新建插件草稿",
    "为本人新建一份插件草稿，草稿属于个人、不属于项目；插件的唯一 ID 在新建时确定。",
    { type: "object", properties: { title: { type: "string", minLength: 1, pattern: "\\S" } }, required: ["title"] },
    { type: "object", properties: { draft }, required: ["draft"] }),
  list: define<{ drafts: StudioDraft[] }>()("plugin_builder.drafts.list", "query", "列出插件草稿",
    "列出本人的插件草稿，最近改动的在前。",
    { type: "object", properties: {} }, { type: "object", properties: { drafts: { type: "array", items: draft } }, required: ["drafts"] }),
  get: define<{ draft: StudioDraft }>()("plugin_builder.drafts.get", "query", "读取插件草稿",
    "按草稿 ID 读取一份插件草稿。", buildUuid, { type: "object", properties: { draft }, required: ["draft"] }),
  delete: define<{ removed: boolean }>(PERSON_ONLY)("plugin_builder.drafts.delete", "command", "删除插件草稿",
    "删除本人的一份插件草稿；已经不在的草稿返回 removed: false。",
    buildUuid, { type: "object", properties: { removed: { type: "boolean" } }, required: ["removed"] }),
} as const;

/** The Studio's provider for one Home. */
export function pluginStudioActionProvider(home: string): ActionProviderRegistration {
  const drafts = new StudioDrafts(home);
  const bound = [
    defineAction(pluginStudioActions.create, (caller, input) => {
      caller.signal?.throwIfAborted();
      return { draft: drafts.create(input.title) };
    }),
    defineAction(pluginStudioActions.list, () => ({ drafts: drafts.list() })),
    defineAction(pluginStudioActions.get, (_caller, input) => ({ draft: drafts.get(input.build_uuid) })),
    defineAction(pluginStudioActions.delete, (caller, input) => {
      caller.signal?.throwIfAborted();
      return drafts.remove(input.build_uuid);
    }),
  ];
  return {
    provider: { provider_id: PLUGIN_STUDIO_PROVIDER_ID, title: "插件创作台", kind: "system" },
    definitions: bound.map(item => item.definition as ActionDefinition),
    handlers: bound.map(item => item.handler),
  };
}
