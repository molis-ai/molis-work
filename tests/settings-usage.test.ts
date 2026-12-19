import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import type { WebLocale } from "@molis-ai/molis-work-app-workbench";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextScript } from "./fixtures/page-text.js";
import { observationHome } from "./fixtures/observation-home.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";

function usage(locale: WebLocale) {
  const page = createContext({ document: { documentElement: {} } });
  runInContext(pageTextScript(locale), page);
  return browserModule("settings/usage/common", page) as typeof import("../apps/workbench/src/browser/settings/usage/common.js");
}

test("75-A: inclusive calendar windows stop at the instant of the read, with Home, personal and all kept distinct", () => {
  const { ALL, usageWindow } = usage("zh");
  const now = new Date(2027, 0, 3, 23, 15); // Sunday; the week starts in the previous year.
  const month = usageWindow("month", ALL, now);
  const week = usageWindow("week", "personal", now);
  const quarter = usageWindow("quarter", "", now);
  assert.deepEqual([...month.days], ["2027-01-01", "2027-01-02", "2027-01-03"]);
  assert.equal(month.filter.all_projects, true);
  assert.equal(month.filter.project_id, undefined);
  assert.equal(week.filter.since, new Date(2026, 11, 28).toISOString());
  assert.equal(week.days.length, 7);
  assert.equal(week.filter.project_id, "personal");
  assert.equal(quarter.filter.project_id, null);
  assert.equal(quarter.filter.all_projects, undefined);
  assert.equal(quarter.days.length, 90);
  assert.equal(quarter.days.at(-1), "2027-01-03");
  for (const period of [month, week, quarter]) {
    assert.equal(period.filter.use, "statistics");
    assert.equal(period.filter.until, now.toISOString());
    assert.equal(period.filter.time_zone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  }
});

test("75-A: real receipt totals keep missing and zero apart, match cache denominators and separate currency and price sources in each language", async t => {
  const home = observationHome(t, ["p1"], undefined, { modelBilling: () => target => target.model === "local" ? { kind: "local" } : { kind: "unknown" } });
  await home.user.invoke(observationActions.settingsSet, { uses: { statistics: true } });
  const records = home.layer.sink("agent").bind({ kind: "background", actor_id: LOCAL_PERSON_ACTOR_ID, entry: "agent", project_id: "p1" });
  const put = (model_id: string, detail: Record<string, number | string>) => records.record({
    fact: "agent.usage", stage: "inference", outcome: "succeeded", work: { run_id: "run" },
    conditions: { model: { provider: "openai-compatible", model_id } },
    detail: { call_id: model_id, prompt_includes_cache: true, ...detail },
  });
  put("paid", { input_tokens: 80, output_tokens: 0, cache_read_tokens: 20, cost: 0.000004, currency: "CNY", cost_source: "estimated" });
  put("unmatched", { input_tokens: 300, cost: 1.25, currency: "USD", cost_source: "reported" });
  put("local", {});
  put("proxy", {});
  const { groups, totals } = await home.summary({ group_by: "model", use: "statistics" });
  const get = (id: string) => groups.find(row => row.key === "openai-compatible/" + id)!.model;
  const words = new Set<string>();
  for (const locale of ["zh", "en", "ja"] as const) {
    const ui = usage(locale);
    words.add(ui.missing());
    assert.equal(ui.quantity(get("paid").tokens.output), "0");
    assert.equal(ui.quantity(get("proxy").tokens.output), ui.missing());
    assert.equal(ui.hitRate(get("proxy")), ui.missing());
    assert.equal(ui.hitRate(get("paid")), "25%");
    assert.ok(ui.hitRate(totals.model).startsWith("25%"));
    assert.ok(ui.quantity(totals.model.tokens.output).includes("3"));
    assert.ok(ui.cost(totals.model).includes(ui.money("USD", 1.25)));
    assert.ok(ui.cost(totals.model).includes(ui.money("CNY", 0.000004)));
    assert.notEqual(ui.money("CNY", 0.000004), ui.money("CNY", 0));
    assert.notEqual(ui.cost(get("paid")), ui.money("CNY", 0.000004));
    assert.equal(ui.cost(get("unmatched")), ui.money("USD", 1.25));
    assert.notEqual(ui.cost(get("proxy")), ui.cost(get("local")));
    assert.ok(ui.cost(totals.model).includes(ui.cost(get("local"))));
  }
  assert.equal(words.size, 3);
});
