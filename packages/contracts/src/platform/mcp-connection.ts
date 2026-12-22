import { MAX_TIMER_MS } from "./timer.js";

/** How long one MCP connection waits. The person sets both, in Settings and for a project's server alike. */
export interface McpWaits {
  /** While connecting (finding the sign-in, the handshake, reading what it offers), the longest wait for each answer before it counts as failed. */
  readonly connect_timeout_ms: number;
  /**
   * The longest silence: a call that hears nothing for this long ends. A connection the Connectors service keeps open between calls is also
   * closed once nobody has used it for this long; a project's own server stays connected until it is turned off.
   */
  readonly idle_timeout_ms: number;
}

const wait = { type: "integer", minimum: 1_000, maximum: MAX_TIMER_MS } as const;
export const MCP_WAIT_PROPERTIES = { connect_timeout_ms: wait, idle_timeout_ms: wait } as const;

/** What both entries start from. A connection the person set no waits for keeps no limit of its own. */
export const MCP_DEFAULT_WAITS: McpWaits = { connect_timeout_ms: 10_000, idle_timeout_ms: 5 * 60_000 };

export const validMcpWait = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= wait.minimum && (value as number) <= wait.maximum;

/** Headers that route, frame or resume the request belong to the transport, so no sign-in may take their place. */
const TRANSPORT_HEADER = /^(?:proxy-|mcp-|content-|host$|accept$|connection$|cookie$|transfer-encoding$|upgrade$|te$|trailer$|expect$|keep-alive$|last-event-id$)/iu;

/** A header name a sign-in value may be sent in. */
export const validMcpSignInHeader = (name: string): boolean =>
  /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/u.test(name) && !TRANSPORT_HEADER.test(name);

/**
 * One connection attempt under the person's connect wait. Every answer starts the wait again; silence for that long aborts `signal` with
 * the caller's error, which `failure()` then returns. Without a wait the attempt is bounded only by the caller's own signal.
 */
export function mcpConnectWait(ms: number | undefined, silent: () => Error, signal?: AbortSignal) {
  const limit = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined, over = ms === undefined;
  const answered = () => {
    clearTimeout(timer);
    if (!over) timer = setTimeout(() => { over = true; limit.abort(silent()); }, ms);
  };
  answered();
  return {
    signal: signal ? AbortSignal.any([signal, limit.signal]) : limit.signal,
    answered,
    failure: (): Error | undefined => limit.signal.aborted ? limit.signal.reason as Error : undefined,
    done: () => { over = true; clearTimeout(timer); },
  };
}
