import type { ActionExecutionContext } from "./actions.js";

/**
 * Where each field of a call may go. `plugin`: plugin code sees it on the context its handler or availability check is given.
 * `nested`: it stays on a call the Host makes for a plugin as that call's original caller. `judgment`: it stays on the caller a judgment
 * the running action asks for is made as, which is still the same running action.
 */
interface CallFieldRule { readonly plugin: boolean; readonly nested: boolean; readonly judgment: boolean }
/** About the call and its caller: everyone it passes through may know it. */
const CALL: CallFieldRule = { plugin: true, nested: true, judgment: true };
/** The Host's own, true for everything the call causes: it follows the call and no plugin code sees it. */
const HOST: CallFieldRule = { plugin: false, nested: true, judgment: true };
/** Given to the one handler the Host called; its further calls carry none of it. */
const HANDLER: CallFieldRule = { plugin: true, nested: false, judgment: false };
/** The running handler's own controls: a judgment it asks for still runs inside it, a call it makes gets its own from the dispatcher. */
const RUNNING: CallFieldRule = { plugin: true, nested: false, judgment: true };
/** Narrows what the running action may read: kept for the judgments it asks for, which must stay as narrow. */
const NARROWING: CallFieldRule = { plugin: false, nested: false, judgment: true };
/** The Host's word about this one call. It goes nowhere else. */
const ONE_CALL: CallFieldRule = { plugin: false, nested: false, judgment: false };

/**
 * The one table of what a call hands on (62-4B-2c). Every field of the call context is here or this file does not compile, and a field that
 * reaches the Host without being here goes nowhere (`callFieldsFor`), so a new Host field is never shown to a plugin by being forgotten.
 */
const ACTION_CALL_FIELDS = {
  call_id: CALL, actor_id: CALL, principal: CALL, audience: CALL, project_id: CALL, locale: CALL, audit_actor_id: CALL, user_action: CALL,
  runtime_session_id: CALL, runtime_session_missing: CALL, plugin_install_id: CALL,
  delegated_by: CALL, delegated_audience: CALL, enclosing_plugins: CALL,
  query_only: CALL, allowed_effects: CALL, permissions: CALL, allowed_actions: CALL,
  validate_authority: CALL, assert_authority_current: CALL, validate_permissions: CALL, signal: CALL,

  delegated_from_person: HOST, host_plugin: HOST, artifact_read_callers: HOST, selected_files: HOST, context_reader: HOST,
  reviewed_account: HOST, account_visible: HOST, role_visible: HOST, kept_to_grant: HOST, reads_through: HOST, plugin_round_report: HOST, pieces_of_work: HOST, for_model: HOST, person_only: HOST, answers_plugins: HOST, reads_without: HOST,

  assistant_reply: HANDLER, original_file: HANDLER, original_input: HANDLER, delegated_action: HANDLER,

  judgment_use: RUNNING, on_progress: RUNNING, retain_background_authority: RUNNING, execution_signal: RUNNING, provideSubjectState: RUNNING,
  beforeEffect: RUNNING, current_action: RUNNING, parent_action: RUNNING, kept_from_ai: RUNNING, retainAuthority: RUNNING, retainBackgroundAuthority: RUNNING,

  runtime_memory: NARROWING, memory_context_selection: NARROWING, assert_memory_sources_current: NARROWING,

  acting_for: ONE_CALL, subject_state_capture: ONE_CALL, memory_read_mode: ONE_CALL, memory_operation_id: ONE_CALL, memory_session: ONE_CALL,
  named_skills: ONE_CALL, skill_round: ONE_CALL, calling_plugin_uuid: ONE_CALL, calling_install_id: ONE_CALL, direct_person_entry: ONE_CALL,
  account: ONE_CALL, asks_person: ONE_CALL, delegated_asks_person: ONE_CALL,
} as const satisfies Record<keyof ActionExecutionContext, CallFieldRule>;

/** A copy of the call with only the fields that may go to `place`. The values are the caller's own. */
export function callFieldsFor<C extends object>(caller: C, place: keyof CallFieldRule): C {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(caller)) {
    if (Object.hasOwn(ACTION_CALL_FIELDS, key) && ACTION_CALL_FIELDS[key as keyof typeof ACTION_CALL_FIELDS][place]) copy[key] = caller[key as keyof C];
  }
  return copy as C;
}
