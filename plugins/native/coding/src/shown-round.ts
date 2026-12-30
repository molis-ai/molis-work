import type { AgentSubagentView, AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cutHead, cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * What a round's conversation shows of the round's steps. The session read cuts its rounds with it, and the page the round it follows
 * live (browser/live-round.ts), so a round reads the same however it arrived. Runs on both sides.
 */

/**
 * When the round began that the person last spoke in. One that went on by itself has the words of the round it goes on from, so it is not that
 * one; the rounds the page has only a summary of do not say, so with none among the others it is the first of those it has in full.
 */
export function spokenSince(rounds: readonly { readonly light?: boolean; readonly started_at?: string | null; readonly frozen?: { readonly continued_from?: unknown }; readonly original_input?: { readonly written_by: string } }[]): string | undefined {
  const full = rounds.filter(one => !one.light && one.started_at);
  return ([...full].reverse().find(one => !one.frozen?.continued_from && one.original_input?.written_by === "person") ?? full[0])?.started_at ?? undefined;
}

/** What the timeline shows of a step's output; the rest is counted, or said to be cut, and not sent. */
const SHOWN_LINES = 24, THOUGHT_LINES = 120, SHOWN_CHARS = 6_000;

/** The parent can finish before its child. Only the same attempt can fill in a still-open step for display. */
export function shownChildStep(step: Pick<AgentToolActivity, "child_run" | "name"> & { state: string },
  child?: Pick<AgentSubagentView, "child_run" | "queued" | "queue_unconfirmed"> & { state: string }) {
  const ref = step.child_run, current = child?.child_run;
  if (step.name !== "subagent" || step.state !== "started" || !ref || !current
    || ref.session_id !== current.session_id || ref.run_id !== current.run_id) return;
  if (child.queue_unconfirmed || child.state === "reconcile-required") return { state: "unknown" };
  if (child.state === "running") return { state: child.queued ? "queued" : "running" };
  if (child.state === "cancelled") return { state: "failed", error_code: "CANCELLED" };
  if (child.state === "completed" || child.state === "failed") return { state: child.state };
}

/** The round's steps with their output as the timeline shows it: the beginning of what a tool returned, the end of what the model thought. */
export function shownActivity(activity: readonly AgentToolActivity[]): AgentToolActivity[] {
  return activity.map(item => {
    if (!item.output) return item;
    const all = item.output.replace(/\n$/, "").split("\n"), thought = item.name === "reasoning";
    const lines = (thought ? all.slice(-THOUGHT_LINES) : all.slice(0, SHOWN_LINES)).join("\n"), kept = thought ? cutTail(lines, SHOWN_CHARS) : cutHead(lines, SHOWN_CHARS);
    if (kept.length === item.output.length) return item;
    if (thought) return { ...item, output: kept, output_hidden_lines: kept.length < lines.length ? all.length - kept.split("\n").length + 1 : all.length - Math.min(all.length, THOUGHT_LINES) };
    return { ...item, output: kept, output_hidden_lines: Math.max(0, all.length - SHOWN_LINES), ...(kept.length < lines.length ? { output_truncated: true } : {}) };
  });
}
