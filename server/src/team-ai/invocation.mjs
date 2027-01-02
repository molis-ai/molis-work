import {proofRevoked} from '../ai-gateway/admission.mjs';
import {sha256Text} from '../team-content.mjs';
import { teamChatTask } from '../ai-gateway/task-context.mjs';
import {
  BillingInsufficientError,
  BillingUncertainError,
  buildHoldRequest,
  buildRenewRequest,
  executeHoldRequest,
  renewHold,
} from '../ai-gateway/billing-client.mjs';
import {
  ABUSE_POLICY_FORCE_NON_STREAM,
  DEFAULT_MANAGED_MODEL,
  effectiveMaxOutput,
  limitedPolicyInputExceeded,
  planBalanceDowngrade,
  validateTaskMetadata,
} from '../ai-gateway/budget.mjs';
import {deriveAttemptId, isValidGatewayId} from '../ai-gateway/identity.mjs';
import {LedgerConflictError, gatewayEnvName, readLedgerRow, writeLedger, ZERO_LEDGER_AMOUNTS} from '../ai-gateway/ledger.mjs';
import {messageParts} from '../ai-gateway/tokenizer.mjs';
import {errorUsage, measureReceived, measureInputBytes, measureMessageBytes, meterUsage, parseOfficialUsage} from '../ai-gateway/metering.mjs';
import {PRICING_MODELS, PRICING_VERSION, estimateInputTokens} from '../ai-gateway/pricing.mjs';
import {platformCommitFailure, readBillingReceipt, readBillingReceiptByRequest} from '../ai-gateway/receipts.mjs';
import {stateIdentity} from '../ai-gateway/recovery.mjs';
import {
  MAX_RENEWALS,
  initialHoldExpiresAt,
  nextRenewalDueAt,
  alertRenewalLimit,
  renewalLimitReached,
} from '../ai-gateway/renewal.mjs';
import {
  buildReceiptInput,
  persistReceipt,
  settleReceipt,
  writeTerminalLedger,
} from '../ai-gateway/settlement.mjs';
import {deleteResult, manifest, readResult, saveResult} from './results.mjs';
import {aiAccessRequest, reply, sameAccess} from './gateway.mjs';
import {GatewayError, inference, teamPricing, unavailable, validAmountString} from './bindings.mjs';

const RESULT_TTL_MS = 24 * 60 * 60 * 1000;
const ALARM_INTERVAL_MS = 60_000;
const KEEPALIVE_INTERVAL_MS = 30_000;

const cancelled = () => new GatewayError(409, 'TEAM_AI_CANCELLED');
const interrupted = () => new GatewayError(503, 'TEAM_AI_INTERRUPTED');
const fail = error => ({status:error instanceof GatewayError ? error.status : 503,
  code:error instanceof GatewayError ? error.code : 'TEAM_AI_SERVICE_UNAVAILABLE'});
const attribution = actor => ({teamId:actor.teamId, actorUserId:actor.userId,
  label:`AI（${actor.displayName || actor.userId}发起）`});

// Observe the original promises before inference normalizes the response. A later
// abort during disposal cannot change an already observed non-200 status.
function managedRunBinding(binding, stopped, observeUsage, evidence) {
  return {
    async fetch(request) {
      const response = await Promise.race([stopped, binding.fetch(request)]);
      if (response.status !== 200) {
        evidence.managed = true;
        evidence.usage = await errorUsage(response, request.signal, evidence);
        if (evidence.usage) evidence.usageAt = Date.now();
        try {
          await Promise.race([response.body?.cancel(), stopped]);
        } catch { /* Disposal cannot change the HTTP failure. */ }
        return response;
      }
      return {status:response.status, json:() => Promise.race([stopped, response.json()]).then(observeUsage)};
    },
  };
}

class RunCancelled extends GatewayError {
  constructor() { super(409, 'TEAM_AI_CANCELLED'); }
}

