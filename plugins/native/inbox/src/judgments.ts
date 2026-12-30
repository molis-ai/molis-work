import { setImmediate } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { ActionError, bindActionClient, modelReadsAction, objectLink, sameSlotRule, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionReference, type ExactActionReference, type JudgmentSlot, type JudgmentSlotChange, type JudgmentSlots, type JudgmentUse } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOME_DOCK_USE_ID, ruleFunctionKey, type JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { PartitionPluginDatabaseDeclaration, PluginJudgmentsClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { askForRecord, ruleStillServes, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FEED_PLUGIN_ID, INBOX_COMPOSE_OPTION_ID, INBOX_DISMISS_OPTION_ID, INBOX_DONE_OPTION_ID, INBOX_NEXT_USE_ID, INBOX_PLUGIN_ID, INBOX_VERIFY_OPTION_ID, SYSTEM_INBOX_NEXT_FUNCTION_KEY } from "./identity.js";
import { inboxActions, inboxErrors, type InboxActionPorts, type InboxJudgment } from "./actions.js";
import { isActiveInboxStatus } from "./projection.js";

/** Which judgment rule Inbox uses in each partition, one row for its one slot. */
const INBOX_JUDGMENT_SLOTS_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS inbox_judgment_slots (
      slot_id TEXT PRIMARY KEY,
      rule_json TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      revision TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
`;

/**
 * Inbox's own library in each partition (`<partition>/libraries/<plugin_uuid>.db`, 113-4 ②). The Inbox entries are Attention's,
 * the items they point at are Feed's, the judgments are the platform's ledger; which rule Inbox uses is Inbox's own fact and lives
 * here, along with Inbox's domain journal (`events`/`idempotency_records`, managed by the Host via `journal:project`).
 */
export const INBOX_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "inbox.project-deletion.data" }, order: 55 },
  version: 1,
  schema: INBOX_JUDGMENT_SLOTS_SCHEMA_SQL,
  read_permission: "storage:private",
  write_permission: "storage:private",
};

/** The two statements the slot needs, synchronous like the transaction it runs in. */
export interface InboxSql {
  get(statement: string, ...parameters: unknown[]): unknown;
  run(statement: string, ...parameters: unknown[]): { changes: number | bigint };
}

export interface InboxJudgmentSlot { readonly rule: ExactActionReference; readonly enabled: boolean; readonly revision: string }

/** The rule Inbox uses in this partition and whether it is on. The last save wins; the revision moves with each one that changes something. */
export function readInboxJudgmentSlot(sql: Pick<InboxSql, "get">): InboxJudgmentSlot | null {
  const row = sql.get("SELECT rule_json, enabled, revision FROM inbox_judgment_slots WHERE slot_id = ?", INBOX_NEXT_USE_ID) as { rule_json: string; enabled: number; revision: string } | undefined;
  return row ? { rule: JSON.parse(row.rule_json) as ExactActionReference, enabled: Boolean(row.enabled), revision: row.revision } : null;
}

/** Whether anything changed. */
export function saveInboxJudgmentSlot(sql: InboxSql, { rule, enabled }: Pick<InboxJudgmentSlot, "rule" | "enabled">): boolean {
  const current = readInboxJudgmentSlot(sql);
  if (current?.enabled === enabled && current.rule.capability_id === rule.capability_id && current.rule.provider_id === rule.provider_id) return false;
  sql.run(`INSERT INTO inbox_judgment_slots (slot_id, rule_json, enabled, revision, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(slot_id) DO UPDATE SET rule_json = excluded.rule_json, enabled = excluded.enabled, revision = excluded.revision, updated_at = excluded.updated_at`,
  INBOX_NEXT_USE_ID, JSON.stringify({ capability_id: rule.capability_id, provider_id: rule.provider_id }), enabled ? 1 : 0, randomUUID(), new Date().toISOString());
  return true;
}

/** One change of the slot: what it was before (null: no rule had been chosen) and the revision the change made. */
export interface InboxSlotChange { readonly revision: string; readonly before: InboxJudgmentSlot | null }

/** Puts back what a change replaced, its revision with it, so the suggestions made for that rule hold again. Refused if the slot changed since. */
export function restoreInboxJudgmentSlot(sql: InboxSql, { revision, before }: InboxSlotChange): void {
  if (readInboxJudgmentSlot(sql)?.revision !== revision) throw inboxErrors.conflict("Inbox judgment rule changed after the change being undone", { key: "inbox.error.undo-changed" });
  if (!before) sql.run("DELETE FROM inbox_judgment_slots WHERE slot_id = ?", INBOX_NEXT_USE_ID);
  else sql.run("UPDATE inbox_judgment_slots SET rule_json = ?, enabled = ?, revision = ?, updated_at = ? WHERE slot_id = ?",
    JSON.stringify({ capability_id: before.rule.capability_id, provider_id: before.rule.provider_id }), before.enabled ? 1 : 0, before.revision, new Date().toISOString(), INBOX_NEXT_USE_ID);
}

const INBOX_NEXT_MODEL_TITLE = "Inbox next steps";
export const inboxNextUse: JudgmentUse = {
  use_id: INBOX_NEXT_USE_ID, title_text: { key: "inbox.next.title" }, title: INBOX_NEXT_MODEL_TITLE,
  description: "Recommend next steps from the item content and save suggestions for the person to choose. Suggestions are never executed automatically.", description_text: { key: "inbox.next.description" },
  trigger: "When an item enters Inbox or the person asks to re-evaluate", trigger_text: { key: "inbox.next.trigger" }, subject_kinds: ["inbox_entry"],
  options: [
    { key: INBOX_COMPOSE_OPTION_ID, title: "Compose a draft", title_text: { key: "inbox.judgment.option.compose" } },
    { key: INBOX_VERIFY_OPTION_ID, title: "Verify first", title_text: { key: "inbox.ui.verify-first" } },
    { key: INBOX_DONE_OPTION_ID, title: "Mark as handled", title_text: { key: "inbox.ui.mark-handled" } },
    { key: INBOX_DISMISS_OPTION_ID, title: "Dismiss", title_text: { key: "inbox.ui.ignore" } },
  ],
  default_rule: {
    name_text: { key: "inbox.next.rule.title" }, description_text: { key: "inbox.next.rule.description" },
    function_key: SYSTEM_INBOX_NEXT_FUNCTION_KEY, name: "Suggest an Inbox next step", instructions: "Recommend the next action for this Inbox item based on its original content. Choose only an available option. Leave the decision and execution to the person.", subject_kinds: ["inbox_entry"],
    joins: [HOME_DOCK_USE_ID],
    options: [{ key: INBOX_DONE_OPTION_ID, description: "Mark the item as handled." }, { key: INBOX_DISMISS_OPTION_ID, description: "Dismiss the item without marking it as handled." }] },
};

/** Judgment errors that invalidate this event's decision (an entry no longer open says `actions.subject_unavailable`); they must not turn a saved Inbox entry into an ingestion failure. */
const TOLERATED_CODES: readonly string[] = ["actions.binding_changed", "actions.binding_missing", "actions.provider_changed", "actions.subject_unavailable"];

/**
 * The next-step judgment of an Inbox entry, started by something that made the entry: it asks the Inbox's own action to judge, as the
 * caller of the event, and passes over what that action says has no next step to judge. The Inbox is a plugin of the project's
 * Runtime; the Host knows its action, not its code, and takes this from the plugin's package.
 */
export function inboxJudgmentTrigger(options: { actions: ActionClient; projectId: string; /** The caller of an event that has no person's request behind it. */ context(): ActionCallContext }) {
  const evaluate = inboxActions.evaluateJudgment;
  return async (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }, explicitCaller?: ActionCallContext): Promise<void> => {
    if (entry.project_id !== options.projectId) throw new ActionError("actions.scope_mismatch", "Inbox event belongs to another project", { text_key: "common.error.forbidden" });
    const caller = explicitCaller ?? options.context();
    const available = async () => (await options.actions.discover(caller)).some(view => view.capability_id === evaluate.capability_id && view.availability.available);
    if (!await available()) return;
    try { await bindActionClient(options.actions, () => caller).invoke(evaluate, { entry_keys: [attentionEntryKey(entry)] }); }
    catch (error) {
      if (error instanceof ActionError && TOLERATED_CODES.includes(error.code)) return;
      if (!await available()) return;
      throw error;
    }
  };
}

/** The text of the Feed item an entry points at, as Feed's `feed.items.content` gives it. */
export interface InboxFeedContent {
  readonly item_id: string;
  readonly revision: number;
  readonly title: string;
  readonly summary: string | null;
  readonly body: string | null;
  /** The text was too large to read: what is here is not all of it. */
  readonly body_omitted: boolean;
  readonly materials: ReadonlyArray<{ readonly content: string | null; readonly preview: string | null }>;
}

/** The entry as the judgment reads it. */
export interface InboxJudgmentEntry { readonly owner_plugin_uuid?: string; readonly entry_key: string; readonly status: string; readonly reason: string; readonly detail: unknown;
  readonly subject_type: string; readonly subject_id: string }

/** Said to the model, so that the summary is not taken for all of a message whose text was too large to read. */
const TEXT_LEFT_OUT = "The text of this message was too large to read. What is given here is not all of it.";

/** What a judgment of an entry reads: the reason, the item's text and the entry's detail; one string, so a change anywhere changes it. */
export function judgmentContent(entry: InboxJudgmentEntry, item: InboxFeedContent | null): string {
  return [entry.reason, item?.title, item?.summary, item?.body, ...(item?.materials.map(material => material.content || material.preview) ?? []), item?.body_omitted ? TEXT_LEFT_OUT : "", JSON.stringify(entry.detail)]
    .filter(Boolean).join("\n");
}

export interface InboxJudgmentOptions {
  readonly projectId: string;
  readonly judgments: PluginJudgmentsClient;
  /** Inbox's own row for its slot (`inbox_judgment_slots`); a write waits for the caller's last check. Saving answers null when nothing changed. */
  readonly slot: { get(): InboxJudgmentSlot | null; save(caller: ActionExecutionContext, slot: Pick<InboxJudgmentSlot, "rule" | "enabled">): Promise<InboxSlotChange | null>;
    restore(caller: ActionExecutionContext, change: InboxSlotChange): Promise<void> };
  /** Reads the entry from Attention by Inbox's key for it; throws `inbox.entry_not_found`. */
  entry(entryKey: string): InboxJudgmentEntry;
  /** All waiting entries at once, for reading several. */
  entries(): readonly InboxJudgmentEntry[];
  /** Reads the text of one Feed item through Feed's action, for the running action's caller. */
  content(itemId: string): Promise<InboxFeedContent>;
  /** The judgment becomes an event of the entry's history. */
  recordEvent(caller: ActionCallContext, judgment: JudgmentRecord): Promise<void>;
}

type InboxJudgmentPorts = Required<Pick<InboxActionPorts, "readJudgment" | "writeJudgment" | "restoreJudgment" | "judgmentSlots" | "changeJudgmentSlot" | "evaluateJudgment" | "judgmentAvailability" | "recommendations">>;

/** What a judgment read: the content alone. A new revision or status of the entry does not make a judgment of the same content an old one. */
const subjectRevision = (content: string) => sha256Json(content);
const isFeedItem = (entry: InboxJudgmentEntry) => (!entry.owner_plugin_uuid || entry.owner_plugin_uuid === FEED_PLUGIN_ID) && entry.subject_type === "feed_item";
const ruleRequired = () => new ActionError("actions.binding_invalid", "Selected Inbox judgment rule not found", { text_key: "inbox.error.rule-required" });

async function readState(options: InboxJudgmentOptions, caller: ActionCallContext) {
  const model = modelReadsAction(caller), slot = options.slot.get();
  const [rules, rule] = await Promise.all([options.judgments.rules(INBOX_NEXT_USE_ID), slot && options.judgments.describe(INBOX_NEXT_USE_ID, slot.rule)]);
  const reason = () => {
    if (!slot) return model ? "actions.binding_required" : uiText.text("inbox.judgment.rule-unbound");
    if (!slot.enabled) return model ? "actions.binding_disabled" : uiText.text("inbox.judgment.paused");
    const state = rule?.availability;
    if (!state) return model ? "actions.binding_invalid" : uiText.text("inbox.judgment.unavailable");
    if (state.available) return null;
    if (model) return state.code;
    return state.text_key ? uiText.text(state.text_key, state.text_args) : state.reason ?? uiText.text("inbox.judgment.unavailable");
  };
  return {
    function_key: slot?.enabled ? ruleFunctionKey(slot.rule) : null,
    functions: rules.flatMap(item => item.fits && item.function_key ? [{ function_key: item.function_key, name: item.title }] : []),
    summary: { name: rule?.title || (slot && !model ? uiText.text("inbox.judgment.capability-bound") : null), enabled: Boolean(slot?.enabled),
      available: Boolean(slot?.enabled && rule?.availability.available), reason: reason() },
  };
}

/** Which rule Inbox uses, which saved judgments still hold, and judging an entry, each start to end in Inbox's own actions. */
export function createInboxJudgments(options: InboxJudgmentOptions): InboxJudgmentPorts {
  const { projectId, judgments } = options;
  const href = objectLink(projectId, { surface: INBOX_PLUGIN_ID });
  const contentOf = async (entry: InboxJudgmentEntry) => judgmentContent(entry, isFeedItem(entry) ? await options.content(entry.subject_id) : null);
  const enabledSlot = (): InboxJudgmentSlot => {
    const slot = options.slot.get();
    if (!slot?.enabled) throw new ActionError("actions.binding_missing", "Inbox has no enabled judgment rule", { text_key: "inbox.judgment.rule-unbound" });
    return slot;
  };
  const listSlots = (caller: ActionCallContext): JudgmentSlots => {
    const slot = options.slot.get();
    const title = modelReadsAction(caller) ? INBOX_NEXT_MODEL_TITLE : tryUiText("inbox.next.title") ?? INBOX_NEXT_MODEL_TITLE;
    const shown: JudgmentSlot = { slot_id: INBOX_NEXT_USE_ID, title, href, rule: slot?.rule ?? null, enabled: slot?.enabled ?? false, revision: slot?.revision ?? null };
    return { use_id: INBOX_NEXT_USE_ID, slots: [shown] };
  };
  const changeSlot = async (caller: ActionExecutionContext, { rule: asked, enabled }: Pick<JudgmentSlotChange, "rule" | "enabled">) => {
    const rule = asked ?? options.slot.get()?.rule;
    if (!rule) throw ruleRequired();
    if (enabled) await judgments.check(INBOX_NEXT_USE_ID, rule);
    const change = await options.slot.save(caller, { rule, enabled });
    return change ? { change } : {};
  };
  /**
   * One entry from start to end: its text, the rule's answer, the record of it. An entry changed while the model answered does not throw
   * the paid answer away: it is recorded as of the text the model read, and a page shows it as based on an earlier version.
   */
  const judge = async (entry: InboxJudgmentEntry, content: string, caller: ActionExecutionContext): Promise<JudgmentRecord> => {
    const slot = enabledSlot();
    const answer = await askForRecord(judgments, { use_id: INBOX_NEXT_USE_ID, rule: slot.rule, content }, caller.signal);
    await caller.beforeEffect();
    await caller.validate_authority?.(caller.current_action ?? inboxActions.evaluateJudgment);
    // Still there to record against, and still this slot's rule: one turned off or replaced meanwhile answers nobody (C-09).
    options.entry(entry.entry_key);
    if (!sameSlotRule(options.slot.get(), slot.rule)) throw new ActionError("actions.binding_changed", "Inbox judgment rule was disabled or replaced", { text_key: "inbox.error.rule-changed" });
    const judgment = judgments.record({ function: slot.rule, subject: { kind: "inbox_entry", id: entry.entry_key, project_id: projectId }, use_id: INBOX_NEXT_USE_ID,
      provenance: { slot_id: INBOX_NEXT_USE_ID, slot_revision: slot.revision, function: slot.rule, subject_revision: subjectRevision(content) }, ...answer });
    // The ledger is the Home's library and commits by itself: recorded first, so a judgment whose event did not follow is the harmless half.
    await options.recordEvent(caller, judgment);
    return judgment;
  };
  return {
    readJudgment: caller => readState(options, caller),
    judgmentSlots: listSlots,
    changeJudgmentSlot: async (change, caller) => {
      if (change.slot_id !== INBOX_NEXT_USE_ID) throw new ActionError("actions.binding_missing", "Not a place Inbox uses a judgment", { text_key: "common.error.invalid" });
      const changed = await changeSlot(caller, change);
      return { ...listSlots(caller), ...changed };
    },
    writeJudgment: async (key, caller) => {
      if (!key) return { function_key: key, ...(options.slot.get() ? await changeSlot(caller, { enabled: false }) : {}) };
      const rule: ActionReference | undefined = (await judgments.rules(INBOX_NEXT_USE_ID)).find(item => item.function_key === key)?.reference;
      if (!rule) throw ruleRequired();
      return { function_key: key, ...await changeSlot(caller, { rule: rule as ExactActionReference, enabled: true }) };
    },
    restoreJudgment: async (change, caller) => {
      if (change.before?.enabled) await judgments.check(INBOX_NEXT_USE_ID, change.before.rule);
      await options.slot.restore(caller, change);
      return listSlots(caller);
    },
    judgmentAvailability: () => {
      const slot = options.slot.get();
      return slot?.enabled ? judgments.availability(slot.rule) : { available: false, code: "actions.binding_required", reason: "Inbox has no enabled judgment rule", text_key: "inbox.judgment.rule-unbound" };
    },
    evaluateJudgment: async (entryKeys, caller) => {
      const keys = [...new Set(entryKeys)];
      const waiting = keys.length > 1 ? new Map(options.entries().map(entry => [entry.entry_key, entry])) : undefined;
      const entries = keys.map(key => waiting?.get(key) ?? options.entry(key));
      if (entries.some(entry => !isActiveInboxStatus(entry.status))) throw new ActionError("actions.subject_unavailable", "Inbox judgment includes a closed entry", { text_key: "inbox.error.reopen-required" });
      enabledSlot();
      const contents = await Promise.all(entries.map(contentOf));
      const results: JudgmentRecord[] = [];
      for (const [index, entry] of entries.entries()) {
        // A judgment can answer without ever waiting: a turn of the event loop between two entries lets a cancellation, and the Host's
        // other work, in before the next one is asked and written.
        await setImmediate();
        caller.signal?.throwIfAborted();
        results.push(await judge(entry, contents[index]!, caller));
      }
      return { judgments: results };
    },
    recommendations: async (_caller, entryKeys, prefetched) => {
      const slot = entryKeys?.size === 0 ? null : options.slot.get();
      if (!slot?.enabled) return { judgments: [] };
      const matching = judgments.latest(INBOX_NEXT_USE_ID).filter(({ subject, provenance }) => (!entryKeys || entryKeys.has(subject.id)) && subject.kind === "inbox_entry"
        && provenance?.slot_revision === slot.revision && sameSlotRule(slot, provenance.function));
      if (!matching.length || !await ruleStillServes(judgments, INBOX_NEXT_USE_ID, slot.rule)) return { judgments: [] };
      const waiting: ReadonlyMap<string, InboxJudgmentEntry> | undefined = prefetched ?? (matching.length > 1 ? new Map(options.entries().map(entry => [entry.entry_key, entry])) : undefined);
      const current = await Promise.all(matching.map(async (record): Promise<InboxJudgment | null> => {
        try {
          const entry = waiting ? waiting.get(record.subject.id) : options.entry(record.subject.id);
          if (!entry || !isActiveInboxStatus(entry.status)) return null;
          // A judgment of content that has changed since is kept and shown, marked as based on an earlier version.
          return subjectRevision(await contentOf(entry)) === record.provenance!.subject_revision ? record : { ...record, based_on_earlier_version: true };
        } catch (error) {
          if (error instanceof Error && "code" in error && (error.code === "inbox.entry_not_found" || error.code === "feed.item_not_found")) return null;
          throw error;
        }
      }));
      return { judgments: current.filter(record => record !== null) };
    },
  };
}
