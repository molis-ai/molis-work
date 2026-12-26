import { randomUUID } from "node:crypto";
import {
  eventTypeKey,
  isPluginEventError,
  isReservedEventType,
  ownsEventType,
  pluginErrors,
  pluginEventErrors,
  type PluginDefinition,
  type PluginEventBusApi,
  type PluginEventCursorRecord,
  type PluginEventDeliveryContext,
  type PluginEventDeliveryFailure,
  type PluginEventLogQuery,
  type PluginEventPublishInput,
  type PluginEventPublishResult,
  type PluginEventPublisherIdentity,
  type PluginEventRecord,
  type PluginEventRecoveryInput,
  type PluginEventRecoveryView,
  type PluginEventRef,
  type PluginEventResolutionRecord,
  type PluginEventsClient,
  type PluginEventsRepository,
  type PluginEventSubscribeSource,
  type PluginEventSubscriberIdentity,
  type PluginEventType,
  type PluginEventTypeDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertPluginActionCurrent, currentPluginInvocation, ledBy, outsidePluginAction, workBehind } from "./action-scope.js";
import type { PluginActiveInstance, PluginHostLifecycle } from "./lifecycle.js";

// ── Event contract (formerly event-contract.ts) ────────────────────────────

/** The bus supplies its verified project to Host adapters. A plugin validator still takes just the payload. */
interface PublisherEventType extends PluginEventTypeDeclaration {
  validate(payload: unknown, projectId: string): unknown;
}

export interface PluginEventSubscription {
  event_type_id: string;
  type_version: number;
  from_plugin_ids: ReadonlySet<string>;
}

/** What a registered Plugin may publish and what it listens to, resolved once at registration. */
export interface PluginEventContract {
  plugin_id: string;
  publishes: ReadonlyMap<string, PublisherEventType>;
  subscribes: readonly PluginEventSubscription[];
}

/**
 * A declared event type must come with a validator, and a contributed validator
 * must be declared. Neither side can drift: the Host stores only payloads the
 * author's own validator accepted.
 */
export function buildEventContract(definition: PluginDefinition): PluginEventContract {
  const manifest = definition.manifest;
  const validators = new Map<string, PluginEventType>();
  for (const type of definition.event_types ?? []) {
    validators.set(eventTypeKey(type.event_type_id, type.type_version), type);
  }
  const publishes = new Map<string, PluginEventType>();
  for (const declared of manifest.events?.publishes ?? []) {
    const key = eventTypeKey(declared.event_type_id, declared.type_version);
    const validator = validators.get(key);
    if (!validator) throw pluginErrors.event_type_missing(`Published event ${key} lacks a validator`, { key: "common.error.invalid" });
    publishes.set(key, validator);
  }
  for (const key of validators.keys()) {
    if (!publishes.has(key)) throw pluginErrors.event_type_undeclared(`Event validator ${key} has no declared publication`, { key: "common.error.invalid" });
  }
  const subscribes = (manifest.events?.subscribes ?? []).map((item) => ({
    event_type_id: item.event_type_id, type_version: item.type_version, from_plugin_ids: new Set(item.from_plugin_ids),
  }));
  return { plugin_id: manifest.plugin_uuid, publishes, subscribes };
}

// ── Event recovery (formerly event-recovery.ts) ────────────────────────────

interface RecoveryPorts {
  projectId: string;
  lifecycle: PluginHostLifecycle;
  repository: PluginEventsRepository;
  closed: boolean;
}

