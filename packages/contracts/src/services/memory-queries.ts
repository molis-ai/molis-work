import { inputSchemaFor } from "../platform/action-input.js";
import type { ActionDefinition } from "../platform/actions.js";
import type { MemoryItem, MemoryKind, MemoryScope, MemorySource, MemoryState, MemoryFormalKind } from "./memory.js";
import type { AgentMemoryMeta, AgentMemoryPage } from "./agent-host-memory.js";

/** Management displays all declared kinds; write and formation retain their narrower product contract. */
export type MemoryManagementKind = MemoryFormalKind;
export interface MemoryManagementItem extends Omit<MemoryItem, "kind"> {
  /** Canonical selected-set target; never a grant. */
  owner: string;
  kind: MemoryManagementKind;
  classification: NonNullable<AgentMemoryMeta["classification"]> | null;
  expired: boolean;
}
export interface MemoryPageFilter {
  scenes?: string[];
  kinds?: MemoryManagementKind[];
  lifecycles?: string[];
  states?: MemoryState[];
  sources?: MemorySource[];
  expired?: boolean;
  unclassified?: boolean;
}
export interface MemoryPageRequest {
  scope?: MemoryScope;
  character_id?: string;
  filter?: MemoryPageFilter;
  query?: string;
  limit?: number;
  cursor?: string;
}
export interface MemoryPageResponse extends Omit<AgentMemoryPage, "items"> { items: MemoryManagementItem[] }

const text = { type: "string" };
const identifiers = { type: "array", items: { type: "string", minLength: 1, maxLength: 200 } } as const;
const counted = { type: "integer", minimum: 0 }, measured = { anyOf: [counted, { const: "unknown" }] };
const cost = { type: "object", properties: { directory_entries: measured, directory_enumerations: measured,
  directory_traversal: { enum: ["full", "bounded", "unknown"] }, metadata_reads: measured, body_reads: counted },
  required: ["directory_entries", "directory_enumerations", "directory_traversal", "metadata_reads", "body_reads"] };
const classification = { type: "object", properties: { scenes: { type: "array", items: text }, lifecycle: text,
  extra: { type: "object", additionalProperties: { type: "array", items: text } } }, required: ["scenes", "lifecycle"] };
const ownerProperties = { scope: { enum: ["personal", "project", "character"] }, character_id: { type: "string", minLength: 1, maxLength: 200 } } as const;
const filterProperties = { states: { type: "array", items: { enum: ["active", "disabled"] } },
  expired: { type: "boolean" }, unclassified: { type: "boolean" } } as const;
const continuationProperties = { query: { type: "string" }, limit: { type: "integer", minimum: 1 },
  cursor: { type: "string", minLength: 1 } } as const;
const pageProperties = { cursor: text, exhausted: { type: "boolean" }, stopped: { enum: ["end", "limit", "scan-limit", "unknown"] },
  total: { anyOf: [{ type: "object", properties: { kind: { const: "exact" }, value: { type: "integer", minimum: 0 } }, required: ["kind", "value"] },
    { type: "object", properties: { kind: { const: "unknown" } }, required: ["kind"] }] }, scanned: counted, cost };

/** Built at the existing memory Action owner; reuse the formal item schema without broadening write outputs. */
export function memoryPageAction(item: { properties: Record<string, unknown>; required: string[] }, permission: string, writeKinds: readonly MemoryKind[], sources: readonly MemorySource[]): ActionDefinition<MemoryPageRequest, MemoryPageResponse> {
  const kinds = { enum: [...writeKinds, "habit", "project-decision"] } as const;
  return { capability_id: "memory.page", operation: "query", action: {
    scope: "home", subject_kinds: [], kind: "query", effect: "read", scheduling: "concurrent", audiences: ["user"], permissions: [permission],
    title: "Browse memories in batches", description: "Page through memories with their actual categories, states and expiration under current management rights. Do not infer a total before reading all pages.",
    input_schema: inputSchemaFor<MemoryPageRequest>()({ type: "object", properties: {
      ...ownerProperties,
      filter: { type: "object", properties: { scenes: identifiers, kinds: { type: "array", items: kinds }, lifecycles: identifiers,
        ...filterProperties, sources: { type: "array", items: { enum: [...sources] } } } },
      ...continuationProperties,
    } }),
    output_schema: { type: "object", properties: {
      items: { type: "array", items: { type: "object", properties: { ...item.properties, owner: { type: "string", minLength: 1 }, kind: kinds,
        classification: { anyOf: [{ type: "null" }, classification] }, expired: { type: "boolean" } },
        required: [...item.required, "owner", "classification", "expired"] } },
      ...pageProperties,
    }, required: ["items", "exhausted", "stopped", "total", "scanned", "cost"] },
  } };
}
