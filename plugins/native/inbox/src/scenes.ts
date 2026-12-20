import { INBOX_PLUGIN_ID } from "./identity.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { modelReadsAction, ActionError, objectLink, type ActionCallContext, type ActionSceneDefinition, type ActionSceneConfigureOptions, type ActionSceneBinding, type ActionSceneExecutionContext, type ActionSceneHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOME_DOCK_SCENE_ID, type JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { INBOX_DISMISS_OPTION_ID, INBOX_DONE_OPTION_ID, INBOX_NEXT_SCENE_ID, SYSTEM_INBOX_NEXT_FUNCTION_KEY } from "./scene-options.js";

export const inboxNextModelTitle = "Inbox next steps";
export const inboxNextScene: ActionSceneDefinition = {
  scene_id: INBOX_NEXT_SCENE_ID, version: 1, title_text: { key: "inbox.next.title" }, title: "Inbox next steps",
  description: "Recommend next steps from the item content and save suggestions for the person to choose. Suggestions are never executed automatically.",
  trigger: "When an item enters Inbox or the person asks to re-evaluate", scope: "project", subject_kinds: ["inbox_entry"],
  permissions: ["inbox:read", "model:invoke", "judgments:write"], configuration_permissions: ["inbox:write"],
  event_schema: { type: "object", properties: { entry_key: { type: "string", minLength: 1 } }, required: ["entry_key"] },
  input_schema: { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] },
  result_type: "molis.behavior-recommendation.v1",
  default_rule: {
    name_text: { key: "inbox.next.rule.title" }, description_text: { key: "inbox.next.rule.description" },
    function_key: SYSTEM_INBOX_NEXT_FUNCTION_KEY, name: "Suggest an Inbox next step", instructions: "Recommend the next action for this Inbox item based on its original content. Choose only an available option. Leave the decision and execution to the person.", subject_kinds: ["inbox_entry"],
    joins: [HOME_DOCK_SCENE_ID],
    options: [{ key: INBOX_DONE_OPTION_ID, description: "Mark the item as handled." }, { key: INBOX_DISMISS_OPTION_ID, description: "Dismiss the item without marking it as handled." }] },
  recommendation_labels: { "inbox.compose": "Compose a draft", "inbox.verify": "Verify first", "inbox.done": "Mark as handled", "inbox.dismiss": "Dismiss" },
  recommendation_label_texts: {
    "inbox.compose": { key: "inbox.scene.option.compose" },
    "inbox.verify": { key: "inbox.ui.verify-first" },
    "inbox.done": { key: "inbox.ui.mark-handled" },
    "inbox.dismiss": { key: "inbox.ui.ignore" },
  },
  result_schema: { type: "object", properties: { status: { enum: ["ok", "needs_review"] },
    suggested_behavior_ids: { type: "array", items: { enum: ["inbox.compose", "inbox.verify", "inbox.done", "inbox.dismiss"] } } },
  required: ["status", "suggested_behavior_ids"] },
};

export interface InboxJudgmentSubject {
  entry_key: string; revision: number; status: string; content: string;
  readonly staging_id?: string;
}
export interface InboxScenePorts {
  projectId: string;
  binding(): ActionSceneBinding | null;
  save(context: ActionSceneExecutionContext, binding: ActionSceneBinding, options?: ActionSceneConfigureOptions): void | Promise<void>;
  /** Reads what the callbacks of one run see: the entry and the text of the item it points at, both from the run that started them. */
  resolve(entryKey: string, stagingId?: string): InboxJudgmentSubject;
  record(context: ActionSceneExecutionContext, subject: InboxJudgmentSubject, binding: ActionSceneBinding, result: { status: "ok" | "needs_review"; suggested_behavior_ids: string[]; error_code?: string }): JudgmentRecord | Promise<JudgmentRecord>;
}

export function inboxSceneBindingId(projectId: string): string { return `${INBOX_NEXT_SCENE_ID}:${projectId}`; }

/**
 * Trigger identity and revision stay with the consumer; only content goes to the judgment. An entry changed while the model answered does
 * not throw the paid answer away: it is recorded as of the content the model read, and a page shows it as based on an earlier version.
 */
