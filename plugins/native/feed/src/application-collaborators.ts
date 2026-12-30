import type { JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { feedErrors, type FeedAttentionReason, type FeedItemPage } from "./contract/feed.js";
import { sourceDeletedAt, type SourceRecord } from "./contract/sources.js";
import type { FeedOutRuleWrite } from "./page-schema.js";
import { pageOf, pageSize } from "./page-schema.js";
import { feedOutRuleMatches, throwIfCallRefused, type FeedOutRulePatch } from "./out-rules.js";
import type { FeedItemRecord, FeedOutRuleRecord, FeedSourceRecord, FeedSourceRunRecord, InboxEntryRecord, InboxEntryStatus, SourceHistoryDecision } from "./projection.js";
import { assertSourceHistoryDecision, callAttention, feedItemRecord, handInName, sourceRunRecord, type FeedApplicationPorts } from "./application-support.js";
import { retireFeedSource } from "./source-history.js";
import { feedSortColumn } from "./store/items-model.js";

/** Read projections belong to Feed. Background walks retain only one stable-key page at a time. */
export function createFeedReads(ports: FeedApplicationPorts) {
  const page = (projectId: string, request: FeedItemPage) => ports.feed.query.list(projectId, request).map(feedItemRecord);
  function* items(projectId: string, sourceId?: string) {
    let after: string | undefined;
    for (;;) {
      const batch = page(projectId, { limit: 200, offset: 0, sort: "id", after_id: after, source_id: sourceId });
      if (!batch.length) return;
      yield* batch;
      after = batch.at(-1)!.item_id;
    }
  }
  function* history(sourceId: string, keptOnly = false) {
    let after = "";
    for (;;) {
      const batch = ports.historyReads.refs(sourceId, after, keptOnly);
      if (!batch.length) return;
      yield batch;
      after = batch.at(-1)!;
    }
  }
  function* projectBodyRefs() {
    let afterSourceId = "";
    let afterRef = "";
    for (;;) {
      const batch = ports.historyReads.projectRefs(afterSourceId, afterRef);
      if (!batch.length) return;
      yield batch;
      const last = batch.at(-1)!;
      afterSourceId = last.source_id;
      afterRef = last.ref;
    }
  }
  return {
    page,
    directory: ports.feed.query.directory,
    messagePage: (projectId: string, request: FeedItemPage) => {
      const column = feedSortColumn[request.sort ?? "newest"];
      return pageOf(page(projectId, { ...request, limit: request.limit + 1 }), request.limit,
        item => JSON.stringify([item[column] ?? item.source_created_at ?? item.imported_at, item.item_id]));
    },
    items,
    detail: (projectId: string, itemId: string, request: PageRequest) => {
      const size = pageSize(request);
      const item = feedItemRecord(ports.feed.query.get(projectId, itemId, { cursor: request.cursor, limit: size + 1 }));
      const paged = pageOf(item.materials, size, row => row.material_id);
      return { item: { ...item, materials: [...paged.items] }, next_cursor: paged.next_cursor };
    },
    interruptedBodies: (sourceId: string): string[] => {
      const refs = new Set(ports.historyReads.interrupted(sourceId));
      if (refs.size) for (const batch of history(sourceId, true)) for (const ref of batch) refs.delete(ref);
      return [...refs];
    },
    history,
    projectBodyRefs,
    facets: () => ports.feed.query.facets(),
    publishedDates: (itemIds: readonly string[]) => ports.feed.query.publishedDates(itemIds),
    hasVersion: (sourceId: string, externalId: string, hash: string) => ports.feed.query.hasVersion(sourceId, externalId, hash),
  };
}

/** Feed's sources and their pull runs: what a source is (Sources) and what its listener did (Listener). */
export function createFeedSources(ports: FeedApplicationPorts) {
  const record = (source: SourceRecord): FeedSourceRecord => {
    const checkpoint = ports.listener.checkpoint(source.project_id, source.source_id, source.updated_at);
    return {
      project_id: source.project_id,
      source_id: source.source_id,
      kind: source.kind,
      definition_id: source.definition_id,
      sync_kind: source.sync_kind,
      name: handInName(source.source_id) ?? source.name,
      description: source.description,
      status: source.status,
      enabled: source.enabled,
      item_count: ports.feed.query.countBySource(source.source_id),
      origin: source.origin,
      config: source.config,
      schedule: source.schedule,
      cursor: checkpoint.cursor,
      credential_ref: source.connection_ref,
      account_label: source.account_label,
      last_sync_at: source.last_sync_at,
      last_outcome: source.last_outcome,
      last_error_code: source.last_error_code,
      imported_at: source.imported_at,
      updated_at: source.updated_at,
    };
  };
  const mapNotFound = <T>(read: () => T): T => {
    try { return read(); }
    catch (error) {
      if (error instanceof ActionError && error.code === "sources.not_found") {
        throw feedErrors.source_not_found("Source not found", { key: "feed.error.source-not-found" });
      }
      throw error;
    }
  };
  return {
    recoverInterrupted: (before: string): void => { ports.listener.recoverInterruptedRuns(before); },
    clearInterrupted: (sourceId: string): void => { ports.historyReads.clearInterrupted(sourceId); },
    list: (projectId: string): FeedSourceRecord[] => ports.sources.query.list(projectId).map(record),
    stored: (projectId: string): SourceRecord[] => ports.sources.query.list(projectId),
    get: (projectId: string, sourceId: string): FeedSourceRecord => mapNotFound(() => record(ports.sources.query.get(projectId, sourceId))),
    registration: (projectId: string, matches: (source: SourceRecord) => boolean): FeedSourceRecord | null => {
      const rows = ports.sources.query.list(projectId, true).filter(matches);
      const source = rows.find(row => !sourceDeletedAt(row)) ?? rows[0];
      return source ? record(source) : null;
    },
    upsert: (source: FeedSourceRecord): FeedSourceRecord => {
      const saved = ports.sources.commands.save({
        project_id: source.project_id, source_id: source.source_id, kind: source.kind, definition_id: source.definition_id,
        sync_kind: source.sync_kind, name: source.name, description: source.description, status: source.status,
        enabled: source.enabled, origin: source.origin, config: source.config, schedule: source.schedule,
        connection_ref: source.credential_ref, account_label: source.account_label, last_sync_at: source.last_sync_at,
        last_outcome: source.last_outcome, last_error_code: source.last_error_code, imported_at: source.imported_at,
        updated_at: source.updated_at,
      });
      ports.listener.writeCursor(source.project_id, source.source_id, source.cursor, source.updated_at);
      return record(saved);
    },
    setEnabled: (projectId: string, sourceId: string, enabled: boolean): FeedSourceRecord =>
      mapNotFound(() => record(ports.sources.commands.setEnabled(projectId, sourceId, enabled))),
    retire: (projectId: string, sourceId: string, historyDecision: SourceHistoryDecision): FeedSourceRecord => {
      assertSourceHistoryDecision(historyDecision);
      return retireFeedSource(ports, projectId, sourceId, historyDecision, record);
    },
    runByOperationId: (projectId: string, operationId: string): FeedSourceRunRecord | null => {
      const run = ports.listener.getRunByOperationId(projectId, operationId);
      return run ? sourceRunRecord(run) : null;
    },
    upsertRun: (run: FeedSourceRunRecord): FeedSourceRunRecord =>
      sourceRunRecord(ports.listener.saveRun({
        project_id: run.project_id, run_id: run.run_id, operation_id: run.operation_id, source_id: run.source_id,
        phase: run.phase, outcome: run.outcome, empty: run.empty, error_code: run.error_code,
        connector_receipt: run.receipt, created_count: run.created_count, deduped_count: run.deduped_count,
        recovery_count: run.recovery_count, started_at: run.started_at, completed_at: run.completed_at, updated_at: run.updated_at,
      })),
    record,
  };
}

/** The capture rules a person keeps for this project's Feed; a host without the rule store lists none and refuses writes. */
export function createFeedOutRules(ports: Pick<FeedApplicationPorts, "outRules">) {
  const store = () => {
    if (!ports.outRules) {
      throw feedErrors.out_rule_not_found("Capture rule store is not initialized", { key: "common.error.not-found" });
    }
    return ports.outRules;
  };
  return {
    get: (projectId: string, ruleId: string): FeedOutRuleRecord => store().get(projectId, ruleId),
    list: (projectId: string): FeedOutRuleRecord[] => ports.outRules?.list(projectId) ?? [],
    page: (projectId: string, request: PageRequest) => ports.outRules?.page(projectId, request) ?? { items: [], next_cursor: null },
    forSource: (projectId: string, sourceId: string) => ports.outRules?.forSource(projectId, sourceId) ?? [],
    prepareCreate: (projectId: string, input: FeedOutRuleWrite): FeedOutRuleRecord => store().prepareCreate(projectId, input),
    saveCreate: (rule: FeedOutRuleRecord): FeedOutRuleRecord => store().saveCreate(rule),
    create: (projectId: string, input: FeedOutRuleWrite, copyId?: string): FeedOutRuleRecord => store().saveCreate(store().prepareCreate(projectId, input, copyId)),
    prepareUpdate: (projectId: string, ruleId: string, patch: FeedOutRulePatch): FeedOutRuleRecord => store().prepareUpdate(projectId, ruleId, patch),
    saveUpdate: (rule: FeedOutRuleRecord, expectedRevision?: string): FeedOutRuleRecord => store().saveUpdate(rule, expectedRevision),
    update: (projectId: string, ruleId: string, patch: FeedOutRulePatch): FeedOutRuleRecord => store().saveUpdate(store().prepareUpdate(projectId, ruleId, patch)),
    restore: (rule: FeedOutRuleRecord, revision?: string): FeedOutRuleRecord => store().restore(rule, revision),
    delete: (projectId: string, ruleId: string, revision?: string): FeedOutRuleRecord => store().delete(projectId, ruleId, revision),
  };
}

const FAILURE_DETAIL_MAX_ITEMS = 32;
const FAILURE_DETAIL_MAX_STRING = 500;

function boundedDetailCodes(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const bounded = cutHead(trimmed, FAILURE_DETAIL_MAX_STRING);
    if (seen.has(bounded)) continue;
    seen.add(bounded);
    out.push(bounded);
    if (out.length >= FAILURE_DETAIL_MAX_ITEMS) break;
  }
  return out;
}

