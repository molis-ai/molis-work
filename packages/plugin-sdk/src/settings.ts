import { type ActionAudience, type ActionDefinition, type ActionMetadata, type EffectClass, ActionError, bindActionHandler, requireSynchronous, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type ErrorCodeRaisers } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginDeclarationProblem } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SETTINGS_CONSEQUENCES, SETTINGS_LAYERS, SETTINGS_READ_INPUT_SCHEMA, SETTINGS_READ_INPUT_TYPE, SETTINGS_READ_OUTPUT_SCHEMA, SETTINGS_READ_OUTPUT_TYPE, SETTINGS_WRITE_INPUT_SCHEMA, SETTINGS_WRITE_INPUT_TYPE, type SettingsReadInput, type SettingsValues, type SettingsWriteInput, SETTINGS_SOURCES, type SettingLayerChange, type SettingLayerRevisions, type EffectiveSetting, type SettingEntryDeclaration, type SettingLayers, type SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import { isId, isText } from "./action-declarations.js";
import { isBlueprintContentType } from "./blueprints.js";
import { CONTENT_ADOPTION_RESULT_SCHEMA, CONTENT_ADOPTION_REVERT_INPUT_SCHEMA, CONTENT_ADOPTION_REVERT_RESULT_SCHEMA, CONTENT_OFFER_INPUT_SCHEMA, contentAdoptionInputSchema, contentAdoptionReadInputSchema,
  contentAdoptionReadOutputSchema, contentOfferOutputSchema } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { quoted } from "./declaration-problems.js";
import { canonicalJsonText } from "./json-value.js";
import { assertJson, assertJsonSchema, isJsonObject, type JsonSchemaFailure, assertJsonMatches } from "./json-schema.js";
import { textRefProblems, tryOwnedTextRef, draftTextOwner, type TextOwner } from "./ui/text-lookup.js";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";

interface SettingsActionOptions {
  readonly capability_id: string;
  readonly title: string;
  readonly description: string;
  readonly permissions: readonly string[];
}

/** Saving writes local data; `destructive` when a saved value also removes data on the spot (a shorter expiry that sweeps now). */
export type SettingsWriteEffect = "local_write" | "destructive";

const WRITE_EFFECTS: readonly unknown[] = ["local_write", "destructive"] satisfies readonly SettingsWriteEffect[];

export interface SettingsActionsOptions {
  readonly scope: ActionMetadata["scope"];
  /** Optional narrowed audiences for the read action; must include `"user"` and stay a subset of the default `["user", "plugin", "agent"]`. */
  readonly readAudiences?: readonly ActionAudience[];
  readonly read: SettingsActionOptions;
  readonly write: SettingsActionOptions & { readonly effect: SettingsWriteEffect };
}

export interface SettingsActions {
  readonly read: ActionDefinition<SettingsReadInput, SettingsValues>;
  readonly write: ActionDefinition<SettingsWriteInput, SettingsValues>;
}

const endpoints = {
  read: { operation: "query", kind: "query", audiences: ["user", "plugin", "agent"], input_type: SETTINGS_READ_INPUT_TYPE, input_schema: SETTINGS_READ_INPUT_SCHEMA },
  write: { operation: "command", kind: "operation", audiences: ["user"], input_type: SETTINGS_WRITE_INPUT_TYPE, input_schema: SETTINGS_WRITE_INPUT_SCHEMA },
} as const;

type SettingsEndpoint = keyof typeof endpoints;

export function defineSettingsActions(options: SettingsActionsOptions): SettingsActions {
  return {
    read: settingsAction(options.read, options.scope, "read", "read", options.readAudiences),
    write: settingsAction(options.write, options.scope, "write", options.write.effect),
  };
}

function settingsAction<Input>(
  options: SettingsActionOptions,
  scope: ActionMetadata["scope"],
  name: SettingsEndpoint,
  effect: EffectClass,
  audiences?: readonly ActionAudience[],
): ActionDefinition<Input, SettingsValues> {
  const { operation, ...metadata } = endpoints[name];
  const { capability_id, title, description, permissions } = options;
  return { capability_id, operation, action: {
    ...metadata, scope, effect, title, description, permissions: [...permissions], subject_kinds: [], audiences: [...(audiences ?? metadata.audiences)],
    output_type: SETTINGS_READ_OUTPUT_TYPE, output_schema: SETTINGS_READ_OUTPUT_SCHEMA,
  } };
}

const root = "settings_entries";

