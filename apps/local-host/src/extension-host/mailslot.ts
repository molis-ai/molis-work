/**
 * A message port the receiving thread can also take from while it is blocked. The sender posts, then sets one shared `Int32` and wakes
 * the receiver; the receiver, when it must wait (it called the other side and needs the answer), sleeps on that `Int32` and takes
 * messages off the port synchronously (`receiveMessageOnPort`). When it is not blocked, the same messages arrive as ordinary `message`
 * events. Messages have no size limit: they are messages, not bytes in the shared buffer.
 *
 * Used twice: each plugin's worker receives everything from the Host this way, and the Host's main thread receives everything from the
 * ExtensionHost this way (from its relay thread). Bundled into the ExtensionHost and the worker: Node's built-ins only.
 */
import { receiveMessageOnPort, type MessagePort } from "node:worker_threads";

export class Mailslot<Message> {
  readonly #flag: Int32Array;
  constructor(signal: SharedArrayBuffer, readonly port: MessagePort) { this.#flag = new Int32Array(signal); }

  /** The next message, sleeping until one is in; `undefined` once `deadline` (a `Date.now()` time) has passed. */
  take(deadline = Number.POSITIVE_INFINITY): Message | undefined {
    for (;;) {
      Atomics.store(this.#flag, 0, 0);
      const received = receiveMessageOnPort(this.port);
      if (received) return received.message as Message;
      const left = deadline - Date.now();
      if (left <= 0) return undefined;
      Atomics.wait(this.#flag, 0, 0, Number.isFinite(left) ? left : undefined);
    }
  }
}

/** The sending side: post, then wake the receiver if it is waiting. */
export function deliver(signal: SharedArrayBuffer, port: MessagePort, message: unknown): void {
  const flag = new Int32Array(signal);
  port.postMessage(message);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
}
