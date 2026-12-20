import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { canonicalJsonValue as canonicalize } from "@molis-ai/molis-work-plugin-sdk";
import { goalErrors, type GoalErrorCode } from "./errors.js";
import {
  goalEventFieldFormats,
  type GoalEventReportProgressInput,
  type ReportGoalWorkEventInput,
  type GoalEventFieldDefinition,
  type GoalEventRequirementBinding,
  type GoalEventTypeDefinition,
  type GoalEventTypeDefinitionInput,
  type GoalEventTypeSource,
} from "../contract/goals.js";

// 决定 90：守 C-05，命中只拒绝。事件处理器须出现在 HTML 标签的属性里，普通文字如「once = 1」仍可保存。
const EXECUTABLE_CONFIG = /<\s*script\b|javascript\s*:|data\s*:\s*text\/html|<\s*iframe\b|<[^>]*[\s/]on[a-z]+\s*=/iu;
const RESERVED_FIELD_IDS = new Set([
  "user_approved",
  "user_approval",
  "approved_by",
  "host_connected",
  "host_connection",
  "independently_verified",
  "independent_verification",
  "fulfillment_state",
  "human_decision",
  "actor_id",
  "actor_kind",
]);
const TYPE_KEYS = new Set(["type_id", "version", "name", "purpose", "semantic_family", "source", "fields"]);
const FIELD_KEYS = new Set(["field_id", "name", "purpose", "format", "required", "source"]);
const REPORT_PROGRESS_KEYS = new Set(["summary", "next_step", "next_actor"]);

export function parseOptionalReportProgress(
  record: GoalEventReportProgressInput | undefined,
): { summary: string; next_step: string | null; next_actor: string | null } | null {
  if (record == null) return null;
  const unexpected = Object.keys(record).filter((key) => !REPORT_PROGRESS_KEYS.has(key));
  if (unexpected.length) {
    throw goalErrors["goals.event_report.unknown_progress_field"]("Unexpected report progress fields", { key: "goals.error.event-report.unknown-progress-field", args: { fields: listArg(unexpected) } }, {
      fields: unexpected,
    });
  }
  const summary = record.summary.trim();
  if (!summary) {
    throw goalErrors["goals.event_progress.summary_required"]("Progress summary is empty", { key: "goals.error.event-progress.summary-required" });
  }
  return {
    summary,
    next_step: record.next_step?.trim() || null,
    next_actor: record.next_actor?.trim() || null,
  };
}

export function assertConfigText(value: string, label: string): string {
  if (EXECUTABLE_CONFIG.test(value)) {
    throw goalErrors["goals.event_config.executable_content"](`Executable content in ${label}`, { key: "goals.error.event-config.executable-content" });
  }
  return value;
}

export function requiredText(value: string | undefined, code: GoalErrorCode, message: string, text: ActionErrorText): string {
  if (typeof value !== "string" || !value.trim()) throw goalErrors[code](message, text);
  return value;
}

function normalizeTypeSource(source: GoalEventTypeSource | undefined, actorId: string): GoalEventTypeSource {
  const kind = source?.kind ?? "local";
  const normalized: GoalEventTypeSource = { kind };
  if (source?.label != null) {
    normalized.label = assertConfigText(source.label, "record type source");
  }
  if (!normalized.label) normalized.label = kind === "runtime" ? `Runtime · ${actorId}` : (tryUiText("goals.event-config.local-definition") ?? "Local definition on this goal");
  return normalized;
}

export function normalizeTypeDefinition(
  input: GoalEventTypeDefinitionInput,
  actorId: string,
): GoalEventTypeDefinition {
  assertAllowedKeys(input, TYPE_KEYS, "record type");
  const typeId = requiredText(input.type_id, "goals.event_config.type_id_required", "Missing record type ID", { key: "common.error.invalid" }).trim();
  if (typeId.includes("/") || /\s/u.test(typeId)) {
    throw goalErrors["goals.event_config.invalid_type_id"]("Whitespace or path separator in record type ID", { key: "common.error.invalid" });
  }
  const name = assertConfigText(requiredText(input.name, "goals.event_config.type_name_required", "Missing record type name", { key: "goals.error.event-config.type-name-required" }).trim(), "record type name");
  const purpose = assertConfigText(requiredText(input.purpose, "goals.event_config.type_purpose_required", "Missing record type purpose", { key: "goals.error.event-config.type-purpose-required" }).trim(), "record type purpose");
  const fields = input.fields.map((field, index) => normalizeField(field, index));
  const seen = new Set<string>();
  for (const field of fields) {
    if (seen.has(field.field_id)) {
      throw goalErrors["goals.event_config.duplicate_field_id"]("Duplicate field ID in record type", { key: "goals.error.event-config.duplicate-field-id", args: { field: field.name } }, { field_id: field.field_id });
    }
    seen.add(field.field_id);
  }
  return {
    type_id: typeId,
    version: input.version,
    name,
    purpose,
    semantic_family: input.semantic_family,
    source: normalizeTypeSource(input.source, actorId),
    fields,
  };
}

