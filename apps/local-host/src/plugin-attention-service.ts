import { assertAttentionTransition } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { ContextEdge } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { callFieldsFor } from "@molis-ai/molis-work-contracts/platform/action-call-fields";
import { ActionError, type ActionCallContext, delegationPersonEntry, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_ATTENTION_READ_PERMISSION, PLUGIN_ATTENTION_WRITE_PERMISSION, PLUGIN_CONTEXT_LEDGER_READ_PERMISSION, PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION, PLUGIN_JUDGMENTS_READ_PERMISSION, PLUGIN_JUDGMENTS_USE_PERMISSION, PLUGIN_JUDGMENTS_WRITE_PERMISSION, type PluginAttentionClient, type PluginContextLedgerClient, type PluginContextLedgerWriter, type PluginDatabase, pluginErrors, type PluginInstanceRecord, type PluginJudgmentInput, type PluginJudgmentsClient, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_EVIDENCE_COLLECT_PERMISSION, type PluginEvidenceClient, type PluginEvidenceRelease } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { attentionContentDigest, AttentionDispositions, type AttentionSqliteDatabase } from "./attention-dispositions.js";
import { contextEdgeQueryKeys, type ContextLedgerDatabase, createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { ruleFunctionKey } from "@molis-ai/molis-work-module-judgment-rules";
import { assertCapturedPluginActionCurrent, awaitPluginEffect, currentPluginAction, currentPluginInvocation, enclosingPluginsOf, inPluginInstance, pluginInvocationReadOnly, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { pageCaller } from "@molis-ai/molis-work-plugin-sdk";
import { createEvidenceContentStore, type EvidenceContentStore, type EvidenceHolder, type EvidenceLedger, openEvidenceLedger, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { attentionChanged } from "./attention-reader.js";
import { attentionReader } from "./attention-reader.js";
import { withFunctionsService } from "./judgment-rules-host.js";
import type { ProjectJudgments } from "./judgment-uses.js";
import { checkedReference } from "./plugin-action-query.js";
import { joinPluginTransaction } from "./plugin-database-client.js";

/**
 * A plugin's names in the project's shared tables (the key of a ledger edge; the journal's event types and operations, which
 * `plugin-project-journal.ts` names the same way) are stored as `<plugin_uuid>:<name>`. The plugin passes and reads back the bare
 * `<name>`; it never sees the namespace and cannot pass it. The id is the installation's own, taken from its Manifest when the
 * service is built and never from an input, so one plugin cannot write, claim or read a name that belongs to another (S-68).
 *
 * The separator is a colon because no owner id (a plugin UUID, or a platform owner such as `system.shelf`) has one, so no owner's
 * namespace can be a prefix of another's; with a dot, an owner `a` would cover the names of an owner `a.b` (BL-506).
 */
export function pluginNamespace(owner: string): { named(name: string): string; bare(name: string): string; owns(name: string): boolean } {
  if (owner.includes(":")) throw new Error("Plugin namespace owner contains a colon");
  const prefix = `${owner}:`;
  return Object.freeze({
    named: (name: string) => prefix + name,
    bare: (name: string) => name.slice(prefix.length),
    owns: (name: string) => name.startsWith(prefix),
  });
}

/**
 * What the Host gives `services.attention` and `services.contextLedger` of one installation (PG-087, PG-094 S9-0b): the project and the
 * actor its plugins run as, the Host's own connection to the project's library (for `attention_dispositions`), and the plugin's own
 * partition library connections for `contextLedger` when declared.
 */
export interface PluginProjectServicePorts {
  readonly project_id: string;
  readonly actor_id: string;
  readonly connection: object | undefined;
  /** When the plugin keeps its own partition library with `context_edges`, reads and writes use these connections instead of the shared project DB. */
  readonly contextLedger?: { readonly reader: ContextLedgerDatabase; readonly writer: ContextLedgerDatabase };
}

export type Scope = ReturnType<typeof currentPluginInvocation>;

export interface Gate {
  /** Whether the installation is still the running one and holds `permission`; the caller of an action, when there is one, is current. */
  read(permission: string): Scope;
  /** The same, and a write: only inside this project's writable, concurrent action (or kept job) that itself declares `permission`. */
  write(permission: string): NonNullable<Scope>;
}

/** The questions both services ask before every call, so a stopped, revoked, cancelled or read-only call reaches neither table; `services.judgments` asks the same ones (S-90). */
export function gateFor(context: PluginStartContext, projectId: string, assertActive: () => void, record: () => PluginInstanceRecord | null): Gate {
  const generation = record()?.installation_generation;
  const holding = (permission: string) => {
    assertActive(); context.requireGrant(permission);
    const current = record();
    if (!generation || current?.installation_generation !== generation || current.state !== "running") {
      throw new ActionError("actions.forbidden", "Plugin installation stopped or lost its grant", { text_key: "workbench.plugins.error.access-lost" });
    }
  };
  return {
    read(permission) {
      holding(permission);
      const scope = currentPluginInvocation();
      if (scope && scope.caller.project_id !== projectId) throw new ActionError("actions.forbidden", "Plugin call belongs to another project", { text_key: "common.error.forbidden" });
      assertCapturedPluginActionCurrent(scope, context);
      return scope;
    },
    write(permission) {
      holding(permission);
      const scope = currentPluginInvocation();
      if (!scope || scope.caller.project_id !== projectId || pluginInvocationReadOnly(scope)) {
        throw new ActionError("actions.forbidden", "Attention write requires a writable plugin call in this project", { text_key: "common.error.forbidden" });
      }
      assertCapturedPluginActionCurrent(scope, context);
      if ("definition" in scope && (scope.definition.action.scheduling !== "concurrent" || !scope.definition.action.permissions.includes(permission))
        || "job" in scope && !scope.caller.permissions.includes(permission)) throw new ActionError("actions.forbidden", "Attention write requires a permitted concurrent action or job", { text_key: "common.error.forbidden" });
      return scope;
    },
  };
}

/** The actor of a row: the original caller's recorded author or the caller, as the journal's rule (S-63) has it. */
const actorOf = (scope: Scope, fallback: string) => scope ? scope.caller.audit_actor_id ?? scope.caller.actor_id : fallback;

/**
 * `services.attention` (batch 113 item 20). Reads need `attention:read` and go through the one merged reader (`attention-reader.ts`):
 * every owner's entries, read from where the owner keeps them, a page at a time. `setStatus` is the person's handling: it needs
 * `attention:write` in a writable concurrent call and waits for that call's `beforeEffect` before it
 * writes, checking the call again right after; it writes only the platform's `attention_dispositions` with the
 * call's actor and the platform clock, and never touches the owner's row. `join` is the shared-library owner's write into the
 * platform's `attention_entries`; it goes with that table in the Goals-move PR.
 */
export function pluginAttentionFor(manifest: PluginManifest, context: PluginStartContext, ports: PluginProjectServicePorts,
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
  return Object.freeze<PluginAttentionClient>({
    list: page => reading().page(page),
    get: entry => reading().get(entry),
    listWaiting: page => { const reader = reading("waiting"); return reader.page(page, reader.waiting); },
    getWaiting: entry => reading().getWaiting(entry),
    findActiveForSubject: subject => reading().findActiveForSubject(subject),
    findForSubject: subject => reading().findForSubject(subject),
    setStatus: async (entry, status, seenRevision) => {
      const scope = gate.write(PLUGIN_ATTENTION_WRITE_PERMISSION);
      if (!Number.isSafeInteger(seenRevision) || seenRevision < 1) throw new ActionError("actions.input_invalid", "Attention revision must be a positive integer", { text_key: "common.error.invalid" });
      // A call stopped, revoked or cancelled while it waited writes nothing (S-18): its `beforeEffect`, then the same checks again.
      await awaitPluginEffect();
      gate.write(PLUGIN_ATTENTION_WRITE_PERMISSION);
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
  });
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
  const readerLedger = createContextLedger(readerDb, { authorize });
  const writerLedger = writerDb === readerDb ? readerLedger : createContextLedger(writerDb, { authorize });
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

const refsOf = (value: readonly string[], what: string): string[] => {
  if (!Array.isArray(value) || !value.every(ref => typeof ref === "string")) {
    throw new ActionError("actions.input_invalid", `Evidence ${what} requires an array of content references`, { text_key: "common.error.invalid" });
  }
  return value;
};

/**
 * `services.evidence` (specs/unified-partition-plugins §5, S-98, batch 109; SLIM-05 in packages/storage home.db): the platform's evidence ledger for one
 * instance of a plugin the Host runs itself, in one partition; each call asks the permission service for `evidence:collect` (batch 113 P3). The holder is the
 * partition and installation the Host started the instance for, plus the key the plugin names; the plugin never names the partition or
 * the installation, so it reaches only its own holds.
 *
 * A hold may come from an action, a kept job, or outside an action scope (such as `start` or a timer) while the
 * instance is active and holds `evidence:collect`. Giving holds back deletes bodies, so a release or a reclaim runs only inside the
 * plugin's own running action that declares `evidence:collect`, never read-only, never another instance's, and the instance must hold
 * the permission on every call. Collection itself is the ledger's decision: a body any partition or installation still holds is kept.
 *
 * Every write to the ledger waits for the calling action's `beforeEffect` right before it, so a call cancelled, revoked or stopped while it
 * worked records nothing; a kept job writes on its captured authority.
 */
export function pluginEvidenceFor(context: PluginStartContext, partitionId: string, home: string | undefined,
  assertActive: () => void, store?: EvidenceContentStore): PluginEvidenceClient | undefined {
  if (home === undefined || !partitionId) return undefined;
  const holder = (holderKey: string): EvidenceHolder => {
    if (typeof holderKey !== "string" || holderKey.length < 1 || holderKey.length > 200) throw new ActionError("actions.input_invalid", "Evidence holder key must be 1 to 200 characters", { text_key: "common.error.invalid" });
    return { partition_id: partitionId, owner_install: context.install_id, holder_key: holderKey };
  };
  // Opened on each call, in this Home: the ledger and the store's folder and keys are the Home's, whichever Home the process is in.
  const withLedger = <T>(run: (ledger: EvidenceLedger) => T): T => {
    const ledger = openEvidenceLedger(home);
    try { return run(ledger); } finally { ledger.close(); }
  };
  const content = () => store ?? runWithMolisWorkHome(home, () => createEvidenceContentStore());
  /** The checks a call that may delete bodies passes, and the permissions the ledger sees on it. */
  const collecting = (): { readonly permissions: readonly string[] } => {
    assertActive();
    context.requireGrant(PLUGIN_EVIDENCE_COLLECT_PERMISSION);
    const scope = currentPluginInvocation();
    if (scope) assertCapturedPluginActionCurrent(scope, context);
    if (!scope || !("definition" in scope)) throw new ActionError("actions.forbidden", "Evidence collection requires the owning plugin action", { text_key: "common.error.forbidden" });
    if (!scope.definition.action.permissions.includes(PLUGIN_EVIDENCE_COLLECT_PERMISSION)) throw new ActionError("actions.forbidden", "Action did not declare evidence:collect", { text_key: "common.error.forbidden" });
    if (pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "Read-only call cannot collect evidence", { text_key: "common.error.forbidden" });
    scope.signal?.throwIfAborted();
    return { permissions: [PLUGIN_EVIDENCE_COLLECT_PERMISSION] };
  };
  /** Right before a ledger write: the calling action's `beforeEffect`, so a call stopped while it worked writes nothing. */
  const beforeWrite = async (): Promise<void> => {
    const scope = currentPluginInvocation();
    if (!scope) return;
    if (pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "Read-only call cannot hold or collect evidence", { text_key: "common.error.forbidden" });
    await awaitPluginEffect();
    assertActive();
    context.requireGrant(PLUGIN_EVIDENCE_COLLECT_PERMISSION);
    assertCapturedPluginActionCurrent(scope, context);
  };
  const giveBack = async (holderKey: string, refs: readonly string[] | "all", candidates: readonly string[]): Promise<PluginEvidenceRelease> => {
    const who = holder(holderKey), caller = collecting();
    await beforeWrite();
    const outcome = runWithMolisWorkHome(home, () => withLedger(ledger => ledger.releaseAndCollect(caller, content(), who, refs, candidates)));
    return { holds_released: outcome.released, bodies_deleted: outcome.deleted.length, bodies_kept: outcome.kept.length };
  };
  // Answered as promises: the ledger is this process's SQLite today, but a holder may not assume it always will be.
  return Object.freeze<PluginEvidenceClient>({
    async hold(holderKey, contentRefs) {
      const who = holder(holderKey), refs = refsOf(contentRefs, "registration");
      assertActive();
      context.requireGrant(PLUGIN_EVIDENCE_COLLECT_PERMISSION);
      const scope = currentPluginInvocation();
      if (scope) {
        assertCapturedPluginActionCurrent(scope, context);
        scope.signal?.throwIfAborted();
      }
      await beforeWrite();
      return { held: withLedger(ledger => ledger.hold(who, refs)) };
    },
    reclaim: (holderKey, contentRefs) => giveBack(holderKey, refsOf(contentRefs, "reclamation"), contentRefs),
    release: (holderKey, candidates) => giveBack(holderKey, "all", refsOf(candidates, "release")),
  });
}

/** What the Host gives `services.judgments` of one installation: the project's judgments, the Home whose Functions library holds the ledger, and the questions every call asks. */
export interface PluginJudgmentsServicePorts {
  readonly judgments: ProjectJudgments | undefined;
  readonly home_directory: string;
  readonly project_id: string;
  readonly assertActive: () => void;
  readonly record: () => PluginInstanceRecord | null;
}

/**
 * `services.judgments` (S-89, S-90): the judgments of the uses this plugin's Manifest declares (`judgment_uses`), for this project. Every
 * method names one of them and refuses any other (`plugin.judgment_use_not_declared`), so a plugin neither sees, nor asks for, nor reads
 * what another plugin's use answered, though both may have given it the same id.
 *
 * Asking (`judgments:use`) runs inside this installation's own running action as that action's original caller, whom the plugin never
 * names, with every check of the rule, its audience and its permissions as for any caller; the installation's grant and the caller's own
 * last check are asked again after it, so a stopped, revoked or replaced installation, or a caller withdrawn meanwhile, gets no answer.
 * `judge` waits for a model, so only from a concurrent action, and never from a read-only one.
 *
 * Reading the ledger needs `judgments:read`; recording needs `judgments:write` and a writable call (the gate `services.attention` writes
 * through), and asks the original caller again right before the row is written. The subject must be of this project and of a kind the use
 * declares, and the function key is made from the rule the plugin names, never passed. The ledger is the Home's Functions library: a row
 * commits there by itself and is not part of the plugin's project transaction. The plugin UUID owns its recorded judgments; removing the
 * installation data also removes them (`forgetInstallationRecords`).
 */
export function pluginJudgmentsFor(manifest: PluginManifest, context: PluginStartContext, ports: PluginJudgmentsServicePorts): PluginJudgmentsClient | undefined {
  const declared = new Map((manifest.judgment_uses ?? []).map(use => [use.use_id, { use, owner: manifest.plugin_uuid }]));
  const { judgments } = ports, asked = [PLUGIN_JUDGMENTS_USE_PERMISSION, PLUGIN_JUDGMENTS_READ_PERMISSION, PLUGIN_JUDGMENTS_WRITE_PERMISSION];
  if (declared.size === 0 || !manifest.permissions.some(entry => asked.includes(entry.permission))) return undefined;
  const gate = gateFor(context, ports.project_id, ports.assertActive, ports.record);
  const useOf = (useId: string) => {
    const own = declared.get(useId);
    if (!own) throw pluginErrors.judgment_use_not_declared(`Plugin did not declare judgment use ${useId}`, { key: "common.error.forbidden" });
    return own;
  };
  /** One question as the running action's original caller: the grant and the caller's own last check before it and again after it. */
  const ask = async <T>(waits: boolean, run: (client: ProjectJudgments, caller: ActionCallContext) => Promise<T>): Promise<T> => {
    gate.read(PLUGIN_JUDGMENTS_USE_PERMISSION);
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, context)) throw new ActionError("actions.forbidden", "Judgments require an action running in this plugin instance", { text_key: "common.error.forbidden" });
    if (!judgments) throw new ActionError("actions.service_unavailable", "Judgment service is not ready", { text_key: "common.error.unavailable" });
    if (waits && pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "A read-only invocation cannot ask a judgment", { text_key: "common.error.forbidden" });
    if (waits && scope.definition.action.scheduling !== "concurrent") throw new ActionError("actions.forbidden", "Asking a judgment requires a concurrent action", { text_key: "common.error.forbidden" });
    const original = scope.caller;
    const check = () => { gate.read(PLUGIN_JUDGMENTS_USE_PERMISSION); requireSynchronous(original.assert_authority_current?.(), "Final judgment authority check must be synchronous"); };
    check();
    // With the action's own signal (its caller's and its activation's, C-09): a stop or a revoked grant ends what the judgment waits on.
    // The plugins the action's call came through stay with it, so what the judgment reaches is asked of them too (C-11).
    const nested: ActionCallContext = { ...callFieldsFor<ActionCallContext>(original, "judgment"), ...(scope.signal ? { signal: scope.signal } : {}), delegated_by: manifest.plugin_uuid,
      delegated_from_person: delegationPersonEntry(original, scope.source?.direct_person_entry === true),
      ...enclosingPluginsOf(original, manifest.plugin_uuid) };
    const result = await run(judgments, nested);
    check();
    return result;
  };
  const ledger = <T>(run: Parameters<typeof withFunctionsService<T>>[1]): T => withFunctionsService(ports.home_directory, run);
  return Object.freeze<PluginJudgmentsClient>({
    availability: rule => {
      gate.read(PLUGIN_JUDGMENTS_USE_PERMISSION);
      return judgments?.available(checkedReference(rule)) ?? { available: false, code: "actions.service_unavailable", reason: "Judgment service is not ready", text_key: "common.error.unavailable" };
    },
    rules: useId => { const use = useOf(useId); return ask(false, (client, caller) => client.rules(caller, use)); },
    describe: (useId, rule) => { const use = useOf(useId); return ask(false, (client, caller) => client.describe(caller, use, checkedReference(rule))); },
    check: (useId, rule) => { const use = useOf(useId); return ask(false, (client, caller) => client.check(caller, use, checkedReference(rule))); },
    judge: input => {
      const use = useOf(input.use_id);
      return ask(true, async (client, caller) => {
        return client.judge(caller, use, checkedReference(input.rule), String(input.content));
      });
    },
    latest: useId => {
      gate.read(PLUGIN_JUDGMENTS_READ_PERMISSION); useOf(useId);
      return ledger(service => service.latestUseJudgments(ports.project_id, useId, context.install_id));
    },
    record: (input: PluginJudgmentInput) => {
      gate.write(PLUGIN_JUDGMENTS_WRITE_PERMISSION);
      if (!useOf(input.use_id).use.subject_kinds.includes(input.subject.kind)) throw new ActionError("actions.forbidden", "Judgment use did not declare this subject kind", { text_key: "common.error.forbidden" });
      if (input.subject.project_id !== ports.project_id) throw new ActionError("actions.scope_mismatch", "Judgment subject belongs to another project", { text_key: "common.error.forbidden" });
      return ledger(service => service.recordUseJudgment({
        function_key: ruleFunctionKey(input.function) ?? input.function.capability_id,
        subject: input.subject, use_id: input.use_id, provenance: input.provenance,
        outcome: input.outcome, suggested_behavior_ids: input.suggested_behavior_ids, error_code: input.error_code, install_id: context.install_id,
        ...(typeof input.config_hash === "string" ? { function_config_hash: input.config_hash } : {}),
      }));
    },
  });
}