function recoveryView(ports: RecoveryPorts, cursor: PluginEventCursorRecord) {
  const event = ports.repository.list(ports.projectId, {
    source_plugin_id: cursor.source_plugin_id, event_type_id: cursor.event_type_id,
    type_version: cursor.type_version, since_sequence: cursor.delivered_sequence, limit: 1,
  })[0] ?? null;
  const current = ports.lifecycle.installation(cursor.subscriber_plugin_id);
  const subscribed = ports.lifecycle.contract(cursor.subscriber_plugin_id)?.subscribes.some(subscription =>
    subscription.event_type_id === cursor.event_type_id && subscription.type_version === cursor.type_version
      && subscription.from_plugin_ids.has(cursor.source_plugin_id));
  const refusal = ports.closed ? { text_key: "common.error.service-stopping" }
    : !current?.running ? { text_key: "common.error.plugin-unavailable" }
    : current.install_id !== cursor.subscriber_install_id || current.installation_generation !== cursor.subscriber_generation
      ? { text_key: "workbench.plugin-runtime.error.notification-reinstalled" }
    : !subscribed ? { text_key: "workbench.plugin-runtime.error.notification-unsubscribed" }
    : !event ? { text_key: "workbench.plugin-runtime.error.notification-missing" } : null;
  return {
    cursor, event, subscriber_name: ports.lifecycle.manifest(cursor.subscriber_plugin_id)?.name ?? cursor.subscriber_plugin_id,
    source_name: ports.lifecycle.manifest(cursor.source_plugin_id)?.name ?? cursor.source_plugin_id,
    subscriber_manifest_digest: current?.manifest_digest ?? null, can_recover: refusal === null, ...refusal,
  };
}

export function readEventRecoveries(ports: RecoveryPorts): PluginEventRecoveryView[] {
  return ports.repository.listCursors(ports.projectId).filter(cursor => cursor.state === "quarantined")
    .map(cursor => {
      const view = recoveryView(ports, cursor);
      return { ...view, unavailable_reason: view.text_key ? tryUiText(view.text_key) ?? null : null };
    });
}

/**
 * Host-only decision. The expected installation, manifest and event name what the person looked at: a reinstall, a changed plugin or
 * another event is refused. The cursor's own revision is not asked for (D6, last decision wins): a cursor still held on the same event
 * takes the decision, and one already settled elsewhere has nothing left to decide. Authority stays in the Host.
 */
export function resolveEventRecovery(ports: RecoveryPorts & { now(): Date; busy(pluginId: string, sourceId: string): boolean },
  actorId: string, input: PluginEventRecoveryInput): PluginEventResolutionRecord {
  if (!input || typeof input !== "object" || !["retry", "skip"].includes(input.decision)
    || (input.reason !== undefined && (typeof input.reason !== "string" || !input.reason.trim())) || !actorId.trim()
    || !Number.isSafeInteger(input.type_version) || input.type_version < 1
    || [input.subscriber_plugin_id, input.source_plugin_id, input.event_type_id, input.event_id,
      input.expected_install_id, input.expected_generation, input.expected_manifest_digest].some(value => typeof value !== "string" || !value)) {
    throw pluginEventErrors.event_recovery_invalid("Invalid event recovery decision", { key: "workbench.plugin-runtime.error.review-notification" });
  }
  const previous = ports.repository.cursor(ports.projectId, input.subscriber_plugin_id, input,
    { install_id: input.expected_install_id, installation_generation: input.expected_generation });
  if (!previous || previous.state !== "quarantined") {
    throw pluginEventErrors.event_recovery_changed("Event is no longer pending review", { key: "workbench.plugin-event-recovery.notification-has-been-handled-no-longer-available-close" });
  }
  const view = recoveryView(ports, previous);
  if (!view.can_recover || view.subscriber_manifest_digest !== input.expected_manifest_digest || view.event?.event_id !== input.event_id
    || ports.busy(input.subscriber_plugin_id, input.source_plugin_id)) {
    throw pluginEventErrors.event_recovery_changed("Event or subscriber changed during review",
      { key: view.text_key ?? "workbench.plugin-runtime.error.review-notification" });
  }
  const at = ports.now().toISOString();
  const resolution: PluginEventResolutionRecord = {
    project_id: ports.projectId, subscriber_plugin_id: previous.subscriber_plugin_id,
    subscriber_install_id: previous.subscriber_install_id, subscriber_generation: previous.subscriber_generation,
    source_plugin_id: previous.source_plugin_id, event_type_id: previous.event_type_id, type_version: previous.type_version,
    event_id: view.event!.event_id, cursor_revision: previous.revision,
    decision: input.decision, ...(input.reason !== undefined ? { reason: input.reason } : {}), actor_id: actorId, resolved_at: at,
  };
  const next: PluginEventCursorRecord = {
    ...previous, revision: randomUUID(), state: "idle", retry_at: null, last_error_code: null, updated_at: at,
    delivered_sequence: input.decision === "skip" ? view.event!.sequence : previous.delivered_sequence,
  };
  if (!ports.repository.resolveCursor(previous, next, resolution)) {
    throw pluginEventErrors.event_recovery_changed("Event recovery was already resolved", { key: "workbench.plugin-event-recovery.notification-has-been-handled-no-longer-available-close" });
  }
  return resolution;
}