const schemaFailure: JsonSchemaFailure = (_kind, reason) => { throw pluginErrors.declaration_invalid(reason, { key: "common.error.invalid" }); };

/** The actions must be the declarations of the same owner that declares these setting entries. */
export function validateSettingsDeclaration(manifest: {
  readonly settings_entries?: unknown;
  readonly actions?: unknown;
  readonly plugin_uuid?: unknown;
  readonly ui?: unknown;
}): readonly PluginDeclarationProblem[] {
  const declaration = manifest.settings_entries;
  if (declaration === undefined) return [];
  if (!isJsonObject(declaration)) return [{ path: root, reason: "A settings declaration must be an object" }];
  const definitions: readonly unknown[] = Array.isArray(manifest.actions) ? manifest.actions : [];
  return [
    ...extraFields(declaration, ["entries", "read", "write"], root),
    ...entryProblems(declaration.entries, draftTextOwner(manifest)),
    ...settingsActionProblems(declaration, definitions),
  ];
}

export function settingsActionProblems(declaration: { readonly read?: unknown; readonly write?: unknown }, definitions: readonly unknown[]): PluginDeclarationProblem[] {
  const problems: PluginDeclarationProblem[] = [];
  const readScope = inspectEndpoint(declaration.read, definitions, "read", problems);
  const writeScope = inspectEndpoint(declaration.write, definitions, "write", problems);
  if (readScope && writeScope && readScope !== writeScope) problems.push({ path: `${root}.write`, reason: "Settings read and write actions must use the same scope" });
  return problems;
}

function inspectEndpoint(ref: unknown, definitions: readonly unknown[], name: SettingsEndpoint, problems: PluginDeclarationProblem[]): ActionMetadata["scope"] | undefined {
  const path = `${root}.${name}`;
  if (!isJsonObject(ref) || !isId(ref.capability_id)) {
    problems.push({ path, reason: "A settings action reference needs a valid capability_id" });
    return;
  }
  problems.push(...extraFields(ref, ["capability_id"], path));
  const candidates = definitions.filter(isJsonObject).filter(row => row.capability_id === ref.capability_id);
  const definition = candidates[0];
  if (candidates.length !== 1 || !isJsonObject(definition?.action)) {
    problems.push({ path, reason: "A settings action must refer to an action that this owner declares exactly once" });
    return;
  }
  const action = definition.action, expected = endpoints[name];
  const effects: readonly unknown[] = name === "read" ? ["read"] : WRITE_EFFECTS;
  if (definition.operation !== expected.operation || action.kind !== expected.kind || !effects.includes(action.effect)) {
    problems.push({ path, reason: `A settings action must be a ${expected.operation} with effects ${effects.join(" | ")}` });
  }
  const audiences: readonly unknown[] = Array.isArray(action.audiences) ? action.audiences : [];
  const validAudiences = name === "read"
    ? audiences.length > 0
      && new Set(audiences).size === audiences.length
      && audiences.includes("user")
      && audiences.every(audience => (expected.audiences as readonly unknown[]).includes(audience))
    : audiences.length === expected.audiences.length && expected.audiences.every(audience => audiences.includes(audience));
  if (!validAudiences) {
    problems.push({ path, reason: name === "read"
      ? `The audiences of a settings read must include user and be among ${expected.audiences.join(", ")}`
      : `The audiences of a settings action must be ${expected.audiences.join(", ")}` });
  }
  if (action.input_type !== expected.input_type || action.output_type !== SETTINGS_READ_OUTPUT_TYPE
    || !sameSchema(action.input_schema, expected.input_schema) || !sameSchema(action.output_schema, SETTINGS_READ_OUTPUT_SCHEMA)) {
    problems.push({ path, reason: "A settings action must use the platform's fixed input and output types and schema" });
  }
  if (action.scope === "home" || action.scope === "project") return action.scope;
  problems.push({ path, reason: "The scope of a settings action must be home or project" });
}

/**
 * The scene content a plugin takes. Its actions are its own, reach the person, stay in one scope and carry the platform's fixed envelope around the
 * declared body, so a scene is adopted, read back and undone the same way whoever the owner is.
 */
