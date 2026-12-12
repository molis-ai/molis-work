import type { RealtimeBridge, RealtimeEvent } from '@molis-ai/molis-work-contracts/platform/realtime';
import { readEventStream } from '../event-stream.js';

/** Reuse the capability-bound fetch port for downstream events and ordered upstream messages. */
export function frameRealtime(path: string, fetchFrame: typeof fetch, lifetime: AbortSignal): RealtimeBridge {
  return {
    open(room, after, receive) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, lifetime]);
      const stream = crypto.randomUUID();
      let writing = Promise.resolve();
      const disconnect = () => {
        if (signal.aborted) return;
        controller.abort();
        receive({ type: 'disconnected' });
      };
      const query = new URLSearchParams({ stream, room, after: String(after) });
      void (async () => {
        const response = await fetchFrame(path + '?' + query, { signal, headers: { accept: 'text/event-stream' } });
        if (!response.ok) {
          if (!signal.aborted && (response.status === 403 || response.status === 401))
            receive({ type: 'error', code: response.status === 401 ? 'UNAUTHORIZED' : 'TEAM_ACCESS_DENIED' });
          return;
        }
        if (response.body) await readEventStream(response.body, {
          message(data) { if (!signal.aborted) receive(JSON.parse(data) as RealtimeEvent); },
        });
      })().then(disconnect, disconnect);
      return {
        send(message) {
          signal.throwIfAborted();
          writing = writing.then(async () => {
            const response = await fetchFrame(path + '?stream=' + stream, {
              method: 'POST', signal, body: JSON.stringify(message), headers: { 'content-type': 'application/json' },
            });
            if (response.status === 413 || response.status === 400) {
              if (!signal.aborted) receive({ type: 'error', code: 'INVALID_REALTIME_FRAME', ...(message.type === 'op' ? { id: message.id } : {}) });
              return;
            }
            if (!response.ok) throw new Error('Room unavailable');
            const result = await response.json() as { code?: string };
            if (result.code && !signal.aborted) receive({ type: 'error', code: result.code, ...(message.type === 'op' ? { id: message.id } : {}) });
          }).catch(disconnect);
        },
        close() { controller.abort(); },
      };
    },
  };
}
