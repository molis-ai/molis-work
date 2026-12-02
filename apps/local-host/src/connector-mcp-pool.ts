import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ResourceListChangedNotificationSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { connectorHomeKey, onConnectorResourcesClose, subscribeConnectorChanges } from "./connector-lifecycle.js";
import type { McpInspection } from "./connector-mcp-inspection.js";
import type { McpDispatchWatch } from "./connector-local-mcp.js";

/** What the operation now using a connection checks before each message it sends; between operations nothing is set. */
export interface McpOperationControl extends McpDispatchWatch {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
}

/** Who is using a pooled connection now: its transport reads `control` at each message, never a copy. */
export interface McpConnectionBinding { control: McpOperationControl }

export interface OpenedMcpConnection {
  client: Client;
  /** Runs before each later operation that reuses the connection (an OAuth token close to expiry is refreshed here). */
  prepare?(): Promise<void>;
  close(): Promise<void>;
}

export interface PooledMcpConnection {
  readonly client: Client;
  /**
   * The tools and resources as last listed on this connection, kept only while the server says it announces changes
   * (`tools.listChanged`) and no change has arrived since. Undefined means: list again before relying on them.
   */
  readonly inspection?: McpInspection;
  /** Keeps a listing made on this connection, as far as the server lets it be kept. */
  remember(inspection: McpInspection): void;
}

interface Entry {
  readonly home: string;
  readonly id: string;
  readonly fingerprint: string;
  readonly binding: McpConnectionBinding;
  opened?: Promise<OpenedMcpConnection>;
  pooled?: PooledMcpConnection;
  busy: number;
  idle?: ReturnType<typeof setTimeout>;
  closed?: Promise<void>;
}

const IDLE: McpOperationControl = Object.freeze({});
/** Resource reclaim, not a limit: an operation after it opens a new connection. */
export const MCP_IDLE_RELEASE_MS = 5 * 60_000;

/**
 * One live MCP connection per (Home, connection, fingerprint): opened on first use, reused by later operations, closed after a
 * quiet spell, and closed at once when the connection is changed, disabled, revoked or removed, or the Host closes (C-09).
 * The fingerprint is the configuration and credential revision it was opened with; a different one is a different connection.
 */
export function createMcpConnectionPool(options: { idleMs?: number } = {}) {
  const idleMs = options.idleMs ?? MCP_IDLE_RELEASE_MS;
  const entries = new Map<string, Entry>();
  const homes = new Map<string, () => void>();
  const keyOf = (home: string, id: string) => JSON.stringify([home, id]);

  function watchHome(home: string) {
    if (!homes.has(home)) homes.set(home, subscribeConnectorChanges(home, id => { void close(home, id); }));
  }
  function unwatchIdleHome(home: string) {
    if ([...entries.values()].some(entry => entry.home === home)) return;
    homes.get(home)?.();
    homes.delete(home);
  }

  function retire(entry: Entry): Promise<void> {
    if (entry.closed) return entry.closed;
    const key = keyOf(entry.home, entry.id);
    if (entries.get(key) === entry) entries.delete(key);
    if (entry.idle) clearTimeout(entry.idle);
    entry.binding.control = IDLE;
    // One that never opened has nothing to close; one its server already closed has nothing left to close.
    entry.closed = entry.opened ? entry.opened.then(opened => opened.close(), () => {}).catch(() => {}) : Promise.resolve();
    unwatchIdleHome(entry.home);
    return entry.closed;
  }

  async function close(home: string, id: string): Promise<void> {
    const entry = entries.get(keyOf(connectorHomeKey(home), id));
    if (entry) await retire(entry);
  }
  async function closeHome(home: string): Promise<void> {
    const name = connectorHomeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name).map(retire));
  }
  const stopHostClose = onConnectorResourcesClose(closeHome);

  /**
   * Runs one operation on the pooled connection. After a failure, `keep` says whether the connection is still in a known state:
   * an answer from the server, or a refusal of the Host's own before anything was sent, keeps it; a cancelled or unanswered
   * request closes it, so nothing the server may still be doing is reused.
   */
  async function use<T>(home: string, id: string, fingerprint: string, control: McpOperationControl,
    open: (binding: McpConnectionBinding) => Promise<OpenedMcpConnection>, run: (connection: PooledMcpConnection) => Promise<T>,
    keep: (error: unknown) => boolean): Promise<T> {
    const name = connectorHomeKey(home), key = keyOf(name, id);
    let entry = entries.get(key);
    if (entry && entry.fingerprint !== fingerprint) {
      await retire(entry);
      entry = undefined;
    }
    if (!entry) {
      entry = { home: name, id, fingerprint, binding: { control: IDLE }, busy: 0 };
      entries.set(key, entry);
      watchHome(name);
    }
    const current = entry;
    if (current.idle) {
      clearTimeout(current.idle);
      current.idle = undefined;
    }
    current.busy++;
    current.binding.control = control;
    try {
      const reused = Boolean(current.opened);
      current.opened ??= open(current.binding).then(opened => {
        let inspection: McpInspection | undefined;
        current.pooled = { client: opened.client, get inspection() { return inspection; }, remember(listed) {
          inspection = opened.client.getServerCapabilities()?.tools?.listChanged === true ? listed : undefined;
        } };
        const forget = () => { inspection = undefined; };
        opened.client.setNotificationHandler(ToolListChangedNotificationSchema, forget);
        opened.client.setNotificationHandler(ResourceListChangedNotificationSchema, forget);
        // The server ended it (the program exited, the session was dropped): the next operation opens a new one.
        const onclose = opened.client.onclose;
        opened.client.onclose = () => {
          onclose?.();
          void retire(current);
        };
        return opened;
      });
      const opened = await current.opened;
      control.signal?.throwIfAborted();
      if (current.closed) throw new Error("MCP connection closed");
      if (reused) await opened.prepare?.();
      return await run(current.pooled!);
    } catch (error) {
      if (!current.pooled || current.closed || !keep(error)) await retire(current);
      throw error;
    } finally {
      current.busy--;
      if (!current.closed && current.busy === 0) {
        current.binding.control = IDLE;
        current.idle = setTimeout(() => { void retire(current); }, idleMs);
        current.idle.unref?.();
      }
    }
  }

  /** The connections open now in this Home, by connection id. */
  const openConnections = (home: string) => [...entries.values()].filter(entry => entry.home === connectorHomeKey(home) && !entry.closed).map(entry => entry.id);

  const dispose = async () => {
    stopHostClose();
    await Promise.all([...entries.values()].map(retire));
  };
  return { use, close, closeHome, openConnections, dispose };
}