export function validateAdoptsDeclaration(manifest: { readonly adopts?: unknown; readonly actions?: unknown; readonly plugin_uuid?: unknown; readonly ui?: unknown }): readonly PluginDeclarationProblem[] {
  if (manifest.adopts === undefined) return [];
  if (!Array.isArray(manifest.adopts)) return [{ path: "adopts", reason: "adopts must be an array" }];
  const definitions: readonly unknown[] = Array.isArray(manifest.actions) ? manifest.actions : [], owner = draftTextOwner(manifest);
  const problems: PluginDeclarationProblem[] = [], types = new Set<string>();
  for (const [index, entry] of (manifest.adopts as unknown[]).entries()) {
    const at = `adopts[${index}]`;
    if (!isJsonObject(entry)) { problems.push({ path: at, reason: "A content adoption declaration must be an object" }); continue; }
    problems.push(...extraFields(entry, ["type", "title", "schema", "adopt", "read", "revert", "offer"], at), ...wordProblems(entry.title, owner, `${at}.title`));
    if (!isBlueprintContentType(entry.type)) problems.push({ path: `${at}.type`, reason: "The content type must be <owner>.<name>.v<positive integer>" });
    else if (types.has(entry.type)) problems.push({ path: `${at}.type`, reason: "The same content type can only be declared once" });
    else types.add(entry.type);
    try { assertJsonSchema(entry.schema, schemaFailure); }
    catch (error) { problems.push({ path: `${at}.schema`, reason: error instanceof Error ? error.message : "Invalid content schema" }); continue; }
    const body = entry.schema as Parameters<typeof contentAdoptionInputSchema>[0], scopes = new Set<unknown>();
    const endpoint = (name: "adopt" | "read" | "revert" | "offer", input: unknown, output: unknown) => {
      const ref = entry[name], path = `${at}.${name}`;
      if ((name === "revert" || name === "offer") && ref === undefined) return;
      const found = isJsonObject(ref) && isId(ref.capability_id) ? definitions.filter(isJsonObject).filter(row => row.capability_id === ref.capability_id) : [];
      const action = found.length === 1 ? found[0]!.action : undefined;
      if (!isJsonObject(ref) || !isJsonObject(action)) { problems.push({ path, reason: "Must refer to an action that this plugin declares exactly once" }); return; }
      problems.push(...extraFields(ref, ["capability_id"], path));
      scopes.add(action.scope);
      const reads = name === "read" || name === "offer", audiences: readonly unknown[] = Array.isArray(action.audiences) ? action.audiences : [];
      if (found[0]!.operation !== (reads ? "query" : "command") || action.effect !== (reads ? "read" : "local_write")) problems.push({ path, reason: reads ? "The read-back action must be a read-only query" : "Adopt and undo actions can only write local data" });
      if (!audiences.includes("user")) problems.push({ path, reason: "Adoption is started by the person, so the action audiences must include user" });
      if (!sameSchema(action.input_schema, input) || !sameSchema(action.output_schema, output)) problems.push({ path, reason: "Input and output must be the platform's fixed adoption schema, with only body using the declared schema" });
    };
    endpoint("adopt", contentAdoptionInputSchema(body), CONTENT_ADOPTION_RESULT_SCHEMA);
    endpoint("read", contentAdoptionReadInputSchema(body), contentAdoptionReadOutputSchema());
    endpoint("revert", CONTENT_ADOPTION_REVERT_INPUT_SCHEMA, CONTENT_ADOPTION_REVERT_RESULT_SCHEMA);
    endpoint("offer", CONTENT_OFFER_INPUT_SCHEMA, contentOfferOutputSchema(body));
    if (scopes.size > 1) problems.push({ path: at, reason: "Adopt, read-back and undo actions must use the same scope" });
  }
  return problems;
}

function sameSchema(value: unknown, expected: unknown): boolean {
  try { assertJson(value, schemaFailure); return canonicalJsonText(value) === canonicalJsonText(expected); }
  catch { return false; }
}

