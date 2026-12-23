import { isCanonicalUnsignedString } from './amounts.mjs';
import { releaseHold } from './billing-client.mjs';
import { jsonResponse } from './errors.mjs';
import { writeLedger, gatewayEnvName } from './ledger.mjs';

const STATE_KEY = 'guard';
const REGISTER_ALARM_MS = 60_000;
const HELD_ALARM_MS = 240_000;
const TOUCH_STALE_MS = 90_000;
const RETRY_ALARM_MS = 60_000;

function baseLedger(state, env) {
  return {
    request_id: state.requestId,
    billing_hold_id: state.holdId ?? null,
    upstream_request_id: null,
    env: state.envName ?? gatewayEnvName(env),
    owner_kind: state.owner?.kind ?? 'USER',
    owner_id: state.owner?.id ?? '',
    actor_user_id: state.actorUserId,
    space_kind: state.spaceKind ?? 'local',
    logical_model: state.logicalModel ?? 'molis/deepseek-flash',
    upstream_model: state.upstreamModel ?? 'deepseek-flash',
    pricing_version: state.pricingVersion ?? 'v2026.12',
    prompt_tokens: '0',
    cache_hit_tokens: '0',
    cache_miss_tokens: '0',
    completion_tokens: '0',
    estimated_input_tokens: '0',
    estimated_output_tokens: '0',
    usage_source: 'ZERO',
    attribution: 'PLATFORM_FAULT',
    held_credits: state.holdAmount ?? '0',
    settled_credits: '0',
    released_credits: '0',
    upstream_cost_micro_cny: '0',
    recognized_rev_micro_cny: '0',
    gross_profit_micro_cny: '0',
    leakage_micro_cny: '0',
    hold_overrun_micro_cny: '0',
    abort_risk_micro_cny: '0',
    status: 'upstream_error',
    error_code: 'GATEWAY_INTERRUPTED',
    ttft_ms: null,
    duration_ms: Math.max(0, Date.now() - (state.startedAt ?? state.occurredAt ?? Date.now())),
    created_at: state.occurredAt ?? Date.now(),
  };
}

async function ledgerTerminal(db, requestId) {
  if (!db?.prepare) return false;
  try {
    const row = await db.prepare('SELECT status FROM ai_usage_ledger WHERE request_id = ?1').bind(requestId).first();
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * One Durable Object per request id. It records the pre-hold/held lifecycle before
 * external mutations and releases an orphaned hold if the Worker request disappears.
 */
export class AIBillingGuard {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.store = ctx.storage;
  }

  async fetch(request) {
    if (request.method !== 'POST') return jsonResponse({ error: 'METHOD_NOT_ALLOWED' }, 405);
    const path = new URL(request.url).pathname;
    let body;
    try { body = await request.json(); } catch { return jsonResponse({ error: 'INVALID_REQUEST' }, 400); }
    if (path === '/register') {
      await this.store.put(STATE_KEY, { ...body, phase: 'reserving' });
      await this.store.setAlarm(Date.now() + REGISTER_ALARM_MS);
      return jsonResponse({ ok: true });
    }
    if (path === '/held') {
      const now = Date.now();
      const state = (await this.store.get(STATE_KEY)) ?? {};
      await this.store.put(STATE_KEY, {
        ...state,
        holdId: body.holdId,
        heldReserved: isCanonicalUnsignedString(body.reserved) ? body.reserved : state.holdAmount,
        lastActivityAt: now,
        phase: 'held',
      });
      await this.store.setAlarm(now + HELD_ALARM_MS);
      return jsonResponse({ ok: true });
    }
    if (path === '/touch') {
      const state = await this.store.get(STATE_KEY);
      if (!state || state.phase !== 'held') return jsonResponse({ ok: true });
      const now = Date.now();
      const expiresAt = Number.isSafeInteger(state.expiresAt) ? state.expiresAt : now + 300_000;
      const nextAlarm = Math.min(expiresAt, Math.max(now + TOUCH_STALE_MS, now + 120_000));
      await this.store.put(STATE_KEY, { ...state, lastActivityAt: now });
      await this.store.setAlarm(nextAlarm);
      return jsonResponse({ ok: true });
    }
    if (path === '/complete') {
      await this.store.put(STATE_KEY, { phase: 'done', requestId: body.requestId ?? null });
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

  async markDone() {
    await this.store.put(STATE_KEY, { phase: 'done' });
    await this.deleteAlarm();
  }

  async alarm() {
    const state = await this.store.get(STATE_KEY);
    if (!state || state.phase === 'done') return;
    if (await ledgerTerminal(this.env?.DB, state.requestId)) {
      await this.markDone();
      return;
    }
    const now = Date.now();
    const expiresAt = Number.isSafeInteger(state.expiresAt) ? state.expiresAt : (state.occurredAt ?? now) + 300_000;
    if (state.phase === 'held' && Number.isSafeInteger(state.lastActivityAt)
      && now < state.lastActivityAt + TOUCH_STALE_MS && now < expiresAt) {
      await this.store.setAlarm(Math.min(expiresAt, state.lastActivityAt + TOUCH_STALE_MS));
      return;
    }
    const ledger = baseLedger(state, this.env);
    if (!state.holdId) {
      await this.writeLedger(ledger);
      await this.markDone();
      return;
    }
    try {
      const hold = await releaseHold(this.env, {
        holdId: state.holdId,
        actorUserId: state.actorUserId,
        owner: state.owner,
        referenceId: state.referenceId,
        occurredAt: state.occurredAt,
      });
      ledger.billing_hold_id = state.holdId;
      const reportedRelease = isCanonicalUnsignedString(hold?.released) && hold.released !== '0'
        ? hold.released
        : null;
      ledger.released_credits = reportedRelease
        ?? (isCanonicalUnsignedString(state.heldReserved)
          ? state.heldReserved
          : (isCanonicalUnsignedString(state.holdAmount) ? state.holdAmount : '0'));
      await this.writeLedger(ledger);
      await this.markDone();
    } catch {
      const expiresAt = Number.isSafeInteger(state.expiresAt) ? state.expiresAt : (state.occurredAt ?? Date.now()) + 300_000;
      if (Date.now() < expiresAt) {
        await this.store.setAlarm(Date.now() + RETRY_ALARM_MS);
        return;
      }
      await this.writeLedger(ledger);
      await this.markDone();
    }
  }

  async writeLedger(row) {
    try {
      const db = this.env?.DB;
      await writeLedger(db, row);
    } catch {
      // A failed ledger write must not keep an already-released hold alive.
    }
  }
}
