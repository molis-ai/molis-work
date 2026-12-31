import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PluginConnectorSourceClient, SourceValues } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FeedApplication } from "./application.js";
import { feedErrors } from "./contract/feed.js";
import { sourceDeletedAt } from "./contract/sources.js";
import { accountSyncKind, journalReason } from "./helpers.js";
import { MAX_FEED_INTERVAL_MINUTES, type AddFeedAccountSourceInput, type ConfigureFeedSourceScheduleInput, type FeedSourceBefore, type FeedSourceMade, type FeedSourceRegistration, type UpdateFeedSourceInput } from "./page-schema.js";
import type { FeedSourceCatalogView, FeedSourceRecord, FeedSourceSchedule, SourceHistoryDecision } from "./projection.js";
import { syncPublicSource } from "./source-sync.js";
import { checkedQuery, sameHttpsUrl, type FeedSourcePorts, type FeedSourceSyncInput, type FeedSourceSyncResult } from "./source-sync-support.js";

export async function feedSourceCatalog(connector: Pick<PluginConnectorSourceClient, "catalog">): Promise<FeedSourceCatalogView[]> {
  return (await connector.catalog())
    .filter(entry => entry.setup || accountSyncKind(entry.service_id, entry.integration_id) !== "connector")
    .map(entry => ({ id: entry.integration_id, name: entry.title!, setup: entry.setup, presentation: entry.presentation }));
}

/**
 * A feed known only by its address: the catalog's own entry when it has one, so that whoever cannot see the catalog adds the same source
 * as from it; otherwise a source that declares it reads feeds. Of several, the one that already follows this address, or else the first: they
 * read the same format. A source that merely takes an address is never asked, as it may read something else there.
 */
async function atAddress({ url, name }: Extract<FeedSourceRegistration, { kind: "address" }>, connector: PluginConnectorSourceClient | undefined, follows: (integrationId: string, field: string, url: string) => boolean): Promise<Extract<FeedSourceRegistration, { kind: "configured" }>> {
  const readers = (await connector?.catalog() ?? []).flatMap(({ integration_id, setup }) => setup && "url_field" in setup.target && setup.target.reads_feeds
    ? [{ integration_id, field: setup.target.url_field, presets: setup.presets ?? [] }] : []);
  const named = name === undefined ? {} : { name };
  for (const { integration_id, field, presets } of readers) {
    const preset = presets.find(item => sameHttpsUrl(item.values[field]!, url.trim()));
    if (preset) return { kind: "configured", integration_id, preset_id: preset.id, values: {}, ...named };
  }
  const reader = readers.find(({ integration_id, field }) => follows(integration_id, field, url.trim())) ?? readers[0];
  if (!reader) throw feedErrors.source_definition_unavailable("No source reads feeds", { key: "feed.error.source-unavailable" });
  return { kind: "configured", integration_id: reader.integration_id, values: { [reader.field]: url }, ...named };
}

async function normalizeRegistration(input: Exclude<FeedSourceRegistration, { kind: "address" }>, connector?: PluginConnectorSourceClient): Promise<{
  kind: string;
  definitionId: string;
  config: Record<string, unknown>;
  matches(config: FeedSourceRecord["config"]): boolean;
  name: string;
  description: string;
}> {
  if (input.kind === "web_query") {
    const query = checkedQuery(input.query);
    return {
      kind: "web_query", definitionId: "web-search", config: { query }, matches: c => c.query === query,
      name: input.name?.trim() || (tryUiText("feed.source.web-query-name", { query }) ?? `Web query: ${query}`),
      description: tryUiText("feed.source.web-query-description") ?? "Fixed public web query; searches again on each manual sync.",
    };
  }
  const { integration_id, preset_id } = input;
  const entry = (await connector?.catalog())?.find(item => item.integration_id === integration_id);
  if (!connector || !entry?.setup) throw feedErrors.source_definition_unavailable("Source definition is unavailable", { key: "feed.error.source-unavailable" });
  const { presets, target } = entry.setup;
  const preset = presets?.find(item => item.id === preset_id);
  const original = Object.fromEntries(Object.entries(input.values).map(([key, v]) => [key, v.trim()]));
  if (!preset && "url_field" in target && presets?.some(item => sameHttpsUrl(item.values[target.url_field]!, original[target.url_field]!))) {
    throw feedErrors.source_use_catalog("Source URL matches a catalog preset", { key: "feed.error.source-use-catalog" });
  }
  const { values } = await connector.configure({ integration_id, values: original, ...(preset_id ? { preset_id } : {}) });
  return {
    kind: entry.service_id, definitionId: integration_id, config: { input: original, values, ...(preset ? { preset_id } : {}) },
    // A source synced from another device has no address here until the person gives it one.
    matches: config => config.preset_id === preset_id && (preset !== undefined || Object.entries(values).every(([key, value]) => (config.values as SourceValues | undefined)?.[key] === value)),
    name: input.name?.trim() || preset?.label || entry.title!, description: preset?.limitations?.join(" · ") ?? "",
  };
}

