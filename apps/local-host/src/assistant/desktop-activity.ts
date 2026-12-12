import type { AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";

/** A browser verb that was really a desktop step, as the person should read it. */
export function desktopVerb(item: Pick<AgentToolActivity, "surface">, verb: string): string {
  if (item.surface !== "desktop" || (verb !== "browser-look" && verb !== "browser-act" && verb !== "browser-list")) return verb;
  return verb === "browser-look" ? "computer-look" : verb === "browser-list" ? "computer-list" : "computer-act";
}
