/** Shared wire shapes for workspace plugin actions; authority stays outside business input. */
import { objectSchema } from "../platform/object-schema.js";
import { ARTIFACT_REFERENCE_SCHEMA } from "./artifact-reference.js";
export { objectSchema as object };
export const text = { type: "string" } as const, id = { type: "string", minLength: 1 } as const, integer = { type: "integer", minimum: 0 } as const,
  version = { type: "integer", minimum: 1 } as const, boolean = { type: "boolean" } as const;
export const nullable = <const S extends Record<string, unknown>>(schema: S) => ({ anyOf: [schema, { type: "null" }] }) as const;
export const path = { type: "array", minItems: 1, maxItems: 64, items: { type: "string", minLength: 1, maxLength: 255 } } as const;
export const rootPath = { ...path, minItems: 0 } as const;
export const reference = ARTIFACT_REFERENCE_SCHEMA;
export const workspace = objectSchema({ workspace_id: id, name: text, handle: id });
export const snapshot = objectSchema({ workspace: objectSchema({ workspace_id: id, name: text }), path, text, start: integer, end: integer }, ["workspace", "path", "text"]);
export const fileMode = { enum: ["100644", "100755"] } as const;
export const fileResult = { oneOf: [
  objectSchema({ outcome: { const: "directory" }, entries: { type: "array", items: objectSchema({ name: text, path, kind: { enum: ["file", "directory", "other"] } }) }, truncated: boolean }),
  objectSchema({ outcome: { const: "text" }, text, fingerprint: id, mode: fileMode }, ["outcome", "text", "fingerprint"]),
  objectSchema({ outcome: { const: "too-large" }, bytes: integer, limit: integer }),
  // Content that was read but cannot be shown as text carries its fingerprint, so a reference can be written from it (`WorkspaceFileResult`).
  objectSchema({ outcome: { const: "binary" }, fingerprint: id }),
  objectSchema({ outcome: { const: "unsupported" }, fingerprint: id }, ["outcome"]),
  objectSchema({ outcome: { enum: ["missing", "denied", "changed"] } }),
] };
/** Full Artifact envelope remains owned/versioned by Artifacts; consumers need this fixed identity and origin. */
export const publication = objectSchema({ artifact: { type: "object", required: ["version_uuid", "artifact_id", "version", "owner_actor_id", "created_by", "created_at", "payload"],
  properties: { version_uuid: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid, artifact_id: id, version, owner_actor_id: id, created_by: id, created_at: id, payload: {} } }, observed_event_cursor: integer, replayed: boolean });
