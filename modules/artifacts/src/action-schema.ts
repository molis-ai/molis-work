// Shared schemas and input projections for artifact module actions and the plugin-facing artifact client.
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { arraySchema as array, nullableSchema as nullable, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1, pattern: "\\S" } as const;
export const version = { type: "integer", minimum: 1 } as const;
export const uuid = ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid;
export const reference = ARTIFACT_REFERENCE_SCHEMA;
export const consumerTypes = array(object({ artifact_type_id: id, schema_version: version }));

// Payload and metadata retain the producer's JSON contract, including unknown Artifact types.
const fixedFields = {
  version_uuid: uuid, artifact_id: id, version, project_id: id, artifact_type_id: id, schema_version: version,
  producer_plugin_id: id, producer_binding_signature: id, owner_actor_id: id,
  content_kind: { enum: ["inline", "reference"] }, payload: {}, content_ref: nullable(text), content_digest: text,
  size_bytes: { type: "integer", minimum: 0 }, metadata: { type: "object" }, scope: { enum: ["personal", "team_project"] },
  availability: { enum: ["available", "unavailable"] }, unavailable_reason: nullable(text), lifecycle_state: { enum: ["active", "archived"] },
  supersedes_version: nullable(version), created_by: id, created_at: text, archived_at: nullable(text), archived_by: nullable(text),
} as const;
/** Where a 成果 came from: a pinned work object or an imported file (artifact-positioning A1). */
const origin = { oneOf: [
  object({ kind: { const: "pinned" }, subject: object({ kind: id, id }), revision: id }),
  object({ kind: { const: "imported" }, file_name: id }),
] } as const;
/** A process item (A2): exchange data between plugins, without a place in the 成果库. */
export const processRecord = object(fixedFields);
/**
 * A 成果: what people keep and cite, with its origin, title, media type and the process items it came from. Its row is a reference to its body
 * (batch 111-3b); `payload` holds that body only where one version was read with it.
 */
export const record = object({ ...fixedFields, content_kind: { const: "reference" }, origin, title: id, media_type: id, trace: array(reference) });

export const fileImportInput = object({
  source: { const: "file" }, filename: { ...text, minLength: 1, maxLength: 255 },
  content: { ...text, description: "Full UTF-8 text. Alternatively supply the text file to the host with this import." }, title: text,
  source_id: { ...text, minLength: 1, maxLength: 512 },
  original_file: object({
    filename: { ...text, minLength: 1, maxLength: 255 }, mime: { ...text, maxLength: 128 },
    data_base64: { ...text, maxLength: 8_000_000, description: "Original file as base64, up to 6 MB. Omit to use the file the host received for this import." },
  }, ["filename", "mime"]),
}, ["source", "filename"]);
/**
 * A local file: a text document by its `content`, any other file by its original (A3). The original's bytes come inline as
 * `data_base64` (at most 6 MB), or, left out, from the file the Host was given for this import (`ActionCallContext.original_file`,
 * any size; onboarding limits 2026-10-22).
 */
export type ArtifactFileImport = InferActionInput<typeof fileImportInput>;

export const externalImportInput = object({ source: { ...text, minLength: 1 }, url: { ...text, minLength: 1, maxLength: 4096 }, connection_id: id }, ["source", "url"]);
export type ArtifactExternalImport = InferActionInput<typeof externalImportInput>;

export const projectReferenceInput = object({ reference: id }, ["reference"]);
export type ArtifactProjectReferenceInput = InferActionInput<typeof projectReferenceInput>;

const versionProperties = {
  artifact_id: id, version, artifact_type_id: id, schema_version: version,
  content: { oneOf: [object({ kind: { const: "inline" }, payload: {} }), object({
    kind: { const: "reference" }, content_ref: id, digest: id, size_bytes: { type: "integer", minimum: 0 },
    observed_digest: nullable(text), available: { type: "boolean" },
  }, ["kind", "content_ref", "digest", "size_bytes"])] },
  metadata: { type: "object" }, supersedes_version: nullable(version), version_uuid: id,
} as const;
const versionRequired = ["artifact_id", "version", "artifact_type_id", "schema_version", "content"] as const;
// One of the plugin's own process items: by its UUID, or by line and number.
const line = object({ artifact_id: id, version });
const own = { anyOf: [reference, line] } as const;
const result = (artifact: unknown) => object({ artifact, observed_event_cursor: { type: "integer", minimum: 0 }, replayed: { type: "boolean" } });

/** One schema per operation, used by both the Kernel boundary and direct owner operations. */
export const pluginArtifactContracts = {
  read: { input: reference, output: nullable({ anyOf: [record, processRecord] }) },
  // The record of a 成果 this plugin produced, asked for before its content is opened (`PluginArtifactClient.content`).
  own: { input: reference, output: nullable(record) },
  record: { input: object(versionProperties, versionRequired), output: result(processRecord) },
  "process-head": { input: object({ artifact_id: id }), output: nullable(object({ version_uuid: uuid, version })) },
  "process-own": { input: own, output: nullable(processRecord) },
  list: { input: object({ artifact_type_id: id, producer_plugin_id: id }, []), output: array(object({
    version_uuid: uuid, artifact_id: id, version, kind: { enum: ["artifact", "process_item"] },
    artifact_type_id: id, schema_version: version, title: nullable(text), producer_plugin_id: id,
  })) },
};

export type PluginArtifactActionInput<Operation extends keyof typeof pluginArtifactContracts> = InferActionInput<typeof pluginArtifactContracts[Operation]["input"]>;

// Project before validating: JavaScript callers cannot replace trusted identity or add authority.
export const referenceInput = (value: PluginArtifactActionInput<"read">): PluginArtifactActionInput<"read"> => ({ version_uuid: value.version_uuid });
const lineInput = (value: InferActionInput<typeof line>) => ({ artifact_id: value.artifact_id, version: value.version });
export const ownInput = (value: PluginArtifactActionInput<"process-own">) => "version_uuid" in value ? referenceInput(value) : lineInput(value);
const CONSUMABLE_FILTER_KEYS = new Set(Object.keys(pluginArtifactContracts.list.input.properties));

/** Strips `undefined` values from declared optional filter keys before schema validation while keeping invalid or undeclared fields intact. */
export function normalizeConsumableFilter(value: unknown): unknown {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const normalized: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined && CONSUMABLE_FILTER_KEYS.has(key)) continue;
    normalized[key] = entry;
  }
  return normalized;
}

// Copies only the filter's own declared fields after the schema has validated the input: an undeclared field is never read.
export const filterInput = (value: PluginArtifactActionInput<"list"> = {}): PluginArtifactActionInput<"list"> => ({
  ...(Object.hasOwn(value, "artifact_type_id") && value.artifact_type_id !== undefined ? { artifact_type_id: value.artifact_type_id } : {}),
  ...(Object.hasOwn(value, "producer_plugin_id") && value.producer_plugin_id !== undefined ? { producer_plugin_id: value.producer_plugin_id } : {}),
});
export const processInput = (value: PluginArtifactActionInput<"record">): PluginArtifactActionInput<"record"> => ({
  ...lineInput(value),
  artifact_type_id: value.artifact_type_id, schema_version: value.schema_version, content: value.content,
  ...(value.metadata === undefined ? {} : { metadata: value.metadata }),
  ...(value.supersedes_version === undefined ? {} : { supersedes_version: value.supersedes_version }),
  ...(value.version_uuid === undefined ? {} : { version_uuid: value.version_uuid }),
});
