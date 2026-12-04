import type { ActionCallContext, ActionDefinition, ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ATTENTION_ENTRIES_TABLE, ATTENTION_SYNC_COLLECTION, ATTENTION_TABLE_SQL, PLUGIN_ATTENTION_READ_PERMISSION, PLUGIN_ATTENTION_WRITE_PERMISSION,
  type AttentionPage, type PluginAttentionDeclaration, type PluginAttentionEntryRecord, type PluginDefinition, type PluginSqlValue,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { attentionEntries } from "@molis-ai/molis-work-plugin-sdk";
import { testPluginUuid } from "./plugin-uuids.js";

/**
 * A plugin that keeps its Attention entries in its own library in each partition (batch 113 item 20): `ATTENTION_TABLE_SQL` in its schema,
 * entries written with the SDK's `attentionEntries` inside its own write transaction, and synced between devices with `ATTENTION_SYNC_COLLECTION`.
 * `drop` deletes a subject's entries as the owner does when the object goes; `forge` writes its table past the SDK, as an owner that means harm could.
 */
export function attentionOwnerPlugin(name = "attnowner") {
  const id = testPluginUuid(`com.example.${name}`), read = `${name}:read`, write = `${name}:write`;
  const attention: PluginAttentionDeclaration = {
    subjects: [{ type: "review", object_kind: "review", reasons: [{ id: "needs_decision", attention: "needs_decision" }] }, { type: "note", object_kind: "note", reasons: [{ id: "note" }] }],
    waiting: ["review"],
  } as PluginAttentionDeclaration;
  const permissions = ["storage:private", read, write, PLUGIN_ATTENTION_READ_PERMISSION, PLUGIN_ATTENTION_WRITE_PERMISSION];
  const object = (properties: Record<string, unknown> = {}, required: string[] = []): ActionSchema => ({ type: "object", required, properties });
  const action = <Input, Output>(suffix: string, required: string[], operation: "query" | "command", input: ActionSchema, concurrent = false): ActionDefinition<Input, Output> =>
    ({ capability_id: `${name}.${suffix}`, version: 1, operation, action: { title: suffix, description: "注意事项所有者夹具的动作", scope: "project", permissions: required,
      kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", audiences: ["user"], subject_kinds: [], input_schema: input,
      ...(concurrent ? { scheduling: "concurrent" as const } : {}) } });
  type Raised = { entry: { entry_id: string; revision: number }; created: boolean };
  const raise = action<{ subject_type?: string; subject_id: string; reason?: string; entry_id?: string }, Raised>("raise", [write], "command",
    object({ subject_type: { type: "string" }, subject_id: { type: "string" }, reason: { type: "string" }, entry_id: { type: "string" } }, ["subject_id"]));
  const reraise = action<{ entry_id: string; status: AttentionStatus }, { revision: number }>("reraise", [write], "command",
    object({ entry_id: { type: "string" }, status: { type: "string" } }, ["entry_id", "status"]));
  const forge = action<{ set: string; values?: PluginSqlValue[]; entry_id: string }, number>("forge", [write], "command",
    object({ set: { type: "string" }, values: { type: "array" }, entry_id: { type: "string" } }, ["set", "entry_id"]));
  const list = action<{ waiting?: boolean; page_size?: number; cursor?: string }, AttentionPage<PluginAttentionEntryRecord>>("list", [PLUGIN_ATTENTION_READ_PERMISSION], "query",
    object({ waiting: { type: "boolean" }, page_size: { type: "number" }, cursor: { type: "string" } }));
  const drop = action<{ subject_type: string; subject_id: string }, number>("drop", [write], "command",
    object({ subject_type: { type: "string" }, subject_id: { type: "string" } }, ["subject_type", "subject_id"]));
  const settle = action<{ owner_plugin_uuid: string; entry_id: string; status: AttentionStatus; seen_revision: number }, PluginAttentionEntryRecord>("settle",
    [PLUGIN_ATTENTION_WRITE_PERMISSION], "command",
    object({ owner_plugin_uuid: { type: "string" }, entry_id: { type: "string" }, status: { type: "string" }, seen_revision: { type: "number" } },
      ["owner_plugin_uuid", "entry_id", "status", "seen_revision"]), true);
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: id, version: "1.0.0", name, kind: "app",
      publisher: { publisher_id: "example", signature: `attention-${name}` }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
      permissions: permissions.map(permission => ({ permission, reason: "注意事项所有者夹具的声明授权" })),
      capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      actions: [raise, reraise, forge, drop, list, settle], attention,
      databases: { partition: { store_name: `${name}-lib`, version: 1, schema: ATTENTION_TABLE_SQL, read_permission: read, write_permission: write } },
      sync: { protocol_version: 1, collections: [ATTENTION_SYNC_COLLECTION] },
      upgrade_compatibility: { compatible_from_versions: ["1.0.0"], migratable_from_versions: [] } },
    async start(context) {
      const database = context.services!.database!;
      const write = <T>(caller: ActionCallContext & { beforeEffect(): Promise<void> }, body: Parameters<typeof database.transaction<T>>[1]) =>
        database.transaction(() => caller.beforeEffect(), body);
      return { kind: "app", actions: [
        { ...raise, handle: (caller, input) => write(caller, tx => {
          const { subject_type = "review", subject_id, reason = "needs_decision", entry_id } = input as { subject_type?: string; subject_id: string; reason?: string; entry_id?: string };
          return attentionEntries(tx, attention).create({ subject_type, subject_id, reason, ...entry_id === undefined ? {} : { entry_id } });
        }) },
        { ...reraise, handle: (caller, input) => write(caller, tx => {
          const { entry_id, status } = input as { entry_id: string; status: AttentionStatus };
          return { revision: attentionEntries(tx, attention).setStatus(entry_id, status).revision };
        }) },
        { ...forge, handle: (caller, input) => write(caller, tx => {
          const { set, values = [], entry_id } = input as { set: string; values?: PluginSqlValue[]; entry_id: string };
          return Number(tx.run(`UPDATE ${ATTENTION_ENTRIES_TABLE} SET ${set} WHERE entry_id = ?`, [...values, entry_id]).changes);
        }) },
        { ...drop, handle: (caller, input) => write(caller, tx => {
          const { subject_type, subject_id } = input as { subject_type: string; subject_id: string };
          return attentionEntries(tx, attention).deleteSubject(subject_type, subject_id);
        }) },
        { ...list, handle: (_caller, input) => {
          const { waiting, ...page } = input as { waiting?: boolean; page_size?: number; cursor?: string };
          const service = context.services!.attention!;
          return waiting ? service.listWaiting(page) : service.list(page);
        } },
        { ...settle, handle: (_caller, input) => {
          const { owner_plugin_uuid, entry_id, status, seen_revision } = input as { owner_plugin_uuid: string; entry_id: string; status: AttentionStatus; seen_revision: number };
          return context.services!.attention!.setStatus({ owner_plugin_uuid, entry_id }, status, seen_revision);
        } },
      ] };
    },
  };
  return { id, definition, attention, permissions, raise, reraise, forge, drop, list, settle };
}
