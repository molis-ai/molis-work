import type { IncomingMessage } from 'node:http';
import { WebSocket } from 'ws';
import { TEAM_ID_HEADER } from '@molis-ai/molis-work-contracts/platform/storage';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { holdProxyTunnel, systemProxyAgent } from '@molis-ai/molis-work-host-base/pinned-http';
import type { PersonalAccountLease } from './personal-auth.js';

export interface TeamRealtimeAccess {
  endpoint: string;
  teamId: string;
  lease: Pick<PersonalAccountLease, 'signal' | 'assertCurrent' | 'accessToken'>;
}
type Channel = { channel: 'room'; project: string; plugin: string; room: string; after: number } | { channel: 'hints' };

const teamChanges = new Set(['TEAM_MEMBERSHIP_REVOKED', 'TEAM_SEAT_REVOKED', 'TEAM_SYNC_READ_ONLY', 'SYNC_READ_ONLY']);
const credentials = new WeakMap<WebSocket, string>();
const refusals = new Set(['TEAM_ACCESS_CHANGED', 'TEAM_PROJECT_DENIED', 'TEAM_MEMBERSHIP_REVOKED', 'TEAM_SEAT_REVOKED', 'TEAM_ACCESS_DENIED',
  'TEAM_POLICY_DENIED', 'TENANT_DISABLED', 'TEAM_SEAT_UNCONFIRMED', 'TEAM_SYNC_READ_ONLY', 'SYNC_READ_ONLY', 'UNAUTHORIZED']);
export class TeamRealtimeRefusal extends Error {
  constructor(readonly code: string) { super(code); }
}

// Project only known policy outcomes; proxy HTML and upstream diagnostics never cross the plugin port.
async function rejectionCode(response: IncomingMessage) {
  const status = response.statusCode;
  const fallback = status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'TEAM_ACCESS_DENIED' : 'TEAM_REALTIME_UNAVAILABLE';
  if (status !== 401 && status !== 403 && status !== 409 && status !== 503) return fallback;
  let body = '';
  try {
    for await (const part of response) {
      body += String(part);
      if (body.length > 4096) return fallback;
    }
    const code = JSON.parse(body).error;
    return refusals.has(code) ? code as string : fallback;
  } catch { return fallback; }
}

async function accessToken(lease: TeamRealtimeAccess['lease'], signal: AbortSignal, rejected?: string) {
  signal.throwIfAborted();
  lease.assertCurrent();
  try {
    const token = await lease.accessToken(rejected);
    signal.throwIfAborted();
    lease.assertCurrent();
    return token;
  } catch (error) {
    signal.throwIfAborted();
    lease.assertCurrent();
    if (error instanceof ActionError && error.code === 'account.login_required')
      throw new TeamRealtimeRefusal('SESSION_EXPIRED');
    throw error;
  }
}

/** A live 401 must reject the bearer used by that socket, even if another socket already rotated it. */
export async function refreshTeamRealtimeSocket(access: TeamRealtimeAccess, socket: WebSocket, signal: AbortSignal) {
  const rejected = credentials.get(socket);
  if (rejected !== undefined) await accessToken(access.lease, signal, rejected);
}

/** Only the installation chooses the origin and tenant. The token stays in the Upgrade headers. */
export async function teamRealtimeSocket(access: TeamRealtimeAccess, channel: Channel, signal: AbortSignal) {
  const { endpoint, teamId, lease } = access;
  const url = new URL('/v1/realtime', endpoint);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('channel', channel.channel);
  if (channel.channel === 'room') {
    url.searchParams.set('project', channel.project);
    url.searchParams.set('plugin', channel.plugin);
    url.searchParams.set('room', channel.room);
    url.searchParams.set('after', String(channel.after));
  }
  let rejected: string | undefined;
  for (;;) {
    const token = await accessToken(lease, signal, rejected);
    const agent = systemProxyAgent(url), tunnel = holdProxyTunnel({ agent });
    const socket = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + token, [TEAM_ID_HEADER]: teamId },
      followRedirects: false, handshakeTimeout: 15_000, agent,
    });
    const cancel = () => { socket.terminate(); tunnel.close(new Error('Team channel closed')); };
    signal.addEventListener('abort', cancel, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', cancel));
    socket.on('error', error => tunnel.close(error)); // Errors after the handshake close the stream as well.
    socket.once('upgrade', () => tunnel.handOver());
    let refusal: Promise<string> | undefined;
    const status = await new Promise<number>(resolve => {
      socket.once('open', () => { socket.pause(); resolve(101); });
      socket.once('unexpected-response', (_request, response) => {
        refusal = rejectionCode(response).finally(() => { response.destroy(); socket.terminate(); });
        resolve(response.statusCode ?? 500);
      });
      socket.once('error', () => resolve(503));
      socket.once('close', () => resolve(503));
    });
    if (status === 101) {
      credentials.set(socket, token);
      return socket;
    }
    const code = await refusal;
    signal.throwIfAborted();
    if (status !== 401 || rejected !== undefined) {
      if (code && refusals.has(code)) throw new TeamRealtimeRefusal(code);
      throw new Error('TEAM_REALTIME_UNAVAILABLE');
    }
    rejected = token;
  }
}

/** A hint carries no data. Rejoining after a gap also wakes the ordinary incremental sync scheduler. */
export function watchTeamHints(access: TeamRealtimeAccess, lifetime: AbortSignal, notify: () => void,
  connect = teamRealtimeSocket) {
  const signal = AbortSignal.any([lifetime, access.lease.signal]);
  let delay = 500;
  let retry: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', () => clearTimeout(retry), { once: true });
  const subscribe = async () => {
    if (signal.aborted) return;
    try {
      const socket = await connect(access, { channel: 'hints' }, signal);
      let refresh = false;
      try {
        signal.throwIfAborted();
        access.lease.assertCurrent();
        await new Promise<void>(resolve => {
          socket.once('close', () => resolve());
          socket.on('message', bytes => {
            try {
              signal.throwIfAborted();
              access.lease.assertCurrent();
              const event = JSON.parse(bytes.toString());
              if (event.type === 'change-hint' || event.type === 'ready') { delay = 500; notify(); }
              else if (event.type === 'error' && teamChanges.has(event.code)) notify();
              else if (event.type === 'error' && event.code === 'UNAUTHORIZED') refresh = true;
            } catch { socket.terminate(); }
          });
          if (socket.readyState !== WebSocket.OPEN) resolve();
          else socket.resume();
        });
        if (refresh) await refreshTeamRealtimeSocket(access, socket, signal);
      } finally { socket.terminate(); }
    } catch (error) {
      // A rejected upgrade has no error frame. Wake the same authorization check in either case.
      if (!signal.aborted && error instanceof TeamRealtimeRefusal && teamChanges.has(error.code)) notify();
    }
    if (!signal.aborted) {
      retry = setTimeout(() => { void subscribe(); }, delay).unref();
      delay = Math.min(delay * 2, 15_000);
    }
  };
  void subscribe();
}