// ── Event bus delivery engine ──────────────────────────────────────────────

interface Envelope {
  generation: number;
  subscriber_plugin_id: string;
  record: PluginEventRecord;
  identity: PluginEventSubscriberIdentity;
}

interface BusState {
  readonly projectId: string;
  readonly lifecycle: PluginHostLifecycle;
  readonly repository: PluginEventsRepository;
  readonly now: () => Date;
  readonly createId: () => string;
  readonly failureListeners: Set<(failure: PluginEventDeliveryFailure) => void>;
  readonly acceptedListeners: Set<(record: PluginEventRecord) => void>;
  readonly tails: Map<string, Promise<void>>;
  readonly settling: Set<Promise<void>>;
  readonly queued: Set<string>;
  readonly controllers: Map<string, Set<AbortController>>;
  closed: boolean;
}

/** The failure record every event bus reports when a delivery cannot complete (`PluginEventBus` here and `PluginHostEvents`
 * in host-events.ts): one shape, one place, so the two buses cannot drift apart. */
export function eventDeliveryFailure(input: {
  readonly code: PluginEventDeliveryFailure["code"];
  readonly projectId: string;
  readonly pluginId: string;
  readonly record: PluginEventRecord;
  readonly message: string;
  readonly occurredAt: string;
}): PluginEventDeliveryFailure & { text_key: string } {
  return {
    code: input.code, project_id: input.projectId, subscriber_plugin_id: input.pluginId,
    source_plugin_id: input.record.source_plugin_id, event_id: input.record.event_id,
    event_type_id: input.record.event_type_id, type_version: input.record.type_version,
    message: input.message,
    text_key: input.code === "plugin.subscriber_start_failed" ? "common.error.plugin-unavailable" : "common.error.internal",
    occurred_at: input.occurredAt,
  };
}

function isolatePayload(payload: unknown): unknown {
  const json = JSON.stringify(payload ?? null);
  if (json === undefined) throw pluginEventErrors.event_payload_invalid("Event payload is not JSON serializable", { key: "common.error.invalid" });
  return JSON.parse(json) as unknown;
}

function safeErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[a-z][a-z0-9_.]{1,63}$/u.test(code)) return code;
  }
  return "plugin.subscriber_handler_failed";
}

function matchSubscribers(state: BusState, record: PluginEventRecord): string[] {
  const receivers: string[] = [];
  for (const pluginId of state.lifecycle.enabledPluginIds()) {
    const contract = state.lifecycle.contract(pluginId);
    if (!contract) continue;
    const subscribed = contract.subscribes.some((subscription) =>
      subscription.event_type_id === record.event_type_id
      && subscription.type_version === record.type_version
      && subscription.from_plugin_ids.has(record.source_plugin_id));
    if (subscribed) receivers.push(pluginId);
  }
  return receivers;
}

