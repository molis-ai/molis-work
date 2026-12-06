import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  PLUGIN_ATTENTION_READ_PERMISSION, PLUGIN_ATTENTION_WRITE_PERMISSION, PLUGIN_CONTEXT_LEDGER_READ_PERMISSION, PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION,
  type PluginAttentionClient, type PluginAttentionEntriesWriter, type PluginContextLedgerClient, type PluginContextLedgerWriter, type PluginDatabase, type PluginInstanceRecord,
  type PluginManifest, type PluginProjectDatabase, type PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertAttentionTransition, attentionErrors, type AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { createContextLedger, contextEdgeQueryKeys } from "@molis-ai/molis-work-module-context-ledger";
import { AttentionDispositions, AttentionModule, attentionContentDigest, type AttentionSqliteDatabase } from "@molis-ai/molis-work-module-attention-resumption";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, pluginInvocationReadOnly, pluginSceneEffectPassed } from "@molis-ai/molis-work-plugin-runtime";
import type { ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import type { ContextEdge } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type { LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { pageCaller, assertAttentionEntryInput } from "@molis-ai/molis-work-plugin-sdk";
import { pluginNamespace } from "./plugin-namespace.js";
import { joinPluginTransaction } from "./plugin-transaction.js";
import { attentionChanged } from "./attention-changes.js";
import { attentionReader } from "./attention-reader.js";
import type { PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";

/**
 * What the Host gives `services.attention` and `services.contextLedger` of one installation (PG-087, PG-094 S9-0b): the project and the
 * actor its plugins run as, the Host's own connection to the project's library (the one the plugin's write transaction runs on, so a
 * row joins the plugin's own rows), and the storage package's journal for the events an Inbox entry writes.
 */
export interface PluginProjectServicePorts {
  readonly project_id: string;
  readonly actor_id: string;
  readonly connection: object | undefined;
  readonly journal: LocalSqliteJournal | undefined;
  /** When the plugin keeps its own partition library with `context_edges`, reads and writes use these connections instead of the shared project DB. */
  readonly contextLedger?: { readonly reader: ContextLedgerDatabase; readonly writer: ContextLedgerDatabase };
}

export type Scope = ReturnType<typeof currentPluginInvocation>;

export interface Gate {
  /** Whether the installation is still the running one and holds `permission`; the caller of an action, when there is one, is current. */
  read(permission: string): Scope;
  /** The same, and a write: only inside this project's writable, concurrent action (or kept job) that itself declares `permission`, or a writable callback of a scene that declares it and whose `beforeEffect` returned. */
  write(permission: string): NonNullable<Scope>;
}

/** The questions both services ask before every call, so a stopped, revoked, cancelled or read-only call reaches neither table; `services.judgments` asks the same ones (S-90). */
export function gateFor(context: PluginStartContext, projectId: string, assertActive: () => void, record: () => PluginInstanceRecord | null): Gate {
  const generation = record()?.installation_generation;
  const holding = (permission: string) => {
    assertActive(); context.requireGrant(permission);
    const current = record();
    if (!generation || current?.installation_generation !== generation || current.state !== "running") {
      throw new ActionError("actions.forbidden", "所属安装已停止或撤权");
    }
  };
  return {
    read(permission) {
      holding(permission);
      const scope = currentPluginInvocation();
      if (scope && scope.caller.project_id !== projectId) throw new ActionError("actions.forbidden", "调用不属于这个项目");
      assertCapturedPluginActionCurrent(scope, context);
      return scope;
    },
    write(permission) {
      holding(permission);
      const scope = currentPluginInvocation();
      if (!scope || scope.caller.project_id !== projectId || pluginInvocationReadOnly(scope)) {
        throw new ActionError("actions.forbidden", "写入需要当前项目中的可写插件调用");
      }
      assertCapturedPluginActionCurrent(scope, context);
      // A scene callback writes (user decision 2026-10-26, S-88) when the scene itself declares the permission and the callback's own
      // `beforeEffect` already returned; a read-only callback was refused above, and any other scene or a scene without the permission stays refused.
      if ("scene" in scope) {
        if (!scope.scene.permissions.includes(permission)) throw new ActionError("actions.forbidden", "写入需要场景自己声明了这项权限");
        if (!pluginSceneEffectPassed(scope)) throw new ActionError("actions.forbidden", "场景回调写入前要先等 beforeEffect 通过");
      } else if ("definition" in scope && (scope.definition.action.scheduling !== "concurrent" || !scope.definition.action.permissions.includes(permission))
        || "job" in scope && !scope.caller.permissions.includes(permission)) throw new ActionError("actions.forbidden", "写入需要声明了这项权限的可等待并行动作");
      return scope;
    },
  };
}

/** The actor of a row: the original caller's recorded author or the caller, as the journal's rule (S-63) has it. */
const actorOf = (scope: Scope, fallback: string) => scope ? scope.caller.audit_actor_id ?? scope.caller.actor_id : fallback;

/**
 * `services.attention` (batch 113 item 20). Reads need `attention:read` and go through the one merged reader (`attention-reader.ts`):
 * every owner's entries, read from where the owner keeps them, a page at a time. `setStatus` is the person's handling: it needs
 * `attention:write` in a writable concurrent call and waits for that call's `beforeEffect` (a scene callback's has already returned) before it
 * writes, checking the call again right after; it writes only the platform's `attention_dispositions` with the
 * call's actor and the platform clock, and never touches the owner's row. `join` is the shared-library owner's write into the
 * platform's `attention_entries`; it goes with that table in the Goals-move PR.
 */
export function pluginAttentionFor(manifest: PluginManifest, context: PluginStartContext, database: PluginProjectDatabase | undefined, ports: PluginProjectServicePorts,
  home: string | undefined, assertActive: () => void, record: () => PluginInstanceRecord | null): PluginAttentionClient | undefined {
  const connection = ports.connection;
  // Given to every enabled plugin, declared or not; each use asks the permission service (batch 113 P3, 统筹口径二十四).
  if (!connection || !("prepare" in connection) || typeof connection.prepare !== "function") return undefined;
  const main = connection as AttentionSqliteDatabase & PluginRuntimeDatabase;
  const projectId = ports.project_id, gate = gateFor(context, projectId, assertActive, record);
  const reading = (list = "all") => {
    const scope = gate.read(PLUGIN_ATTENTION_READ_PERMISSION);
    return attentionReader(main, home, projectId, scope ? pageCaller(scope.caller) : ports.actor_id, [manifest.plugin_uuid, context.install_id, list]);
  };
  const client: PluginAttentionClient = {
    list: page => reading().page(page),
    get: entry => reading().get(entry),
    listWaiting: page => { const reader = reading("waiting"); return reader.page(page, reader.waiting); },
    getWaiting: entry => reading().getWaiting(entry),
    findActiveForSubject: subject => reading().findActiveForSubject(subject),
    findForSubject: subject => reading().findForSubject(subject),
    setStatus: async (entry, status, seenRevision) => {
      const scope = gate.write(PLUGIN_ATTENTION_WRITE_PERMISSION);
      if (!Number.isSafeInteger(seenRevision) || seenRevision < 1) throw new ActionError("actions.input_invalid", "处理所对应的修订号要是正整数");
      // A call stopped, revoked or cancelled while it waited writes nothing (S-18): its `beforeEffect`, then the same checks again.
      if ("definition" in scope) { await scope.caller.beforeEffect(); gate.write(PLUGIN_ATTENTION_WRITE_PERMISSION); }
      const reader = attentionReader(main, home, projectId);
      const current = reader.get(entry);
      if (current.status === status) return current;
      assertAttentionTransition(current.status, status);
      // What the person saw is never past what the owner has written: a revision from the future is the one in effect now.
      const seen = Math.min(seenRevision, current.revision);
      new AttentionDispositions(main).record(projectId, current.owner_plugin_uuid, current.entry_id, {
        status, seen_revision: seen, seen_incarnation: current.incarnation, content_digest: attentionContentDigest({ ...current, status: current.owner_status }),
        by: actorOf(scope, ports.actor_id), at: new Date().toISOString(),
      });
      attentionChanged(projectId);
      return reader.get(entry);
    },
  };
  const join = sharedLibraryJoin(manifest, database, main, ports, gate);
  return Object.freeze<PluginAttentionClient>(join ? { ...client, join } : client);
}

/**
 * The shared-library path (deleted by the Goals-move PR): an owner with `databases.project` writes its entries into the platform's `attention_entries` inside its project transaction,
 * each change also an event in the project journal. Deleted with that table by the Goals-move PR (batch 113 item 20).
 */
function sharedLibraryJoin(manifest: PluginManifest, database: PluginProjectDatabase | undefined, main: AttentionSqliteDatabase, ports: PluginProjectServicePorts, gate: Gate):
  PluginAttentionClient["join"] {
  if (!database || !manifest.databases?.project || !manifest.attention?.subjects.length || typeof main.transaction !== "function") return undefined;
  const projectId = ports.project_id, owner = manifest.plugin_uuid, subjects = manifest.attention.subjects;
  let actor = ports.actor_id;
  const attention = new AttentionModule(main, { exists: () => true }, { eventSink: event => {
    if (!ports.journal) throw new ActionError("actions.service_unavailable", "这个项目库没有日志");
    ports.journal.appendEvent({ eventId: `event-${randomUUID()}`, projectId: event.project_id, actorId: actor, objectType: "attention_entry", objectId: event.entry_id,
      type: event.type, reason: event.reason, payload: event.payload, at: event.at });
  } });
  const declares = (subjectType: string, reason?: string) => {
    const declaredType = subjects.find(item => item.type === subjectType);
    if (!declaredType) throw new ActionError("actions.forbidden", "插件没有在 Manifest 里声明这种对象");
    if (reason !== undefined && !declaredType.reasons.some(item => item.id === reason)) throw new ActionError("actions.forbidden", "插件没有为这种对象声明这个原因");
  };
  const own = (entryId: string) => {
    if (attention.query.get(projectId, entryId).owner_plugin_uuid !== owner) throw attentionErrors.entry_not_found("Inbox Entry 不存在");
  };
  return (transaction, write) => joinPluginTransaction(database, transaction, (_afterCommit, live) => {
    const permit = () => { live(); actor = actorOf(gate.write(PLUGIN_ATTENTION_WRITE_PERMISSION), ports.actor_id); };
    permit();
    return write(Object.freeze<PluginAttentionEntriesWriter<AttentionEntryRecord>>({
      create: input => {
        permit(); assertAttentionEntryInput(input); declares(input.subject_type, input.reason);
        if (input.entry_id !== undefined) {
          const taken = attention.query.findForSubject(projectId, input.subject_type, input.subject_id, owner).find(entry => entry.reason === input.reason);
          if (!taken || taken.entry_id !== input.entry_id) assertEntryIdFree(attention, projectId, input.entry_id);
        }
        return attention.commands.create({ ...input, owner_plugin_uuid: owner, project_id: projectId });
      },
      setStatus: (entryId, status, expectedRevision) => { permit(); own(entryId); return attention.commands.setStatus(projectId, entryId, status, expectedRevision); },
      deleteSubject: (subjectType, subjectId) => { permit(); declares(subjectType); return attention.commands.deleteSubject(projectId, subjectType, subjectId, owner); },
    }));
  });
}

function assertEntryIdFree(attention: AttentionModule, projectId: string, entryId: string): void {
  try { attention.query.get(projectId, entryId); }
  catch (error) { if (error instanceof ActionError && error.code === "attention.entry_not_found") return; throw error; }
  throw new ActionError("actions.forbidden", "条目 ID 已用于另一个对象");
}

/**
 * `services.contextLedger`: this project's reference edges. Reads need `context-ledger:read`, writes `context-ledger:write` and join the
 * plugin's current project transaction with the same questions as `services.attention`. The scope is always this project and the actor
 * of an edge is the one the call runs for; a plugin names neither. The key of an edge is stored as `<plugin_id>:<key>`
 * (`plugin-namespace.ts`): a plugin passes and reads back its own bare keys, can reach only its own edges, and a list shows its own
 * edges only. What an edge refers to is any object of the project; the key is what says the edge is the plugin's. An edge written
 * before this, whose key has no plugin id, belongs to no plugin until the names maintenance (S9-2) puts its owner's id on it.
 */
export function pluginContextLedgerFor(manifest: PluginManifest, context: PluginStartContext, database: PluginDatabase | undefined, ports: PluginProjectServicePorts,
  assertActive: () => void, record: () => PluginInstanceRecord | null): PluginContextLedgerClient | undefined {
  const own = ports.contextLedger;
  const fallback = ports.connection;
  const readerDb = own?.reader ?? (fallback && "transaction" in fallback && typeof fallback.transaction === "function" ? fallback as ContextLedgerDatabase : undefined);
  const writerDb = own?.writer ?? readerDb;
  if (!database || !readerDb || !writerDb) return undefined;
  const projectId = ports.project_id, gate = gateFor(context, projectId, assertActive, record), names = pluginNamespace(manifest.plugin_uuid);
  // An empty key stays empty, so the ledger's own refusal of it still applies.
  const named = (key: string) => key === "" ? key : names.named(key);
  const bare = (edge: ContextEdge): ContextEdge => ({ ...edge, key: names.bare(edge.key) });
  const bareOrNull = (edge: ContextEdge | null) => edge === null ? null : bare(edge);
  const authorize = (access: { readonly scope: { readonly kind: string; readonly id: string } }) => access.scope.kind === "personal" && access.scope.id === projectId;
  const readerLedger = createContextLedger(readerDb, { authorize, initializeSchema: false });
  const writerLedger = writerDb === readerDb ? readerLedger : createContextLedger(writerDb, { authorize, initializeSchema: false });
  const access = (scope: Scope) => ({ actor_id: actorOf(scope, ports.actor_id), scope: { kind: "personal" as const, id: projectId } });
  return Object.freeze<PluginContextLedgerClient>({
    get: key => bareOrNull(readerLedger.query.get(access(gate.read(PLUGIN_CONTEXT_LEDGER_READ_PERMISSION)), named(key))),
    list: query => readerLedger.query.list(access(gate.read(PLUGIN_CONTEXT_LEDGER_READ_PERMISSION)), query?.keys === undefined ? query : { ...query, keys: contextEdgeQueryKeys(query.keys)!.map(named) }).filter(edge => names.owns(edge.key)).map(bare),
    history: key => readerLedger.query.history(access(gate.read(PLUGIN_CONTEXT_LEDGER_READ_PERMISSION)), named(key)).map(bare),
    join: (transaction, write) => joinPluginTransaction(database, transaction, (_afterCommit, live) => {
      const permit = () => { live(); return access(gate.write(PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION)); };
      permit();
      return write(Object.freeze<PluginContextLedgerWriter>({
        put: input => bare(writerLedger.commands.put(permit(), { ...input, key: named(input.key) })),
        remove: (key, cause, recordedAt) => bareOrNull(writerLedger.commands.remove(permit(), named(key), cause, recordedAt)),
      }));
    }),
  });
}
