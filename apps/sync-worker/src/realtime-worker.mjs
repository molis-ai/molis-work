import RustWorker from '../dist/rust-worker.js';
import {accessRequest, roomKey} from '../../../server/src/realtime/protocol.mjs';
import {teamAI} from "../../../server/src/team-ai/gateway.mjs";
import {aiGateway} from '../../../server/src/ai-gateway/router.mjs';
export {AIBillingGuard} from '../../../server/src/ai-gateway/guard-do.mjs';
export {TeamAIInvocation} from "../../../server/src/team-ai/invocation.mjs";
export {RealtimeRoom} from '../../../server/src/realtime/room.mjs';

// Cloudflare provides this named entrypoint through the DO's context exports.
// Its Rust handler checks the same Auth identity, team policy and Billing seat as sync.
const subscriptionPath = '/internal/subscription/lifecycle';

export class RealtimeAuthority extends RustWorker {
  fetch(request) {
    if (new URL(request.url).pathname === subscriptionPath) return new Response(null, {status:404});
    return super.fetch(request);
  }
}

// Only the console service binding reaches this handler. The Rust side also
// requires the configured Auth service credential. No session is forwarded.
export class WorkSubscription extends RustWorker {
  fetch(request) {
    if (request.method !== 'POST' || request.url !== 'https://work.internal' + subscriptionPath) {
      return new Response(null, {status:404});
    }
    return super.fetch(request);
  }
}

const changes = new Set(['/v1/changes', '/v1/policy', '/v1/history/archive', '/v1/history/restore',
  '/v1/history/purge', '/v1/trash/purge', '/v1/trash/restore', '/v1/maintenance']);

export default class extends RustWorker {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/v1/ai' || url.pathname.startsWith('/v1/ai/')) return aiGateway(request, this.env, this.ctx, req => super.fetch(req));
    const tenant = request.headers.get('X-Molis-Team-Id');
    const rooms = this.env.REALTIME_ROOMS;
    if (url.pathname.startsWith("/v1/team/ai/")) return teamAI(request, this.env, req => super.fetch(req));
    if (url.pathname === subscriptionPath || url.pathname === "/internal/team/ai/access" || url.pathname === '/internal/realtime/access') return new Response(null, {status:404});
    if (url.pathname === '/v1/realtime') {
      if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response(null, {status:426});
      }
      const channel = url.searchParams.get('channel');
      const room = url.searchParams.get('room');
      const after = url.searchParams.get('after') ?? '0';
      if (!(channel === 'room' && room || channel === 'hints' && room === null && !url.searchParams.has('project') && !url.searchParams.has('plugin')) ||
          !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))) {
        return Response.json({error:'INVALID_REALTIME_CHANNEL'}, {status:400});
      }
      if (!rooms) return Response.json({error:'TEAM_REALTIME_UNAVAILABLE'}, {status:503});
      const authority = await super.fetch(accessRequest(request, {join:true}));
      if (!authority.ok) return authority;
      // Only an authenticated tenant can allocate a room. No caller-supplied
      // identity or participant headers are forwarded to its peers.
      const permit = await authority.json();
      const id = rooms.idFromName(roomKey(this.env, tenant, channel, permit));
      const headers = new Headers(request.headers);
      // Replace any caller-supplied version. The DO also performs live admission.
      headers.set('X-Molis-Admission', JSON.stringify([permit.proof.versions,permit.epoch,permit.userId]));
      return rooms.get(id).fetch(new Request(request,{headers}));
    }
    const result = await super.fetch(request);
    if (result.ok && tenant && rooms && request.method !== 'GET' && (changes.has(url.pathname) || url.pathname.startsWith("/v1/team-memory/"))) {
      const id = rooms.idFromName(roomKey(this.env, tenant, 'hints', null));
      this.ctx.waitUntil(rooms.get(id).fetch('https://realtime.internal/notify', {method:'POST'}));
    }
    return result;
  }
}
