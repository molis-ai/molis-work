import {
  ActionError, bindActionHandler, requireSynchronous, type ActionCallContext, type ActionExecutionContext,
  type ActionHandlerBinding, type ActionMetadata, type ErrorCodeRaisers,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  SETTINGS_LAYERS, SETTINGS_SOURCES, type SettingLayerChange, type SettingLayerRevisions, type EffectiveSetting, type SettingEntryDeclaration, type SettingLayers,
  type SettingsDeclaration, type SettingsValues, type SettingsWriteInput,
} from "@molis-ai/molis-work-contracts/platform/settings";
import { isText } from "./action-declarations.js";
import { canonicalJsonText } from "./json-value.js";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { assertJson, assertJsonMatches, isJsonObject, type JsonSchemaFailure } from "./json-schema.js";
import { settingsActionProblems, type SettingsActions } from "./settings-declaration.js";

export interface SettingsOwnerScope {
  readonly owner_id: string;
  readonly actor_id: string;
  readonly project_id: string | null;
}

export type SettingSnapshot = { readonly key: string; readonly revision: string } & (
  | { readonly state: "ok"; readonly value_unavailable?: string; readonly layers: SettingLayers; readonly layer_revisions?: SettingLayerRevisions;
      /** The owner's effective value when it merges individual fields across layers. The original layers remain available for undo. */
      readonly effective_value?: JsonValue }
  | { readonly state: "unavailable"; readonly reason: string }
);

export type SettingsRequestIdentity = Pick<SettingsWriteInput, "key" | "layer" | "request_id">;

export interface SettingsWriteReceipt {
  readonly request: SettingsWriteInput;
  readonly result: SettingsValues;
}

export interface SettingsTransaction {
  readReceipt(identity: SettingsRequestIdentity): SettingsWriteReceipt | undefined;
  /** The revision covers every layer and the provider default, including changes that restore a previous value. */
  readCurrent(key: string): SettingSnapshot;
  /** Enforce any owner-specific limits and update the layer's revision inside this transaction. */
  writeChange(input: Pick<SettingsWriteInput, "key" | "layer" | "change">, restoringOriginal?: boolean): void;
  saveReceipt(identity: SettingsRequestIdentity, receipt: SettingsWriteReceipt): void;
}

export interface SettingsOwner {
  /** The bound installation or system provider, supplied by the registration. */
  readonly owner_id: string;
  readonly errors: ErrorCodeRaisers<{ setting_conflict: "conflict"; setting_invalid: "invalid" }>;
  read(scope: SettingsOwnerScope, keys: readonly string[]): readonly SettingSnapshot[] | Promise<readonly SettingSnapshot[]>;
  /** Open a durable write transaction before invoking run. Roll back values, revisions and receipts together if run throws. */
  transaction<R>(scope: SettingsOwnerScope, run: (transaction: SettingsTransaction) => R): R;
}

/** File authority can be acquired asynchronously. The actual read/change/receipt callback runs synchronously under that authority. */
export interface SettingsFileOwner extends Omit<SettingsOwner, "transaction"> {
  withWriteTransaction<R>(scope: SettingsOwnerScope, run: (transaction: SettingsTransaction) => R): Promise<R>;
}

const invalidOutput = (reason: string) => new ActionError("actions.output_invalid", reason, { text_key: "common.error.internal" });
const invalidJsonOutput: JsonSchemaFailure = (_kind, reason) => { throw invalidOutput(reason); };
const synchronous = "Settings transactions must run synchronously";

/** Preserve false, zero and null, and keep an unavailable snapshot separate from a provider default. */
export function resolveEffectiveSetting(snapshot: SettingSnapshot): EffectiveSetting {
  const { key, revision } = snapshot;
  if (!isText(key) || !isText(revision)) throw invalidOutput("Setting snapshot lacks a key or revision");
  if (snapshot.state === "unavailable") {
    if (!isText(snapshot.reason)) throw invalidOutput("Unavailable setting lacks a reason");
    return { key, revision, state: "unavailable", reason: snapshot.reason };
  }
  if (snapshot.state !== "ok" || !isJsonObject(snapshot.layers)) throw invalidOutput("Invalid setting layers");
  const layers: SettingLayers = {};
  for (const source of SETTINGS_SOURCES) {
    const value = snapshot.layers[source];
    if (value === undefined) continue;
    assertJson(value, invalidJsonOutput);
    layers[source] = value;
  }
  const revisions = snapshot.layer_revisions;
  if (revisions && (!isJsonObject(revisions) || Object.entries(revisions).some(([layer, token]) =>
    !(SETTINGS_LAYERS as readonly string[]).includes(layer) || !isText(token)))) throw invalidOutput("Invalid setting layer revisions");
  if (snapshot.value_unavailable !== undefined && !isText(snapshot.value_unavailable)) throw invalidOutput("Unavailable setting value lacks a reason");
  const proof = { ...(revisions && { layer_revisions: { ...revisions } }), ...(snapshot.value_unavailable && { value_unavailable: snapshot.value_unavailable }) };
  for (const source of SETTINGS_SOURCES) {
    const value = layers[source];
    if (value !== undefined) {
      if (snapshot.effective_value === undefined) return { key, revision, state: "ok", value, source, layers, ...proof };
      assertJson(snapshot.effective_value, invalidJsonOutput);
      return { key, revision, state: "ok", value: snapshot.effective_value, source, layers, ...proof };
    }
  }
  return { key, revision, state: "unavailable", reason: "actions.unavailable" };
}

