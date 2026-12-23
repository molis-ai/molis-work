import type { AgentUsageCoverage } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantTokenUsage } from "@molis-ai/molis-work-contracts/services/assistant";
const MARK: Partial<Record<AgentUsageCoverage, string>> = {
  estimated: "workbench.assistant-side-context.estimated",
  partial: "workbench.assistant-side-context.partial",
  "partial-estimated": "workbench.assistant-side-context.partly-estimated",
};
export const tag = (coverage: AgentUsageCoverage) =>
  MARK[coverage]
    ? globalThis.t.text("workbench.assistant-side-context.coverage-mark", { mark: globalThis.t.text(MARK[coverage]) })
    : "";
export const marked = (value: number, coverage: AgentUsageCoverage) =>
  coverage === "unknown"
    ? globalThis.t.text("workbench.assistant-side-context.unavailable")
    : globalThis.t.text("workbench.assistant-side-context.marked-value", {
        value: globalThis.format.number(value),
        mark: tag(coverage),
      });
const known = (value: number, coverage: AgentUsageCoverage) => (coverage === "unknown" ? 0 : value);
export const subtotal = (usage: AssistantTokenUsage) => {
  const sides = [usage.coverage.input, usage.coverage.output] as const;
  if (sides.every((coverage) => coverage === "unknown")) {
    return globalThis.t.text("workbench.assistant-side-context.unavailable");
  }
  const incomplete = sides.some((coverage) => coverage === "unknown" || coverage === "partial" || coverage === "partial-estimated");
  const estimated = sides.some((coverage) => coverage === "estimated" || coverage === "partial-estimated");
  const suffix = incomplete ? tag(estimated ? "partial-estimated" : "partial") : estimated ? tag("estimated") : "";
  return (
    globalThis.t.text("workbench.assistant-usage.tokens", {
      count: known(usage.input, usage.coverage.input) + known(usage.output, usage.coverage.output),
    }) + suffix
  );
};