interface FeedCaptureInbox {
  isArchived(projectId: string, itemId: string): boolean;
  ensureInboxEntryForFeedItem(projectId: string, itemId: string, reason: FeedAttentionReason, detail?: Record<string, unknown>): { entry: InboxEntryRecord; created: boolean };
  setInboxEntryStatus(projectId: string, entryId: string, status: InboxEntryStatus): InboxEntryRecord;
}

/** What an item's capture rules did with it. */
export function createFeedCapture(
  ports: Pick<FeedApplicationPorts, "outRules" | "deferCapture" | "attention" | "appendEvent" | "changed">,
  inbox: FeedCaptureInbox,
) {
  /** The reports still waiting about keeping this message: its own entries only, never a read of everyone's. */
  const openFailures = (item: FeedItemRecord) => ports.attention.query.findForSubject(item.project_id, "feed_item", item.item_id)
    .filter(entry => entry.reason === "artifact_out_failed" && (entry.status === "open" || entry.status === "in_progress"));
  return {
    afterIngest: (item: FeedItemRecord): void => {
      const rules = ports.outRules?.list(item.project_id) ?? [];
      const matched = rules.filter((rule) => feedOutRuleMatches(rule, item));
      if (matched.length === 0) return;
      for (const rule of matched) {
        if (rule.admission === "inbox" && !rule.judgment && !inbox.isArchived(item.project_id, item.item_id)) {
          inbox.ensureInboxEntryForFeedItem(item.project_id, item.item_id, "source_rule", { rule_id: rule.rule_id, rule_name: rule.name });
        }
      }
      ports.deferCapture(item, matched);
    },
    recordJudgment: (item: FeedItemRecord, rule: FeedOutRuleRecord, judgment: JudgmentRecord, admit = true): string | undefined => {
      let createdEntry: string | undefined;
      if (judgment.subject.kind !== "feed_item" || judgment.subject.id !== item.item_id || judgment.subject.project_id !== item.project_id) {
        throw feedErrors.invalid_transition("Judgment does not match the Feed item", { key: "common.error.invalid" });
      }
      if (admit && rule.admission === "inbox" && (judgment.outcome === "needs_review" || judgment.suggested_behavior_ids.includes("inbox.admit"))
        && !inbox.isArchived(item.project_id, item.item_id)) {
        const admission = inbox.ensureInboxEntryForFeedItem(item.project_id, item.item_id, "source_rule", {
          rule_id: rule.rule_id, rule_name: rule.name, judgment_id: judgment.judgment_id,
          function_key: judgment.function_key, needs_review: judgment.outcome === "needs_review",
        });
        if (admission.created) createdEntry = admission.entry.entry_id;
      }
      ports.appendEvent(item.project_id, "judgment", judgment.judgment_id, "judgment_completed", judgment.outcome,
        { judgment_id: judgment.judgment_id }, judgment.created_at);
      ports.changed?.("feed_item", item.item_id, ["self"]);
      return createdEntry;
    },
    recordFailure: (item: FeedItemRecord, ruleIds: string[], errorCodes: string[]): void => {
      if (inbox.isArchived(item.project_id, item.item_id)) return;
      try {
        const { entry } = callAttention(() => ports.attention.commands.create({
          project_id: item.project_id, subject_type: "feed_item", subject_id: item.item_id, reason: "artifact_out_failed",
          detail: { rule_ids: boundedDetailCodes(ruleIds), error_codes: boundedDetailCodes(errorCodes) },
        }));
        if (entry.status === "done" || entry.status === "dismissed") inbox.setInboxEntryStatus(item.project_id, entry.entry_id, "open");
      } catch (error) {
        throwIfCallRefused(error);
      }
    },
    hasOpenFailure: (item: FeedItemRecord): boolean => openFailures(item).length > 0,
    completeFailure: (item: FeedItemRecord): void => {
      try {
        for (const entry of openFailures(item)) inbox.setInboxEntryStatus(item.project_id, entry.entry_id, "done");
      } catch (error) {
        throwIfCallRefused(error);
      }
    },
  };
}
