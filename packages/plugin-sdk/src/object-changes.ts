import { actionSubjectKey, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * Which objects one write made, changed and deleted, noted where a store writes them and told once the write is committed (`afterWrite` of
 * `createPartitionStores`). So a command over several objects, or one that deletes them on the way, says exactly which: whoever waits for one of
 * them (`services.due.watch`) hears of it.
 */
export class ObjectChanges {
  private readonly objects = new Map<string, { readonly subject: ActionSubject; readonly became: "made" | "changed" | "gone" }>();
  private note(kind: string, id: string, became: "made" | "changed" | "gone"): void { const subject = { kind, id }; this.objects.set(actionSubjectKey(subject), { subject, became }); }
  made(kind: string, id: string): void { this.note(kind, id, "made"); }
  /** One made in the same write is still new. */
  changed(kind: string, id: string): void { this.note(kind, id, this.objects.get(actionSubjectKey({ kind, id }))?.became === "made" ? "made" : "changed"); }
  gone(kind: string, id: string): void { this.note(kind, id, "gone"); }

  tell(ui: Pick<PluginUiClient, "invalidate"> | undefined): void {
    const all = [...this.objects.values()], became = (what: "made" | "changed" | "gone") => all.filter(one => one.became === what).map(one => one.subject);
    const [made, changed, gone] = [became("made"), became("changed"), became("gone")];
    this.objects.clear();
    // No page is asked to read again for it: which ones are is what the command says itself (`invalidates`).
    try {
      if (made.length) ui?.invalidate({ topics: [], subjects: made, objects: "made" });
      if (changed.length) ui?.invalidate({ topics: [], subjects: changed });
      if (gone.length) ui?.invalidate({ topics: [], subjects: gone, objects: "gone" });
    } catch { /* No notice for a caller whose access ended. */ }
  }
}
