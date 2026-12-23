import {deleteResult, manifest, readResult, saveResult} from './results.mjs';
import {aiAccessRequest, reply, sameAccess} from './gateway.mjs';
import {billing, GatewayError, inference, meteredResult, unavailable, validAmountString} from './bindings.mjs';

const RESULT_TTL_MS = 24 * 60 * 60 * 1000;

const cancelled = () => new GatewayError(409, 'TEAM_AI_CANCELLED');
const interrupted = () => new GatewayError(503, 'TEAM_AI_INTERRUPTED');
const fail = error => ({status:error instanceof GatewayError ? error.status : 503,
  code:error instanceof GatewayError ? error.message : 'TEAM_AI_SERVICE_UNAVAILABLE'});
const attribution = actor => ({teamId:actor.teamId, actorUserId:actor.userId,
  label:`AI（${actor.displayName || actor.userId}发起）`});

async function hash(prompt) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prompt));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

// One object per verified actor, tenant and caller request id. The operation record holds
// only replay/recovery information. Billing owns the hold, balance and price accounting.
export class TeamAIInvocation {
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
    const body = await request.json();
    const cancel = new URL(request.url).pathname === '/cancel';
    if (cancel) this.controller?.abort();
    const op = this.enqueue(async () => {
      if (cancel) {
        const old = await this.store.get('op');
        if (!old) await this.saveCompleted({failure:fail(cancelled())});
        else if (old.phase !== 'done' && old.phase !== 'expired') await this.finish(old, cancelled());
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
    await this.store.setAlarm(Date.now() + 60_000);
    await this.store.put('op', state);
  }

  async alarm() {
    await this.enqueue(async () => {
      const state = await this.store.get('op');
      if (!state || state.phase === 'expired') return;
      if (state.phase === 'done') {
        if (state.expiresAt === undefined) return;
        if (state.expiresAt > Date.now()) await this.store.setAlarm(state.expiresAt);
        else await this.expire(state);
        return;
      }
      // Keep a fresh alarm even if the platform exhausts retries after a long outage.
      await this.store.setAlarm(Date.now() + 60_000);
      await this.finish(state, interrupted());
    });
  }

  async reserve(state) {
    try {
      const hold = await billing(this.env, state, 'holds', state.reservation);
      state.holdId = hold.id;
      state.phase = 'held';
      await this.save(state);
    } catch (error) {
      if (error instanceof GatewayError && error.status === 402) {
        state.failure = fail(error);
        await this.complete(state);
      }
      throw error;
    }
  }

  async invoke(request, {actor, prompt, system, maxOutputTokens, requestId}, signal) {
    const modelInput = {prompt, system, maxOutputTokens};
    const digest = await hash(JSON.stringify(modelInput));
    let state = await this.store.get('op');
    if (state?.phase === 'expired') throw new GatewayError(410, 'TEAM_AI_RESULT_EXPIRED');
    if (state?.phase === 'done' && state.expiresAt <= Date.now()) {
      await this.expire(state);
      throw new GatewayError(410, 'TEAM_AI_RESULT_EXPIRED');
    }
    if (state?.proof && !sameAccess(state.proof,actor.proof)) {
      if (state.phase !== 'done') await this.finish(state, new GatewayError(403,'TEAM_ACCESS_CHANGED'));
      throw new GatewayError(403,'TEAM_ACCESS_CHANGED');
    }
    if (state?.digest && state.digest !== digest) throw new GatewayError(409, 'TEAM_AI_REQUEST_CONFLICT');
    if (!state) {
      if (signal.aborted) throw cancelled();
      const referenceId = crypto.randomUUID();
      const quote = await inference(this.env, 'quote', modelInput, referenceId, signal);
      if (!validAmountString(quote?.amount, {positive:true})) throw unavailable();
      const occurredAt = Date.now();
      state = {phase:'reserve', digest, proof:actor.proof, usage:{callingService:'molis-work', actorUserId:actor.userId,
        product:'WORK', owner:{kind:'TENANT', id:actor.teamId}, referenceId, occurredAt},
        reservation:{amount:quote.amount, expiresAt:occurredAt + 5 * 60_000}};
      await this.save(state);
    }
    if (state.phase === 'reserve') await this.reserve(state);
    if (state.phase === 'held') {
      let failure;
      try {
        if (signal.aborted) throw cancelled();
        if (state.reservation.expiresAt <= Date.now()) throw interrupted();
        const permit = await this.ctx.exports.RealtimeAuthority.fetch(aiAccessRequest(request));
        if (!permit.ok) throw new GatewayError(permit.status, 'TEAM_ACCESS_DENIED');
        const principal = await permit.json();
        if (principal.userId !== actor.userId || principal.teamId !== actor.teamId || !sameAccess(state.proof,principal.proof)) throw new GatewayError(403, 'TEAM_ACCESS_DENIED');
        state.phase = 'running';
        await this.save(state);
        if (signal.aborted) throw cancelled();
        const result = meteredResult(await inference(this.env, 'run', modelInput, state.usage.referenceId, signal));
        if (signal.aborted) throw cancelled();
        await saveResult(this.env.DB,state,result,signal);
        state.segments = result.segments;
        state.phase = result.segments.length ? 'settle' : 'release';
      } catch (error) {
        // An expired access token before model dispatch can be refreshed against
        // the same held request. The recovery alarm still releases an abandoned hold.
        if (!signal.aborted && state.phase === 'held' && error instanceof GatewayError && error.status === 401) throw error;
        failure = signal.aborted ? cancelled() : error;
      }
      if (failure) {
        state.failure = fail(failure);
        state.phase = 'release';
      }
      await this.save(state);
    }
    if (state.phase !== 'done') await this.finish(state, interrupted());
    if (state.failure) throw new GatewayError(state.failure.status, state.failure.code);
    if (signal.aborted) throw cancelled();
    return reply({requestId,...attribution(actor),...await readResult(this.env.DB,state.reference)});
  }

  async finish(state, interruption) {
    if (state.phase === 'reserve') await this.reserve(state);
    if (state.phase === 'running') {
      // A restart between D1 commit and DO bookkeeping must not rerun the model.
      const receipt = await manifest(this.env.DB,state.usage.referenceId);
      if (receipt && !receipt.cancelled) {
        state.segments=JSON.parse(receipt.segments);
        state.phase=state.segments.length ? 'settle' : 'release';
        await this.save(state);
      }
    }
    if (state.phase === 'held' || state.phase === 'running') {
      state.failure = fail(interruption);
      state.phase = 'release';
      await this.save(state);
    }
    if (state.phase === 'settle') {
      try {
        const hold = await billing(this.env, state, 'settle', {segments:state.segments});
        if (hold.reserved === '0') return this.complete(state);
      } catch (error) {
        // A cross-period 402 can include already-settled segments. Billing's
        // release affects only outstanding reserve. Never consume those segments again.
        if (!(error instanceof GatewayError && error.status === 402)) throw error;
        state.failure = fail(error);
      }
      state.phase = 'release';
      await this.save(state);
    }
    if (state.phase === 'release') {
      const hold = await billing(this.env, state, 'release');
      if (hold.reserved !== '0') throw unavailable();
      await this.complete(state);
    }
  }

  async complete(state) {
    state.phase = 'done';
    state.reference=state.usage.referenceId;
    if (state.failure) await deleteResult(this.env.DB,state.reference);
    const {digest,proof,reference}=state;
    await this.saveCompleted({digest,proof,reference,failure:state.failure ?? null});
  }

  async saveCompleted(result) {
    const expiresAt = Date.now() + RESULT_TTL_MS;
    // These storage writes share a transaction when issued without an intervening await.
    await Promise.all([
      this.store.put('op', {...result, phase:'done', expiresAt}),
      this.store.setAlarm(expiresAt),
    ]);
  }

  async expire(state) {
    if (state.reference) await deleteResult(this.env.DB,state.reference);
    // The object name binds the request ID, actor and tenant. Keep one marker so
    // replay cannot create a new reservation or call the paid model again.
    await this.store.put('op', {phase:'expired'});
  }
}
