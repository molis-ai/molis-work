import { randomUUID } from "node:crypto";
import { feedErrors } from "./contract/feed.js";
import { sourceDeletedAt } from "./contract/sources.js";
import type { FeedApplication } from "./application.js";
import type { FeedSourceRecord, FeedSourceSchedule, SourceHistoryDecision } from "./projection.js";
import type { AddFeedAccountSourceInput, UpdateFeedSourceInput } from "./action-schema.js";
import type { FeedSourcePorts, RegisterFeedSourceInput, ConfigureFeedSourceScheduleInput, FeedSourceSyncResult, FeedSourceSyncInput } from "./source-ports.js";
import { normalizeRegistration } from "./source-request.js";

import { PublicSourceSync } from "./source-sync.js";
import { journalReason } from "./journal-reason.js";
const GMAIL_DEFAULT_SCOPE = "in:inbox is:unread";
const GMAIL_SCOPE_PRESETS: ReadonlySet<string> = new Set([
  "in:inbox is:unread",
  "in:inbox",
  "is:starred",
  "is:important",
]);
function parseFeedGmailScope(value: string): string | null {
  const normalized = value.trim().replace(/\s+/gu, " ").toLowerCase();
  return GMAIL_SCOPE_PRESETS.has(normalized) ? normalized : null;
}

export class FeedSourceService {
  readonly feed: FeedApplication;
  private readonly publicSync: PublicSourceSync;
  constructor(readonly ports: FeedSourcePorts, readonly projectId: string, private readonly now: () => Date = () => new Date()) {
    this.feed = ports.feed;
    this.publicSync = new PublicSourceSync(ports, projectId);
  }
  async sync(sourceId: string, input: FeedSourceSyncInput): Promise<FeedSourceSyncResult> {
    const release = this.ports.acquireSync?.(this.projectId, sourceId);
    try {
      const source = this.activeSource(sourceId);
      return await this.publicSync.sync(source, input);
    } finally { release?.(); }
  }

  async register(input: RegisterFeedSourceInput): Promise<{ source: FeedSourceRecord; registered: boolean }> {
    const normalized = await normalizeRegistration(input, this.ports.sourcePull?.connector);
    const write = () => this.registerSource(normalized);
    return this.ports.commit ? this.ports.commit(write) : this.ports.transaction(write);
  }

  private registerSource(normalized: Awaited<ReturnType<typeof normalizeRegistration>>) {
    const syncKind = "public_source";
    const existing = this.feed.sources.registration(this.projectId, source =>
      source.sync_kind === syncKind && source.kind === normalized.kind && source.definition_id === normalized.definitionId && normalized.matches(source.config));
    if (existing) return sourceDeletedAt(existing) ? this.revive(existing) : { source: existing, registered: false };
    const now = new Date().toISOString();
    const source = this.feed.sources.upsert({
      project_id: this.projectId,
      source_id: randomUUID(),
      kind: normalized.kind,
      definition_id: normalized.definitionId,
      sync_kind: syncKind,
      name: normalized.name,
      description: normalized.description,
      status: "active",
      enabled: true,
      item_count: 0,
      origin: "molis_work",
      config: normalized.config,
      schedule: { mode: "manual" },
      cursor: {},
      credential_ref: null,
      account_label: null,
      last_sync_at: null,
      last_outcome: null,
      last_error_code: null,
      imported_at: now,
      updated_at: now,
    });
    this.ports.appendEvent(this.projectId, source.source_id, "feed_source.registered", journalReason("feed.journal.source-registered"));
    return { source, registered: true };
  }

  /**
   * Adds an account source: it holds no account. The person binds one to it on the platform (the source is the record of the service's
   * `per_record` slot); until then a pull is refused for want of an account. The same service, integration and name give back the source already there;
   * a deleted one comes back with its id and whatever history was kept, and the person binds an account to it again (deleting it unbound it).
   */
  addAccount(input: Required<AddFeedAccountSourceInput>): Promise<{ source: FeedSourceRecord; registered: boolean }> {
    const write = () => this.registerAccount(input);
    return this.ports.commit ? this.ports.commit(write) : Promise.resolve(this.ports.transaction(write));
  }