function entryProblems(value: unknown, owner: TextOwner | null): PluginDeclarationProblem[] {
  const path = `${root}.entries`;
  if (!Array.isArray(value)) return [{ path, reason: "Settings entries must be an array" }];
  const entries: readonly unknown[] = value;
  const problems: PluginDeclarationProblem[] = [], seen = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const at = `${path}[${index}]`;
    if (!isJsonObject(entry)) { problems.push({ path: at, reason: "A settings entry must be an object" }); continue; }
    problems.push(...extraFields(entry, ["key", "title", "summary", "layers", "schema", "consequence", "device_only"], at));
    if (!isText(entry.key)) problems.push({ path: `${at}.key`, reason: "The setting key must be a non-empty string" });
    else if (seen.has(entry.key)) problems.push({ path: `${at}.key`, reason: "Setting key is repeated" });
    else seen.add(entry.key);
    if (!choiceList(entry.layers, SETTINGS_LAYERS) || entry.layers.length === 0) {
      problems.push({ path: `${at}.layers`, reason: "A setting must declare distinct project or personal write layers" });
    }
    if (entry.device_only !== undefined && (entry.device_only !== true || !Array.isArray(entry.layers) || entry.layers.length !== 1 || entry.layers[0] !== "personal"))
      problems.push({ path: at + ".device_only", reason: "A setting for this device only must use the personal layer" });
    if (entry.consequence !== undefined && !choiceList(entry.consequence, SETTINGS_CONSEQUENCES)) {
      problems.push({ path: `${at}.consequence`, reason: `Setting consequences must be distinct values among ${SETTINGS_CONSEQUENCES.join(", ")}` });
    }
    problems.push(...wordProblems(entry.title, owner, `${at}.title`));
    if (entry.summary !== undefined) problems.push(...wordProblems(entry.summary, owner, `${at}.summary`));
    try { assertJsonSchema(entry.schema, schemaFailure); }
    catch (error) { problems.push({ path: `${at}.schema`, reason: error instanceof Error ? error.message : "Invalid setting value schema" }); }
  }
  return problems;
}

function choiceList(value: unknown, choices: readonly string[]): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  const items = new Set<unknown>(value);
  return items.size === value.length && [...items].every(item => typeof item === "string" && choices.includes(item));
}

function wordProblems(value: unknown, owner: TextOwner | null, path: string): PluginDeclarationProblem[] {
  const problems = textRefProblems(value, { literal: false });
  if (problems.length) return problems.map(reason => ({ path, reason }));
  if (owner !== null && tryOwnedTextRef(value, owner) !== null) return [];
  return [{ path, reason: "Keys of setting text must use this owner's prefix or the platform's shared common." }];
}

function extraFields(value: Record<string, unknown>, keys: readonly string[], path: string): PluginDeclarationProblem[] {
  return Object.keys(value).filter(key => !keys.includes(key)).map(key => ({ path: `${path}.${key}`, reason: `Unknown field ${quoted(key)}` }));
}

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
  if (actionScope === "project" && !caller.project_id) throw new ActionError("actions.project_required", "Settings require the current project", { text_key: "common.error.project-required" });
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
  if (current.state !== "ok") throw owner.errors.setting_conflict("Cannot verify the original setting layer", { key: "common.error.setting-unreadable" });
  if ("previous" in recovery) {
    const prior = Object.hasOwn(current.layers, layer) && current.layers[layer] !== undefined ? { set: current.layers[layer] } : { inherit: true };
    if (canonicalJsonText(prior) !== canonicalJsonText(recovery.previous)) throw owner.errors.setting_conflict("Setting layer changed since read", { key: "common.error.setting-changed" });
    return false;
  }
  const original = requireSynchronous(tx.readReceipt({ key, layer, request_id: recovery.undo_of }), synchronous);
  if (!original) {
    throw owner.errors.setting_conflict("Original setting receipt not found", { key: "common.error.setting-undo-unavailable" }, { reason: "receipt_missing", undo_of: recovery.undo_of });
  }
  const proof = original.request.recovery;
  const written = original.result.values[0];
  if (original.request.key !== key || original.request.layer !== layer || original.request.request_id !== recovery.undo_of
    || !proof || !("previous" in proof) || canonicalJsonText(proof.previous) !== canonicalJsonText(input.change)
    || !written || written.key !== key || written.state !== "ok") {
    throw owner.errors.setting_conflict("Setting receipt does not match undo", { key: "common.error.setting-undo-unavailable" });
  }
  const applied = written.layer_revisions?.[layer], now = current.layer_revisions?.[layer];
  if (applied !== undefined && now !== undefined ? applied !== now : written.revision !== current.revision)
    throw owner.errors.setting_conflict("Setting changed since adoption", { key: "common.error.setting-undo-changed" }, { undo_of: recovery.undo_of, reason: "revision_changed" });
  return true;
}

async function writeSetting(owner: SettingsOwner | SettingsFileOwner, scope: SettingsOwnerScope, caller: ActionExecutionContext,
  entries: ReadonlyMap<string, SettingEntryDeclaration>, input: SettingsWriteInput): Promise<SettingsValues> {
  if (!isDirectHuman(caller) || caller.audience !== "user") throw new ActionError("actions.forbidden", "Only a direct human caller may change settings", { text_key: "common.error.setting-person-only" });
  if (input.layer === "project" && !scope.project_id) throw owner.errors.setting_invalid("Project settings require a trusted project", { key: "common.error.project-required" });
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
