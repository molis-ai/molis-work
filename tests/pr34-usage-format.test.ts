import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { AgentUsageCoverage } from "@molis-ai/molis-work-contracts/services/agent-host";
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