function envelopeCurrent(state: BusState, envelope: Envelope): boolean {
  const current = state.lifecycle.installation(envelope.subscriber_plugin_id);
  return !state.closed && state.lifecycle.generation(envelope.subscriber_plugin_id) === envelope.generation
    && current?.install_id === envelope.identity.install_id && current.installation_generation === envelope.identity.installation_generation
    && matchSubscribers(state, envelope.record).includes(envelope.subscriber_plugin_id);
}

function ensureCursor(state: BusState, pluginId: string, source: PluginEventSubscribeSource, identity: PluginEventSubscriberIdentity, start: number): PluginEventCursorRecord {
  const existing = state.repository.cursor(state.projectId, pluginId, source, identity);
  if (existing) return existing;
  const created: PluginEventCursorRecord = {
    revision: randomUUID(), project_id: state.projectId, subscriber_plugin_id: pluginId,
    subscriber_install_id: identity.install_id, subscriber_generation: identity.installation_generation,
    source_plugin_id: source.source_plugin_id, event_type_id: source.event_type_id, type_version: source.type_version,
    delivered_sequence: start, state: "idle", retry_at: null, last_error_code: null, updated_at: state.now().toISOString(),
  };
  state.repository.saveCursor(created);
  return created;
}

function saveCursorOutcome(state: BusState, envelope: Envelope, outcome: { advance: boolean; state: PluginEventCursorRecord["state"]; code: string | null }): void {
  const { subscriber_plugin_id: pluginId, record, identity } = envelope;
  const existing = state.repository.cursor(state.projectId, pluginId, {
    source_plugin_id: record.source_plugin_id, event_type_id: record.event_type_id, type_version: record.type_version,
  }, identity);
  state.repository.saveCursor({
    revision: randomUUID(), project_id: state.projectId, subscriber_plugin_id: pluginId,
    subscriber_install_id: identity.install_id, subscriber_generation: identity.installation_generation,
    source_plugin_id: record.source_plugin_id, event_type_id: record.event_type_id, type_version: record.type_version,
    delivered_sequence: outcome.advance ? Math.max(existing?.delivered_sequence ?? 0, record.sequence) : existing?.delivered_sequence ?? 0,
    state: outcome.state, retry_at: null, last_error_code: outcome.code, updated_at: state.now().toISOString(),
  });
}

function emitFailure(state: BusState, code: PluginEventDeliveryFailure["code"], pluginId: string, record: PluginEventRecord, message: string): void {
  const failure = eventDeliveryFailure({ code, projectId: state.projectId, pluginId, record, message, occurredAt: state.now().toISOString() });
  for (const listener of state.failureListeners) listener({ ...failure });
}

function pendingEvents(state: BusState, pluginId: string, identity: PluginEventSubscriberIdentity, onlySource?: string): PluginEventRecord[] {
  const records = new Map<string, PluginEventRecord>();
  for (const subscription of state.lifecycle.contract(pluginId)?.subscribes ?? []) {
    for (const sourcePluginId of subscription.from_plugin_ids) {
      if (onlySource !== undefined && sourcePluginId !== onlySource) continue;
      const source = { source_plugin_id: sourcePluginId, event_type_id: subscription.event_type_id, type_version: subscription.type_version };
      const cursor = ensureCursor(state, pluginId, source, identity, state.repository.latestSequence(state.projectId));
      if (cursor.state === "quarantined") continue;
      for (const record of state.repository.list(state.projectId, { ...source, since_sequence: cursor.delivered_sequence })) {
        records.set(record.event_id, record);
      }
    }
  }
  return [...records.values()].sort((left, right) => left.sequence - right.sequence);
}

function wakeSubscribers(state: BusState, record: PluginEventRecord): void {
  for (const subscriberPluginId of matchSubscribers(state, record)) {
    const generation = state.lifecycle.generation(subscriberPluginId);
    const subscriber = state.lifecycle.installation(subscriberPluginId);
    if (generation === undefined || !subscriber) continue;
    ensureCursor(state, subscriberPluginId, record, subscriber, record.sequence - 1);
    // A prior enablement may have left work queued but never dispatched. Wake
    // the pending source in order instead of stranding it behind this event.
    for (const pending of pendingEvents(state, subscriberPluginId, subscriber, record.source_plugin_id)) {
      enqueueDelivery(state, { generation, subscriber_plugin_id: subscriberPluginId, record: pending, identity: subscriber });
    }
  }
}

