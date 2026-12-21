import timers from "node:timers/promises";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import type { AssistantService } from "./assistant/assistant-service.js";
import { onAttentionChangeOf } from "./attention-changes.js";
import { hostLog, runBackgroundWork } from "@molis-ai/molis-work-host-base";
import { onPartitionReminder } from "./partition-reminders.js";
import { type WebLocale } from "./web-locale.js";

/** Assistant background activity belongs to the serving Host, never to an open page or the request that started it. */
export function attachWebAssistant(closed: AbortSignal, home: string, assistant: () => AssistantService,
  agents: { readonly ready: Promise<void>; readonly started: Promise<void> }, lastLocale: () => WebLocale): void {
  // Restore waiting/interrupted work and due follow-ups; otherwise stay lazy until something needs the Runtime.
  void runWithMolisWorkHome(home, async () => {
    if (!assistant().notices.hasTimedWork()) await agents.started;
    let warned = false;
    while (!closed.aborted) {
      try { await agents.ready; if (!closed.aborted && await assistant().notices.attachSchedule(closed)) return; }
      catch (error) { if (!warned) hostLog.warn("assistant", "reminders_not_attached", error); warned = true; }
      // R8, inventory #34: keep the existing retry spacing; the Host closing is the only deadline.
      await timers.setTimeout(15_000, undefined, { signal: closed, ref: false });
    }
  }).catch(error => { if (!closed.aborted) hostLog.warn("assistant", "background_failed", error); });
  const look = <T>(fn: () => Promise<T>) => runWithMolisWorkHome(home, () => withCallId(newCallId(), () => runBackgroundWork(lastLocale(), fn)));
  // Journal and plugin-library commits trigger a fresh read. A change during one scan gets another pass.
  let pending = new Set<string>(), catchUp = false, scanning = false;
  const changed = async (project?: string) => {
    if (project === undefined) catchUp = true;
    else pending.add(project);
    if (scanning) return;
    scanning = true;
    try {
      while ((catchUp || pending.size) && !closed.aborted) {
        const projects = catchUp ? undefined : pending;
        pending = new Set();
        catchUp = false;
        try { await look(() => assistant().notices.scanNewMaterial(projects)); }
        catch (error) { if (!closed.aborted) hostLog.warn("assistant", "new_material_scan_failed", error); }
      }
    } finally { scanning = false; }
  };
  const off = onAttentionChangeOf(project => { if (project !== null) void changed(project); });
  closed.addEventListener("abort", off, { once: true });
  void agents.started.then(() => changed()).catch(error => { if (!closed.aborted) hostLog.warn("assistant", "background_failed", error); });
  // A plugin's reminder falls due in one partition and is handed here (batch 108); the Assistant tells it under the person's rules.
  const stopReminders = onPartitionReminder(home, reminder => look(async () => { assistant().followUps.tellReminder(reminder); }));
  closed.addEventListener("abort", stopReminders, { once: true });
}