  private registerAccount(input: Required<AddFeedAccountSourceInput>): { source: FeedSourceRecord; registered: boolean } {
    const name = input.name.trim();
    if (!name) throw feedErrors.source_invalid_configuration("来源名称不能为空");
    const existing = this.feed.sources.registration(this.projectId, source =>
      source.kind === input.service && source.definition_id === input.integration_id && source.name === name);
    if (existing) return sourceDeletedAt(existing) ? this.revive(existing) : { source: existing, registered: false };
    const now = this.now().toISOString();
    const source = this.feed.sources.upsert({
      // R8 product preset (BL-917): only the dedicated GitHub and Gmail integrations use their own sync kinds.
      project_id: this.projectId, source_id: randomUUID(), kind: input.service, definition_id: input.integration_id,
      sync_kind: input.service === input.integration_id && (input.service === "github" || input.service === "gmail") ? input.service : "connector",
      name, description: "", status: "active", enabled: true, item_count: 0, origin: "molis_work", config: {}, schedule: { mode: "manual" },
      cursor: {}, credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
    });
    this.ports.appendEvent(this.projectId, source.source_id, "feed_source.registered", journalReason("feed.journal.account-source-registered"));
    return { source, registered: true };
  }

  setEnabled(sourceId: string, enabled: boolean): FeedSourceRecord {
    this.activeSource(sourceId);
    const source = this.feed.sources.setEnabled(this.projectId, sourceId, enabled);
    this.ports.appendEvent(
      this.projectId,
      sourceId,
      enabled ? "feed_source.resumed" : "feed_source.paused",
      journalReason(enabled ? "feed.journal.source-resumed" : "feed.journal.source-paused"),
    );
    return source;
  }

  async update(sourceId: string, input: UpdateFeedSourceInput): Promise<FeedSourceRecord> {
    const current = this.activeSource(sourceId);
    let changed: Awaited<ReturnType<typeof normalizeRegistration>> | undefined;
    if (input.values) {
      const connector = this.ports.sourcePull?.connector;
      const entry = (await connector?.catalog())?.find(item => item.integration_id === current.definition_id);
      const original = current.config.input as Record<string, string>;
      if (!entry?.setup || current.config.preset_id || Object.keys(input.values).some(key => !entry.setup!.fields.some(field => field.key === key && field.editable))) {
        throw feedErrors.source_invalid_configuration("来源字段不可修改");
      }
      changed = await normalizeRegistration({ kind: "configured", integration_id: entry.integration_id, values: { ...original, ...input.values } }, connector);
    }
    const write = () => this.updateSource(current, input, changed);
    return this.ports.commit ? this.ports.commit(write) : this.ports.transaction(write);
  }

  private updateSource(current: FeedSourceRecord, input: UpdateFeedSourceInput, changed?: Awaited<ReturnType<typeof normalizeRegistration>>) {
    const sourceId = current.source_id, source = this.activeSource(sourceId);
    if (source.updated_at !== current.updated_at) throw feedErrors.source_idempotency_conflict("来源已变化");
    const now = this.now().toISOString();
    const name = input.name == null ? source.name : input.name.trim();
    if (!name) throw feedErrors.source_invalid_configuration("来源名称不能为空");
    const description = input.description == null
      ? source.description
      : input.description.trim();
    let scope = input.scope == null ? source.config.scope : input.scope.trim();
    let config = { ...source.config };
    let cursor = source.cursor;
    if (source.sync_kind === "gmail" && input.scope != null) {
      if (!input.scope.trim()) {
        scope = GMAIL_DEFAULT_SCOPE;
      } else {
        const supported = parseFeedGmailScope(input.scope);
        if (!supported) {
          throw feedErrors.source_invalid_configuration(
            "Gmail 拉取范围必须选择未读收件箱、全部收件箱、星标邮件或重要邮件",
          );
        }
        scope = supported;
      }
    }
    if (changed) {
      if (this.feed.sources.stored(this.projectId).some(row => row.definition_id === source.definition_id && row.source_id !== sourceId && changed.matches(row.config))) {
        throw feedErrors.source_idempotency_conflict("这个来源已经存在");
      }
      config = changed.config;
      cursor = {};
    }
    // The account an account source reads with is the person's binding on the platform (`connectors.plugin_slot.record.bind@1`, the source
    // being the record), never a field of the source: changing it is disconnecting and binding again.
    const updated = this.feed.sources.upsert({
      ...source,
      name,
      description,
      config: { ...config, ...(scope == null ? {} : { scope }) },
      cursor,
      ...(!changed ? {} : { status: source.enabled ? "active" : "paused", last_error_code: null }),
      updated_at: now,
    });
    this.ports.appendEvent(this.projectId, updated.source_id, "feed_source.configuration_updated", journalReason("feed.journal.configuration-updated"));
    return updated;
  }