/**
 * Whether a source was deleted together with its history. Its ids are used up: every synced device and the cloud remember that its messages were
 * deleted, and refuse them under the same ids. Adding it again therefore makes a new source.
 */
const historyDeleted = (source: FeedSourceRecord): boolean =>
  (source.config._molis_work_lifecycle as { history_decision?: unknown } | undefined)?.history_decision === "delete_local_history";

type FeedSourceAdded = { source: FeedSourceRecord; registered: boolean; made?: FeedSourceMade };

/** What a change of this source can replace, as `restore` takes it back. */
export function sourceBefore({ name, description, config, status, enabled, schedule, cursor, last_sync_at, last_outcome, last_error_code }: FeedSourceRecord): FeedSourceBefore {
  return { name, description, scope: typeof config.scope === "string" ? config.scope : null, values: (config.input as Record<string, string> | undefined) ?? null,
    status, enabled, schedule, cursor: cursor ?? null, last_sync_at, last_outcome, last_error_code };
}

export class FeedSourceService {
  readonly feed: FeedApplication;
  constructor(readonly ports: FeedSourcePorts, readonly projectId: string, private readonly now: () => Date = () => new Date()) {
    this.feed = ports.feed;
  }

  async sync(sourceId: string, input: FeedSourceSyncInput): Promise<FeedSourceSyncResult> {
    const release = this.ports.acquireSync?.(this.projectId, sourceId);
    try {
      return await syncPublicSource(this.ports, this.projectId, this.activeSource(sourceId), input);
    } finally {
      release?.();
    }
  }

  async register(input: FeedSourceRegistration): Promise<FeedSourceAdded> {
    const connector = this.ports.sourcePull?.connector;
    const follows = (integrationId: string, field: string, url: string) => this.feed.sources.stored(this.projectId).some(source => source.definition_id === integrationId
      && [source.config.values, source.config.input].some(values => sameHttpsUrl((values as SourceValues | undefined)?.[field] ?? "", url)));
    const normalized = await normalizeRegistration(input.kind === "address" ? await atAddress(input, connector, follows) : input, connector);
    const write = () => this.registerSource(normalized);
    return this.ports.commit ? this.ports.commit(write) : this.ports.transaction(write);
  }

  private registerSource(normalized: Awaited<ReturnType<typeof normalizeRegistration>>) {
    const syncKind = "public_source";
    const existing = this.feed.sources.registration(this.projectId, source =>
      source.sync_kind === syncKind && source.kind === normalized.kind && source.definition_id === normalized.definitionId && normalized.matches(source.config));
    if (existing && !historyDeleted(existing)) return sourceDeletedAt(existing) ? this.revive(existing) : { source: existing, registered: false };
    const now = new Date().toISOString();
    const source = this.feed.sources.upsert({
      project_id: this.projectId, source_id: randomUUID(), kind: normalized.kind, definition_id: normalized.definitionId,
      sync_kind: syncKind, name: normalized.name, description: normalized.description, status: "active", enabled: true,
      item_count: 0, origin: "molis_work", config: normalized.config, schedule: { mode: "manual" }, cursor: {},
      credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null,
      imported_at: now, updated_at: now,
    });
    return this.registered(source, existing, journalReason("feed.journal.source-registered"));
  }

  addAccount(input: Required<AddFeedAccountSourceInput>): Promise<FeedSourceAdded> {
    const write = () => this.registerAccount(input);
    return this.ports.commit ? this.ports.commit(write) : Promise.resolve(this.ports.transaction(write));
  }

