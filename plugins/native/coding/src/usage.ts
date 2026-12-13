import { format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentRunUsage } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * Shared by the browser, report and HTML projection. No store or inferred billing. `readText` is the page's translator, or `codingText` where the words stay Chinese data.
 */
export function codingUsageSummary(usage: AgentRunUsage, readText: (text: string, values?: Record<string, string | number>) => string = uiText.text): string {
  const fields = [
    ["input", readText("coding.usage-line.input"), usage.tokens.input], ["output", readText("coding.usage-line.output"), usage.tokens.output],
    ["cached_input", readText("coding.usage-line.cached_input"), usage.tokens.cached_input], ["cache_creation", readText("coding.usage-line.cache_creation"), usage.tokens.cache_creation],
    ["cost_usd", readText("coding.usage-line.cost_usd"), usage.cost_usd],
  ] as const;
  const rows = fields.map(([key, label, value]) => {
    // A runtime that reports no per-field provenance and gives a warning does not tell placeholders from known values.
    const coverage = usage.coverage?.[key] ?? (usage.unavailable_reason || value === undefined ? "unknown" : "reported");
    if (coverage === "unknown" || value === undefined || !Number.isFinite(value) || value < 0) return readText("coding.usage-line.unknown", { label });
    const qualifier = coverage === "partial-estimated" ? readText("coding.usage-line.partial-estimated") : coverage === "partial" ? readText("coding.usage-line.partial")
      : coverage === "estimated" ? readText("coding.usage-line.estimated") : usage.unavailable_reason ? readText("coding.usage-line.recorded") : "";
    return `${label} ${key === "cost_usd" ? `$${value.toFixed(4)}` : value}${qualifier}`;
  });
  if (usage.unavailable_reason) {
    const reasons = { unreported: "common.agent.usage.unreported", partial: "common.agent.usage.partial",
      estimated: "common.agent.usage.estimated", interrupted: "common.agent.usage.interrupted" };
    rows.unshift(readText("coding.usage-line.incomplete", { reason: readText(reasons[usage.unavailable_reason]) }));
  }
  if (usage.compaction) rows.push(readText("coding.usage-line.compaction", { count: usage.compaction.recorded_calls })
    + (usage.compaction.incomplete ? readText("coding.usage-line.compaction-incomplete") : ""));
  return format.list.text(rows);
}