/** Bind the fixed actions to the owner's storage ports. The dispatcher validates the input and supplies the caller. */
export function bindSettingsHandlers(actions: SettingsActions, declaration: SettingsDeclaration, owner: SettingsOwner | SettingsFileOwner): {
  readonly read: ActionHandlerBinding;
  readonly write: ActionHandlerBinding;
} {
  const { owner_id } = owner;
  const entries = new Map(declaration.entries.map(entry => [entry.key, entry]));
  const actionProblems = settingsActionProblems(declaration, [actions.read, actions.write]);
  if (actionProblems.length || !isText(owner_id) || entries.size !== declaration.entries.length) {
    throw new ActionError("actions.definition_invalid", "Invalid settings actions, owner or duplicate key", { text_key: "common.error.invalid", cause: actionProblems });
  }
  const actionScope = actions.read.action.scope;
  return {
    read: bindActionHandler(actions.read, (input, caller) => readSettings(owner, ownerScope(owner_id, actionScope, caller), caller, entries, input.keys)),
    write: bindActionHandler(actions.write, (input, caller) => writeSetting(owner, ownerScope(owner_id, actionScope, caller), caller, entries, input)),
  };
}

function ownerScope(ownerId: string, actionScope: ActionMetadata["scope"], caller: ActionCallContext): SettingsOwnerScope {
  if (!caller.actor_id) throw new ActionError("actions.unauthenticated", "Settings require a trusted caller", { text_key: "common.error.forbidden" });
  if (actionScope === "project" && !caller.project_id) throw new ActionError("actions.project_required", "Settings require the current project", { text_key: "workbench.assistant.error.project-required" });
  return { owner_id: ownerId, actor_id: caller.actor_id, project_id: caller.project_id };
}

function assertCurrent(caller: ActionExecutionContext): void {
  requireSynchronous(caller.assert_authority_current?.(), "Final authorization check must be synchronous");
  caller.signal?.throwIfAborted();
}

async function readSettings(owner: SettingsOwner | SettingsFileOwner, scope: SettingsOwnerScope, caller: ActionExecutionContext,
  entries: ReadonlyMap<string, SettingEntryDeclaration>, requested: readonly string[]): Promise<SettingsValues> {
  const order = [...requested];
  const keys = [...new Set(order)];
  if (keys.some(key => !entries.has(key))) throw owner.errors.setting_invalid("Read of undeclared setting", { key: "common.error.invalid" });
  if (keys.length === 0) return { values: [] };
  const snapshots = await owner.read(scope, keys);
  assertCurrent(caller);
  const byKey = new Map(snapshots.map(snapshot => [snapshot.key, snapshot]));
  if (snapshots.length !== keys.length || byKey.size !== keys.length) throw invalidOutput("Expected one snapshot per requested setting");
  return { values: order.map(key => resolveEffectiveSetting(currentSetting(byKey.get(key), key))) };
}

