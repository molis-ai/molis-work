import type { AccountCallControl } from "@molis-ai/molis-work-contracts/services/account";
import { accountErrors } from "./errors.js";
import { checkAccountControl } from "./session-state.js";
import type { ActiveAccount, SessionTokens } from "./session-types.js";

/** One Host-owned rotation; each waiter retains its own authority and cancellation. */
export class AccountRefreshJob {
  readonly participants = new Set<AccountCallControl>();
  readonly controller = new AbortController();
  produced?: SessionTokens;
  promise!: Promise<void>;
  constructor(readonly base: ActiveAccount) {}
  hasActiveParticipant(): boolean {
    for (const participant of this.participants) {
      try { checkAccountControl(participant); return true; } catch { /* Another original participant may still be authorized. */ }
    }
    return false;
  }
  assertParticipant(): void {
    if (!this.hasActiveParticipant()) throw accountErrors.cancelled("Account refresh has no active request", { key: "common.error.cancelled" });
  }
  private checkAbort(): void {
    if (!this.hasActiveParticipant()) this.controller.abort();
  }
  async wait(control: AccountCallControl): Promise<void> {
    checkAccountControl(control); this.participants.add(control);
    let stop: (() => void) | undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
      stop = () => {
        this.participants.delete(control);
        this.checkAbort();
        reject(accountErrors.cancelled("Account request was cancelled", { key: "common.error.cancelled" }));
      };
      control.signal?.addEventListener("abort", stop, { once: true });
    });
    try { await Promise.race([this.promise, cancelled]); checkAccountControl(control); }
    finally {
      this.participants.delete(control);
      if (stop) control.signal?.removeEventListener("abort", stop);
      this.checkAbort();
    }
  }
}
