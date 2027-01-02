import { inputSchemaFor, type DeepReadonly, type InferActionInput } from "./action-types-meta.js";
import type { ActionDefinition } from "./actions.js";
import { objectSchema as object } from "./shared-helpers.js";
import type { TextRef } from "./ui-surface-types.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES, type PageRequest } from "./refresh.js";

/*
 * What the person is working on, for the plugins that work for them (62-4B-2c, the user's decision of 2026-12-20): the context column of the
 * action directory. A call into a plugin carries none of it; a plugin that needs an item calls its action from inside the call it is running.
 *
 * Every plugin may read every item until the person turns this off, for that plugin or for all of them. The switch is the permission
 * service's own (`service:context:<item>`), so nothing here decides who may read. An item outside this table is never handed to a plugin.
 */

const text = { type: "string" } as const;
const nullableText = { type: ["string", "null"] } as const;
const nullable = <const S extends object>(schema: S) => ({ oneOf: [schema, { type: "null" }] } as const);
const pageOf = <const S extends object>(item: S) => object({ items: { type: "array", items: item }, next_cursor: NEXT_CURSOR_SCHEMA });
const item = <const S extends object>(title: string, title_text: TextRef, description: string, value: S, paged = false) => ({ title, title_text, description, value, paged } as const);

export const PLUGIN_CONTEXT_ITEMS = {
  message: item("Read the person's message", { key: "workbench.plugin-context.message" }, "Read what the person typed for this turn, exactly as written.",
    object({ text, occurred_at: text })),
  conversation: item("Read the earlier conversation", { key: "workbench.plugin-context.conversation" }, "Read what was said in this conversation before this turn, newest first. A message that is not recorded as the person's own words is left out.",
    pageOf(object({ from: { enum: ["person", "assistant"] }, text })), true),
  files: item("Read the turn's files", { key: "workbench.plugin-context.files" }, "Read the files the person attached to this turn. A picture has no text. When truncated is true the text is only part of the file, or null when this turn does not hold it.",
    pageOf(object({ id: text, title: text, media_type: nullableText, text: nullableText, truncated: { type: "boolean" } })), true),
  materials: item("Read the turn's materials", { key: "workbench.plugin-context.materials" }, "Read the notes, pages and other objects the person brought into this turn. When truncated is true the text is only part of the object, or null when this turn does not hold it.",
    pageOf(object({ id: text, title: text, subject: nullable(object({ kind: text, id: text })), text: nullableText, truncated: { type: "boolean" } })), true),
  skills: item("Read the named Skills", { key: "workbench.plugin-context.skills" }, "Read which Skills the person named for this turn.",
    object({ skills: { type: "array", items: object({ plugin_uuid: text, skill_id: text }) } })),
  page: item("Read the current page", { key: "workbench.plugin-context.page" }, "Read which page the person is on.",
    object({ url: nullableText, title: nullableText, provenance: { enum: ["host_snapshot", "client_reported"] } })),
  selection: item("Read the selected text", { key: "workbench.plugin-context.selection" }, "Read the text the person has selected. It is a draft when unsaved is true.",
    object({ text, truncated: { type: "boolean" }, unsaved: { type: "boolean" } })),
  object: item("Read the open object", { key: "workbench.plugin-context.object" }, "Read which object the person has open and where the cursor is in it.",
    object({ kind: text, id: text, title: nullableText, unsaved: { type: "boolean" },
      cursor: nullable(object({ position: { enum: ["cursor", "selection", "end", "object"] }, heading_path: { type: "array", items: text }, before: text, after: text })) })),
  work: item("Read the work being done", { key: "workbench.plugin-context.work" }, "Read the name of the work this turn is for, as the workbench shows it: the person's first words until it is named.",
    object({ title: text, subject: nullable(object({ provider_id: text, kind: text, id: text })) })),
  role: item("Read the turn's role", { key: "workbench.plugin-context.role" }, "Read the role the AI works as in this turn.",
    object({ title: text, instructions: text })),
  workspace: item("Read the working folder", { key: "workbench.plugin-context.workspace" }, "Read which folder this turn works in.",
    object({ name: text, path: text })),
  plan: item("Read the plan and acceptance", { key: "workbench.plugin-context.plan" }, "Read the confirmed steps of this turn and what it is accepted against.",
    object({ title: nullableText, acceptance: nullableText, steps: { type: "array", items: object({ id: text, title: text, acceptance: nullableText }) } })),
} as const;