async function runUntilCancelled(env, input, referenceId, signal, evidence) {
  // Capture the response before the adapter rejects a blank or error result.
  // Content stays request-local. Only counters may enter recovery state.
  function observeUsage(value) {
    evidence.reportedModel = value?.configuredModel ?? value?.model;
    evidence.parts = messageParts(value?.choices?.[0]?.message ?? (env.ManagedInference ? {
      content:value?.text, reasoning_content:value?.reasoning_content, tool_calls:value?.tool_calls,
    } : null));
    const parsed = parseOfficialUsage(value?.usage);
    if (parsed.status === 'COMPLETE' || parsed.status === 'PARTIAL') {
      evidence.usage = parsed;
      evidence.usageAt = Date.now();
    }
    return value;
  }
  if (signal.aborted) throw new RunCancelled();
  let onAbort;
  const stopped = new Promise((_, reject) => {
    onAbort = () => reject(new RunCancelled());
    signal.addEventListener('abort', onAbort, {once:true});
  });
  try {
    if (env.ManagedInference) {
      const scoped = {ManagedInference:managedRunBinding(env.ManagedInference, stopped, observeUsage, evidence)};
      return await inference(scoped, 'run', input, referenceId, signal);
    }
    // localRun normalizes transport errors. Capture the winner before that
    // normalization, on the original fetch and text promises separately.
    let stopError;
    async function observe(pending) {
      try {
        return await Promise.race([stopped, pending]);
      } catch (error) {
        if (error instanceof RunCancelled) stopError = error;
        throw error;
      }
    }
    const transport = {
      async fetchImpl(url, init) {
        const response = await observe((env.fetchImpl ?? fetch)(url, init));
        if (response.ok) return response;
        evidence.usage = await errorUsage(response, init.signal, evidence);
        if (evidence.usage) evidence.usageAt = Date.now();
        // The status has already won. Stop waiting for cleanup on cancellation
        // without changing the outcome callDeepSeek will report to localRun.
        return {
          ok:false, status:response.status,
          body:{cancel:() => Promise.race([response.body?.cancel(), stopped])},
        };
      },
      readJson:async response => observeUsage(JSON.parse(await observe(response.text()))),
    };
    try {
      return await inference(env, 'run', input, referenceId, signal, transport);
    } catch (error) {
      throw stopError ?? error;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function inputBytesOf(prompt, system) {
  return measureInputBytes({prompt, ...(system !== undefined ? {system} : {})});
}

function modelInputOf(payload) {
  const task = validateTaskMetadata({taskId:payload.taskId, promptId:payload.promptId});
  const input = {prompt:payload.prompt};
  if (payload.system !== undefined) input.system = payload.system;
  if (payload.maxOutputTokens !== undefined) input.maxOutputTokens = payload.maxOutputTokens;
  if (task.taskId !== null) input.taskId = task.taskId;
  input.promptId = task.promptId;
  return {input, task};
}

/**
 * One Durable Object per four-tuple (owner_kind, owner_id, actor_user_id, request_id).
 * It holds only replay, expiry, cancellation, renewal and body-free recovery state. The
 * answer lives in team_ai_results; financial recovery lives in the body-free D1
 * ai_billing_receipts voucher persisted after metering and before content commit.
 */
export class TeamAIInvocation {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.store = ctx.storage;
    this.tail = Promise.resolve();
    this.keepAliveChain = null;
  }

  enqueue(work) {
    const op = this.tail.then(work);
    this.tail = op.catch(() => {});
    return op;
  }

  async fetch(request) {
    const body = await request.json();
    const cancel = new URL(request.url).pathname === '/cancel';
    if (cancel) this.controller?.abort();
    const op = this.enqueue(async () => {
      if (new URL(request.url).pathname === '/discard') {
        const state = await this.store.get('op');
        if (state?.phase === 'done' && sameAccess(state.proof, body.proof)) await this.discard(state);
        return reply({});
      }
      if (cancel) {
        const old = await this.store.get('op');
        if (!old) await this.saveCompleted({failure:fail(cancelled())});
        else if (old.phase !== 'done' && old.phase !== 'expired') {
          // A queued cancel may be replaying a failed run whose settlement
          // reply was lost. Keep its original failure and ledger status.
          await this.finish(old, {failure:old.failure ? null : cancelled()});
        }
        return reply({requestId:body.requestId, ...attribution(body.actor)});
      }
      const controller = this.controller = new AbortController();
      const abort = () => controller.abort();
      request.signal.addEventListener('abort', abort, {once:true});
      if (request.signal.aborted) controller.abort();
      try { return await this.invoke(request, body, controller.signal); }
      finally {
        request.signal.removeEventListener('abort', abort);
        this.controller = null;
      }
    });
    this.ctx.waitUntil(op.catch(() => {}));
    try { return await op; }
    catch (error) { const {code, status} = fail(error); return reply({error:code}, status); }
  }

  // Install recovery before any external mutation. If a response is lost, a later
  // alarm or authorized replay uses the same key, body, and timestamps.
  async save(state) {
    await this.store.setAlarm(Date.now() + ALARM_INTERVAL_MS);
    await this.store.put('op', state);
  }

  applyFailure(state, error) {
    const failure = fail(error);
    state.failure = failure;
    if (!state.terminationReason) {
      if (failure.code === 'TEAM_AI_CANCELLED') state.terminationReason = 'USER_ABORT';
      else if (failure.code === 'TEAM_AI_INTERRUPTED' || failure.status < 500) state.terminationReason = 'UNKNOWN';
      else state.terminationReason = 'PLATFORM_FAULT';
    }
    if (failure.code === 'INPUT_LIMIT_EXCEEDED') {
      state.statusHint = 'forbidden';
      state.errorCodeHint = failure.code;
    } else if (failure.code === 'TEAM_AI_CANCELLED') {
      state.statusHint = 'cancelled';
      state.errorCodeHint = null;
    } else if (failure.status === 403) {
      state.statusHint = 'forbidden';
      state.errorCodeHint = failure.code;
    } else if (failure.status === 402) {
      state.statusHint = 'insufficient_credits';
      state.errorCodeHint = failure.code;
    } else {
      state.statusHint = 'upstream_error';
      state.errorCodeHint = failure.code;
    }
  }

  async alarm() {
    await this.enqueue(() => this.handleAlarm());
  }

  async handleAlarm() {
    const state = await this.store.get('op');
    if (!state || state.phase === 'expired') return;
    if (state.phase === 'done') {
      if (state.cleanupPending) await this.discard(state);
      if (state.expiresAt === undefined) return;
      if (state.expiresAt > Date.now()) await this.store.setAlarm(state.expiresAt);
      else await this.expire(state);
      return;
    }
    try {
      // A live fetch keeps the hold renewed through its own keepalive timer; an alarm
      // here means the object was restarted or idle. Recover strictly from D1 evidence,
      // never re-calling the model.
      await this.finish(state, {recoverContent:state.phase === 'running'});
    } catch {
      await this.store.setAlarm(Date.now() + ALARM_INTERVAL_MS);
    }
  }

  async reserve(state, rawByteLength) {
    try {
      const holdResult = await executeHoldRequest(this.env, state.holdRequest);
      const hold = holdResult?.hold;
      if (typeof hold?.id !== 'string' || !hold.id) throw unavailable();
      state.abusePolicy = holdResult.abusePolicy;
      state.holdId = hold.id;
      state.holdReserved = hold.reserved === undefined || hold.reserved === null
        ? state.holdAmount
        : hold.reserved;
      state.expiresAt = Number.isSafeInteger(hold.expiresAt) ? hold.expiresAt : state.expiresAt;
      state.renewSeq = Number.isSafeInteger(hold.renewCount) ? hold.renewCount : (state.renewSeq ?? 0);
      state.phase = 'held';
      state.lastActivityAt = Date.now();
      await this.save(state);
    } catch (error) {
      if (error instanceof BillingInsufficientError) {
        // Alarm recovery has no prompt. A reduced request is replayed verbatim.
        if (error.available != null && rawByteLength !== undefined && !state.downgraded) {
          const plan = planBalanceDowngrade({
            availableUnits:error.available, rawByteLength, maxOutputTokens:state.effectiveMaxOutput,
            pricing:teamPricing(state.logicalModel), promptId:state.promptId, thinking:false,
          });
          if (plan.ok && plan.allowedOut < state.effectiveMaxOutput) {
            state.downgraded = true;
            state.effectiveMaxOutput = plan.allowedOut;
            state.estimatedOutputTokens = String(plan.allowedOut);
            state.holdAmount = plan.quote.holdCredits;
            state.holdRequest = {
              key:state.referenceId + '.reduced',
              body:{...state.holdRequest.body, amount:state.holdAmount},
            };
            await this.save(state);
            return this.reserve(state);
          }
        }
        const failure = new GatewayError(402, 'TEAM_AI_CREDITS_INSUFFICIENT');
        this.applyFailure(state, failure);
        await this.complete(state);
        throw failure;
      }
      if (error instanceof GatewayError && error.status === 403) {
        this.applyFailure(state, error);
        await this.complete(state);
        throw error;
      }
      if (error instanceof BillingUncertainError) throw unavailable();
      if (error instanceof GatewayError && (error.status === 400 || error.status === 409)) {
        // Deterministic hold conflicts/invalid payloads cannot be recovered by replaying.
        // Record a zero-fee terminal fact and close the call so the alarm stops resending.
        await this.recordHoldFailure(state, error);
        this.applyFailure(state, error);
        await this.complete(state);
        throw error;
      }
      if (error instanceof GatewayError && error.code === 'BILLING_UNAVAILABLE') {
        throw unavailable();
      }
      if (error instanceof GatewayError) throw error;
      throw unavailable();
    }
  }

  startKeepAlive(state) {
    if (typeof setInterval !== 'function') return {stop:async () => {}};
    const timer = setInterval(() => {
      this.keepAliveChain = (this.keepAliveChain ?? Promise.resolve())
        .then(() => this.keepAliveTick(state))
        .catch(() => {});
    }, KEEPALIVE_INTERVAL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return {
      stop: async () => {
        if (typeof clearInterval === 'function') clearInterval(timer);
        await this.keepAliveChain;
      },
    };
  }

  async keepAliveTick(state) {
    if (state.phase !== 'held' && state.phase !== 'running') return;
    const now = Date.now();
    state.lastActivityAt = now;
    await this.maybeRenew(state, now);
    if (state.phase === 'held' || state.phase === 'running') {
      await this.store.put('op', state);
      await this.store.setAlarm(now + ALARM_INTERVAL_MS);
    }
  }

  async maybeRenew(state, now) {
    if (!state.holdId || state.renewStoppedAt) return;
    const createdAt = state.createdAt ?? state.occurredAt ?? state.startedAt ?? now;
    if (renewalLimitReached({createdAt, now, renewSeq:state.renewSeq ?? 0})) {
      alertRenewalLimit(state, now);
      return;
    }
    if (!state.renewPending) {
      const sequence = (state.renewSeq ?? 0) + 1;
      if (sequence > MAX_RENEWALS) {
        alertRenewalLimit(state, now);
        return;
      }
      if (now < nextRenewalDueAt(createdAt, sequence - 1)) return;
      const spec = buildRenewRequest({
        holdId:state.holdId, actorUserId:state.actorUserId, owner:state.owner,
        referenceId:state.referenceId, occurredAt:now, sequence,
      });
      state.renewPending = {...spec, sequence};
      // Persist the next sequence and exact request body before sending the renewal.
      await this.store.put('op', state);
    }
    const pending = state.renewPending;
    try {
      const hold = await renewHold(this.env, {holdId:pending.holdId, key:pending.key, body:pending.body});
      state.renewSeq = Number.isSafeInteger(hold.renewCount) ? hold.renewCount : pending.sequence;
      if (Number.isSafeInteger(hold.expiresAt)) state.expiresAt = hold.expiresAt;
      state.lastRenewedAt = now;
      delete state.renewPending;
    } catch (error) {
      if (error instanceof GatewayError && error.code === 'BILLING_UNAVAILABLE') return;
      delete state.renewPending;
      state.renewStoppedAt = now;
      state.renewStopReason = error instanceof GatewayError ? error.code : 'RENEW_FAILED';
    }
  }

  async proofRevoked(proof) {
    return proofRevoked(this.env.DB, proof);
  }

  /**
   * Re-check authorization after content was committed and before financial closure. A live
   * authority refusal or a durable revocation version bump means the member/seat/policy was
   * withdrawn (`failure`, which discards the answer). An expired token (401), a rate limit or an
   * authority that cannot answer says nothing about the member: the paid answer stays, this
   * response withholds it (`deferred`), and a replay reads it once the access check passes.
   */
  async postCommitAccess(request, state) {
    let permit;
    try {
      permit = await this.ctx.exports.RealtimeAuthority.fetch(aiAccessRequest(request));
    } catch {
      return {deferred:unavailable()};
    }
    if (permit.status === 401) return {deferred:new GatewayError(401, 'TEAM_ACCESS_DENIED')};
    if (permit.status === 429 || permit.status >= 500) return {deferred:new GatewayError(permit.status, 'TEAM_AI_SERVICE_UNAVAILABLE')};
    if (!permit.ok) return {failure:new GatewayError(403, 'TEAM_ACCESS_DENIED')};
    let principal;
    try { principal = await permit.json(); } catch { return {deferred:unavailable()}; }
    if (principal?.userId !== state.actorUserId || principal?.teamId !== state.ownerId
        || !sameAccess(state.proof, principal.proof)) {
      return {failure:new GatewayError(403, 'TEAM_ACCESS_CHANGED')};
    }
    let revoked;
    try { revoked = await this.proofRevoked(state.proof); } catch { return {deferred:unavailable()}; }
    if (revoked) return {failure:new GatewayError(403, 'TEAM_ACCESS_CHANGED')};
    return {ok:true};
  }

  async recordHoldFailure(state, failure) {
    const row = {
      request_id: state.requestId,
      attempt_id: state.attemptId ?? null,
      billing_hold_id: null,
      upstream_request_id: null,
      env: state.envName ?? gatewayEnvName(this.env),
      owner_kind: 'TENANT',
      owner_id: state.ownerId,
      actor_user_id: state.actorUserId,
      space_kind: 'team',
      task_id: state.taskId ?? null,
      prompt_id: state.promptId ?? 'general.chat',
      logical_model: state.logicalModel,
      upstream_model: state.upstreamModel,
      pricing_version: state.pricingVersion,
      prompt_tokens: '0',
      cache_hit_tokens: '0',
      cache_miss_tokens: '0',
      completion_tokens: '0',
      estimated_input_tokens: state.estimatedInputTokens ?? '0',
      estimated_output_tokens: state.estimatedOutputTokens ?? '0',
      usage_source: 'ZERO',
      attribution: 'ZERO_COST',
      held_credits: '0',
      ...ZERO_LEDGER_AMOUNTS,
      status: 'upstream_error',
      error_code: failure.code,
      fault_reason: null,
      ttft_ms: null,
      duration_ms: Math.max(0, Date.now() - (state.startedAt ?? Date.now())),
      created_at: state.startedAt ?? Date.now(),
    };
    try {
      await writeLedger(this.env.DB, row);
    } catch (error) {
      if (!(error instanceof LedgerConflictError)) throw error;
      // Only an already persisted zero-fee terminal row may be accepted as the terminal
      // fact. Any other conflict or transient ledger failure keeps the state in reserve so
      // the alarm retries until the zero-fee terminal ledger is durably written.
      const existing = await readLedgerRow(this.env.DB, {
        ownerKind: 'TENANT',
        ownerId: state.ownerId,
        actorUserId: state.actorUserId,
        requestId: state.requestId,
      });
      if (!existing || existing.usage_source !== 'ZERO' || existing.attribution !== 'ZERO_COST'
          || existing.held_credits !== '0' || existing.settled_credits !== '0'
          || existing.released_credits !== '0') {
        throw error;
      }
    }
  }

  async recordSettleFailure(state, receipt, failure) {
    let ledgerError = null;
    try {
      await writeTerminalLedger(this.env, receipt, null, {
        status: 'settle_failed',
        errorCode: failure.code,
        startedAt: state.startedAt ?? receipt.occurredAt,
        endedAt: Date.now(),
        ttftMs: receipt.ttftMs,
      });
    } catch (error) {
      ledgerError = error;
    }
    if (ledgerError && !(ledgerError instanceof GatewayError && ledgerError.code === 'IDEMPOTENCY_CONFLICT')) {
      throw ledgerError;
    }
    if (!state.failure) this.applyFailure(state, failure);
    await this.complete(state);
  }

  terminalMeta(state, receipt) {
    let status = state.statusHint;
    let errorCode = state.errorCodeHint ?? null;
    if (!status) {
      if (receipt.terminationReason === 'USER_ABORT') {
        status = 'cancelled';
        errorCode = null;
      } else if (receipt.terminationReason === 'UPSTREAM_ERROR' || receipt.attribution === 'PLATFORM_FAULT') {
        status = 'upstream_error';
        errorCode = receipt.faultReason ?? 'TEAM_AI_INTERRUPTED';
      } else {
        status = 'succeeded';
        errorCode = null;
      }
    }
    return {status, errorCode, startedAt:state.startedAt ?? receipt.occurredAt, endedAt:Date.now(), ttftMs:receipt.ttftMs};
  }

  async persistZeroReceipt(state) {
    const userAbort = state.terminationReason === 'USER_ABORT';
    const now = Date.now();
    const amount = state.holdReserved ?? state.holdAmount;
    const input = {
      attemptId:state.attemptId,
      requestId:state.requestId,
      referenceId:state.referenceId,
      holdId:state.holdId,
      env:state.envName,
      ownerKind:'TENANT',
      ownerId:state.ownerId,
      actorUserId:state.actorUserId,
      spaceKind:'team',
      taskId:state.taskId ?? null,
      promptId:state.promptId,
      provider:state.provider ?? 'deepseek',
      model:state.logicalModel,
      upstreamModel:state.upstreamModel,
      upstreamRequestId:null,
      pricingVersion:state.pricingVersion,
      terminationReason:state.terminationReason ?? 'UNKNOWN',
      usageSource:'ZERO',
      attribution:userAbort || state.terminationReason === 'UPSTREAM_ERROR' ? 'ZERO_COST' : 'PLATFORM_FAULT',
      estimatedInputTokens:state.estimatedInputTokens ?? '0',
      estimatedOutputTokens:state.estimatedOutputTokens ?? '0',
      inputHitTokens:'0',
      inputMissTokens:'0',
      outputTokens:'0',
      reservedUnits:amount,
      requestedUnits:'0',
      billedUnits:'0',
      releasedUnits:amount,
      costMicroCny:'0',
      holdOverrunMicroCny:'0',
      abortRiskMicroCny:'0',
      faultReason:userAbort ? null : (state.failure?.code ?? 'TEAM_AI_INTERRUPTED'),
      ttftMs:null,
      occurredAt:state.usageAt ?? state.occurredAt ?? state.startedAt,
      now,
    };
    return persistReceipt(this.env, input);
  }

  async saveReceiptForResult(state, result, payload) {
    const pricing = teamPricing(state.logicalModel);
    const failed = Boolean(state.failedUsage);
    const summary = {
      officialUsage:null,
      upstreamRequestId:typeof result?.upstreamRequestId === 'string' && result.upstreamRequestId
        ? result.upstreamRequestId
        : null,
      ttftMs:failed ? null : Number.isSafeInteger(result?.ttftMs) && result.ttftMs >= 0
        ? result.ttftMs
        : Math.max(0, Date.now() - state.startedAt),
      emittedBytes:Number.isSafeInteger(result?.outputUtf8Bytes) && result.outputUtf8Bytes >= 0
        ? result.outputUtf8Bytes
        : measureMessageBytes({content:result?.text ?? ''}),
      terminationReason:failed ? 'UPSTREAM_ERROR' : 'NORMAL_COMPLETE',
      upstreamError:failed,
      cancelled:false,
      errorCode:null,
      endedAt:state.usageAt,
    };
    const parsed = state.failedUsage ?? parseOfficialUsage(result?.usage ?? null);
    summary.officialUsage = parsed.status === 'MISSING' ? null : parsed;
    if (!failed) {
      summary.reportedModel = payload.reportedModel ?? result.configuredModel;
      summary.parts = payload.parts?.length ? payload.parts : messageParts({content:result.text});
    }
    const metering = meterUsage({
      received:failed ? state.failedTokens : await measureReceived(pricing, summary, null, summary.terminationReason),
      terminationReason:summary.terminationReason,
      pricing,
      officialUsage:summary.officialUsage,
      ttftMs:summary.ttftMs,
      inputUtf8Bytes:failed ? 0 : inputBytesOf(payload.prompt, payload.system),
      outputUtf8Bytes:summary.emittedBytes,
      platformFault:false,
      faultReason:failed ? state.failure.code : null,
      cancelledByUser:false,
      reservedUnits:state.holdReserved ?? state.holdAmount,
      estimatedInputTokens:state.estimatedInputTokens,
      estimatedOutputTokens:state.estimatedOutputTokens,
    });
    const context = {
      attemptId:state.attemptId,
      requestId:state.requestId,
      referenceId:state.referenceId,
      holdId:state.holdId,
      envName:state.envName,
      owner:state.owner,
      subject:{userId:state.actorUserId},
      spaceKind:'team',
      taskId:state.taskId ?? null,
      promptId:state.promptId,
      pricing,
      quoted:{estimatedInputTokens:state.estimatedInputTokens, cappedMaxOutput:state.effectiveMaxOutput},
      effectiveMaxOutput:state.effectiveMaxOutput,
      holdAmount:state.holdReserved ?? state.holdAmount,
      occurredAt:state.occurredAt,
      startedAt:state.startedAt,
    };
    return persistReceipt(this.env, buildReceiptInput(context, summary, metering));
  }

  async invoke(request, body, signal) {
    const {actor, prompt, system, maxOutputTokens, requestId, taskId, promptId} = body;
    if (typeof actor?.userId !== 'string' || typeof actor?.teamId !== 'string'
        || typeof requestId !== 'string' || !isValidGatewayId(requestId)
        || typeof prompt !== 'string' || !prompt.trim()) {
      throw new GatewayError(400, 'INVALID_TEAM_AI_INPUT');
    }
    const {input:modelInput, task} = modelInputOf({prompt, system, maxOutputTokens, taskId, promptId});
    const digest = await sha256Text(JSON.stringify(modelInput));
    let state = await this.store.get('op');
    if (state?.phase === 'expired') throw new GatewayError(410, 'TEAM_AI_RESULT_EXPIRED');
    if (state?.phase === 'done' && state.expiresAt <= Date.now()) {
      await this.expire(state);
      throw new GatewayError(410, 'TEAM_AI_RESULT_EXPIRED');
    }
    if (state?.proof && !sameAccess(state.proof,actor.proof)) {
      if (state.phase !== 'done') await this.finish(state, {failure:new GatewayError(403,'TEAM_ACCESS_CHANGED')});
      throw new GatewayError(403,'TEAM_ACCESS_CHANGED');
    }
    if (state?.digest && state.digest !== digest) throw new GatewayError(409, 'TEAM_AI_REQUEST_CONFLICT');
    if (!state) {
      if (signal.aborted) throw cancelled();
      const identity = {ownerKind:'TENANT', ownerId:actor.teamId, actorUserId:actor.userId, requestId};
      const attemptId = await deriveAttemptId(identity);
      // Deterministic per four-tuple so different members using the same request id
      // never share content rows, receipts, ledger rows or Billing idempotency keys.
      const referenceId = `ref_${attemptId}`;
      let quote;
      try { quote = await inference(this.env, 'quote', modelInput, referenceId, signal); }
      catch (error) { if (signal.aborted) throw cancelled(); throw error; }
      if (!validAmountString(quote?.amount, {positive:true})) throw unavailable();
      if (quote?.model !== undefined && !Object.hasOwn(PRICING_MODELS, quote.model)) throw unavailable();
      if (quote?.pricingVersion !== undefined && quote.pricingVersion !== PRICING_VERSION) throw unavailable();
      if (quote?.cappedMaxOutput !== undefined
          && !(Number.isSafeInteger(quote.cappedMaxOutput) && quote.cappedMaxOutput > 0)) throw unavailable();
      const model = quote.model ?? DEFAULT_MANAGED_MODEL;
      const pricing = teamPricing(model);
      const maxOutput = quote.cappedMaxOutput ?? effectiveMaxOutput({
        requestedMaxOutput:maxOutputTokens, pricing, promptId:task.promptId,
      });
      const estimatedInputTokens = estimateInputTokens(inputBytesOf(prompt, system));
      const occurredAt = Date.now();
      const expiresAt = initialHoldExpiresAt(occurredAt);
      const holdRequest = buildHoldRequest({
        task: teamChatTask(task),
        actorUserId:actor.userId,
        owner:{kind:'TENANT', id:actor.teamId},
        referenceId,
        occurredAt,
        amount:quote.amount,
        expiresAt,
      });
      state = {
        phase:'reserve',
        requestId,
        referenceId,
        attemptId,
        ownerKind:'TENANT',
        ownerId:actor.teamId,
        actorUserId:actor.userId,
        owner:{kind:'TENANT', id:actor.teamId},
        spaceKind:'team',
        envName:gatewayEnvName(this.env),
        digest,
        proof:actor.proof,
        taskId:task.taskId,
        promptId:task.promptId,
        logicalModel:pricing.logical_model,
        upstreamModel:pricing.upstream_model,
        provider:pricing.upstream_provider,
        pricingVersion:pricing.pricing_version,
        estimatedInputTokens,
        estimatedOutputTokens:String(maxOutput),
        effectiveMaxOutput:maxOutput,
        holdAmount:quote.amount,
        holdRequest,
        startedAt:occurredAt,
        occurredAt,
        createdAt:occurredAt,
        lastActivityAt:occurredAt,
        renewSeq:0,
        failure:null,
        statusHint:null,
        errorCodeHint:null,
      };
      await this.save(state);
    }
    if (state.phase === 'reserve') await this.reserve(state, inputBytesOf(prompt, system));
    let failure = null;
    const deferred = {error:null};
    if (state.phase === 'held') {
      let keepAlive = null;
      try {
        if (signal.aborted) throw cancelled();
        if (state.expiresAt <= Date.now()) throw interrupted();
        const permit = await this.ctx.exports.RealtimeAuthority.fetch(aiAccessRequest(request));
        if (!permit.ok) throw new GatewayError(permit.status, 'TEAM_ACCESS_DENIED');
        const principal = await permit.json();
        if (principal.userId !== actor.userId || principal.teamId !== actor.teamId
            || !sameAccess(state.proof,principal.proof)) throw new GatewayError(403, 'TEAM_ACCESS_DENIED');
        if (state.abusePolicy === ABUSE_POLICY_FORCE_NON_STREAM
            && limitedPolicyInputExceeded({rawByteLength:inputBytesOf(prompt, system)})) {
          throw new GatewayError(413, 'INPUT_LIMIT_EXCEEDED');
        }
        state.phase = 'running';
        state.lastActivityAt = Date.now();
        await this.save(state);
        keepAlive = this.startKeepAlive(state);
        let result;
        const evidence = {};
        try {
          const input = state.downgraded ? {...modelInput, maxOutputTokens:state.effectiveMaxOutput} : modelInput;
          result = await runUntilCancelled(this.env, input, state.referenceId, signal, evidence);
          state.usageAt = evidence.usageAt ?? Date.now();
        } catch (error) {
          state.usageAt = evidence.usageAt ?? Date.now();
          state.terminationReason = error instanceof RunCancelled ? 'USER_ABORT' : 'UPSTREAM_ERROR';
          if (state.terminationReason === 'UPSTREAM_ERROR') {
            const pricing = teamPricing(state.logicalModel);
            const received = await measureReceived(pricing, {
              officialUsage:evidence.usage, parts:evidence.parts, reportedModel:evidence.reportedModel,
            }, null, state.terminationReason);
            if (evidence.usage || received) {
              state.failedUsage = evidence.usage ?? parseOfficialUsage(null);
              state.failedTokens = received;
            }
          }
          failure = error;
        } finally {
          await keepAlive.stop();
        }
        if (!failure) {
          let receipt;
          try {
            receipt = await this.saveReceiptForResult(state, result, {prompt, system, parts:evidence.parts, reportedModel:evidence.reportedModel});
            state.terminationReason = receipt.terminationReason;
            state.statusHint = 'succeeded';
            state.errorCodeHint = null;
          } catch (error) {
            failure = error;
          }
          if (receipt && !failure) {
            let committed = false;
            try {
              if (signal.aborted) throw cancelled();
              await saveResult(this.env.DB, state, {
                text:result.text,
                configuredModel:result.configuredModel,
                truncated:result.truncated,
              }, signal);
              committed = true;
              // Re-check cancellation and access after the content commit and before any
              // financial closure. A withdrawn member must never keep committed answer rows.
              if (signal.aborted) throw cancelled();
              const access = await this.postCommitAccess(request, state);
              if (access.failure) throw access.failure;
              if (access.deferred) deferred.error = access.deferred;
            } catch (error) {
              if (!committed && !(error instanceof GatewayError)) state.contentCommitFailed = true;
              failure = error instanceof GatewayError
                ? error
                : new GatewayError(503, 'TEAM_AI_SERVICE_UNAVAILABLE');
            }
            if (failure) await deleteResult(this.env.DB, state.referenceId).catch(() => {});
          }
        }
      } catch (error) {
        // An expired access token before model dispatch can be refreshed against
        // the same held request. The recovery alarm still closes an abandoned hold.
        if (!signal.aborted && state.phase === 'held' && error instanceof GatewayError && error.status === 401) throw error;
        failure = signal.aborted ? cancelled() : error;
      }
      if (failure) this.applyFailure(state, failure);
      state.phase = 'settle';
      await this.save(state);
    }
    if (state.phase !== 'done') {
      const recoverContent = !failure && !state.failure && state.phase === 'running';
      await this.finish(state, {recoverContent, request, signal, deferred});
    }
    if (state.failure) throw new GatewayError(state.failure.status, state.failure.code);
    if (deferred.error) throw deferred.error;
    if (signal.aborted) throw cancelled();
    return reply({requestId,...attribution(actor),...await readResult(this.env.DB,state.reference)});
  }

  async finish(state, {failure = null, recoverContent = false, request = null, signal = null, deferred = null} = {}) {
    if (failure) this.applyFailure(state, failure);
    if (state.phase === 'reserve') {
      try {
        await this.reserve(state);
      } catch (error) {
        if (state.phase === 'done') return;
        throw error;
      }
      if (state.phase === 'done') return;
    }
    if (state.phase === 'held' || state.phase === 'running') {
      if (recoverContent && !state.failure && state.phase === 'running') {
        const row = await manifest(this.env.DB, state.referenceId);
        const receipt = row && !row.cancelled
          ? await readBillingReceiptByRequest(this.env.DB, stateIdentity(state))
          : null;
        // A restart between issuing the voucher and committing the content
        // leaves no deliverable result. No settlement was sent in running.
        if (!row) state.contentCommitFailed = true;
        if (row && !row.cancelled && receipt) {
          if (await this.proofRevoked(state.proof)) {
            // A revocation may land after content commit and before postCommitAccess; the
            // recovery path must never retain that content, only settle the body-free
            // voucher and close as forbidden.
            this.applyFailure(state, new GatewayError(403, 'TEAM_ACCESS_CHANGED'));
            await deleteResult(this.env.DB, state.referenceId);
          }
          state.phase = 'settle';
          await this.save(state);
        }
      }
      if (state.phase !== 'settle') {
        if (!state.failure) this.applyFailure(state, interrupted());
        state.phase = 'settle';
        await this.save(state);
      }
    }
    if (state.phase === 'settle') {
      if (state.failure) await deleteResult(this.env.DB, state.referenceId);
      try {
        let receipt = await readBillingReceiptByRequest(this.env.DB, stateIdentity(state));
        if (!receipt) receipt = await readBillingReceipt(this.env.DB, state.attemptId);
        if (!receipt) {
          if (!state.holdId) throw unavailable();
          receipt = state.failedUsage && Number.isSafeInteger(state.usageAt)
            ? await this.saveReceiptForResult(state, null, null)
            : await this.persistZeroReceipt(state);
        }
        if (state.contentCommitFailed && receipt.terminationReason === 'NORMAL_COMPLETE') {
          receipt = await platformCommitFailure(this.env.DB, receipt);
        }
        let settlement;
        try {
          state.terminationReason = receipt.terminationReason;
          settlement = await settleReceipt(this.env, receipt);
          if (state.failure && receipt.terminationReason === 'UPSTREAM_ERROR'
              && !settlement.reconciled && receipt.billedUnits !== '0') {
            state.failure.code = 'UPSTREAM_CHARGED';
          }
        } catch (error) {
          if (error instanceof GatewayError && [400, 402, 403, 409].includes(error.status)) {
            // Deterministic Billing refusals cannot converge by replaying every alarm.
            await this.recordSettleFailure(state, receipt, error);
            return;
          }
          throw error;
        }
        if (request && signal && !state.failure) {
          const access = signal.aborted ? {failure:cancelled()} : await this.postCommitAccess(request, state);
          if (access.failure) {
            this.applyFailure(state, access.failure);
            state.phase = 'settle';
            await this.save(state);
            await deleteResult(this.env.DB, state.referenceId).catch(() => {});
            await writeTerminalLedger(this.env, receipt, settlement, this.terminalMeta(state, receipt));
            await this.complete(state);
            return;
          }
          // A check that passes now clears an earlier one that could not be made; an expired token still has to be renewed.
          if (deferred && (access.deferred || deferred.error?.status !== 401)) deferred.error = access.deferred ?? null;
        }
        await writeTerminalLedger(this.env, receipt, settlement, this.terminalMeta(state, receipt));
      } catch (error) {
        await this.store.setAlarm(Date.now() + ALARM_INTERVAL_MS);
        if (error instanceof GatewayError && error.code !== 'BILLING_UNAVAILABLE') throw error;
        throw unavailable();
      }
      await this.complete(state);
    }
  }

  async complete(state) {
    state.phase = 'done';
    state.reference = state.referenceId;
    if (state.failure) await deleteResult(this.env.DB, state.reference);
    const {digest, proof, reference} = state;
    await this.saveCompleted({digest, proof, reference, terminationReason:state.terminationReason ?? 'UNKNOWN', failure:state.failure ?? null});
  }

  async saveCompleted(result) {
    const expiresAt = Date.now() + RESULT_TTL_MS;
    // These storage writes share a transaction when issued without an intervening await.
    await Promise.all([
      this.store.put('op', {...result, phase:'done', expiresAt}),
      this.store.setAlarm(expiresAt),
    ]);
  }

  async discard(state) {
    if (!state.reference) return;
    // Persist the replay veto before D1 cleanup so an interrupted delete can be retried by alarm.
    state.failure = fail(new GatewayError(403,'TEAM_ACCESS_CHANGED'));
    state.cleanupPending = true;
    await this.save(state);
    await deleteResult(this.env.DB,state.reference);
    delete state.cleanupPending;
    delete state.reference;
    await this.store.put('op',state);
  }

  async expire(state) {
    if (state.reference) await deleteResult(this.env.DB,state.reference);
    // The object name binds the request ID, actor and tenant. Keep one marker so
    // replay cannot create a new reservation or call the paid model again.
    await this.store.put('op', {phase:'expired'});
  }
}
