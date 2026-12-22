import { objectSchema } from "./shared-helpers.js";
import { inputSchemaFor, type InferActionInput } from "./action-types-meta.js";
import type { ActionReference } from "./actions.js";
import type { JsonValue } from "./json.js";
import { SETTINGS_CONSEQUENCES, SETTINGS_LAYERS, type SettingConsequence, type SettingEntryDeclaration, type SettingLayer } from "./ui-core-types.js";

export { SETTINGS_CONSEQUENCES, SETTINGS_LAYERS, type SettingConsequence, type SettingEntryDeclaration, type SettingLayer };

export const SETTINGS_SOURCES = [...SETTINGS_LAYERS, "provider_default"] as const;

export type SettingSource = (typeof SETTINGS_SOURCES)[number];
export type SettingLayers = Partial<Record<SettingSource, JsonValue>>;

export type SettingLayerRevisions = Partial<Record<SettingLayer, string>>;

export interface SettingsDeclaration {
  entries: SettingEntryDeclaration[];
  read: Pick<ActionReference, "capability_id">;
  write: Pick<ActionReference, "capability_id">;
}

export const SETTINGS_READ_INPUT_TYPE = "molis.settings.read.request.v1";
export const SETTINGS_WRITE_INPUT_TYPE = "molis.settings.write.request.v1";
export const SETTINGS_READ_OUTPUT_TYPE = "molis.settings.values.v1";

export interface SettingsReadInput { keys: string[] }

export type EffectiveSetting = { key: string; revision: string } & (
  | { state: "ok"; value_unavailable?: string; value: JsonValue; source: SettingSource; layers?: SettingLayers; layer_revisions?: SettingLayerRevisions }
  | { state: "unavailable"; reason: string }
);

export interface SettingsValues {
  values: EffectiveSetting[];
  /** Overwritten layer value returned on writes so callers can support one-click undo (`P1-06` / Decision 88 D6). */
  previous?: SettingLayerChange<JsonValue>;
}

export type SettingLayerChange<T = JsonValue> = { set: T } | { inherit: true };
type SettingRecovery<T> = { previous: SettingLayerChange<T> } | { undo_of: string };

/**
 * Settings write input.
 *
 * Decision 88 / Ruling 28 D6 closed allowlist (review rule — no new gate):
 * Local `expected_revision` / `expected_version` conflict rejection is permitted ONLY for:
 * 1. `grant` (permission grants), including where a credential is bound: a key, OAuth grant or local MCP setup prepared against a
 *    connection is written only while that connection's revision (`updated_at`) is the one read, so a credential never lands on a
 *    connection since removed, re-pointed to another tenant site or given another key (`C-02`, `C-11`; `apps/local-host/src/connectors/`
 *    `oauth.ts` `activateConnectorConnection`, `access.ts` `checkCandidateKey`, `mcp-transport.ts` `connectLocalMcp`),
 * 2. `acceptance` (human acceptance decisions, `S-acceptance-person-decides`), and
 * 3. `C-12` multi-device cloud sync conflicts.
 *
 * Single-user local settings writes treat `expected_revision` as an optional observation/baseline
 * field only, adopt last-write-wins, return `previous` for one-click undo, and rely on
 * `beforeEffect()` (`C-09`) for cancel/revocation write-stopping.
 */
export interface SettingsWriteInput {
  key: string;
  layer: SettingLayer;
  change: SettingLayerChange<JsonValue>;
  /** An original write binds the observed layer. Its undo names that verified request. */
  recovery?: SettingRecovery<JsonValue>;
  /** Optional observation/baseline revision; local settings writes do not reject on stale or omitted values. */
  expected_revision?: string;
  request_id: string;
}

const nonblank = { type: "string", pattern: "\\S" } as const;
/** The one shape of a setting key; owners reuse it in their declaration schemas (no settings-declaring owner uses it in-repo yet). */
export const SETTING_KEY_SCHEMA = nonblank;
const json = { type: ["null", "boolean", "number", "string", "array", "object"] } as const;

export const SETTINGS_READ_INPUT_SCHEMA = inputSchemaFor<SettingsReadInput>()(objectSchema({
  keys: { type: "array", items: SETTING_KEY_SCHEMA },
}));

// The gateway checks the envelope. The SDK checks bounded JSON and the setting's value schema.
type JsonEnvelope = InferActionInput<typeof json>;
type SettingsWriteEnvelope = Omit<SettingsWriteInput, "change" | "recovery"> & { change: SettingLayerChange<JsonEnvelope>; recovery?: SettingRecovery<JsonEnvelope> };
const change = { oneOf: [objectSchema({ set: json }), objectSchema({ inherit: { const: true } })] } as const;
export const SETTINGS_WRITE_INPUT_SCHEMA = inputSchemaFor<SettingsWriteEnvelope>()(objectSchema({
  key: SETTING_KEY_SCHEMA,
  layer: { type: "string", enum: SETTINGS_LAYERS },
  change,
  recovery: { oneOf: [objectSchema({ previous: change }), objectSchema({ undo_of: nonblank })] },
  expected_revision: nonblank,
  request_id: nonblank,
}, ["key", "layer", "change", "request_id"]));

const observation = { key: SETTING_KEY_SCHEMA, revision: nonblank };
const layers = objectSchema({ project: json, personal: json, provider_default: json }, []);
const available = objectSchema({
  ...observation, state: { const: "ok" }, value_unavailable: nonblank, value: json, source: { type: "string", enum: SETTINGS_SOURCES }, layers,
  layer_revisions: objectSchema({ project: nonblank, personal: nonblank }, []),
}, ["key", "revision", "state", "value", "source"]);
const unavailable = objectSchema({ ...observation, state: { const: "unavailable" }, reason: nonblank });

/** Both actions use this output shape. A write returns its single transaction readback plus the overwritten layer value (`previous`) for one-click undo. */
export const SETTINGS_READ_OUTPUT_SCHEMA = objectSchema({
  values: { type: "array", items: { oneOf: [available, unavailable] } },
  previous: change,
}, ["values"]);