  private registerAccount(input: Required<AddFeedAccountSourceInput>): FeedSourceAdded {
    const name = input.name.trim();
    if (!name) throw feedErrors.source_invalid_configuration("Source name is empty", { key: "feed.error.source-name-required" });
    const existing = this.feed.sources.registration(this.projectId, source =>
      source.kind === input.service && source.definition_id === input.integration_id && source.name === name);
    if (existing && !historyDeleted(existing)) return sourceDeletedAt(existing) ? this.revive(existing) : { source: existing, registered: false };
    const now = this.now().toISOString();
    const source = this.feed.sources.upsert({
      project_id: this.projectId, source_id: randomUUID(), kind: input.service, definition_id: input.integration_id,
      sync_kind: accountSyncKind(input.service, input.integration_id), name, description: "", status: "active", enabled: true,
      item_count: 0, origin: "molis_work", config: {}, schedule: { mode: "manual" }, cursor: {},
      credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null,
      imported_at: now, updated_at: now,
    });
    return this.registered(source, existing, journalReason("feed.journal.account-source-registered"));
  }

  setEnabled(sourceId: string, enabled: boolean): FeedSourceRecord {
    this.activeSource(sourceId);
    const source = this.feed.sources.setEnabled(this.projectId, sourceId, enabled);
    this.ports.appendEvent(this.projectId, sourceId, enabled ? "feed_source.resumed" : "feed_source.paused",
      journalReason(enabled ? "feed.journal.source-resumed" : "feed.journal.source-paused"));
    return source;
  }

  /** `replaced` is told what the source was right before the change, inside its write. */
  async update(sourceId: string, input: UpdateFeedSourceInput, replaced?: (before: FeedSourceBefore) => void): Promise<FeedSourceRecord> {
    const current = this.activeSource(sourceId);
    let changed: Awaited<ReturnType<typeof normalizeRegistration>> | undefined;
    let scope = input.scope?.trim();
    const checkScope = current.sync_kind === "gmail" && scope !== undefined;
    const connector = this.ports.sourcePull?.connector;
    const entry = input.values || checkScope ? (await connector?.catalog())?.find(item => item.integration_id === current.definition_id) : undefined;
    if (input.values) {
      const original = current.config.input as Record<string, string>;
      if (!entry?.setup || current.config.preset_id || Object.keys(input.values).some(key => !entry.setup!.fields.some(field => field.key === key && field.editable))) {
        throw feedErrors.source_invalid_configuration("Source fields are not editable", { key: "feed.error.source-fields-read-only" });
      }
      changed = await normalizeRegistration({ kind: "configured", integration_id: entry.integration_id, values: { ...original, ...input.values } }, connector);
    }
    if (checkScope) scope = await this.checkedScope(entry?.presentation, scope);
    const write = () => this.updateSource(current, { ...input, scope }, changed, replaced);
    return this.ports.commit ? this.ports.commit(write) : this.ports.transaction(write);
  }

  private async checkedScope(presentation: string | undefined, asked: string | undefined): Promise<string> {
    const vocabulary = this.ports.sourcePull?.vocabulary;
    const options = presentation ? (await vocabulary?.presentation(presentation, {}))?.scope_options : undefined;
    if (!options?.length) throw feedErrors.source_definition_unavailable("Source scopes are unavailable", { key: "feed.stage-ui.source-presentation-unavailable" });
    const scope = asked?.replace(/\s+/gu, " ").toLowerCase() || options[0]!.value;
    if (!options.some(option => option.value === scope)) throw feedErrors.source_invalid_configuration("Unsupported source scope", { key: "feed.sources.choose-scope" });
    return scope;
  }

  /** Another source of this service already reads what these fields name. */
  private assertFree(source: FeedSourceRecord, changed: Awaited<ReturnType<typeof normalizeRegistration>>): void {
    if (this.feed.sources.stored(this.projectId).some(row => row.definition_id === source.definition_id && row.source_id !== source.source_id && changed.matches(row.config))) {
      throw feedErrors.source_idempotency_conflict("Source already exists", { key: "feed.error.source-exists" });
    }
  }

  /** The source while it is still as the change at `updatedAt` left it; a pull since then counts as a change too. */
  private unchangedSource(sourceId: string, updatedAt: string): FeedSourceRecord {
    const source = this.activeSource(sourceId);
    if (source.updated_at !== updatedAt) throw feedErrors.revision_conflict("Source changed after the change being undone", { key: "feed.error.undo-changed" });
    return source;
  }