function resumeDeliveries(state: BusState, projectId: string): number {
  if (state.closed || projectId !== state.projectId) return 0;
  let queued = 0;
  for (const subscriberPluginId of state.lifecycle.enabledPluginIds()) {
    const generation = state.lifecycle.generation(subscriberPluginId);
    if (!state.lifecycle.contract(subscriberPluginId)?.subscribes?.length) continue;
    const identity = state.lifecycle.installation(subscriberPluginId);
    if (generation === undefined || !identity) continue;
    for (const record of pendingEvents(state, subscriberPluginId, identity)) {
      enqueueDelivery(state, { generation, subscriber_plugin_id: subscriberPluginId, record, identity });
      queued += 1;
    }
  }
  // Deliberately does not drain: an activation hook may call this from inside a
  // delivery, and waiting on the queue that contains it would deadlock.
  return queued;
}

/** One chain per (subscriber, source) so a source's events stay in order. */
function enqueueDelivery(state: BusState, envelope: Envelope): void {
  if (state.closed) return;
  // Queued and in-flight events are deduplicated, so `resume` is idempotent and an
  // activation hook firing mid-delivery cannot deliver the same event twice.
  const pendingKey = JSON.stringify([envelope.subscriber_plugin_id, envelope.identity.install_id, envelope.identity.installation_generation, envelope.generation, envelope.record.event_id]);
  if (state.queued.has(pendingKey)) return;
  state.queued.add(pendingKey);
  const key = `${envelope.subscriber_plugin_id}\u0000${envelope.record.source_plugin_id}`;
  const previous = state.tails.get(key) ?? Promise.resolve();
  const next = outsidePluginAction(() => previous
    .then(() => deliverEnvelope(state, envelope), () => deliverEnvelope(state, envelope)))
    .then(() => undefined, () => undefined)
    .finally(() => { state.queued.delete(pendingKey); });
  state.tails.set(key, next);
  void next.then(() => { if (state.tails.get(key) === next) state.tails.delete(key); });
}

