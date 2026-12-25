import type { MainlineGroup } from "@molis-ai/molis-work-contracts/services/mainline";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MainlineResolvedItem } from "./mainline-ui.js";

// What the bar and the matters page both say. They are programs of their own, so these take the words from the SDK and
// not from what the bar's program is given when it starts (`mainline-ui.ts`).
export function groupDisplayName(group: MainlineGroup): string {
  if (group.name) return group.name;
  if (group.default === "now") return t.text("workbench.mainline.group-now");
  if (group.default === "next") return t.text("workbench.mainline.group-next");
  if (group.default === "waiting") return t.text("workbench.mainline.group-waiting");
  return group.group_id;
}

export function itemDisplayTitle(resolved: MainlineResolvedItem | undefined, fallbackName?: string): string {
  if (resolved?.state === "missing") return t.text("workbench.mainline.item-missing");
  if (resolved?.state === "denied") return t.text("workbench.mainline.item-denied");
  return resolved?.title || fallbackName || "";
}

export function showUndoOrToast(message: string, onUndo: () => void, showToast: (message: string) => void): void {
  const { card } = (globalThis as typeof globalThis & { molisPlacement?: { card?(title: string, detail: string,
    actions: Array<{ label: string; primary?: boolean; run(): void }>, tone?: string): void } }).molisPlacement ?? {};
  if (card) card(message, "", [{ label: t.text("workbench.mainline.undo"), run: onUndo }], "done");
  else showToast(message);
}
