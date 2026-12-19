import type { AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * What a round's conversation shows of the round's steps. The session read cuts its rounds with it, and the page the round it follows
 * live (browser/live-round.ts), so a round reads the same however it arrived. Runs on both sides.
 */

/** The lines of tool output the timeline shows; the rest is counted, not sent. */
const SHOWN_LINES: Record<string, number> = { reasoning: 120 };
const SHOWN_CHARS = 6_000;

/** The round's steps with their output cut to what the timeline shows, the hidden lines counted. */
export function shownActivity(activity: readonly AgentToolActivity[]): AgentToolActivity[] {
  return activity.map(item => {
    if (!item.output) return item;
    const all = item.output.replace(/\n$/, "").split("\n"), limit = SHOWN_LINES[item.name] ?? 24;
    let kept = all.slice(0, limit).join("\n");
    if (kept.length > SHOWN_CHARS) kept = cutHead(kept, SHOWN_CHARS);
    return kept.length === item.output.length ? item : { ...item, output: kept, output_hidden_lines: Math.max(0, all.length - limit) };
  });
}