async function deliverEnvelope(state: BusState, envelope: Envelope): Promise<void> {
  const { subscriber_plugin_id: pluginId, record } = envelope;
  if (!envelopeCurrent(state, envelope)) return;
  const cursor = state.repository.cursor(state.projectId, pluginId, record, envelope.identity);
  if (!cursor || cursor.delivered_sequence >= record.sequence || cursor.state === "quarantined") return;
  if (cursor.state === "delivering") {
    saveCursorOutcome(state, envelope, { advance: false, state: "quarantined", code: "plugin.subscriber_outcome_unknown" });
    emitFailure(state, "plugin.subscriber_outcome_unknown", pluginId, record, "Delivery was interrupted before its outcome was kept, unconfirmed event quarantined");
    return;
  }
  const [first] = state.repository.list(state.projectId, {
    source_plugin_id: record.source_plugin_id, event_type_id: record.event_type_id,
    type_version: record.type_version, since_sequence: cursor.delivered_sequence, limit: 1,
  });
  // Never acknowledge past a gap, including a queue handoff during an upgrade.
  if (first?.event_id !== record.event_id) return;

  let subscriber: PluginActiveInstance | undefined;
  let readyError: unknown;
  try { subscriber = await state.lifecycle.ensureStarted(pluginId); } catch (error) { readyError = error; }

  if (!envelopeCurrent(state, envelope)) return;
  if (subscriber === undefined) {
    // The cursor does not advance: the event stays pending until the subscriber is healthy again and `resume` replays it.
    saveCursorOutcome(state, envelope, { advance: false, state: "retry_wait", code: readyError === undefined ? "plugin.subscriber_start_failed" : safeErrorCode(readyError) });
    emitFailure(state, "plugin.subscriber_start_failed", pluginId, record, "Subscriber not ready, event retained for redelivery");
    return;
  }
  if (!subscriber.active()) {
    saveCursorOutcome(state, envelope, { advance: false, state: "retry_wait", code: "plugin.subscriber_revoked" });
    emitFailure(state, "plugin.subscriber_revoked", pluginId, record, "Subscriber revoked before dispatch, event retained for redelivery");
    return;
  }
  const onEvent = subscriber.contribution.onEvent;
  if (!onEvent) {
    // The redemption check already refuses this shape at start; treat a missing handler as an unusable subscriber rather than a silently dropped event.
    saveCursorOutcome(state, envelope, { advance: false, state: "retry_wait", code: "plugin.subscriber_start_failed" });
    emitFailure(state, "plugin.subscriber_start_failed", pluginId, record, "Subscriber has no event handler");
    return;
  }

  const controller = new AbortController();
  const owned = state.controllers.get(pluginId) ?? new Set<AbortController>();
  owned.add(controller);
  state.controllers.set(pluginId, owned);
  const beforeEffect = () => {
    if (controller.signal.aborted || !envelopeCurrent(state, envelope) || !subscriber!.active()) {
      throw pluginEventErrors.event_delivery_revoked("Subscription installation or execution identity expired", { key: "common.error.invalid" });
    }
  };
  const context: PluginEventDeliveryContext = {
    project_id: state.projectId, plugin_id: pluginId, install_id: subscriber.install_id,
    installation_generation: envelope.identity.installation_generation, actor_id: `plugin:${pluginId}`,
    signal: controller.signal, beforeEffect,
  };
  let abort = () => {};
  let dispatched = false;
  try {
    beforeEffect();
    saveCursorOutcome(state, envelope, { advance: false, state: "delivering", code: null });
    const aborted = new Promise<never>((_, reject) => {
      abort = () => reject(pluginEventErrors.event_delivery_revoked("Delivery stopped before the outcome was confirmed", { key: "workbench.plugin-event-recovery.outcome-could-not-be-confirmed-refresh-review-before" }));
      controller.signal.addEventListener("abort", abort, { once: true });
    });
    const delivery = Promise.resolve().then(() => { beforeEffect(); dispatched = true; return ledBy(state.repository.behind(record.event_id), () => onEvent.call(subscriber.contribution, structuredClone(record), context)); }).then(() => undefined);
    // Keep the real handler promise until it settles so close()/drain() never return while onEvent still runs.
    const settled = delivery.then(() => undefined, () => undefined);
    state.settling.add(settled);
    void settled.finally(() => { state.settling.delete(settled); });
    await Promise.race([delivery, aborted]);
    beforeEffect();
    saveCursorOutcome(state, envelope, { advance: true, state: "idle", code: null });
  } catch (error) {
    const revoked = controller.signal.aborted || !envelopeCurrent(state, envelope) || !subscriber.active();
    saveCursorOutcome(state, envelope, { advance: dispatched && !revoked, state: dispatched ? revoked ? "quarantined" : "idle" : "retry_wait", code: safeErrorCode(error) });
    emitFailure(state, !dispatched ? "plugin.subscriber_start_failed" : revoked ? "plugin.subscriber_revoked" : "plugin.subscriber_handler_failed", pluginId, record,
      !dispatched ? "Event retained before dispatch" : revoked ? "Subscriber revoked during handling, unconfirmed event quarantined" : "Event handler failed, no redelivery");
  } finally {
    controller.signal.removeEventListener("abort", abort);
    state.controllers.get(pluginId)?.delete(controller);
  }
}

