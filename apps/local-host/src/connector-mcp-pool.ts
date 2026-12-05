import type { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ResourceListChangedNotificationSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { connectorHomeKey, onConnectorResourcesClose, subscribeConnectorChanges } from "./connector-lifecycle.js";
import type { McpInspection } from "./connector-mcp-inspection.js";
import type { McpDispatchWatch } from "./connector-local-mcp.js";

/** What the operation now using a connection checks before each message it sends; between operations nothing is set. */
export interface McpOperationControl extends McpDispatchWatch {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  /** Set only once the connection is retired: refuses even a request the connection makes on its own (its event stream). */
  retired?(): void;
}

/** Who is using a pooled connection now: its transport reads `control` at each message, never a copy. */
export interface McpConnectionBinding { control: McpOperationControl }

export interface OpenedMcpConnection {
  client: Client;
  /** Runs before each later operation that reuses the connection (an OAuth token close to expiry is refreshed here). */
  prepare?(): Promise<void>;
  /**
   * The channel the server's change notices arrive on, while it is open: the same number for as long as it stays open without a break,
   * undefined while there is none (an HTTP server that offers no event stream, or one whose stream has dropped). Absent: never one.
   */
  pushChannel?(): number | undefined;
  /** Whether a failure says the server ended this session without handling the request (an HTTP 404 for its session id). */
  ended?(error: unknown): boolean;
  close(): Promise<void>;
}

/** The point a listing started from: kept only if nothing changed while it ran. */
export interface McpListingStart { readonly generation: number; readonly channel: number | undefined }

export interface PooledMcpConnection {
  readonly client: Client;
  /**
   * The tools and resources as last listed on this connection, kept only while the server announces changes (`tools.listChanged`)
   * over a channel that has stayed open since, no change has arrived, and for at most {@link MCP_LISTING_MAX_AGE_MS}. Undefined means:
   * list again before relying on them.
   */
  readonly inspection?: McpInspection;
  /** Taken before a listing is requested. */
  listing(): McpListingStart;
  /** Keeps a listing started at `since`, unless a change was announced or the channel broke while it ran. */
  remember(inspection: McpInspection, since: McpListingStart): void;
}

/**
 * Who shares one server session: the project the call is made in (null outside any), whose call it is (`subject`: the permission subject
 * key of the call's signed `principal`, `plugin:<uuid>` or `mcp_client:<id>`, or `person` for the person's own principals), and the plugin
 * that handed it in for that subject, if one did (`delegator`, its UUID; `mcpSessionOwner`). Both stay fields, never folded into one string,
 * so a revocation or an uninstall matches the subject or the plugin it names wherever the session came from.
 */
export interface McpSessionOwner { project: string | null; subject: string; delegator?: string }

/** An open session as `withdraw` matches it: its owner and the connection it is on. */
export interface McpSessionView extends McpSessionOwner { readonly id: string }

/** The Host's own refusals `withdraw` closed sessions with; an operation they stopped throws one as it is. */
const withdrawals = new WeakSet<object>();

/**
 * The refusal an operation stopped with because its session was withdrawn (a deleted project, an uninstalled plugin, a revoked grant):
 * the Host's own refusal that says why, never the transport's "connection closed". Undefined for any other error.
 */
export function mcpWithdrawalOf(error: unknown): ActionError | undefined {
  return typeof error === "object" && error !== null && withdrawals.has(error) ? error as ActionError : undefined;
}

/** Which pooled connection an operation runs on. */
export interface McpPoolTarget extends McpSessionOwner { home: string; id: string; fingerprint: string }

/** When the pool lets go of a connection nobody used for a while; returns how to call that off. */
export type McpIdleRelease = (release: () => void) => () => void;

interface Entry extends McpSessionOwner {
  readonly home: string;
  readonly id: string;
  readonly fingerprint: string;
  readonly binding: McpConnectionBinding;
  opened?: Promise<OpenedMcpConnection>;
  connection?: OpenedMcpConnection;
  pooled?: PooledMcpConnection;
  /** Operations holding or waiting for the entry; it is released only when none is left. */
  busy: number;
  /** One operation at a time: each waits for the one before it on this entry. */
  turn: Promise<void>;
  cancelIdle?: () => void;
  closed?: Promise<void>;
  /** Why `withdraw` closed it, for the operation it stopped and any queued behind it. */
  withdrawal?: ActionError;
}

const IDLE: McpOperationControl = Object.freeze({});
/**
 * What a retired connection's transport reads from then on: every check refuses with the reason it was closed. Its close follows on a
 * later turn, so a request between the two is refused here and never leaves.
 */
function closedControl(entry: { withdrawal?: ActionError }): McpOperationControl {
  const refuse = () => { throw entry.withdrawal ?? new Error("MCP connection closed"); };
  return Object.freeze({ beforeDispatch: refuse, assertCurrent: refuse, retired: refuse });
}
/** Resource reclaim, not a limit: an operation after it opens a new connection. */
export const MCP_IDLE_RELEASE_MS = 5 * 60_000;
/**
 * How long a kept listing is relied on at most. The event stream has no heartbeat, so a stream that went silent under a half-open
 * connection is not told apart from a quiet one; past this a call lists again. Freshness, not a limit on what is listed.
 */
export const MCP_LISTING_MAX_AGE_MS = 5 * 60_000;
const afterQuietSpell: McpIdleRelease = release => {
  const timer = setTimeout(release, MCP_IDLE_RELEASE_MS);
  timer.unref?.();
  return () => clearTimeout(timer);
};

/**
 * One live MCP connection per (Home, connection, project, subject, delegator, fingerprint): opened on first use, reused by later
 * operations one at a time, closed after a quiet spell, and closed at once when the connection is changed, disabled, revoked or removed,
 * or the Host closes (C-09); `withdraw` closes the ones of a deleted project, an uninstalled plugin or a revoked grant. Neither projects
 * nor subjects, nor what a plugin hands in for one, share a server session or a child process (C-02, C-11). The fingerprint is the
 * configuration and credential revision it was opened with; a different one is a different connection.
 */
export function createMcpConnectionPool(options: { idleRelease?: McpIdleRelease; now?: () => number } = {}) {
  const idleRelease = options.idleRelease ?? afterQuietSpell;
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
  const homes = new Map<string, () => void>();
  const keyOf = (home: string, id: string, owner: McpSessionOwner) => JSON.stringify([home, id, owner.project, owner.subject, owner.delegator ?? null]);

  function watchHome(home: string) {
    if (!homes.has(home)) homes.set(home, subscribeConnectorChanges(home, id => { void close(home, id); }));
  }
  function unwatchIdleHome(home: string) {
    if ([...entries.values()].some(entry => entry.home === home)) return;
    homes.get(home)?.();
    homes.delete(home);
  }

  function retire(entry: Entry, withdrawal?: ActionError): Promise<void> {
    if (entry.closed) return entry.closed;
    entry.withdrawal = withdrawal;
    if (withdrawal) withdrawals.add(withdrawal);
    const key = keyOf(entry.home, entry.id, entry);
    if (entries.get(key) === entry) entries.delete(key);
    entry.cancelIdle?.();
    entry.binding.control = closedControl(entry);
    // One that never opened has nothing to close; one its server already closed has nothing left to close.
    entry.closed = entry.opened ? entry.opened.then(opened => opened.close(), () => {}).catch(() => {}) : Promise.resolve();
    unwatchIdleHome(entry.home);
    return entry.closed;
  }

  /** Closes every open connection of this connection id in the Home, whatever project and subject it was opened for. */
  async function close(home: string, id: string): Promise<void> {
    const name = connectorHomeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name && entry.id === id).map(entry => retire(entry)));
  }
  async function closeHome(home: string): Promise<void> {
    const name = connectorHomeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name).map(entry => retire(entry)));
  }
  /**
   * Closes the Home's connections whose owner matches, now. The operation on one, and any queued behind it, stops with
   * `reason` itself, so the caller reports that refusal (not dispatched) or an unknown outcome caused by it.
   */
  async function withdraw(home: string, match: (session: McpSessionView) => boolean, reason: ActionError): Promise<void> {
    const name = connectorHomeKey(home);
    await Promise.all([...entries.values()].filter(entry => entry.home === name && match(entry)).map(entry => retire(entry, reason)));
  }
  onConnectorResourcesClose(closeHome);

  function pooledOn(entry: Entry, opened: OpenedMcpConnection): PooledMcpConnection {
    let generation = 0;
    let kept: { inspection: McpInspection; channel: number; at: number } | undefined;
    const forget = () => {
      generation++;
      kept = undefined;
    };
    opened.client.setNotificationHandler(ToolListChangedNotificationSchema, forget);
    opened.client.setNotificationHandler(ResourceListChangedNotificationSchema, forget);
    // The server ended it (the program exited, the session was dropped): the next operation opens a new one.
    const onclose = opened.client.onclose;
    opened.client.onclose = () => {
      onclose?.();
      void retire(entry);
    };
    const channel = () => opened.pushChannel?.();
    return {
      client: opened.client,
      get inspection() { return kept && kept.channel === channel() && now() - kept.at < MCP_LISTING_MAX_AGE_MS ? kept.inspection : undefined; },
      listing: () => ({ generation, channel: channel() }),
      remember(inspection, since) {
        const announces = opened.client.getServerCapabilities()?.tools?.listChanged === true;
        kept = announces && since.generation === generation && since.channel !== undefined && since.channel === channel() ? { inspection, channel: since.channel, at: now() } : undefined;
      },
    };
  }

  /**
   * Runs one operation on the pooled connection, after any operation already on it. After a failure, `keep` says whether the connection
   * is still in a known state: an answer from the server, or a refusal of the Host's own before anything was sent, keeps it; a cancelled
   * or unanswered request closes it, so nothing the server may still be doing is reused. When the connection says the server ended its
   * session, the operation runs once more on a new connection, with a fresh `control`, only if `resend` allows it (nothing of it was sent,
   * or it only reads): a proxy or server may answer 404 after it did the work, and a write is never done twice. Nothing else is retried.
   */
  async function use<T>(target: McpPoolTarget, control: () => McpOperationControl,
    open: (binding: McpConnectionBinding) => Promise<OpenedMcpConnection>, run: (connection: PooledMcpConnection) => Promise<T>,
    keep: (error: unknown) => boolean, resend: () => boolean): Promise<T> {
    const first = { ended: false };
    try { return await useOnce(target, control(), open, run, keep, first); }
    catch (error) { if (!first.ended || mcpWithdrawalOf(error) || !resend()) throw error; }
    return useOnce(target, control(), open, run, keep, { ended: false });
  }

  async function useOnce<T>(target: McpPoolTarget, control: McpOperationControl,
    open: (binding: McpConnectionBinding) => Promise<OpenedMcpConnection>, run: (connection: PooledMcpConnection) => Promise<T>,
    keep: (error: unknown) => boolean, outcome: { ended: boolean }): Promise<T> {
    const name = connectorHomeKey(target.home), key = keyOf(name, target.id, target);
    let entry = entries.get(key);
    if (entry && entry.fingerprint !== target.fingerprint) {
      await retire(entry);
      entry = undefined;
    }
    if (!entry) {
      entry = { home: name, id: target.id, project: target.project, subject: target.subject, delegator: target.delegator, fingerprint: target.fingerprint, binding: { control: IDLE }, busy: 0, turn: Promise.resolve() };
      entries.set(key, entry);
      watchHome(name);
    }
    const current = entry;
    current.cancelIdle?.();
    current.cancelIdle = undefined;
    current.busy++;
    const before = current.turn;
    let done!: () => void;
    current.turn = new Promise(resolve => { done = resolve; });
    try {
      await before;
      control.signal?.throwIfAborted();
      if (current.closed) throw current.withdrawal ?? new Error("MCP connection closed");
      current.binding.control = control;
      const reused = Boolean(current.opened);
      current.opened ??= open(current.binding).then(opened => {
        current.connection = opened;
        current.pooled = pooledOn(current, opened);
        return opened;
      });
      const opened = await current.opened;
      control.signal?.throwIfAborted();
      if (current.closed) throw current.withdrawal ?? new Error("MCP connection closed");
      if (reused) await opened.prepare?.();
      return await run(current.pooled!);
    } catch (error) {
      outcome.ended = current.connection?.ended?.(error) === true;
      if (outcome.ended || !current.pooled || current.closed || !keep(error)) await retire(current);
      // A withdrawal while it ran surfaces as the transport closing under it: say why it was closed instead.
      throw current.withdrawal ?? error;
    } finally {
      current.busy--;
      if (!current.closed) current.binding.control = IDLE;
      if (!current.closed && current.busy === 0) current.cancelIdle = idleRelease(() => { void retire(current); });
      done();
    }
  }

  /** The connections open now in this Home, by connection id (once each, however many projects and subjects use it). */
  const openConnections = (home: string) => [...new Set([...entries.values()].filter(entry => entry.home === connectorHomeKey(home) && !entry.closed).map(entry => entry.id))];

  return { use, close, closeHome, withdraw, openConnections };
}
