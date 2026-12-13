import type { PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/**
 * One logical call can send many times. Keep each frozen revision, move a paged one out
 * of the next send until a reader returns it, and never bill retries. No text lives here.
 */
export class PromptSelection {
  private readonly selected = new Set<string>();
  private readonly pending = new Map<string, PromptUse>();
  private readonly deferred = new Map<string, PromptUse>();

  has(key: string): boolean { return this.selected.has(key); }

  add(use: PromptUse): boolean {
    if (this.has(use.key)) return false;
    this.selected.add(use.key);
    this.pending.set(use.key, use);
    return true;
  }

  defer(key: string): void {
    const use = this.pending.get(key);
    if (use) { this.deferred.set(key, use); this.pending.delete(key); }
  }

  include(key: string): void {
    const use = this.deferred.get(key);
    if (use) { this.pending.set(key, use); this.deferred.delete(key); }
  }

  sent(record: (use: PromptUse) => void): void {
    for (const use of this.pending.values()) record(use);
    this.pending.clear();
  }
}
