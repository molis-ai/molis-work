import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import type { AgentRunUsage, AgentUsageCoverage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingSessionUsage } from "../plugins/native/coding/dist/session-window.js";
import { codingUsageSummary } from "../plugins/native/coding/dist/words.js";
import { codingModule } from "./coding-piece.js";
import { assistantViewFixtures } from "./fixtures/assistant-browser-contract.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

class Cell {
  children: Cell[] = [];
  dataset = {};
  style = {};
  textContent = "";
  setAttribute() {}
  querySelector() { return null; }
  append(...children: Cell[]) { this.children.push(...children); }
  replaceChildren(...children: Cell[]) { this.children = children; }
  text(): string { return [this.textContent, ...this.children.map(child => child.text())].join(" "); }
}

const report = (cost_usd?: number, coverage: AgentUsageCoverage = "reported"): AgentRunUsage => ({
  tokens: { input: 32, output: 8 }, cost_usd,
  coverage: { input: "reported", output: "reported", cached_input: "unknown", cache_creation: "unknown", cost_usd: coverage },
});
const meterScript = codingModule("usage-meter");
for (const locale of ["zh", "en", "ja"] as const) test(`75-A: ${locale} usage readers keep small costs, zero, missing and estimates distinct`, async t => {
  const text = pageText(locale, "coding");
  const page = createContext({ document: { documentElement: {}, createElement: () => new Cell() } });
  runInContext(pageTextScript(locale, "coding"), page);
  const { money } = browserModule("settings/usage/entry", page);
  const { createUsagePane } = assistantModule("usage", page);
  const { usageMeter } = runInContext(meterScript, page);
  const pane = (usage: AgentRunUsage) => {
    const box = new Cell(), base = assistantViewFixtures.failed;
    const view = { ...base, rounds: [{ ...base.rounds[0], usage }] };
    const el = (_tag: string, _css: string, textContent = "") => Object.assign(new Cell(), { textContent });
    createUsagePane({ el, box: () => box, current: () => view }).paint(view.work);
    return box.text();
  };
  const session = (usage: AgentRunUsage) => {
    const toggle = new Cell(), panel = new Cell();
    let open!: () => void;
    const meter = usageMeter({
      current: () => "session",
      q: (query: string) => query === "[data-coding-meter-toggle]" ? toggle : query === "[data-coding-meter-panel]" ? panel : new Cell(),
      lifetime: { listen(target: unknown, event: string, handler: () => void) { if (target === toggle && event === "click") open = handler; } },
    });
    meter.render({ run_count: 1, usage_total: codingSessionUsage([usage]) }, {});
    open();
    return panel.text();
  };
  const summary = (usage: AgentRunUsage) => codingUsageSummary(usage, text);
  for (const render of [pane, summary, session]) await t.test(render.name, () => {
    for (const [amount, expected] of [[0, "$0.0000"], [1234.1, "$1234.1000"], [0.019, "$0.0190"], [0.000004, "$0.000004"], [4e-18, "$4.0000E-18"]] as const) {
      assert.ok(render(report(amount)).includes(expected), `${render.name} should display ${expected}`);
    }
    assert.ok(!render(report()).includes("$"));
    assert.ok(!render(report(0, "unknown")).includes("$"));
  });
  for (const [source, mark, qualifier] of [
    ["partial", "workbench.assistant-side-context.partial", "coding.usage-line.partial"],
    ["estimated", "workbench.assistant-side-context.estimated", "coding.usage-line.estimated"],
    ["partial-estimated", "workbench.assistant-side-context.partly-estimated", "coding.usage-line.partial-estimated"],
  ] as const) {
    const usage = report(0.000004, source);
    assert.ok(pane(usage).includes("$0.000004" + text("workbench.assistant-side-context.coverage-mark", { mark: text(mark) })));
    assert.ok(summary(usage).includes("$0.000004" + text(qualifier)));
  }
  assert.ok(money("USD", 1234.1).includes("1,234.10"));
  assert.ok(money("CNY", 0.000004).includes("0.000004"));
  assert.notEqual(money("CNY", 0), money("USD", 0));
  assert.notEqual(money("USD", Number.MIN_VALUE), money("USD", 0));
});
