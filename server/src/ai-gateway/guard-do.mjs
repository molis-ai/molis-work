import { isCanonicalUnsignedString } from './amounts.mjs';
import { buildRenewRequest, renewHold } from './billing-client.mjs';
import { GatewayError, jsonResponse } from './errors.mjs';
import { readLedgerRow } from './ledger.mjs';
import {
  RENEW_INTERVAL_MS,
  MAX_RENEWALS,
  holdExpired,
  nextRenewalDueAt,
  renewalAlertEvent,
  renewalDue,
  renewalLifetimeEnd,
  renewalLimitReached,
} from './renewal.mjs';
import { readBillingReceiptByRequest } from './receipts.mjs';
import { recoverActiveState, stateIdentity } from './recovery.mjs';

const STATE_KEY = 'guard';
const REGISTER_ALARM_MS = 60_000;
const TOUCH_STALE_MS = 90_000;
const RETRY_ALARM_MS = 60_000;

function canonicalAmount(value, fallback = '0') {
  return isCanonicalUnsignedString(value) ? value : fallback;
}

function safeInt(value, fallback) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function ownerOf(state) {
  if (state.owner && typeof state.owner === 'object' && state.owner.kind && state.owner.id) {
    return { kind: state.owner.kind, id: state.owner.id };
  }
  return { kind: state.ownerKind ?? 'USER', id: state.ownerId ?? '' };
}

function sameIdentityField(state, body) {
  const pairs = [
    ['ownerKind', body.ownerKind ?? body.owner?.kind],
    ['ownerId', body.ownerId ?? body.owner?.id],
    ['actorUserId', body.actorUserId],
    ['requestId', body.requestId],
  ];
  const storedOwner = ownerOf(state);
  const stored = {
    ownerKind: state.ownerKind ?? storedOwner.kind,
    ownerId: state.ownerId ?? storedOwner.id,
    actorUserId: state.actorUserId,
    requestId: state.requestId,
  };
  for (const [key, value] of pairs) {
    if (value !== undefined && value !== null && stored[key] && stored[key] !== value) return false;
  }
  return true;
}

/**
 * One Durable Object per four-tuple (owner_kind, owner_id, actor_user_id, request_id).
 * It persists the hold lifecycle, renewal sequence and recovery basis before external
 * mutations. Alarms renew active holds every 60s up to the 900s lifetime (alerting at the
 * cap without killing an in-flight stream) and recover orphaned calls from D1 receipts
 * with CAP_TO_HOLD, never re-calling the model and never storing response bodies.
 */
