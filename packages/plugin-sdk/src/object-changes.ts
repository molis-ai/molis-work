import { actionSubjectKey, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * Which objects one write changed and which it deleted, noted where a store writes them and told once the write is committed (`afterWrite` of
 * `createPartitionStores`). So a command over several objects, or one that deletes them on the way, says exactly which: whoever waits for one of
 * them (`services.due.watch`) hears of it.
 */
export class ObjectChanges {
  private readonly objects = new Map<string, { readonly subject: ActionSubject; readonly gone: boolean }>();
  private note(kind: string, id: string, gone: boolean): void { const subject = { kind, id }; this.objects.set(actionSubjectKey(subject), { subject, gone }); }
  changed(kind: string, id: string): void { this.note(kind, id, false); }
  gone(kind: string, id: string): void { this.note(kind, id, true); }

  tell(ui: Pick<PluginUiClient, "invalidate"> | undefined): void {
    const all = [...this.objects.values()], changed = all.filter(one => !one.gone).map(one => one.subject), gone = all.filter(one => one.gone).map(one => one.subject);
    this.objects.clear();
    // No page is asked to read again for it: which ones are is what the command says itself (`invalidates`).
    try {
      if (changed.length) ui?.invalidate({ topics: [], subjects: changed });
      if (gone.length) ui?.invalidate({ topics: [], subjects: gone, objects: "gone" });
    } catch { /* No notice for a caller whose access ended. */ }
  }
}
