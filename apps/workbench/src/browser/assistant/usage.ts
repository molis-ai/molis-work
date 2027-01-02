import { AGENT_USAGE_COVERAGE_FIELDS, agentUsageFieldCoverage } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { formatCostAmount } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { el as element } from "./stage.js";
import type { View } from "./types.js";
import { marked, subtotal, tag } from "./usage-format.js";

const usageReason = {
  unreported: "common.agent.usage.unreported", partial: "common.agent.usage.partial",
  estimated: "common.agent.usage.estimated", interrupted: "common.agent.usage.interrupted",
} as const;

export const createUsagePane = ({
  el, progress, box, current,
}: { el: typeof element; progress(done: number, total: number, label: string): HTMLElement; box(): HTMLElement | null; current(): View | null }) => {
  const number = (value: number) => Number(value).toLocaleString(document.documentElement.lang || undefined);
  const row = (label: string, value: string, muted?: boolean) => { const line = el("p", "assistant-usage-row" + (muted ? " is-muted" : "")); line.append(el("span", "", label), el("span", "mw-num", value)); return line; };
  const section = (title: string, ...rows: (HTMLElement | null)[]) => { const part = el("div", "assistant-usage-part"); part.append(el("p", "assistant-block-sub", title), ...rows.filter(row => row !== null)); return part; };
  const paint = (work: AssistantWork | null) => {
    const node = box(), view = current();
    if (!node) return;
    const usage = work && view && view.usage ? view.usage : null, last = work && view ? view.rounds[view.rounds.length - 1] : null, round = last || null;
    const signature = JSON.stringify([typeof document !== "undefined" ? document.documentElement?.lang : "", work && work.work_id, work?.delegated_by?.title, usage, round && [round.run_id, round.usage, round.model, round.ended_at]]);
    if (node.dataset.signature === signature) return;
    const wasOpen = node.querySelector("details")?.open;
    node.dataset.signature = signature;
    node.hidden = !usage && !round;
    if (node.hidden) { node.replaceChildren(); return; }
    const details = el("details", "assistant-usage");
    details.open = wasOpen ?? false;
    const title = globalThis.t.text("workbench.assistant-side-context.usage");
    details.append(el("summary", "", usage ? title + " · " + subtotal(usage) : title));
    if (usage) {
      details.append(el("p", "assistant-material-origin", globalThis.t.text("workbench.assistant-usage.rounds", { count: usage.rounds })));
      details.append(row(globalThis.t.text("workbench.assistant-side-context.inputs"), marked(usage.input, usage.coverage.input)),
        row(globalThis.t.text("workbench.assistant-side-context.output"), marked(usage.output, usage.coverage.output)),
        row(globalThis.t.text("workbench.assistant-side-context.cached-reads"), marked(usage.cached_input, usage.coverage.cached_input)));
      if (usage.unreported_rounds) details.append(el("p", "assistant-material-origin", globalThis.t.text("workbench.assistant-usage.unreported-rounds", { count: usage.unreported_rounds })));
      if (work?.delegated_by) details.append(el("p", "assistant-material-origin", globalThis.t.text("workbench.assistant-side-context.delegated-work-named", { title: work.delegated_by.title })));
    }
    if (round) {
      const report = round.usage, wait = round.ended_at ? globalThis.t.text("workbench.assistant-side-context.unavailable") : globalThis.t.text("workbench.assistant-side-context.progress");
      const tokens = report?.tokens, model = round.model, context = report && report.context, windowSize = model && model.window_tokens;
      const coverage = report ? {
        input: agentUsageFieldCoverage(report, "input"),
        output: agentUsageFieldCoverage(report, "output"),
        cached_input: agentUsageFieldCoverage(report, "cached_input"),
        cache_creation: agentUsageFieldCoverage(report, "cache_creation"),
        cost_usd: agentUsageFieldCoverage(report, "cost_usd"),
      } : null;
      const hasTurnReport = Boolean(report && coverage && (report.coverage || AGENT_USAGE_COVERAGE_FIELDS.some(field => coverage[field] !== "unknown")));
      const used = context && context.coverage !== "unknown" ? context.tokens : null;
      const where = [model ? (model.now ? model.model_id + " → " + model.now : model.model_id) : "", round.ended_at ? globalThis.t.text("workbench.assistant-side-context.updated") + " " + globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: round.ended_at, style: "time-with-seconds" } }) : globalThis.t.text("workbench.assistant-side-context.progress")].filter(Boolean).join(" · ");
      details.append(section(globalThis.t.text("workbench.assistant-side-context.context-window"), used !== null && windowSize ? progress(Math.min(used, windowSize), windowSize, globalThis.t.text("workbench.assistant-side-context.context-window")) : null,
        row(globalThis.t.text("workbench.assistant-side-context.used"), used === null ? report ? globalThis.t.text("workbench.assistant-side-context.unavailable") : wait : marked(used, context!.coverage) + (windowSize ? " / " + number(windowSize) + " · " + Math.min(100, Math.round(used / windowSize * 100)) + "%" : " · " + globalThis.t.text("workbench.assistant-side-context.window-size-not-available"))),
        where ? el("p", "assistant-material-origin", where) : null));
      details.append(!hasTurnReport || !report || !coverage ? section(globalThis.t.text("workbench.assistant-side-context.turn"), row(globalThis.t.text("workbench.assistant-side-context.inputs"), wait, true), row(globalThis.t.text("workbench.assistant-side-context.output"), wait, true)) : section(globalThis.t.text("workbench.assistant-side-context.turn"), row(globalThis.t.text("workbench.assistant-side-context.inputs"), marked(tokens!.input, coverage.input)), row(globalThis.t.text("workbench.assistant-side-context.output"), marked(tokens!.output, coverage.output)),
        tokens!.cached_input !== undefined ? row(globalThis.t.text("workbench.assistant-side-context.cached-reads"), marked(tokens!.cached_input, coverage.cached_input)) : null, tokens!.cache_creation ? row(globalThis.t.text("workbench.assistant-side-context.cache-write"), marked(tokens!.cache_creation, coverage.cache_creation)) : null,
        tokens!.reasoning ? row(globalThis.t.text("workbench.assistant-side-context.reasoning"), number(tokens!.reasoning)) : null,
        row(globalThis.t.text("workbench.assistant-side-context.cost"), coverage.cost_usd !== "unknown" ? "$" + formatCostAmount(report.cost_usd!, "en-US", 4) + tag(coverage.cost_usd) : globalThis.t.text("workbench.assistant-side-context.unavailable"), coverage.cost_usd === "unknown"),
        report.unavailable_reason ? el("p", "assistant-material-origin", globalThis.t.text(usageReason[report.unavailable_reason])) : null));
    }
    node.replaceChildren(details);
  };
  return { paint };
};