function normalizeField(field: GoalEventTypeDefinitionInput["fields"][number], index: number): GoalEventFieldDefinition {
  assertAllowedKeys(field, FIELD_KEYS, `field ${index + 1}`);
  const fieldId = requiredText(field.field_id, "goals.event_config.field_id_required", "Missing record field ID", { key: "common.error.invalid" }).trim();
  if (RESERVED_FIELD_IDS.has(fieldId)) {
    throw goalErrors["goals.event_config.reserved_field"]("Reserved field ID in record type", { key: "goals.error.event-config.reserved-field" }, { field_id: fieldId });
  }
  if (!goalEventFieldFormats.includes(field.format)) {
    throw goalErrors["goals.event_config.unsupported_field_format"]("Unsupported record field format", { key: "goals.error.event-config.unsupported-field-format" }, { field_id: fieldId });
  }
  const source = field.source
    ? {
        kind: field.source.kind,
        ...(field.source.label ? { label: assertConfigText(field.source.label, "field source") } : {}),
      }
    : { kind: "local" as const };
  return {
    field_id: fieldId,
    name: assertConfigText(requiredText(field.name, "goals.event_config.field_name_required", "Missing record field name", { key: "goals.error.event-config.field-name-required", args: { number: index + 1 } }).trim(), "field name"),
    purpose: assertConfigText(requiredText(field.purpose, "goals.event_config.field_purpose_required", "Missing record field purpose", { key: "goals.error.event-config.field-purpose-required", args: { number: index + 1 } }).trim(), "field purpose"),
    format: field.format,
    required: field.required,
    source,
  };
}

export function assertNextTypeVersion(previous: GoalEventTypeDefinition, next: GoalEventTypeDefinition): void {
  if (next.type_id !== previous.type_id) {
    throw goalErrors["goals.event_config.invalid_type_id"]("New record type version changed the type ID", { key: "common.error.invalid" });
  }
}

function typeShape(type: Pick<GoalEventTypeDefinition, "type_id" | "version" | "name" | "purpose" | "semantic_family" | "fields">): unknown {
  return canonicalize({
    type_id: type.type_id,
    version: type.version,
    name: type.name,
    purpose: type.purpose,
    semantic_family: type.semantic_family ?? null,
    fields: type.fields.map((field) => ({
      field_id: field.field_id,
      name: field.name,
      purpose: field.purpose,
      format: field.format,
      required: field.required,
    })),
  });
}

export function sameTypeShape(
  left: Pick<GoalEventTypeDefinition, "type_id" | "version" | "name" | "purpose" | "semantic_family" | "fields">,
  right: Pick<GoalEventTypeDefinition, "type_id" | "version" | "name" | "purpose" | "semantic_family" | "fields">,
): boolean {
  return JSON.stringify(typeShape(left)) === JSON.stringify(typeShape(right));
}

export function normalizeBinding(input: GoalEventRequirementBinding): GoalEventRequirementBinding {
  return {
    type_id: requiredText(input.type_id, "goals.event_config.binding_type_required", "Missing record type ID for requirement binding", { key: "common.error.invalid" }).trim(),
    requirement_id: requiredText(input.requirement_id, "goals.event_config.binding_requirement_required", "Missing requirement ID for binding", { key: "common.error.invalid" }).trim(),
  };
}

export function ownStringRecord(value: unknown): Record<string, string> {
  const record = Object.create(null) as Record<string, string>;
  if (value == null || typeof value !== "object" || Array.isArray(value)) return record;
  for (const key of Object.keys(value)) {
    const item = (value as Record<string, unknown>)[key];
    if (typeof item === "string") setOwn(record, key, item);
  }
  return record;
}

export function normalizePayload(
  fields: GoalEventFieldDefinition[],
  payload: ReportGoalWorkEventInput["fields"],
): Record<string, string> {
  const allowed = new Map(fields.map((field) => [field.field_id, field]));
  const normalized = Object.create(null) as Record<string, string>;
  for (const key of Object.keys(payload)) {
    if (RESERVED_FIELD_IDS.has(key)) {
      throw goalErrors["goals.event_report.forged_authority"]("Report fields cannot assert authority", { key: "goals.error.event-report.forged-authority" }, { field_id: key });
    }
    const field = allowed.get(key);
    if (!field) throw goalErrors["goals.event_report.unknown_field"]("Report field is not defined for this record type", { key: "goals.error.event-report.unknown-field" }, { field_id: key });
    setOwn(normalized, key, payload[key]);
  }
  for (const field of fields) {
    const value = Object.hasOwn(normalized, field.field_id) ? normalized[field.field_id] : undefined;
    if (field.required && (value == null || !value.trim())) {
      throw goalErrors["goals.event_report.missing_required_field"]("Required report field is missing", { key: "goals.error.event-report.missing-required-field", args: { field: field.name } }, { field_id: field.field_id });
    }
    if (!Object.hasOwn(normalized, field.field_id)) setOwn(normalized, field.field_id, "");
  }
  return normalized;
}

function setOwn(target: Record<string, string>, key: string, value: string): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

export function assertAllowedKeys(
  value: object,
  allowed: Set<string>,
  label: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw goalErrors["goals.event_config.unsupported_property"](`Unsupported property on ${label}`, { key: "goals.error.event-config.unsupported-property" });
    }
  }
}
