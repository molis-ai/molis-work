/**
 * The messages of the ExtensionHost. Two legs carry them: the Host ⇄ the ExtensionHost process (through the Host's relay thread,
 * `host-relay.ts`, over Node's IPC channel with `advanced` serialization), and the ExtensionHost's main thread ⇄ each plugin's worker.
 * The ExtensionHost's main thread only routes: it adds the plugin a worker message came from (a worker never says who it is).
 *
 * Calls go both ways, the same way (`peer.ts`), and always name a function by reference (`marshal.ts`): the Host's services and the
 * context it hands a plugin are Host functions; the plugin's definition, handlers and callbacks are worker functions. Every call blocks
 * its caller until the callee's function returns, so what is synchronous in process (a database read, an action's availability, a
 * view's render, `requireGrant`) stays synchronous across. A function that returns a promise is answered `pending`, and its outcome
 * follows as a `settle`.
 *
 * Bundled into the ExtensionHost entry and the worker: types only.
 */
import type { MessagePort } from "node:worker_threads";

export type Outcome = { readonly value: unknown } | { readonly error: unknown };
export type Answer = Outcome | { readonly pending: true };

/** What a plugin's worker and the Host say to each other: the same five messages each way. */
export type CallMessage =
  /**
   * Call a function of the other side by reference. `token` names the Host call the plugin is running in: the Host issues it on its
   * calls, the worker sends it back on its own, and the Host refuses one that is not a live call of this plugin. `within` is the call
   * of the other side the caller is running synchronously inside, if any: the other side is blocked on it, and serves this call while
   * it waits (a callback such as `join(tx, write)` or a view rendering through a service).
   */
  | { readonly t: "call"; readonly id: number; readonly token: string; readonly ref: number; readonly args: unknown; readonly within?: number }
  /** What the callee's function returned (or threw), or that it returned a promise. */
  | { readonly t: "answer"; readonly id: number; readonly answer: Answer }
  /** The outcome of a call answered `pending`. */
  | { readonly t: "settle"; readonly id: number; readonly outcome: Outcome }
  /** A function of the other side this side no longer holds. */
  | { readonly t: "release"; readonly ref: number }
  /** The outcome of a promise this side sent inside a value (`marshal.ts`), by the number it sent it as. */
  | { readonly t: "resolve"; readonly promise: number; readonly outcome: Outcome }
  /** An AbortSignal this side sent inside a value (`marshal.ts`) aborted with `reason`. */
  | { readonly t: "abort"; readonly signal: number; readonly reason: unknown };

/** Worker → Host (the ExtensionHost's main thread adds `plugin`). */
export type FromWorker =
  | CallMessage
  /** The worker loaded the plugin's code: its definition, functions by reference. */
  | { readonly t: "loaded"; readonly definition: unknown }
  | { readonly t: "load_failed"; readonly error: unknown };

/** Host → worker. */
export type ToWorker = CallMessage;

/** Host → ExtensionHost process. */
export type ToExtensionHost =
  /** Start the plugin's worker and load its code; `entry` is an absolute path under a code root. */
  | { readonly t: "load"; readonly plugin: string; readonly entry: string; readonly textProvider?: unknown; readonly proxy?: string }
  | { readonly t: "unload"; readonly plugin: string }
  | { readonly t: "to_worker"; readonly plugin: string; readonly message: ToWorker };

/** ExtensionHost process → Host. */
export type FromExtensionHost =
  | { readonly t: "ready"; readonly platform: string }
  | { readonly t: "from_worker"; readonly plugin: string; readonly message: FromWorker }
  /** The plugin's worker ended: stopped by the Host, or crashed. */
  | { readonly t: "exited"; readonly plugin: string; readonly code: number; readonly error?: unknown };

/** What a plugin's worker is given at start. */
export interface WorkerStart {
  readonly entry: string;
  /** The Host's UI text provider encoded as Host function refs, installed before importing the plugin's entry. */
  readonly textProvider?: unknown;
  /** The worker's mailslot (`mailslot.ts`): every Host message reaches the worker here, so it can take one while it is blocked. */
  readonly signal: SharedArrayBuffer;
  readonly mailslot: MessagePort;
}