/** An offline choice may be restored only from this owner's receipt for the same still-current layer. */
function verifyRecovery(owner: SettingsOwner | SettingsFileOwner, tx: SettingsTransaction, input: SettingsWriteInput, current: SettingSnapshot): boolean {
  const { recovery, key, layer } = input;
  if (!recovery) return false;
  if (current.state !== "ok") throw owner.errors.setting_conflict("Cannot verify the original setting layer", { key: "workbench.blueprints.error.setting-temporarily-unreadable-retry" });
  if ("previous" in recovery) {
    const prior = Object.hasOwn(current.layers, layer) && current.layers[layer] !== undefined ? { set: current.layers[layer] } : { inherit: true };
    if (canonicalJsonText(prior) !== canonicalJsonText(recovery.previous)) throw owner.errors.setting_conflict("Setting layer changed since read", { key: "workbench.settings.error.changed" });
    return false;
  }
  const original = requireSynchronous(tx.readReceipt({ key, layer, request_id: recovery.undo_of }), synchronous);
  if (!original) {
    throw owner.errors.setting_conflict("Original setting receipt not found", { key: "workbench.settings.error.undo-unavailable" }, { reason: "receipt_missing", undo_of: recovery.undo_of });
  }
  const proof = original.request.recovery;
  const written = original.result.values[0];
  if (original.request.key !== key || original.request.layer !== layer || original.request.request_id !== recovery.undo_of
    || !proof || !("previous" in proof) || canonicalJsonText(proof.previous) !== canonicalJsonText(input.change)
    || !written || written.key !== key || written.state !== "ok") {
    throw owner.errors.setting_conflict("Setting receipt does not match undo", { key: "workbench.settings.error.undo-unavailable" });
  }
  const applied = written.layer_revisions?.[layer], now = current.layer_revisions?.[layer];
  if (applied !== undefined && now !== undefined ? applied !== now : written.revision !== current.revision)
    throw owner.errors.setting_conflict("Setting changed since adoption", { key: "workbench.settings.error.undo-changed" }, { undo_of: recovery.undo_of, reason: "revision_changed" });
  return true;
}

async function writeSetting(owner: SettingsOwner | SettingsFileOwner, scope: SettingsOwnerScope, caller: ActionExecutionContext,
  entries: ReadonlyMap<string, SettingEntryDeclaration>, input: SettingsWriteInput): Promise<SettingsValues> {
  if (!isDirectHuman(caller) || caller.audience !== "user") throw new ActionError("actions.forbidden", "Only a direct human caller may change settings", { text_key: "workbench.settings.error.person-only" });
  if (input.layer === "project" && !scope.project_id) throw owner.errors.setting_invalid("Project settings require a trusted project", { key: "workbench.assistant.error.project-required" });
  const { key, layer, expected_revision, request_id } = input;
  const invalidJson: JsonSchemaFailure = (_kind, reason) => { throw owner.errors.setting_invalid(reason, { key: "common.error.invalid" }); };
  if ("set" in input.change) assertJson(input.change.set, invalidJson);
  const change = structuredClone(input.change);
  const request: SettingsWriteInput = {
    key, layer, request_id, change,
    ...(expected_revision !== undefined ? { expected_revision } : {}),
    ...(input.recovery ? { recovery: structuredClone(input.recovery) } : {}),
  };
  const identity = { key, layer, request_id };
  await caller.beforeEffect();
  const submit = (transaction: SettingsTransaction) => {
    assertCurrent(caller);
    const saved = requireSynchronous(transaction.readReceipt(identity), synchronous);
    if (saved) {
      if (canonicalJsonText(saved.request) !== canonicalJsonText(request)) throw owner.errors.setting_conflict("Setting request_id reused for a different request", { key: "common.error.conflict" });
      return saved.result;
    }
    const entry = entries.get(key);
    if (!entry?.layers.includes(layer)) throw owner.errors.setting_invalid("Write to undeclared setting layer", { key: "common.error.invalid" });
    const current = currentSetting(requireSynchronous(transaction.readCurrent(key), synchronous), key);
    if ("set" in change) assertJsonMatches(entry.schema, change.set, invalidJson);
    const restoringOriginal = verifyRecovery(owner, transaction, request, current);
    const previous: SettingLayerChange<JsonValue> | undefined = current.state === "ok"
      ? (Object.hasOwn(current.layers, layer) && current.layers[layer] !== undefined ? { set: structuredClone(current.layers[layer]) } : { inherit: true })
      : undefined;
    requireSynchronous(transaction.writeChange({ key, layer, change: structuredClone(change) }, restoringOriginal), synchronous);
    const readback = currentSetting(requireSynchronous(transaction.readCurrent(key), synchronous), key);
    const result: SettingsValues = { values: [resolveEffectiveSetting(readback)], ...(previous ? { previous } : {}) };
    requireSynchronous(transaction.saveReceipt(identity, { request, result }), synchronous);
    return result;
  };
  return "withWriteTransaction" in owner ? owner.withWriteTransaction(scope, submit) : requireSynchronous(owner.transaction(scope, submit), synchronous);
}

function currentSetting(snapshot: SettingSnapshot | undefined, key: string): SettingSnapshot {
  if (!snapshot || snapshot.key !== key || !isText(snapshot.revision)) throw invalidOutput("Setting owner returned the wrong key or revision");
  return snapshot;
}
