import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { createWebSocketStream, WebSocket } from 'ws';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { TeamRevocationCode } from '@molis-ai/molis-work-contracts/platform/storage';
import type { pluginPageRequest } from './plugin-page-authority.js';
import { refreshTeamRealtimeSocket, TeamRealtimeRefusal, teamRealtimeSocket, type TeamRealtimeAccess } from './team-realtime-socket.js';

type Page = Pick<NonNullable<ReturnType<typeof pluginPageRequest>>,
  'origin_page' | 'project_id' | 'plugin_id' | 'beforeEffect' | 'assertCurrent' | 'signal'>;
const refused = () => new ActionError('actions.forbidden', 'Realtime room is unavailable', { text_key: 'workbench.plugin-realtime.error.unavailable' });
type Stream = { socket: WebSocket; page: Page; signal: AbortSignal };

function isRevocation(code: unknown): code is TeamRevocationCode {
  return code === 'TEAM_MEMBERSHIP_REVOKED' || code === 'TEAM_SEAT_REVOKED';
}

export function roomNamespace(project: string, plugin: string, room: string) {
  return createHash('sha256').update(JSON.stringify([project, plugin, room])).digest('hex');
}

/** This registry belongs to one live tenant surface. Each stream also belongs to one page grant. */
export class PluginRealtimeRooms {
  private readonly streams = new Map<string, Stream>();
  constructor(private access: () => TeamRealtimeAccess, private readOnly: () => boolean, private connect = teamRealtimeSocket,
    private onRevocation?: (code: TeamRevocationCode) => void) {}

  async open(page: Page, id: string, room: string, after: number, response: ServerResponse,
    observeActivity?: (lifetime: AbortSignal) => AbortSignal) {
    if (!page.project_id || !room || !Number.isSafeInteger(after) || after < 0) throw refused();
    const key = JSON.stringify([page.origin_page, id]);
    await page.beforeEffect();
    const access = this.access();
    const disconnected = new AbortController();
    const disconnect = () => disconnected.abort();
    response.once('close', disconnect);
    if (response.destroyed) disconnect();
    let signal = AbortSignal.any([page.signal, access.lease.signal, disconnected.signal]);
    let socket: WebSocket | undefined;
    try {
      if (observeActivity) signal = observeActivity(signal);
      socket = await this.connect(access, { channel: 'room', project: page.project_id, plugin: page.plugin_id, room: roomNamespace(page.project_id, page.plugin_id, room), after }, signal);
      signal.throwIfAborted();
      page.assertCurrent();
      if (this.streams.has(key)) throw refused();
      this.streams.set(key, { socket, page, signal });
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      response.flushHeaders();
      // Object mode preserves individual Worker messages and propagates browser backpressure.
      const messages = createWebSocketStream(socket, { readableObjectMode: true });
      socket.resume();
      for await (const message of messages) {
        await page.beforeEffect();
        signal.throwIfAborted();
        const frame = JSON.parse(String(message));
        if (frame.type === 'error' && isRevocation(frame.code)) {
          this.reportRevocation(response, frame.code);
          disconnected.abort();
          break;
        }
        if (frame.type === 'error' && frame.code === 'UNAUTHORIZED') {
          try {
            await refreshTeamRealtimeSocket(access, socket, signal);
          } catch (error) {
            if (!(error instanceof TeamRealtimeRefusal)) throw error;
            frame.code = error.code;
          }
          await page.beforeEffect();
          signal.throwIfAborted();
          response.write('data: ' + JSON.stringify({ type: 'error', code: frame.code }) + '\n\n');
          break;
        }
        if (frame.type === 'ready' && this.readOnly()) frame.readOnly = true;
        if (!response.write('data: ' + JSON.stringify(frame) + '\n\n')) await once(response, 'drain', { signal });
      }
    } catch (error) {
      if (!(error instanceof TeamRealtimeRefusal) || signal.aborted || response.headersSent) throw error;
      await page.beforeEffect();
      signal.throwIfAborted();
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      if (isRevocation(error.code)) this.reportRevocation(response, error.code);
      else response.write('data: ' + JSON.stringify({ type: 'error', code: error.code }) + '\n\n');
    } finally {
      response.removeListener('close', disconnect);
      disconnected.abort();
      if (socket && this.streams.get(key)?.socket === socket) this.streams.delete(key);
      socket?.terminate();
      if (response.headersSent && !response.destroyed) response.end();
    }
  }

  private reportRevocation(response: ServerResponse, code: TeamRevocationCode) {
    response.write('data: ' + JSON.stringify({ type: 'error', code }) + '\n\n');
    // Only the owning surface verifies the notice and retires its account-scoped replica.
    this.onRevocation?.(code);
  }

  refreshMode() {
    // A local billing observation can also lift a read-only period while the room stays idle.
    // The replacement handshake fetches both current guards and resumes from its last applied seq.
    for (const { socket } of this.streams.values()) socket.terminate();
  }

  async send(page: Page, id: string, message: Record<string, unknown>) {
    const stream = this.streams.get(JSON.stringify([page.origin_page, id]));
    if (!stream || stream.socket.readyState !== WebSocket.OPEN) throw refused();
    await stream.page.beforeEffect();
    await page.beforeEffect();
    stream.page.assertCurrent();
    stream.signal.throwIfAborted();
    if (message.type !== 'presence' && message.type !== 'op') throw refused();
    if (this.readOnly() && (message.type === 'op' || (message.ai === true && message.value !== null))) return { code: 'TEAM_SYNC_READ_ONLY' };
    await new Promise<void>((resolve, reject) => stream.socket.send(JSON.stringify(message), error => error ? reject(refused()) : resolve()));
    return {};
  }
}
