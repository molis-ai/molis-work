import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

// Current Host and review refusals kept their caller-error status at the shared exit.
export const agentErrors = defineErrorCodes("agent", {
  history_invalid: 'invalid', history_waiting: 'unavailable', history_scope: 'forbidden',
  /** The model's runtime would not take a picture of this round, for its own size or for all it already holds: its own words are in `details.reason`. */
  material_too_large: "too_large",
  material_batch_too_large: "too_large",
  material_capacity_full: "too_large",
  /** A pick the person brought could not be read as the round started: `details.failed_materials` lists each (`AgentUnreadableMaterial`). */
  material_unreadable: "invalid",
  image_over_runtime_size: "too_large",
  images_over_runtime_total: "too_large",
  answer_invalid: "invalid",
  capability_unavailable: "invalid",
  /** A check the person wrote cannot be kept as it is. */
  check_invalid: "invalid",
  /** A stored check record has another shape than this build reads: a Host-side record, not the caller's input. */
  check_unreadable: "internal",
  checkpoint_unknown: "not_found",
  collaboration_check_not_read: "forbidden",
  collaboration_check_refused: "forbidden",
  collaboration_conflict: "conflict",
  collaboration_unknown: "invalid",
  command_receipt_unknown: "not_found",
  control_failed: "internal",
  directory_busy: "conflict",
  directory_unauthorized: "invalid",
  delegation_invalid: "invalid",
  delegation_unreadable: "unavailable",
  delegation_changed: "conflict",
  delegation_ended: "forbidden",
  delegation_cancellation_pending: "conflict",
  /** What was handed to another conversation is no longer this one's to start, ask or take from: withdrawn, reassigned, or under another permission. */
  handout_changed: "conflict",
  handout_unknown: "not_found",
  handout_scope: "forbidden",
  handout_limit: "invalid",
  handout_state: "conflict",
  handout_invalid: "invalid",
  handout_withdrawn: "cancelled",
  input_applied: "conflict",
  /** The page sent a supplement again under a key that already carries another content. */
  input_key_reused: "invalid",
  input_not_queued: "conflict",
  input_not_origin: "invalid",
  /** The key a model or connection call uses changed under it, or cannot be read: the person reconnects it. */
  model_credential_changed: "conflict",
  model_credential_unavailable: "unavailable",
  /** An external MCP server the person named cannot be saved, connected or used as asked: the message says why. */
  mcp_refused: "invalid",
  memory_conflict: "conflict",
  memory_missing: "not_found",
  memory_read_changed: "conflict",
  message_closed: "conflict",
  message_unknown: "not_found",
  offer_mismatch: "forbidden",
  offer_unknown: "not_found",
  pending_not_open: "invalid",
  pending_unknown: "invalid",
  plan_input_invalid: "invalid",
  plan_not_admitted: "invalid",
  /** A change to a step of the board its current state does not allow: the message says why. */
  plan_step_refused: "conflict",
  /** The step is under way or has ended, so it stays as it is: the person adds a new one instead. */
  board_step_started: "conflict",
  picture_unknown: "not_found",
  plan_step_unknown: "not_found",
  pinned_revision_mismatch: "conflict",
  /** The person cannot settle this unfinished operation the way they asked: the message says why. */
  recovery_refused: "conflict",
  /** The queued round asked to start is no longer in the queue: the person gave it up, or a round already started for it. */
  queue_given_up: "conflict",
  review_already_decided: "invalid",
  review_not_approved: "invalid",
  review_not_permitted: "forbidden",
  review_unknown: "invalid",
  review_unreadable: "unavailable",
  review_version_changed: "conflict",
  review_decision_pending: "conflict",
  role_execution_exceeded: "invalid",
  role_tool_unknown: "invalid",
  role_not_declared: "invalid",
  role_not_frozen: "invalid",
  run_unknown: "invalid",
  runtime_closed: "unavailable",
  runtime_duplicate: "invalid",
  runtime_unknown: "invalid",
  session_busy: "conflict",
  session_unknown: "invalid",
  storage_busy: "conflict",
  storage_root_invalid: "invalid",
}, { command_receipt_unknown: "check_result" });

/** Refused as nobody but the person may do it: neither their own act nor the plugin's open page asks. */
export const notThePerson = (message: string): ActionError => new ActionError("actions.forbidden", message, { kind: "forbidden", text_key: "common.error.forbidden" });

/** The session is there no more, for whoever still holds a reference to it. */
export const sessionGone = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "agent.session_unknown";
