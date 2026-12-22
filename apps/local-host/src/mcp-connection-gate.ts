/** One request's use of the connection, from the moment it is let in. */
interface ConnectionUse {
  /** Whether it was let in alone, to change the connection. */
  readonly alone: boolean;
  /** The change is made: others that use the connection as it now is may join, and the change of another still waits for this one. */
  share(): void;
  leave(): void;
}

/**
 * Who uses an MCP session's project connection, in the order the requests came. Requests that use it as it is run side by side; one that
 * changes it runs alone, so no call finds itself in another project, and none is broken off by a change sent after it.
 * Whether a request must change the connection first is asked when its turn comes, since an earlier one may have changed it.
 */
export class McpConnectionGate {
  private readonly waiting: Array<{ changes: () => boolean; admit: (alone: boolean) => void }> = [];
  private users = 0;
  private closed = false;

  enter(changes: () => boolean, signal: AbortSignal): Promise<ConnectionUse> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const cancelled = () => {
        this.waiting.splice(this.waiting.indexOf(turn), 1);
        reject(signal.reason);
        this.admitWaiting();
      };
      const turn = { changes, admit: (alone: boolean) => {
        signal.removeEventListener("abort", cancelled);
        resolve({
          alone,
          share: () => { this.closed = false; this.admitWaiting(); },
          leave: () => { this.users--; if (!this.users) this.closed = false; this.admitWaiting(); },
        });
      } };
      signal.addEventListener("abort", cancelled, { once: true });
      this.waiting.push(turn);
      this.admitWaiting();
    });
  }

  private admitWaiting(): void {
    while (!this.closed && this.waiting.length) {
      const next = this.waiting[0]!, alone = next.changes();
      if (alone && this.users) return;
      this.waiting.shift();
      this.users++;
      this.closed = alone;
      next.admit(alone);
    }
  }
}
