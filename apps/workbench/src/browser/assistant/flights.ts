import type { AssistantActivity, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { requestTransfer } from "../shell/spatial-transfer.js";

/**
 * Shows what the conversation in front just did elsewhere (spatial transfer, T-23, T-24, T-26): a step the Host marked with a
 * `transfer_hint` flies between the plugin and the input, and a task it handed out flies from its row to the status circle. The
 * caller passes only what finished from now on, never history. Reading is shown only while the conversation is open, and once for
 * each plugin in a round: a round that looks ten things up in one place would otherwise keep the screen busy. A write always is.
 */
export function conversationFlights({ thread, open }: { thread: HTMLElement; open: () => boolean }) {
  let lookedIn = { run: "", places: new Set<string>() };
  let handed: { work: string; seen: Set<string> } | null = null;
  return {
    step(run: string, item: AssistantActivity) {
      const hint = item.transfer_hint;
      if (!hint) return;
      const key = JSON.stringify([run, hint.from, hint.to]);
      if (item.verb === "read") {
        if (lookedIn.run !== run) lookedIn = { run, places: new Set() };
        if (!open() || lookedIn.places.has(key)) return;
        lookedIn.places.add(key);
      }
      requestTransfer({ ...hint, snapshot: { title: item.target }, coalesceKey: key });
    },
    /** The tasks this work handed out: those of its first view are history, a later one just left for the background. */
    tasks(work: string, tasks: NonNullable<AssistantWorkView["delegated"]>, live: boolean) {
      const before = handed?.work === work ? handed.seen : null;
      handed = { work, seen: new Set(tasks.map((task) => task.work_id)) };
      if (!before || !live || !open()) return;
      for (const task of tasks) {
        if (before.has(task.work_id) || task.taken_back) continue;
        // Its row is drawn by the pass that reads this.
        queueMicrotask(() => requestTransfer({ from: thread.querySelector(`[data-placed-task="${CSS.escape(task.work_id)}"]`) ?? { kind: "assistant-composer" },
          to: { kind: "background-tasks" }, snapshot: { title: task.title }, coalesceKey: "handed:" + work }));
      }
    },
  };
}