  /** Undoes one change of a source's settings, plan or pause. Fields that come back are checked as when they are first given. */
  async restore(sourceId: string, updatedAt: string, before: FeedSourceBefore): Promise<FeedSourceRecord> {
    const current = this.unchangedSource(sourceId, updatedAt), connector = this.ports.sourcePull?.connector;
    const moved = before.values && !isDeepStrictEqual(before.values, current.config.input)
      ? await normalizeRegistration({ kind: "configured", integration_id: current.definition_id!, values: before.values }, connector) : undefined;
    if (before.scope !== null && before.scope !== current.config.scope && current.sync_kind === "gmail") {
      await this.checkedScope((await connector?.catalog())?.find(item => item.integration_id === current.definition_id)?.presentation, before.scope);
    }
    const write = () => {
      const source = this.unchangedSource(sourceId, updatedAt);
      if (moved) this.assertFree(source, moved);
      const { scope: _scope, ...config } = moved?.config ?? source.config, { scope, values: _values, ...kept } = before;
      const restored = this.feed.sources.upsert({ ...source, ...kept, config: { ...config, ...(scope === null ? {} : { scope }) }, updated_at: this.now().toISOString() });
      this.ports.appendEvent(this.projectId, sourceId, "feed_source.configuration_updated", journalReason("feed.journal.source-change-undone"));
      return restored;
    };
    return this.ports.commit ? this.ports.commit(write) : this.ports.transaction(write);
  }

  /** Undoes adding a source nothing has come of: it goes as a deleted one that keeps its history does, so adding it again finds it as it was. */
  async discard(sourceId: string, made: FeedSourceMade): Promise<FeedSourceRecord> {
    const write = () => {
      this.unchangedSource(sourceId, made.updated_at);
      const rules = this.feed.outRules.forSource(this.projectId, sourceId);
      if (rules.some(rule => rule.updated_at > made.updated_at)) throw feedErrors.revision_conflict("A capture rule was made for the source since", { key: "feed.error.undo-changed" });
      if (made.former !== null) for (const rule of rules) {
        this.feed.outRules.saveUpdate({ ...rule, match: { ...rule.match, source_id: made.former }, revision: randomUUID(), updated_at: this.now().toISOString() });
      }
      return this.feed.sources.retire(this.projectId, sourceId, "retain_history");
    };
    return this.ports.commit ? this.ports.commit(write) : this.ports.transaction(write);
  }

  private updateSource(current: FeedSourceRecord, input: UpdateFeedSourceInput, changed?: Awaited<ReturnType<typeof normalizeRegistration>>, replaced?: (before: FeedSourceBefore) => void) {
    const sourceId = current.source_id, source = this.activeSource(sourceId);
    const now = this.now().toISOString();
    const name = input.name == null ? source.name : input.name.trim();
    if (!name) throw feedErrors.source_invalid_configuration("Source name is empty", { key: "feed.error.source-name-required" });
    const description = input.description == null ? source.description : input.description.trim();
    const scope = input.scope ?? source.config.scope;
    let config = { ...source.config };
    let cursor = source.cursor, moved = false;
    if (changed) {
      this.assertFree(source, changed);
      // The settings form sends the address along with a new name: only another address starts over.
      moved = !changed.matches(source.config);
      config = changed.config;
      if (moved) cursor = {};
    }
    const updated = this.feed.sources.upsert({
      ...source, name, description, config: { ...config, ...(scope == null ? {} : { scope }) }, cursor,
      ...(!changed ? {} : { status: source.enabled ? "active" : "paused", last_error_code: null }),
      ...(moved ? { last_sync_at: null, last_outcome: null } : {}), updated_at: now,
    });
    this.ports.appendEvent(this.projectId, updated.source_id, "feed_source.configuration_updated", journalReason("feed.journal.configuration-updated"));
    replaced?.(sourceBefore(source));
    return updated;
  }

  configureSchedule(sourceId: string, input: ConfigureFeedSourceScheduleInput): FeedSourceRecord {
    const source = this.activeSource(sourceId);
    const now = this.now();
    let schedule: FeedSourceSchedule;
    if (input.mode === "manual") {
      schedule = { mode: "manual" };
    } else {
      if (!Number.isSafeInteger(input.interval_minutes) || input.interval_minutes < 1 || input.interval_minutes > MAX_FEED_INTERVAL_MINUTES) {
        throw feedErrors.source_invalid_configuration("Pull interval is outside the supported range", { key: "feed.error.pull-interval", args: { min: 1, max: MAX_FEED_INTERVAL_MINUTES } });
      }
      const nextMs = now.getTime() + input.interval_minutes * 60_000;
      if (!Number.isFinite(nextMs) || Math.abs(nextMs) > 8_640_000_000_000_000) {
        throw feedErrors.source_invalid_configuration("Next pull exceeds the date range", { key: "feed.error.next-pull" });
      }
      schedule = { mode: "interval", enabled: input.enabled, interval_minutes: input.interval_minutes, next_pull_at: input.enabled ? new Date(nextMs).toISOString() : null };
    }
    const updated = this.feed.sources.upsert({ ...source, schedule, updated_at: now.toISOString() });
    this.ports.appendEvent(this.projectId, sourceId, "feed_source.schedule_updated", journalReason("feed.journal.schedule-updated"), {
      mode: schedule.mode,
      ...(schedule.mode === "interval" ? { enabled: schedule.enabled, interval_minutes: schedule.interval_minutes, next_pull_at: schedule.next_pull_at } : {}),
    });
    return updated;
  }