  configureSchedule(
    sourceId: string,
    input: ConfigureFeedSourceScheduleInput,
  ): FeedSourceRecord {
    const source = this.activeSource(sourceId);
    const now = this.now();
    let schedule: FeedSourceSchedule;
    if (input.mode === "manual") {
      schedule = { mode: "manual" };
    } else {
      if (input.interval_minutes < 5 || input.interval_minutes > 10_080) {
        throw feedErrors.source_invalid_schedule("拉取间隔必须在 5 分钟到 7 天之间");
      }
      schedule = {
        mode: "interval",
        enabled: input.enabled,
        interval_minutes: input.interval_minutes,
        next_pull_at: input.enabled
          ? new Date(now.getTime() + input.interval_minutes * 60_000).toISOString()
          : null,
      };
    }
    const updated = this.feed.sources.upsert({
      ...source,
      schedule,
      updated_at: now.toISOString(),
    });
    this.ports.appendEvent(this.projectId, sourceId, "feed_source.schedule_updated", journalReason("feed.journal.schedule-updated"), {
      mode: schedule.mode,
      ...(schedule.mode === "interval" ? {
        enabled: schedule.enabled,
        interval_minutes: schedule.interval_minutes,
        next_pull_at: schedule.next_pull_at,
      } : {}),
    });
    return updated;
  }

  dueSources(at: Date = this.now()): FeedSourceRecord[] {
    const timestamp = at.getTime();
    return this.feed.sources.list(this.projectId).filter((source) => {
      const schedule = source.schedule;
      if (!source.enabled || source.status === "paused" || source.status === "disconnected") return false;
      if (schedule.mode !== "interval" || !schedule.enabled || !schedule.next_pull_at) return false;
      const next = Date.parse(schedule.next_pull_at);
      return Number.isFinite(next) && next <= timestamp;
    });
  }

  advanceSchedule(sourceId: string, plannedAt: string, attemptedAt: Date = this.now()): FeedSourceRecord | null {
    const source = this.feed.sources.get(this.projectId, sourceId);
    if (sourceDeletedAt(source) || source.schedule.mode !== "interval") return null;
    if (source.schedule.next_pull_at !== plannedAt) return source;
    const intervalMs = source.schedule.interval_minutes * 60_000;
    let next = Date.parse(plannedAt);
    if (!Number.isFinite(next)) next = attemptedAt.getTime();
    do next += intervalMs;
    while (next <= attemptedAt.getTime());
    return this.feed.sources.upsert({
      ...source,
      schedule: { ...source.schedule, next_pull_at: new Date(next).toISOString() },
      updated_at: attemptedAt.toISOString(),
    });
  }

  disconnect(sourceId: string): FeedSourceRecord {
    const source = this.activeSource(sourceId);
    const now = this.now().toISOString();
    const disconnected = this.feed.sources.upsert({
      ...source,
      status: "disconnected",
      enabled: false,
      schedule: { mode: "manual" },
      cursor: {},
      credential_ref: null,
      last_error_code: null,
      updated_at: now,
    });
    this.ports.appendEvent(this.projectId, sourceId, "feed_source.disconnected", journalReason("feed.journal.disconnected"));
    return disconnected;
  }

  delete(sourceId: string, historyDecision: SourceHistoryDecision): FeedSourceRecord {
    this.activeSource(sourceId);
    return this.feed.sources.retire(this.projectId, sourceId, historyDecision);
  }

  /**
   * Adding a deleted source again brings it back (spec slimming §5.2: no permanent tombstone): the same id, so the messages and runs kept
   * when it was deleted are its own again; the deletion mark is cleared and the source is active and enabled. What deleting it turned off
   * stays off (its schedule is manual, an account source has no account), and the person sets it again. When its local history was deleted
   * with it, it starts pulling from the beginning, so the messages deleted are pulled again rather than skipped by the old position.
   */
  private revive(stored: FeedSourceRecord): { source: FeedSourceRecord; registered: boolean } {
    const { _molis_work_lifecycle: deleted, ...config } = stored.config;
    const fresh = (deleted as { history_decision?: unknown } | undefined)?.history_decision === "delete_local_history";
    const source = this.feed.sources.upsert({ ...stored, config, status: "active", enabled: true, updated_at: this.now().toISOString(),
      ...(fresh ? { cursor: {}, last_sync_at: null, last_outcome: null } : {}) });
    this.ports.appendEvent(this.projectId, source.source_id, "feed_source.registered", journalReason(fresh ? "feed.journal.re-added-fresh" : "feed.journal.re-added-kept"));
    return { source, registered: true };
  }

  private activeSource(sourceId: string): FeedSourceRecord {
    const source = this.feed.sources.get(this.projectId, sourceId);
    if (sourceDeletedAt(source)) throw feedErrors.source_not_found("找不到这个来源");
    return source;
  }

}
