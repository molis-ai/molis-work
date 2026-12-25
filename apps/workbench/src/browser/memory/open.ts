import type { MemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";

/** What the memory block on the right shows, asked for from anywhere in the workbench. */
export type SideTarget = { view: "one"; id: string } | { view: "card"; id: string } | { view: "category"; id: string } | { view: "tidied" }
  /** What one conversation did with memories: a work of the Assistant's, or a plugin's own conversation. */
  | { view: "round"; work_id: string } | { view: "round"; session: MemorySessionTarget };
export const openSide = (target: SideTarget): void => { document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "memory", target, focus: "content" }, cancelable: true })); };
