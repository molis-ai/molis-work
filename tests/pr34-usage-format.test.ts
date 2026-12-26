import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { agentUsageFieldCoverage, combineAgentUsageCoverage, type AgentUsageCoverage } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantTokenUsage } from "@molis-ai/molis-work-contracts/services/assistant";
import { marked, subtotal, tag } from "../apps/workbench/src/browser/assistant/usage-format.js";

type LocaleEntry = string | { plural_arg: string; forms: Record<string, string> };
type LocaleTable = Record<string, LocaleEntry>;

function installLocale(locale: "en" | "zh" | "ja"): LocaleTable {
  const table = JSON.parse(
    readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8"),
  ) as { messages: LocaleTable };
  const strings = table.messages;
  const numberFmt = new Intl.NumberFormat(locale);
  const formatText = (key: string, params?: Record<string, unknown>): string => {
    const entry = strings[key];
    assert.ok(entry !== undefined, `missing locale key ${key} in ${locale}`);
    let template: string;
    if (typeof entry === "string") {
      template = entry;
    } else {
      const count = Number(params?.[entry.plural_arg] ?? 0);
      template = count === 1 && entry.forms.one ? entry.forms.one : (entry.forms.other ?? Object.values(entry.forms)[0] ?? "");
    }
    return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
      const value = params?.[name];
      if (value && typeof value === "object" && "kind" in value && (value as { kind: string }).kind === "number") {
        const spec = value as unknown as { number: number; style?: "decimal" | "compact" | "percent" };
        return new Intl.NumberFormat(locale, spec.style === "compact" ? { notation: "compact" } : spec.style === "percent" ? { style: "percent" } : undefined).format(spec.number);
      }
      return String(value ?? "");
    });
  };
  (globalThis as Record<string, unknown>).t = { text: formatText };
  (globalThis as Record<string, unknown>).format = { number: (value: number) => numberFmt.format(value) };
  return strings;
}

const makeUsage = (
  input: number,
  output: number,
  inCoverage: AgentUsageCoverage,
  outCoverage: AgentUsageCoverage,
  cachedCoverage: AgentUsageCoverage = "unknown",
): AssistantTokenUsage => ({
  input,
  output,
  cached_input: 0,
  coverage: { input: inCoverage, output: outCoverage, cached_input: cachedCoverage },
});