  advanceSchedule(sourceId: string, plannedAt: string, attemptedAt: Date = this.now()): FeedSourceRecord | null {
    const source = this.feed.sources.get(this.projectId, sourceId);
    if (sourceDeletedAt(source) || source.schedule.mode !== "interval") return null;
    if (source.schedule.next_pull_at !== plannedAt) return source;
    const intervalMs = source.schedule.interval_minutes * 60_000;
    if (!Number.isFinite(intervalMs) || intervalMs <= 0 || source.schedule.interval_minutes > MAX_FEED_INTERVAL_MINUTES) return null;
    let next = Date.parse(plannedAt);
    if (!Number.isFinite(next)) next = attemptedAt.getTime();
    do next += intervalMs;
    while (next <= attemptedAt.getTime());
    if (!Number.isFinite(next) || Math.abs(next) > 8_640_000_000_000_000) return null;
    return this.feed.sources.upsert({ ...source, schedule: { ...source.schedule, next_pull_at: new Date(next).toISOString() }, updated_at: attemptedAt.toISOString() });
  }

  disconnect(sourceId: string): FeedSourceRecord {
    const source = this.activeSource(sourceId);
    const now = this.now().toISOString();
    const disconnected = this.feed.sources.upsert({
      ...source, status: "disconnected", enabled: false, schedule: { mode: "manual" },
      cursor: {}, credential_ref: null, last_sync_at: null, last_outcome: null, last_error_code: null, updated_at: now,
    });
    this.ports.appendEvent(this.projectId, sourceId, "feed_source.disconnected", journalReason("feed.journal.disconnected"));
    return disconnected;
  }

  delete(sourceId: string, historyDecision: SourceHistoryDecision): FeedSourceRecord {
    this.activeSource(sourceId);
    return this.feed.sources.retire(this.projectId, sourceId, historyDecision);
  }

  /** A source just added. `former` is the same one deleted with its history: the person's capture rules for it go on with this one. */
  private registered(source: FeedSourceRecord, former: FeedSourceRecord | null, added: string): FeedSourceAdded {
    if (former) for (const rule of this.feed.outRules.forSource(this.projectId, former.source_id)) {
      this.feed.outRules.saveUpdate({ ...rule, match: { ...rule.match, source_id: source.source_id }, revision: randomUUID(), updated_at: source.updated_at });
    }
    this.ports.appendEvent(this.projectId, source.source_id, "feed_source.registered", former ? journalReason("feed.journal.re-added-fresh") : added);
    return { source, registered: true, made: { updated_at: source.updated_at, former: former?.source_id ?? null } };
  }

  /** A source deleted with its history kept, added again: it carries on with that history. */
  private revive(stored: FeedSourceRecord): FeedSourceAdded {
    const { _molis_work_lifecycle: _deleted, ...config } = stored.config;
    const source = this.feed.sources.upsert({
      ...stored, config, status: "active", enabled: true, updated_at: this.now().toISOString(),
      // Deleting an account source let go of its account: what the next one holds was there before.
      ...(stored.sync_kind !== "public_source" ? { last_sync_at: null, last_outcome: null } : {}),
    });
    this.ports.appendEvent(this.projectId, source.source_id, "feed_source.registered", journalReason("feed.journal.re-added-kept"));
    return { source, registered: true, made: { updated_at: source.updated_at, former: null } };
  }

  private activeSource(sourceId: string): FeedSourceRecord {
    const source = this.feed.sources.get(this.projectId, sourceId);
    if (sourceDeletedAt(source)) throw feedErrors.source_not_found("Source was deleted", { key: "feed.error.source-not-found" });
    return source;
  }
}