export class AIBillingGuard {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.store = ctx.storage;
    this.tail = Promise.resolve();
  }

  enqueue(work) {
    const op = this.tail.then(work);
    this.tail = op.catch(() => {});
    return op;
  }

  async fetch(request) {
    const op = this.enqueue(() => this.handleRequest(request));
    return op;
  }

  async handleRequest(request) {
    if (request.method !== 'POST') return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405);
    const path = new URL(request.url).pathname;
    let body;
    try { body = await request.json(); } catch { return jsonResponse({ error: 'INVALID_REQUEST' }, 400); }
    const now = Date.now();
    if (path === '/register') {
      const previous = (await this.store.get(STATE_KEY)) ?? {};
      if (previous.phase && previous.phase !== 'done' && previous.phase !== 'expired'
        && previous.requestId === body.requestId
        && previous.actorUserId === body.actorUserId
        && sameIdentityField(previous, body)) {
        return jsonResponse({ ok: false, existing: true, phase: previous.phase });
      }
      const state = {
        ...previous,
        ...body,
        owner: ownerOf({ ...previous, ...body }),
        ownerKind: body.ownerKind ?? body.owner?.kind ?? previous.ownerKind,
        ownerId: body.ownerId ?? body.owner?.id ?? previous.ownerId,
        phase: 'reserving',
        registeredAt: now,
        lastActivityAt: now,
        renewSeq: safeInt(body.renewSeq ?? previous.renewSeq, 0),
      };
      delete state.holdId;
      delete state.holdReserved;
      delete state.renewPending;
      delete state.renewStoppedAt;
      delete state.renewStopReason;
      delete state.holdLimitAlerted;
      await this.store.put(STATE_KEY, state);
      await this.store.setAlarm(now + REGISTER_ALARM_MS);
      return jsonResponse({ ok: true });
    }
    if (path === '/hold-request') {
      const state = (await this.store.get(STATE_KEY)) ?? {};
      if (!sameIdentityField(state, body)) return jsonResponse({ error: 'IDENTITY_MISMATCH' }, 409);
      const next = {
        ...state,
        ...body,
        owner: ownerOf({ ...state, ...body }),
        phase: 'reserving',
        lastActivityAt: now,
        holdRequest: body.holdRequest ?? state.holdRequest,
      };
      delete next.holdId;
      delete next.holdReserved;
      delete next.renewPending;
      delete next.renewStoppedAt;
      delete next.renewStopReason;
      delete next.holdLimitAlerted;
      await this.store.put(STATE_KEY, next);
      await this.store.setAlarm(now + REGISTER_ALARM_MS);
      return jsonResponse({ ok: true });
    }
    if (path === '/held') {
      const state = (await this.store.get(STATE_KEY)) ?? {};
      if (!sameIdentityField(state, body)) return jsonResponse({ error: 'IDENTITY_MISMATCH' }, 409);
      if (typeof body.holdId !== 'string' || !body.holdId) {
        return jsonResponse({ error: 'INVALID_REQUEST' }, 400);
      }
      const createdAt = safeInt(state.createdAt ?? state.occurredAt, now);
      const renewSeq = safeInt(body.renewCount ?? state.renewSeq, 0);
      const next = {
        ...state,
        holdId: body.holdId,
        holdReserved: canonicalAmount(body.reserved ?? state.holdAmount),
        expiresAt: safeInt(body.expiresAt, state.expiresAt),
        createdAt,
        renewSeq,
        phase: 'held',
        lastActivityAt: now,
      };
      delete next.renewPending;
      await this.store.put(STATE_KEY, next);
      await this.schedule(next, now);
      return jsonResponse({ ok: true });
    }
    if (path === '/touch') {
      const state = await this.store.get(STATE_KEY);
      if (!state || state.phase === 'done' || state.phase === 'expired') return jsonResponse({ ok: true });
      if (!sameIdentityField(state, body)) return jsonResponse({ error: 'IDENTITY_MISMATCH' }, 409);
      const next = { ...state, lastActivityAt: now };
      await this.store.put(STATE_KEY, next);
      if (next.phase === 'held' || next.phase === 'running') await this.schedule(next, now);
      return jsonResponse({ ok: true });
    }
    if (path === '/metered') {
      const state = await this.store.get(STATE_KEY);
      if (!state) return jsonResponse({ ok: true });
      if (!sameIdentityField(state, body)) return jsonResponse({ error: 'IDENTITY_MISMATCH' }, 409);
      const next = {
        ...state,
        phase: state.phase === 'done' ? 'done' : 'settling',
        statusHint: typeof body.status === 'string' ? body.status : state.statusHint,
        errorCodeHint: typeof body.errorCode === 'string' || body.errorCode === null
          ? body.errorCode
          : state.errorCodeHint,
      };
      await this.store.put(STATE_KEY, next);
      return jsonResponse({ ok: true });
    }
    if (path === '/complete') {
      const state = await this.store.get(STATE_KEY);
      if (state && !sameIdentityField(state, body)) return jsonResponse({ error: 'IDENTITY_MISMATCH' }, 409);
      await this.store.put(STATE_KEY, {
        phase: 'done',
        requestId: body.requestId ?? state?.requestId ?? null,
        attemptId: body.attemptId ?? state?.attemptId ?? null,
      });
      await this.deleteAlarm();
      return jsonResponse({ ok: true });
    }
    return jsonResponse({ error: 'NOT_FOUND' }, 404);
  }

  async deleteAlarm() {
    if (typeof this.store.deleteAlarm === 'function') {
      await this.store.deleteAlarm();
    } else if (typeof this.store.setAlarm === 'function') {
      await this.store.setAlarm(null);
    }
  }

  async markDone(state) {
    await this.store.put(STATE_KEY, {
      phase: 'done',
      requestId: state?.requestId ?? null,
      attemptId: state?.attemptId ?? null,
    });
    await this.deleteAlarm();
  }

  async schedule(state, now) {
    const createdAt = safeInt(state.createdAt ?? state.occurredAt, now);
    const lifetimeEnd = renewalLifetimeEnd(createdAt);
    const limited = state.holdLimitAlerted || state.renewStoppedAt || renewalLimitReached({
      createdAt,
      now,
      renewSeq: safeInt(state.renewSeq, 0),
    });
    let target;
    if (limited) {
      target = now + RENEW_INTERVAL_MS;
    } else {
      const nextDue = nextRenewalDueAt(createdAt, safeInt(state.renewSeq, 0));
      const staleAt = safeInt(state.lastActivityAt, now) + TOUCH_STALE_MS;
      target = Math.min(nextDue, lifetimeEnd, staleAt);
    }
    if (!Number.isFinite(target) || target <= now) target = now + 1;
    await this.store.setAlarm(target);
  }

  async attemptRenewal(state, pending, now) {
    if (!Number.isSafeInteger(pending.sequence)) {
      delete state.renewPending;
      state.renewStoppedAt = now;
      state.renewStopReason = 'INVALID_SEQUENCE';
      return 'stopped';
    }
    try {
      const hold = await renewHold(this.env, {
        holdId: pending.holdId,
        key: pending.key,
        body: pending.body,
      });
      state.renewSeq = safeInt(hold.renewCount, pending.sequence);
      state.expiresAt = safeInt(hold.expiresAt, state.expiresAt);
      state.lastRenewedAt = now;
      delete state.renewPending;
      return 'renewed';
    } catch (error) {
      if (error instanceof GatewayError && error.status === 409) {
        delete state.renewPending;
        state.renewStoppedAt = now;
        state.renewStopReason = error.code;
        return 'stopped';
      }
      if (error instanceof GatewayError && error.code === 'BILLING_UNAVAILABLE') {
        return 'retry';
      }
      delete state.renewPending;
      state.renewStoppedAt = now;
      state.renewStopReason = error instanceof GatewayError ? error.code : 'RENEW_FAILED';
      return 'stopped';
    }
  }

  /**
   * Persist a renewal outcome unless completion or expiry won the race while Billing was
   * slow. Returns 'stopped' only when the caller should keep evaluating the active hold.
   */
  async commitRenewalOutcome(state, outcome, now) {
    const latest = await this.store.get(STATE_KEY);
    if (latest && (latest.phase === 'done' || latest.phase === 'expired')) return 'done';
    if (latest) {
      if (safeInt(latest.lastActivityAt, 0) > safeInt(state.lastActivityAt, 0)) {
        state.lastActivityAt = latest.lastActivityAt;
      }
      if (latest.phase === 'settling') state.phase = 'settling';
      if (typeof latest.statusHint === 'string') state.statusHint = latest.statusHint;
      if (typeof latest.errorCodeHint === 'string' || latest.errorCodeHint === null) {
        state.errorCodeHint = latest.errorCodeHint;
      }
    }
    await this.store.put(STATE_KEY, state);
    if (outcome === 'retry') {
      await this.store.setAlarm(now + RETRY_ALARM_MS);
      return 'scheduled';
    }
    if (outcome === 'renewed') {
      await this.schedule(state, now);
      return 'scheduled';
    }
    return 'stopped';
  }

  async recoverState(state, now) {
    let result;
    try {
      result = await recoverActiveState(this.env, state, { now });
    } catch {
      result = { retry: true };
    }
    const next = result.statePatch ? { ...state, ...result.statePatch } : state;
    if (result.done) {
      await this.markDone(next);
      return { state: next, done: true };
    }
    await this.store.put(STATE_KEY, next);
    await this.store.setAlarm(now + RETRY_ALARM_MS);
    return { state: next, done: false };
  }

  async alarm() {
    await this.enqueue(() => this.handleAlarm());
  }

  async handleAlarm() {
    let state = await this.store.get(STATE_KEY);
    if (!state || state.phase === 'done' || state.phase === 'expired') return;
    const now = Date.now();
    const identity = stateIdentity(state);
    if (identity && this.env?.DB?.prepare) {
      try {
        const existing = await readLedgerRow(this.env.DB, identity);
        if (existing) {
          await this.markDone(state);
          return;
        }
        // A persisted receipt without a ledger row always needs CAP_TO_HOLD closure;
        // replaying the deterministic request is safe even if the original worker is racing.
        const receipt = await readBillingReceiptByRequest(this.env.DB, identity);
        if (receipt) {
          await this.recoverState(state, now);
          return;
        }
      } catch {
        // A transient D1 read failure must not lose the recovery alarm.
        await this.store.setAlarm(now + RETRY_ALARM_MS);
        return;
      }
    }

    if (state.phase === 'reserving' || state.phase === 'settling' || !state.holdId) {
      await this.recoverState(state, now);
      return;
    }

    if (state.renewPending) {
      const outcome = await this.attemptRenewal(state, state.renewPending, now);
      const committed = await this.commitRenewalOutcome(state, outcome, now);
      if (committed !== 'stopped') return;
      // stopped (409/400): decide whether the stream is still active below
    }

    const createdAt = safeInt(state.createdAt ?? state.occurredAt, now);
    const lifetimeEnd = renewalLifetimeEnd(createdAt);
    const expiresAt = safeInt(state.expiresAt, 0);
    if (expiresAt > 0 && holdExpired({ expiresAt, now }) && !state.renewStoppedAt) {
      // Expiry is strict: clock tolerance never extends an expired hold into a renewal.
      state.renewStoppedAt = now;
      state.renewStopReason = 'HOLD_EXPIRED';
    }
    const limitReached = renewalLimitReached({
      createdAt,
      now,
      renewSeq: safeInt(state.renewSeq, 0),
    });
    if (limitReached || state.renewStoppedAt) {
      const firstLimitAlert = limitReached && !state.holdLimitAlerted;
      if (firstLimitAlert) {
        console.log(JSON.stringify(renewalAlertEvent({ state, now })));
        state.holdLimitAlerted = true;
        state.renewLimitAt = now;
      }
      await this.store.put(STATE_KEY, state);
      const lastActivity = safeInt(state.lastActivityAt, createdAt);
      if (firstLimitAlert || now - lastActivity < TOUCH_STALE_MS) {
        // Never kill an in-flight stream at the 900s renewal cap; keep checking for completion/orphan.
        await this.store.setAlarm(now + RENEW_INTERVAL_MS);
        return;
      }
      await this.recoverState(state, now);
      return;
    }

    const lastActivity = safeInt(state.lastActivityAt, createdAt);
    if (now - lastActivity >= TOUCH_STALE_MS) {
      await this.recoverState(state, now);
      return;
    }

    const nextDue = nextRenewalDueAt(createdAt, safeInt(state.renewSeq, 0));
    if (renewalDue({ createdAt, now, renewSeq: safeInt(state.renewSeq, 0) })) {
      const sequence = safeInt(state.renewSeq, 0) + 1;
      if (sequence > MAX_RENEWALS) {
        if (!state.holdLimitAlerted) {
          console.log(JSON.stringify(renewalAlertEvent({ state, now })));
          state.holdLimitAlerted = true;
          state.renewLimitAt = now;
        }
        await this.store.put(STATE_KEY, state);
        await this.store.setAlarm(now + RENEW_INTERVAL_MS);
        return;
      }
      const spec = buildRenewRequest({
        holdId: state.holdId,
        actorUserId: state.actorUserId,
        owner: ownerOf(state),
        referenceId: state.referenceId ?? state.requestId,
        occurredAt: now,
        sequence,
      });
      const pending = { ...spec, sequence };
      state.renewPending = pending;
      // Persist the next sequence and exact request body before sending the renewal.
      await this.store.put(STATE_KEY, state);
      const outcome = await this.attemptRenewal(state, pending, now);
      const committed = await this.commitRenewalOutcome(state, outcome, now);
      if (committed !== 'stopped') return;
      await this.store.setAlarm(Math.min(lifetimeEnd, now + RENEW_INTERVAL_MS));
      return;
    }

    await this.store.put(STATE_KEY, state);
    await this.store.setAlarm(Math.min(nextDue, lastActivity + TOUCH_STALE_MS));
  }
}
