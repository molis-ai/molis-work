import type { MemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";

declare global {
  /** Draws which memories an answer was given in the place given, once the memory program is here (`loader.ts`, `looked.ts`). */
  var molisLookedMemories: import("./looked.js").MountLooked | undefined;
  /** The same for what a search of earlier conversations found (`past.ts`). */
  var molisPastFound: import("./past.js").MountPastFound | undefined;
}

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
/** A conversation's memories are asked for where the conversation is. `since`: only what was kept from then on. */
export function conversationPath({ kind, id, project_id, plugin_id, provider_id }: MemorySessionTarget, what: "round" | "kept" | "clear" | "conversation" | "skipped" | "skip", since?: string): string {
  const asked = new URLSearchParams({ ...(provider_id ? { memory_session_provider: provider_id } : {}), ...(since ? { since } : {}) }).toString();
  return `${project_id ? "/projects/" + encodeURIComponent(project_id) : ""}/api/memory/sessions/${[kind, ...(plugin_id ? [plugin_id] : []), id, what].map(encodeURIComponent).join("/")}${asked && "?" + asked}`;
}
