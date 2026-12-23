/**
 * The one MCP client of this machine (Agent Host, on Prologue) as the Connectors service uses it. A session carries one server's protocol;
 * whose session it is, how it signs in and what a call may do stay with the caller.
 */

/** Asked before a request leaves. `assertCurrent` runs once more right before the first byte, and `sent` once it has gone. */
export interface McpSendPermit {
  assertCurrent(): void;
  sent?(): void;
}

/** What the server says it offers. */
export interface McpServerOffers {
  readonly tools: boolean;
  readonly resources: boolean;
  /** It tells when its tools change. */
  readonly announces_tools: boolean;
}

export interface McpSessionOptions {
  readonly signal?: AbortSignal;
  /** The longest message either side may send, in characters. */
  readonly max_message_chars: number;
  /** The longest silence while a request runs; without it only the caller's own signal ends one. */
  readonly idle_timeout_ms?: number;
  /** A notification the server sent on its own, by its method. */
  onNotification?(method: string): void;
  /** The session is over without `close()`: the program ended, or the server no longer knows it. */
  onEnded?(): void;
}

export interface McpRemoteServer extends McpSessionOptions {
  readonly endpoint: string;
  /**
   * Sends one HTTP request the way the caller sends every request to this service: its address checks, sign-in and authority included.
   * What it throws reaches the caller of `request` unchanged.
   */
  readonly fetch: typeof fetch;
}

/** A program on this machine that speaks MCP over its input and output. */
export interface McpLocalProgram extends McpSessionOptions {
  /** Absolute. */
  readonly executable: string;
  readonly args: readonly string[];
  /** The folder it works in; null gives it an empty one of its own for this run. */
  readonly cwd: string | null;
  /** Values set for it besides the machine's plain basics (`HOME`, `PATH`…). Handed over as secrets. */
  readonly environment: Readonly<Record<string, string>>;
  /**
   * Isolated, it reads the disk except keys and this app's own secrets, writes only `cwd` and its own folder, and may use the network.
   * The person can turn this off for one program; `"if-available"` is for a package the release itself carries, on a machine without isolation.
   */
  readonly isolation: "on" | "off" | "if-available";
  /** A name for the folder kept for it between runs (downloaded packages), made when it first starts; left out, it has none. */
  readonly own_folder?: string;
  /** Its own folder is its home as well, for a package the release carries: what it writes there never lands in the person's home. */
  readonly own_home?: true;
  authorize(method: string): McpSendPermit | Promise<McpSendPermit>;
}

export interface McpSession {
  readonly offers: McpServerOffers;
  /** The result exactly as the server gave it. Fails with {@link McpClientError}, or with what `fetch` or `authorize` threw. */
  request(method: string, params: Readonly<Record<string, unknown>>, options?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  /** Whether a change would be heard now; undefined when not, and another number after a gap in which one may have been missed. */
  hearing(): number | undefined;
  /** Ends it at once for the caller; a program gets a moment to put its files away. */
  close(): Promise<void>;
}

export interface McpClient {
  openRemote(home: string, server: McpRemoteServer): Promise<McpSession>;
  openProgram(home: string, program: McpLocalProgram): Promise<McpSession>;
  /** Removes the folder kept for a program that is gone for good. */
  forgetProgram(home: string, ownFolder: string): Promise<void>;
  /** The Home is closing and its sessions are over. */
  closeHome(home: string): Promise<void>;
}

export type McpClientFailure =
  /** The server answered this request with an error: `jsonrpc_code`, or `http_status`. */
  | "refused"
  /** A message was over `max_message_chars`. */
  | "too_large"
  /** Nothing usable came back. */
  | "unanswered"
  /** The session is over; with `http_status` 404 the server had dropped it and did not handle this request. */
  | "ended"
  /** The program could not be started. */
  | "not_started"
  /** This machine cannot isolate a program. */
  | "no_isolation";

/** Says what happened, never in the server's own words. */
export class McpClientError extends Error {
  constructor(readonly failure: McpClientFailure, readonly jsonrpc_code?: number, readonly http_status?: number, options?: ErrorOptions) {
    super(`MCP request failed: ${failure}`, options);
    this.name = "McpClientError";
  }
}
