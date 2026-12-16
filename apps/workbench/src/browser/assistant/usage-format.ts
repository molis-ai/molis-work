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
export const subtotal = (usage: AssistantTokenUsage) =>
  usage.coverage.input === "unknown" && usage.coverage.output === "unknown"
    ? globalThis.t.text("workbench.assistant-side-context.unavailable")
    : globalThis.t.text("workbench.assistant-usage.tokens", { count: usage.input + usage.output }) +
      ((["input", "output"] as const).some((field) =>
        ["estimated", "partial-estimated"].includes(usage.coverage[field]),
      )
        ? tag("estimated")
        : "");