/**
 * Durable, per-source ordered event delivery.
 *
 * Publish only validates and accepts; delivery happens afterwards so a slow or
 * failing subscriber never blocks the publisher. Every accepted event is stored
 * before anyone is woken. Restart resumes unstarted work and isolates handler
 * outcomes that could not be confirmed; external effects are never blindly replayed.
 * Several buses may share one log (a partition's instances over its main library): what one accepts, the Host offers to the others
 * (`offer`), and each wakes only its own subscribers from its own cursors, so delivery is the same whichever instance published.
 */
export class PluginEventBus implements PluginEventBusApi {
  readonly #state: BusState;

  constructor(input: {
    projectId: string;
    lifecycle: PluginHostLifecycle;
    repository: PluginEventsRepository;
    now?: () => Date;
    createId?: () => string;
  }) {
    this.#state = {
      projectId: input.projectId, lifecycle: input.lifecycle, repository: input.repository,
      now: input.now ?? (() => new Date()), createId: input.createId ?? (() => `plugin-event-${randomUUID()}`),
      failureListeners: new Set(), acceptedListeners: new Set(), tails: new Map(),
      settling: new Set(), queued: new Set(), controllers: new Map(), closed: false,
    };
  }

  /** Author surface bound to one activation. A Plugin publishes; it never reads the log. */
  clientFor(identity: PluginEventPublisherIdentity, assertActive: () => void): PluginEventsClient {
    return { publish: (input) => { assertActive(); return this.publish(identity, input); } };
  }

  publish(identity: PluginEventPublisherIdentity, input: PluginEventPublishInput): PluginEventPublishResult {
    const s = this.#state, installation = s.lifecycle.installation(identity.plugin_id);
    if (s.closed || identity.project_id !== s.projectId || !installation?.running || installation.install_id !== identity.install_id) {
      throw pluginEventErrors.event_identity_invalid("Publisher project or installation is no longer current", { key: "common.error.invalid" });
    }
    const contract = s.lifecycle.contract(identity.plugin_id);
    if (!contract) throw pluginEventErrors.event_not_declared(`Publisher ${identity.plugin_id} is not registered`, { key: "common.error.invalid" });
    if (isReservedEventType(input.event_type_id)) throw pluginEventErrors.event_type_reserved("Plugin cannot publish reserved events", { key: "common.error.invalid" });
    if (!ownsEventType(identity.plugin_id, input.event_type_id)) {
      throw pluginEventErrors.event_type_not_owned(`Event type is outside publisher ${identity.plugin_id}'s namespace`, { key: "common.error.invalid" });
    }
    const type = contract.publishes.get(eventTypeKey(input.event_type_id, input.type_version));
    if (!type) throw pluginEventErrors.event_not_declared(`Undeclared event ${eventTypeKey(input.event_type_id, input.type_version)}`, { key: "common.error.invalid" });
    let validated: unknown;
    try { validated = type.validate(input.payload, s.projectId); }
    catch (error) {
      if (isPluginEventError(error)) throw error;
      throw pluginEventErrors.event_payload_invalid("Event payload failed validation", { key: "common.error.invalid" });
    }
    assertPluginActionCurrent(installation); // Inside an action the event is that action's write, the running instance's: its caller is checked in the append's turn.
    const record = s.repository.append({
      event_id: s.createId(), project_id: s.projectId, event_type_id: input.event_type_id, type_version: input.type_version,
      source_plugin_id: identity.plugin_id, source_install_id: identity.install_id, payload: isolatePayload(validated),
      correlation_id: input.correlation_id ?? null, occurred_at: s.now().toISOString(),
    }, workBehind(currentPluginInvocation()?.caller).pieces_of_work);
    wakeSubscribers(s, record);
    // Then the other buses over this same log (the partition's other instances) hear it; a listener's failure is not the publisher's.
    for (const listener of s.acceptedListeners) {
      try { listener(structuredClone(record)); } catch { /* delivery elsewhere never undoes an accepted event */ }
    }
    const ref: PluginEventRef = {
      event_id: record.event_id, project_id: record.project_id, sequence: record.sequence,
      event_type_id: record.event_type_id, type_version: record.type_version,
      source_plugin_id: record.source_plugin_id, source_install_id: record.source_install_id,
    };
    return { accepted: true, ref };
  }

  /**
   * Another bus over this same log accepted `record` (a partition's instances share its main library's log): this bus's own subscribers
   * hear it exactly as if it had been published here, from their own cursors. A record that is not in this bus's log, as it stands,
   * under the same id and sequence (another partition's, another project's) is ignored.
   */
  offer(record: PluginEventRecord): void {
    const s = this.#state;
    if (s.closed || record.project_id !== s.projectId) return;
    const [stored] = s.repository.list(s.projectId, { since_sequence: record.sequence - 1, limit: 1 });
    if (stored?.event_id !== record.event_id || stored.sequence !== record.sequence) return;
    wakeSubscribers(s, stored);
  }

  /** Host seam for the partition's relay: hears each event this bus accepts, after its own subscribers are woken. Not a Plugin API. */
  observeAccepted(listener: (record: PluginEventRecord) => void): () => void {
    this.#state.acceptedListeners.add(listener);
    return () => { this.#state.acceptedListeners.delete(listener); };
  }

  revoke(projectId: string, pluginId: string): void {
    if (projectId !== this.#state.projectId) return;
    const controllers = this.#state.controllers.get(pluginId);
    if (controllers) {
      for (const controller of [...controllers]) { if (!controller.signal.aborted) controller.abort(); }
      this.#state.controllers.delete(pluginId);
    }
    // Keep the queue until its aborted delivery settles; deleting it permits overlapping deliveries.
  }

  /** Stop accepting work before the database owner closes its connection. */
  async close(): Promise<void> {
    this.#state.closed = true;
    this.#state.acceptedListeners.clear();
    for (const pluginId of [...this.#state.controllers.keys()]) this.revoke(this.#state.projectId, pluginId);
    await this.drain();
  }

  /** Administrative Host seam; never handed to plugin event clients. */
  recoveries(projectId: string) {
    return projectId === this.#state.projectId ? readEventRecoveries(this.#state) : [];
  }

  recoveryHistory(projectId: string) {
    return projectId === this.#state.projectId ? this.#state.repository.resolutions(projectId) : [];
  }

  recover(projectId: string, actorId: string, input: PluginEventRecoveryInput) {
    const s = this.#state;
    if (projectId !== s.projectId) throw pluginEventErrors.event_identity_invalid("Event belongs to another project", { key: "common.error.invalid" });
    const result = resolveEventRecovery({ ...s, busy: (plugin, source) => s.tails.has(`${plugin}\u0000${source}`) }, actorId, input);
    resumeDeliveries(s, projectId);
    return result;
  }

  /** Replay everything a subscriber has not acknowledged. Safe to call repeatedly. */
  async resume(projectId: string): Promise<number> {
    return resumeDeliveries(this.#state, projectId);
  }

  /** Wait for currently queued deliveries and active handlers unwinding after abort. Test and shutdown seam, not a Plugin API. */
  async drain(): Promise<void> {
    const s = this.#state;
    // A delivery may enqueue more work (lazy activation, resume), and a revoked delivery's handler may still be unwinding after Promise.race settles.
    for (let guard = 0; (s.tails.size > 0 || s.settling.size > 0) && guard < 1000; guard += 1) {
      await Promise.all([...s.tails.values(), ...s.settling]);
    }
  }

  observeFailures(listener: (failure: PluginEventDeliveryFailure) => void): () => void {
    this.#state.failureListeners.add(listener);
    return () => { this.#state.failureListeners.delete(listener); };
  }

  log(projectId: string, query?: PluginEventLogQuery): PluginEventRecord[] {
    return projectId === this.#state.projectId ? this.#state.repository.list(projectId, query) : [];
  }

  cursors(projectId: string, subscriberPluginId?: string): PluginEventCursorRecord[] {
    return projectId === this.#state.projectId ? this.#state.repository.listCursors(projectId, subscriberPluginId) : [];
  }
}