export type PluginContextItem = keyof typeof PLUGIN_CONTEXT_ITEMS;
export type PluginContextValue<K extends PluginContextItem> = DeepReadonly<InferActionInput<(typeof PLUGIN_CONTEXT_ITEMS)[K]["value"]>>;
export const PLUGIN_CONTEXT_ITEM_IDS = Object.freeze(Object.keys(PLUGIN_CONTEXT_ITEMS) as PluginContextItem[]);

/** What says nothing about the person's words or work: the turn's model, reply language and time zone. No switch. */
export interface PluginTurnFacts {
  readonly model_id: string | null;
  readonly reply_language: string | null;
  readonly time_zone: string;
}

/** Reads one item now. `page` and `reader` (who asks, for the page cursor) matter only to the items that come in pages. */
export type PluginContextRead<K extends PluginContextItem> = (page: PageRequest, reader: string) => PluginContextValue<K> | null | Promise<PluginContextValue<K> | null>;
/**
 * The Host's side of one call: how each item is read, by whoever owns it (the Agent host for its rounds, the Assistant for its own, a page
 * entry for the page). An absent reader means the item does not exist here. It is never handed to plugin code (`ActionCallContext.context_reader`).
 */
export type PluginContextReader = { readonly [K in PluginContextItem]?: PluginContextRead<K> } & { readonly turn?: () => PluginTurnFacts | Promise<PluginTurnFacts> };

export const PLUGIN_CONTEXT_PROVIDER_ID = "system.context";
/** The permission one item is read with; the Host's service table makes it an ordinary read. */
export const pluginContextPermission = (id: PluginContextItem) => `context:${id}` as const;
export const pluginContextCapability = (id: PluginContextItem) => `context.${id}.read` as const;

type ContextAction<K extends PluginContextItem> = ActionDefinition<PageRequest, { value: PluginContextValue<K> | null }>;
const read = { kind: "query", effect: "read", scope: "home", audiences: ["plugin"], subject_kinds: [] } as const;

/** One directory entry per item. `value` is null when there is no such thing here: outside a turn, or a turn without it. */
export const pluginContextActions = Object.freeze(Object.fromEntries(PLUGIN_CONTEXT_ITEM_IDS.map(id => {
  const { title, title_text, description, value, paged } = PLUGIN_CONTEXT_ITEMS[id];
  return [id, { capability_id: pluginContextCapability(id), operation: "query",
    action: { ...read, title, title_text, description, permissions: [pluginContextPermission(id)],
      input_schema: object(paged ? PAGE_REQUEST_PROPERTIES : {}, []), output_schema: object({ value: nullable(value) }) } }];
}))) as unknown as { readonly [K in PluginContextItem]: ContextAction<K> };

export const pluginTurnAction = { capability_id: "context.turn.read", operation: "query",
  action: { ...read, title: "Read the turn's settings", title_text: { key: "workbench.plugin-context.turn" }, description: "Read the model, reply language and time zone of this turn.", permissions: [],
    input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
    output_schema: object({ value: nullable(object({ model_id: nullableText, reply_language: nullableText, time_zone: text })) }) },
} as ActionDefinition<Record<string, never>, { value: PluginTurnFacts | null }>;

/**
 * The person's switches (`/api/settings/plugin-context`): for every plugin and for each one; and, for a plugin
 * that asks for it (`agent:side-panel`), whether its AI may use the side panel's browser and the computer.
 */
export interface PluginContextSettings {
  readonly enabled: boolean;
  readonly plugins: readonly { readonly plugin_uuid: string; readonly title: string; readonly enabled: boolean; readonly side_panel?: boolean; readonly history_preview?: import("./plugin-sync.js").PluginSyncCollection["history_preview"] }[];
}
