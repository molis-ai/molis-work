import { assertAttentionTransition } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { ContextEdge } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ActionError, type ActionExecutionContext, type ActionSceneView, delegationPersonEntry, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_ATTENTION_READ_PERMISSION, PLUGIN_ATTENTION_WRITE_PERMISSION, PLUGIN_CONTEXT_LEDGER_READ_PERMISSION, PLUGIN_CONTEXT_LEDGER_WRITE_PERMISSION, PLUGIN_JUDGMENTS_READ_PERMISSION, PLUGIN_JUDGMENTS_WRITE_PERMISSION, PLUGIN_SCENES_PERMISSION, type PluginAttentionClient, type PluginContextLedgerClient, type PluginContextLedgerWriter, type PluginDatabase, pluginErrors, type PluginInstanceRecord, type PluginJudgmentInput, type PluginJudgmentsClient, type PluginManifest, type PluginSceneClient, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_EVIDENCE_COLLECT_PERMISSION, type PluginEvidenceClient, type PluginEvidenceRelease } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { attentionContentDigest, AttentionDispositions, type AttentionSqliteDatabase } from "@molis-ai/molis-work-module-attention-resumption";
import { contextEdgeQueryKeys, type ContextLedgerDatabase, createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { ruleFunctionKey } from "@molis-ai/molis-work-module-judgment-rules";
import { assertCapturedPluginActionCurrent, currentPluginAction, currentPluginInvocation, enclosingPluginsOf, inPluginInstance, pluginInvocationReadOnly, type PluginRuntimeDatabase, pluginSceneEffectPassed } from "@molis-ai/molis-work-plugin-runtime";
import { pageCaller } from "@molis-ai/molis-work-plugin-sdk";
import { createEvidenceContentStore, type EvidenceContentStore, type EvidenceHolder, type EvidenceLedger, openEvidenceLedger, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { attentionChanged } from "./attention-changes.js";
import { attentionReader } from "./attention-reader.js";
import { withFunctionsService } from "./judgment-rules-host.js";
import type { HostSceneClient } from "./local-host-project-line.js";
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
      // A scene callback writes (user decision 2026-10-26, S-88) when the scene itself declares the permission and the callback's own
      // `beforeEffect` already returned; a read-only callback was refused above, and any other scene or a scene without the permission stays refused.
      if ("scene" in scope) {
        if (!scope.scene.permissions.includes(permission)) throw new ActionError("actions.forbidden", "Scene did not declare the attention permission", { text_key: "common.error.forbidden" });
        if (!pluginSceneEffectPassed(scope)) throw new ActionError("actions.forbidden", "Scene write preceded beforeEffect", { text_key: "common.error.forbidden" });
      } else if ("definition" in scope && (scope.definition.action.scheduling !== "concurrent" || !scope.definition.action.permissions.includes(permission))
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
 * `attention:write` in a writable concurrent call and waits for that call's `beforeEffect` (a scene callback's has already returned) before it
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
 * A hold may come from an action, a scene callback, a kept job, or outside an action scope (such as `start` or a timer) while the
 * instance is active and holds `evidence:collect`. Giving holds back deletes bodies, so a release or a reclaim runs only inside the
 * plugin's own running action that declares `evidence:collect`, never read-only, never another instance's, and the instance must hold
 * the permission on every call. Collection itself is the ledger's decision: a body any partition or installation still holds is kept.
 *
 * Every write to the ledger waits for the calling action's `beforeEffect` right before it, so a call cancelled, revoked or stopped while it
 * worked records nothing; a scene callback writes only after its own `beforeEffect` returned, and a kept job on its captured authority.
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
    if ("definition" in scope) await scope.caller.beforeEffect();
    else if ("scene" in scope && !pluginSceneEffectPassed(scope)) throw new ActionError("actions.forbidden", "Scene write preceded beforeEffect", { text_key: "common.error.forbidden" });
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

/** What the Host gives `services.judgments` of one installation: the Home whose Functions library holds the ledger, the project, and the questions every call asks. */
export interface PluginJudgmentsServicePorts {
  readonly home_directory: string;
  readonly project_id: string;
  readonly assertActive: () => void;
  readonly record: () => PluginInstanceRecord | null;
}

const declared = (manifest: PluginManifest, permission: string) => manifest.permissions.some(entry => entry.permission === permission);

/**
 * `services.judgments` (PG-032 P2, S-90): the judgment ledger of the consumption scenes this plugin's Manifest declares, for this project.
 * Reading needs `judgments:read`; recording needs `judgments:write` and a writable call (the gate `services.attention` writes through: a
 * concurrent action that declares the permission, a kept job, or a callback of the plugin's own scene that declares it once its
 * `beforeEffect` returned), and asks the original caller again right before the row is written, so a cancelled, revoked or stopped call
 * records nothing, not even a failure. The scene must be one the Manifest declares (`plugin.scene_not_declared`), the subject must be of
 * this project and of a kind the scene declares, and the function key is made from the function the plugin names, never passed.
 * The ledger is the Home's Functions library: a row commits there by itself and is not part of the plugin's project transaction.
 * The plugin UUID owns its recorded judgments. Another plugin declaring the same scene gets its own records.
 * Removing the installation data also removes its judgments (`forgetInstallationRecords`).
 */
export function pluginJudgmentsFor(manifest: PluginManifest, context: PluginStartContext, ports: PluginJudgmentsServicePorts): PluginJudgmentsClient | undefined {
  const scenes = manifest.action_scenes ?? [];
  if (scenes.length === 0 || !declared(manifest, PLUGIN_JUDGMENTS_READ_PERMISSION) && !declared(manifest, PLUGIN_JUDGMENTS_WRITE_PERMISSION)) return undefined;
  const gate = gateFor(context, ports.project_id, ports.assertActive, ports.record);
  const kindsOf = (sceneId: string): ReadonlySet<string> => {
    const own = scenes.filter(scene => scene.scene_id === sceneId);
    if (own.length === 0) throw pluginErrors.scene_not_declared(`Plugin did not declare scene ${sceneId}`, { key: "common.error.forbidden" });
    return new Set(own.flatMap(scene => scene.subject_kinds));
  };
  const ledger = <T>(run: Parameters<typeof withFunctionsService<T>>[1]): T => withFunctionsService(ports.home_directory, run);
  return Object.freeze<PluginJudgmentsClient>({
    latest: sceneId => {
      gate.read(PLUGIN_JUDGMENTS_READ_PERMISSION); kindsOf(sceneId);
      return ledger(service => service.latestSceneJudgments(ports.project_id, sceneId, context.install_id));
    },
    record: (input: PluginJudgmentInput) => {
      gate.write(PLUGIN_JUDGMENTS_WRITE_PERMISSION);
      if (!kindsOf(input.scene_id).has(input.subject.kind)) throw new ActionError("actions.forbidden", "Scene did not declare this subject kind", { text_key: "common.error.forbidden" });
      if (input.subject.project_id !== ports.project_id) throw new ActionError("actions.scope_mismatch", "Judgment subject belongs to another project", { text_key: "common.error.forbidden" });
      return ledger(service => service.recordSceneJudgment({
        function_key: ruleFunctionKey(input.function) ?? input.function.capability_id,
        subject: input.subject, scene_id: input.scene_id, scene_provenance: input.scene_provenance,
        outcome: input.outcome, suggested_behavior_ids: input.suggested_behavior_ids, error_code: input.error_code, install_id: context.install_id,
      }));
    },
  });
}

/** What the Host gives `services.scenes` of one installation: the kernel's scene client for the project, and the questions every call asks. */
export interface PluginSceneServicePorts {
  readonly scenes: HostSceneClient | undefined;
  readonly project_id: string;
  readonly assertActive: () => void;
  readonly record: () => PluginInstanceRecord | null;
}

const sceneKey = (sceneId: string, version: number) => `${sceneId}@${version}`;

/**
 * `services.scenes` (PG-032 P1, S-89): the consumption scenes this plugin's Manifest declares (`action_scenes`), reached from inside its
 * own running action as that action's original caller, with the kernel's checks of the function, the scene, the audience and the
 * permissions as they are for any caller. What this adds on top: the installation's `scenes:use` grant on every call and again
 * after it (a stopped, revoked or replaced installation is refused), the caller the plugin never passes, a scene that is not one of
 * the Manifest's (`plugin.scene_not_declared`), every scene named as this installation's own (`context.provider_id`), so a scene of the same id
 * that another plugin or the Host registers is never bound, run or listed through here (S-89), and `bind` and `runScene` only from an action that may change things; `runScene` waits for a judgment, so only from a
 * concurrent one. Nothing here works outside a running action: not in `start`, a route, a timer or a scene callback.
 */
export function pluginScenesFor(manifest: PluginManifest, context: PluginStartContext, ports: PluginSceneServicePorts): PluginSceneClient | undefined {
  const declared = manifest.action_scenes ?? [];
  if (!ports.scenes || declared.length === 0 || !manifest.permissions.some(item => item.permission === PLUGIN_SCENES_PERMISSION)) return undefined;
  const selection = { plugin_id: manifest.plugin_uuid, scenes: declared.map(({ scene_id, version }) => ({ scene_id, version })) };
  const scenes = ports.scenes, own = new Set(selection.scenes.map(scene => sceneKey(scene.scene_id, scene.version))), generation = ports.record()?.installation_generation;
  /** This installation's provider: its scenes are registered under it, so naming it picks this plugin's scene among same-named ones. */
  const provider = context.provider_id;
  const isOwn = (view: ActionSceneView) => view.provider.provider_id === provider && own.has(sceneKey(view.definition.scene_id, view.definition.version));
  const holding = () => {
    ports.assertActive(); context.requireGrant(PLUGIN_SCENES_PERMISSION);
    const current = ports.record();
    if (!generation || current?.installation_generation !== generation || current.state !== "running") {
      throw new ActionError("actions.forbidden", "Scene owner stopped or lost its grant", { text_key: "workbench.plugins.error.access-lost" });
    }
  };
  const declares = (sceneId: string, version: number) => {
    if (!own.has(sceneKey(sceneId, version))) throw pluginErrors.scene_not_declared(`Plugin did not declare scene ${sceneKey(sceneId, version)}`, { key: "common.error.forbidden" });
  };
  /** The running action of this installation whose caller the call is made for; the grant first, so a revoked grant is said as one. */
  const originOf = () => {
    holding();
    const scope = currentPluginAction();
    if (!scope || !inPluginInstance(scope, context)) throw new ActionError("actions.forbidden", "Scene access requires an action running in this plugin instance", { text_key: "common.error.forbidden" });
    if (scope.caller.project_id !== ports.project_id) throw new ActionError("actions.scope_mismatch", "Scene caller and plugin instance belong to different projects", { text_key: "common.error.forbidden" });
    return scope;
  };
  /** One call as the action's original caller: the grant and the caller's own last check before it and again after it. */
  const call = async <T>(change: "none" | "change" | "wait", run: (caller: ActionExecutionContext, origin: ReturnType<typeof originOf>) => Promise<T> | T): Promise<T> => {
    const scope = originOf(), original = scope.caller;
    if (change !== "none" && pluginInvocationReadOnly(scope)) throw new ActionError("actions.forbidden", "A read-only invocation cannot change a scene", { text_key: "common.error.forbidden" });
    if (change === "wait" && scope.definition.action.scheduling !== "concurrent") throw new ActionError("actions.forbidden", "Running a scene requires a concurrent action", { text_key: "common.error.forbidden" });
    const check = () => { holding(); requireSynchronous(original.assert_authority_current?.(), "Final scene authority check must be synchronous"); };
    check();
    // With the action's own signal (its caller's and its activation's, C-09): a stop or a revoked grant ends what the scene is waiting on.
    // The plugins the action's call came through (the one that handed it on, the ones it runs inside) stay with it, so what the scene reaches
    // is asked of them too (C-11; 统筹 12-05 security review, fifth round).
    const nested: ActionExecutionContext = { ...original, ...(scope.signal ? { signal: scope.signal } : {}), delegated_by: manifest.plugin_uuid,
      delegated_from_person: delegationPersonEntry(original, scope.source?.direct_person_entry === true),
      ...enclosingPluginsOf(original, manifest.plugin_uuid) };
    // Where the action that runs the scene was handed in from is that action's own fact, one hop; the scene's targets are not told it (BL-803).
    Reflect.deleteProperty(nested, "delegated_action"); Reflect.deleteProperty(nested, "direct_person_entry");
    // Nor whose object a Host grant was for (S-acceptance-subject-owner).
    Reflect.deleteProperty(nested, "acting_for");
    const result = await run(nested, scope);
    check();
    return result;
  };
  /**
   * The declared scene is one this installation registers: scenes of the same id from different plugins coexist, each used by its own
   * plugin, so a Manifest declaring an id that only another provider (another plugin, the Host) holds in the project is refused, never
   * routed to that provider's scene.
   */
  const registeredByThis = async (caller: ActionExecutionContext, sceneId: string, version: number) => {
    if ((await scenes.discoverScenes(caller, undefined, { scene_id: sceneId, version, provider_id: provider })).some(isOwn)) return;
    if ((await scenes.discoverScenes(caller, undefined, { scene_id: sceneId, version })).length) throw pluginErrors.scene_not_declared(`Scene ${sceneKey(sceneId, version)} is registered by another provider`, { key: "common.error.forbidden" });
  };
  return Object.freeze<PluginSceneClient>({
    discoverScenes: judgment => call("none", async caller => (await scenes.discoverScenes(caller, judgment)).filter(isOwn)),
    discoverScenesFor: judgments => call("none", async caller => {
      const refs = Array.from(judgments, judgment => {
        const ref = checkedReference(judgment);
        if (!ref.provider_id) throw new ActionError("actions.reference_invalid", "Scene judgment reference requires a provider", { text_key: "common.error.invalid" });
        return { ...ref, provider_id: ref.provider_id };
      });
      if (!refs.length) return [];
      return (await scenes.discoverScenesFor(caller, refs, selection)).map(rows => rows.filter(isOwn));
    }),
    usages: judgment => call("none", async (caller, scope) => {
      const metadata = caller.stage_scene_metadata, entry = caller.current_action;
      if (metadata && (!entry || metadata.entry.capability_id !== scope.definition.capability_id
        || metadata.entry.provider_id !== entry.provider_id || metadata.owner.plugin_id !== manifest.plugin_uuid
        || metadata.owner.install_id !== scope.install_id || metadata.owner.installation_generation !== scope.installation_generation
        || metadata.actor_id !== caller.actor_id || metadata.audience !== caller.audience || metadata.project_id !== caller.project_id)) {
        caller = { ...caller }; Reflect.deleteProperty(caller, "stage_scene_metadata");
      }
      return (await scenes.usages(caller, judgment)).filter(usage => usage.scene_provider_id === provider && own.has(sceneKey(usage.scene_id, usage.scene_version)));
    }),
    targets: (judgment, scene) => {
      if (scene) declares(scene.scene_id, scene.scene_version);
      return call("none", async caller => {
        return (await scenes.targets(caller, judgment, scene)).filter(target => target.provider_id === provider && own.has(sceneKey(target.scene_id, target.scene_version)));
      });
    },
    bind: (binding, options) => {
      declares(binding.scene_id, binding.scene_version);
      return call("change", async caller => {
        await registeredByThis(caller, binding.scene_id, binding.scene_version);
        return scenes.bind(caller, { ...binding, scene_provider_id: provider }, options);
      });
    },
    runScene: (scene, bindingId, event) => {
      declares(scene.scene_id, scene.version);
      return call("wait", async caller => {
        await registeredByThis(caller, scene.scene_id, scene.version);
        return scenes.runScene(caller, { scene_id: scene.scene_id, version: scene.version, provider_id: provider }, bindingId, event);
      });
    },
  });
}