test("subtotal marks unknown, partial, one-sided unknown, and estimated usage without disguising gaps as exact totals", () => {
  for (const locale of ["en", "zh", "ja"] as const) {
    installLocale(locale);
    const unavailable = globalThis.t.text("workbench.assistant-side-context.unavailable");
    const partial = tag("partial");
    const estimated = tag("estimated");
    const partialEstimated = tag("partial-estimated");

    assert.equal(subtotal(makeUsage(0, 0, "unknown", "unknown")), unavailable, locale);
    assert.equal(subtotal(makeUsage(120, 40, "reported", "reported")), globalThis.t.text("workbench.assistant-usage.tokens", { count: 160 }), locale);

    // One-sided unknown must carry the partial mark and never add an unknown slot value.
    assert.equal(
      subtotal(makeUsage(0, 36, "unknown", "reported")),
      globalThis.t.text("workbench.assistant-usage.tokens", { count: 36 }) + partial,
      locale,
    );
    assert.equal(
      subtotal(makeUsage(999, 36, "unknown", "reported")),
      globalThis.t.text("workbench.assistant-usage.tokens", { count: 36 }) + partial,
      locale,
    );
    assert.equal(
      subtotal(makeUsage(42, 0, "reported", "unknown")),
      globalThis.t.text("workbench.assistant-usage.tokens", { count: 42 }) + partial,
      locale,
    );

    // Explicit partial on either side must stay marked partial.
    assert.equal(
      subtotal(makeUsage(100, 20, "partial", "reported")),
      globalThis.t.text("workbench.assistant-usage.tokens", { count: 120 }) + partial,
      locale,
    );
    assert.equal(
      subtotal(makeUsage(100, 20, "reported", "partial")),
      globalThis.t.text("workbench.assistant-usage.tokens", { count: 120 }) + partial,
      locale,
    );

    // Estimated and incomplete combinations keep both meanings.
    assert.equal(
      subtotal(makeUsage(100, 20, "estimated", "reported")),
      globalThis.t.text("workbench.assistant-usage.tokens", { count: 120 }) + estimated,
      locale,
    );
    assert.equal(
      subtotal(makeUsage(100, 20, "partial-estimated", "reported")),
      globalThis.t.text("workbench.assistant-usage.tokens", { count: 120 }) + partialEstimated,
      locale,
    );
    assert.equal(
      subtotal(makeUsage(0, 20, "unknown", "estimated")),
      globalThis.t.text("workbench.assistant-usage.tokens", { count: 20 }) + partialEstimated,
      locale,
    );
    assert.equal(
      subtotal(makeUsage(100, 20, "partial", "estimated")),
      globalThis.t.text("workbench.assistant-usage.tokens", { count: 120 }) + partialEstimated,
      locale,
    );

    // Individual marked values preserve coverage semantics.
    assert.equal(marked(0, "unknown"), unavailable, locale);
    assert.equal(marked(120, "partial"), globalThis.t.text("workbench.assistant-side-context.marked-value", { value: globalThis.format.number(120), mark: partial }), locale);
    assert.equal(marked(120, "partial-estimated"), globalThis.t.text("workbench.assistant-side-context.marked-value", { value: globalThis.format.number(120), mark: partialEstimated }), locale);
    assert.equal(marked(120, "estimated"), globalThis.t.text("workbench.assistant-side-context.marked-value", { value: globalThis.format.number(120), mark: estimated }), locale);
    assert.equal(marked(120, "reported"), globalThis.format.number(120), locale);
  }
});

test("shared usage coverage helpers normalize omitted provenance, invalid numbers, and multi-entry sums", () => {
  assert.equal(agentUsageFieldCoverage(undefined, "input"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: 10, output: 2 } }, "input"), "reported");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: 10, output: 2 } }, "cached_input"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: 10, output: 2 }, cost_usd: 0.01 }, "cost_usd"), "reported");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: 0, output: 0 }, unavailable_reason: "unreported" }, "input"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: Number.NaN, output: -1 }, cost_usd: Number.POSITIVE_INFINITY }, "input"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: Number.NaN, output: -1 }, cost_usd: Number.POSITIVE_INFINITY }, "output"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: Number.NaN, output: -1 }, cost_usd: Number.POSITIVE_INFINITY }, "cost_usd"), "unknown");
  assert.equal(agentUsageFieldCoverage({
    tokens: { input: 42, output: 0 },
    cost_usd: 0.25,
    coverage: { input: "partial", output: "reported", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" },
    unavailable_reason: "interrupted",
  }, "input"), "partial");
  assert.equal(agentUsageFieldCoverage({
    tokens: { input: 42, output: 0 },
    cost_usd: 0.25,
    coverage: { input: "partial", output: "reported", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" },
    unavailable_reason: "interrupted",
  }, "cost_usd"), "unknown");

  assert.equal(combineAgentUsageCoverage([]), "unknown");
  assert.equal(combineAgentUsageCoverage(["unknown", "unknown"]), "unknown");
  assert.equal(combineAgentUsageCoverage(["reported", "reported"]), "reported");
  assert.equal(combineAgentUsageCoverage(["reported", "estimated"]), "estimated");
  assert.equal(combineAgentUsageCoverage(["reported", "unknown"]), "partial");
  assert.equal(combineAgentUsageCoverage(["estimated", "unknown"]), "partial-estimated");
  assert.equal(combineAgentUsageCoverage(["partial", "estimated"]), "partial-estimated");
  assert.equal(combineAgentUsageCoverage(["reported", "partial-estimated"]), "partial-estimated");
});
