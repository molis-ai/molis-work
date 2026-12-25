import type { MemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";

/** What the memory block on the right shows, asked for from anywhere in the workbench. */
export type SideTarget = { view: "one"; id: string } | { view: "card"; id: string } | { view: "category"; id: string } | { view: "tidied" }
  /** What one conversation did with memories: a work of the Assistant's, or a plugin's own conversation. */
  | { view: "round"; work_id: string } | { view: "round"; session: MemorySessionTarget }
  /** A new conversation of `none`'s (the Assistant's, or a plugin's by its id) that has not begun: there is nothing of it yet. */
  | { view: "round"; none: string };
export type RoundTarget = Extract<SideTarget, { view: "round" }>;
/** Whose conversation it is: the block goes along only with the page it stands beside. */
export const carrierOf = (target: RoundTarget): string => "none" in target ? target.none : "work_id" in target ? "assistant" : target.session.plugin_id ?? target.session.kind;
/** Another conversation is in front, or this one has gone on: the block shows it if it is showing one from here. It is not opened for it. */
export const followSide = (target: RoundTarget): void => { document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "memory", target, follow: true }, cancelable: true })); };
export const openSide = (target: SideTarget): void => { document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "memory", target, focus: "content" }, cancelable: true })); };
