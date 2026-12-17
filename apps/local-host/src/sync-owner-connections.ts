import { onHeldHomeSqliteReleased } from '@molis-ai/molis-work-storage';
import { statSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';

type Connection = { close(): void };
interface Scope { connections: Set<Connection>; closed: boolean }
const current = new AsyncLocalStorage<Scope>();

/** A queued cycle (including its concurrent collection pulls) owns only raw storage handles.
 * Replicas, grants and policy revisions are acquired again by each operation. */
export async function withSyncOwnerConnections<T>(home: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const scope: Scope = { connections: new Set(), closed: false };
  const closeErrors: unknown[] = [];
  const close = () => {
    if (scope.closed) return;
    scope.closed = true;
    for (const db of scope.connections) {
      try { db.close(); } catch (error) { closeErrors.push(error); }
    }
    scope.connections.clear();
  };
  const release = onHeldHomeSqliteReleased(covers => { if (covers(home)) close(); });
  const abort = () => queueMicrotask(close);
  signal.addEventListener('abort', abort, { once: true });
  try { return await current.run(scope, run); }
  finally {
    signal.removeEventListener('abort', abort); release(); close();
    if (closeErrors.length) throw new AggregateError(closeErrors, 'Closing sync owner databases failed');
  }
}

/** Each factory belongs to a specific trusted owner. Outside a cycle the caller releases its own borrow. */
export function syncOwnerConnection<T extends Connection>() {
  const entries = new WeakMap<Scope, Map<string, { db: T; identity?: string }>>();
  return (key: string, open: () => T, file?: string) => {
    const scope = current.getStore();
    if (!scope) {
      const db = open();
      return { db, release: () => db.close() };
    }
    if (scope.closed) throw new Error('SYNC_CYCLE_CLOSED');
    let byKey = entries.get(scope);
    if (!byKey) entries.set(scope, byKey = new Map());
    const identity = () => {
      const stat = file && statSync(file, { throwIfNoEntry: false });
      return stat ? stat.dev + '/' + stat.ino : undefined;
    };
    let entry = byKey.get(key);
    if (entry && file && (!entry.identity || entry.identity !== identity())) throw new Error('SYNC_OWNER_DATABASE_CHANGED');
    if (!entry) {
      const db = open();
      scope.connections.add(db);
      entry = { db, identity: identity() };
      byKey.set(key, entry);
    }
    return { db: entry.db, release() {} };
  };
}