export function createInboxSceneHandler(ports: InboxScenePorts): ActionSceneHandlerBinding {
  const checkedSubject = (state: unknown) => {
    const subject = state as InboxJudgmentSubject;
    // The entry must still be there to record against; how it changed meanwhile does not matter here.
    ports.resolve(subject.entry_key, subject.staging_id);
    return subject;
  };
  return {
    scene_id: inboxNextScene.scene_id, version: inboxNextScene.version,
    bindings: () => { const binding = ports.binding(); return binding ? [binding] : []; },
    targets: caller => { const binding = ports.binding(); return [{ binding_id: inboxSceneBindingId(ports.projectId), title: modelReadsAction(caller) ? inboxNextModelTitle : (tryUiText("inbox.next.title") ?? inboxNextScene.title),
      href: objectLink(ports.projectId, { surface: INBOX_PLUGIN_ID }), revision: binding?.revision ?? null }]; },
    bind: (caller, binding, options) => {
      if (!caller.permissions.includes("inbox:write")) throw new ActionError("actions.forbidden", "Inbox scene binding requires inbox:write", { text_key: "inbox.error.rule-permission" });
      if (binding.binding_id !== inboxSceneBindingId(ports.projectId)) throw new ActionError("actions.binding_invalid", "Unexpected Inbox binding ID for this project", { text_key: "common.error.invalid" });
      return ports.save(caller, binding, options);
    },
    prepare: (_caller, event) => {
      const subject = ports.resolve((event as { entry_key: string }).entry_key);
      if (subject.status !== "open" && subject.status !== "in_progress") throw new ActionError("actions.subject_unavailable", "Cannot prepare a judgment for a closed Inbox entry", { text_key: "inbox.error.reopen-required" });
      return { input: { content: subject.content }, state: subject };
    },
    consume: (caller, _input, result, execution) => {
      const subject = checkedSubject(execution.state);
      const recommendation = result as { status: "ok" | "needs_review"; suggested_behavior_ids: string[] };
      return ports.record(caller, subject, execution.binding, { status: recommendation.status,
        suggested_behavior_ids: recommendation.status === "ok" ? recommendation.suggested_behavior_ids : [] });
    },
    failed: (caller, _input, error, execution) => ports.record(caller, checkedSubject(execution.state), execution.binding, {
      status: "needs_review", suggested_behavior_ids: [],
      error_code: error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "actions.judgment_failed",
    }),
  };
}

/** What starting the next-step judgment of an entry needs of its caller; the Host and Feed each give theirs. */
export interface InboxJudgmentTriggerOptions {
  readonly projectId: string;
  /** The caller of an event that has no person's request behind it (a source tick, a workflow's handoff). */
  context(): ActionCallContext;
  /** Whether `inbox.judgment.evaluate` is ready for this caller: a rule is bound, enabled and usable. Nothing is run to find out. */
  available(caller: ActionCallContext): Promise<boolean>;
  /** Runs `inbox.judgment.evaluate` for the one entry, as the caller. */
  evaluate(entryKey: string, caller: ActionCallContext): Promise<unknown>;
}

/** Judgment errors that invalidate this event's decision (an entry no longer open says `actions.subject_unavailable`); they must not turn a saved Inbox entry into an ingestion failure. */
const TOLERATED_CODES: readonly string[] = ["actions.binding_changed", "actions.binding_missing", "actions.provider_changed", "actions.subject_unavailable"];

/** An automatic trigger has the same caller and scope as its event source, and asks the Inbox's own action to judge. */
export function createInboxJudgmentTrigger(options: InboxJudgmentTriggerOptions) {
  return async (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }, explicitCaller?: ActionCallContext): Promise<void> => {
    if (entry.project_id !== options.projectId) throw new ActionError("actions.scope_mismatch", "Inbox event belongs to another project", { text_key: "common.error.forbidden" });
    const caller = explicitCaller ?? options.context();
    if (!await options.available(caller)) return;
    try {
      await options.evaluate(attentionEntryKey(entry), caller);
    } catch (error) {
      if (error instanceof ActionError && TOLERATED_CODES.includes(error.code)) return;
      if (!await options.available(caller)) return;
      throw error;
    }
  };
}
