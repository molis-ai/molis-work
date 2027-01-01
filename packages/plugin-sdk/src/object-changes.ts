import { actionSubjectKey, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";

type Became = "made" | "changed" | "gone";

/**
 * Which objects one write made, changed and deleted, noted where a store writes them and told once the write is committed (`afterWrite` of
 * `createPartitionStores`). So a command over several objects, or one that deletes them on the way, says exactly which: whoever waits for one of
 * them (`services.due.watch`) hears of it.
 */
export class ObjectChanges {
  private readonly objects = new Map<string, { readonly subject: ActionSubject; readonly became: Became; readonly state?: string }>();
  private note(kind: string, id: string, became: Became, state?: string): void { const subject = { kind, id }; this.objects.set(actionSubjectKey(subject), { subject, became, ...(state === undefined ? {} : { state }) }); }
  /** `state`: where it stands now, in the plugin's own word, where the store knows it. */
  made(kind: string, id: string, state?: string): void { this.note(kind, id, "made", state); }
  /** One made in the same write is still new. */
  changed(kind: string, id: string, state?: string): void { this.note(kind, id, this.objects.get(actionSubjectKey({ kind, id }))?.became === "made" ? "made" : "changed", state); }
  gone(kind: string, id: string): void { this.note(kind, id, "gone"); }

  tell(ui: Pick<PluginUiClient, "invalidate"> | undefined): void {
    const groups = new Map<string, { readonly became: Became; readonly state?: string; readonly subjects: ActionSubject[] }>();
    for (const { subject, became, state } of this.objects.values()) {
      const key = JSON.stringify([became, state]), group = groups.get(key) ?? { became, ...(state === undefined ? {} : { state }), subjects: [] };
      group.subjects.push(subject); groups.set(key, group);
    }
    this.objects.clear();
    // No page is asked to read again for it: which ones are is what the command says itself (`invalidates`).
    try {
      for (const { became, state, subjects } of groups.values()) ui?.invalidate({ topics: [], subjects, ...(became === "changed" ? {} : { objects: became }), ...(state === undefined ? {} : { state }) });
    } catch { /* No notice for a caller whose access ended. */ }
  }
}
