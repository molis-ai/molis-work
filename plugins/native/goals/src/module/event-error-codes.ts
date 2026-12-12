import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

const goals_event_config = defineErrorCodes("goals.event_config", {
  binding_requirement_required: "invalid",
  binding_type_required: "invalid",
  cannot_rewrite_type: "invalid",
  cross_goal_requirement: "invalid",
  duplicate_field_id: "invalid",
  duplicate_type_id: "invalid",
  executable_content: "invalid",
  field_id_required: "invalid",
  field_name_required: "invalid",
  field_purpose_required: "invalid",
  fields_required: "invalid",
  invalid_type_id: "invalid",
  invalid_type_version: "invalid",
  no_changes: "invalid",
  requirement_not_found: "invalid",
  reserved_field: "invalid",
  type_id_required: "invalid",
  type_name_required: "invalid",
  type_purpose_required: "invalid",
  type_version_gap: "invalid",
  unsupported_field_format: "invalid",
  unsupported_property: "invalid",
});

const goals_event_list = defineErrorCodes("goals.event_list", {
  invalid_cursor: "invalid",
  invalid_limit: "invalid",
});

const goals_event_report = defineErrorCodes("goals.event_report", {
  cross_goal_reference: "invalid",
  forged_authority: "invalid",
  invalid_actor_kind: "invalid",
  missing_required_field: "invalid",
  title_required: "invalid",
  type_required: "invalid",
  unknown_field: "invalid",
  unknown_progress_field: "invalid",
});

const goals_event_requirement = defineErrorCodes("goals.event_requirement", {
  unread: "unavailable",
});

const goals_event_type = defineErrorCodes("goals.event_type", {
  not_found: "invalid",
  version_not_found: "invalid",
});

export const eventErrors = {
  "goals.event_config.binding_requirement_required": goals_event_config.binding_requirement_required,
  "goals.event_config.binding_type_required": goals_event_config.binding_type_required,
  "goals.event_config.cannot_rewrite_type": goals_event_config.cannot_rewrite_type,
  "goals.event_config.cross_goal_requirement": goals_event_config.cross_goal_requirement,
  "goals.event_config.duplicate_field_id": goals_event_config.duplicate_field_id,
  "goals.event_config.duplicate_type_id": goals_event_config.duplicate_type_id,
  "goals.event_config.executable_content": goals_event_config.executable_content,
  "goals.event_config.field_id_required": goals_event_config.field_id_required,
  "goals.event_config.field_name_required": goals_event_config.field_name_required,
  "goals.event_config.field_purpose_required": goals_event_config.field_purpose_required,
  "goals.event_config.fields_required": goals_event_config.fields_required,
  "goals.event_config.invalid_type_id": goals_event_config.invalid_type_id,
  "goals.event_config.invalid_type_version": goals_event_config.invalid_type_version,
  "goals.event_config.no_changes": goals_event_config.no_changes,
  "goals.event_config.requirement_not_found": goals_event_config.requirement_not_found,
  "goals.event_config.reserved_field": goals_event_config.reserved_field,
  "goals.event_config.type_id_required": goals_event_config.type_id_required,
  "goals.event_config.type_name_required": goals_event_config.type_name_required,
  "goals.event_config.type_purpose_required": goals_event_config.type_purpose_required,
  "goals.event_config.type_version_gap": goals_event_config.type_version_gap,
  "goals.event_config.unsupported_field_format": goals_event_config.unsupported_field_format,
  "goals.event_config.unsupported_property": goals_event_config.unsupported_property,
  "goals.event_list.invalid_cursor": goals_event_list.invalid_cursor,
  "goals.event_list.invalid_limit": goals_event_list.invalid_limit,
  "goals.event_report.cross_goal_reference": goals_event_report.cross_goal_reference,
  "goals.event_report.forged_authority": goals_event_report.forged_authority,
  "goals.event_report.invalid_actor_kind": goals_event_report.invalid_actor_kind,
  "goals.event_report.missing_required_field": goals_event_report.missing_required_field,
  "goals.event_report.title_required": goals_event_report.title_required,
  "goals.event_report.type_required": goals_event_report.type_required,
  "goals.event_report.unknown_field": goals_event_report.unknown_field,
  "goals.event_report.unknown_progress_field": goals_event_report.unknown_progress_field,
  "goals.event_requirement.unread": goals_event_requirement.unread,
  "goals.event_type.not_found": goals_event_type.not_found,
  "goals.event_type.version_not_found": goals_event_type.version_not_found,
} as const;
