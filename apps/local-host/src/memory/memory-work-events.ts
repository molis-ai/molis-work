import { assertWorkEventWindow, defineWorkEventsAction, PERSONAL_SPACE_PROJECT_ID, withinWorkEventWindow,
  type WorkEventCollection, type WorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_READ_PERMISSION, type MemoryItem } from "@molis-ai/molis-work-contracts/services/memory";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

const declared = defineWorkEventsAction("memory.events", ["memory"], "记忆事件", [MEMORY_READ_PERMISSION], ["entry-written"]);
/** Memory remains a platform service. This source has the same person-only audience as the memory management page. */
export const memoryWorkEventsAction = { ...declared, action: { ...declared.action, audiences: ["user"] as const, plugin: false as const,
  title_text: { key: "workbench.memory-events.title" }, description_text: { key: "workbench.memory-events.description" } } };

/** Use only the memory service's authorized, current reading; never its historical ledger text. */
export function memoryWorkEvents(items: readonly MemoryItem[], projectId: string, window: WorkEventWindow): WorkEventCollection {
  assertWorkEventWindow(window);
  const personal = projectId === PERSONAL_SPACE_PROJECT_ID;
  return { source: { surface: personal ? "settings" : "project-settings", title: uiText.text("workbench.provider.memory"), icon: "bookmark" },
    events: items.flatMap(item => {
      const at = item.updated_at ?? item.created_at;
      if (item.state !== "active" || !at || !withinWorkEventWindow(at, window)
        || (personal ? item.scope !== "personal" : item.scope !== "project" || item.project_id !== projectId)) return [];
      return [{ event_id: `${item.memory_id}@${item.version}`, event_kind: "entry-written", subject: { kind: "memory", id: item.memory_id },
        title: item.text, summary: uiText.text("workbench.memory-events.written"), content: "", facts: [], category: "personal", placement: "occurred",
        occurred_at: at, needs_attention: false, open: { kind: "item", surface: personal ? "settings" : "project-settings", id: "memory",
          title: uiText.text("workbench.provider.memory"), label: uiText.text("workbench.memory-events.open") } }];
    }) };
}
