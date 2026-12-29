import assert from "node:assert/strict";
import test from "node:test";
import { renderModelSettingsDocument, type ModelSettingsModel } from "@molis-ai/molis-work-app-workbench";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const managed = (value: string | null): NonNullable<ModelSettingsModel["managed"]> => ({
  signed_in: true, space_kind: "local", owner_kind: "USER", active_track: "managed", selected_model_id: "test",
  available_credits: value, monthly_used_credits: value, monthly_request_count: 1, cache_hit_ratio: null, plan_name: null,
  period_ends_at: null, billing_console_url: null, unavailable_reason: null, models: [],
});

const examples = [
  ["84321", "0.00084"], ["1", "0.00000001"], ["499999", "0.005"], ["500000", "0.005"],
  ["0", "0.00"], [null, null], ["-1", null], ["invalid", null], ["99999999", "1"], ["100000000", "1.00"], ["900719925474099312000000", "9007199254740993.12"],
] as const;

for (const locale of ["zh", "en", "ja"]) {
  const packs = [shippedPagePack("workbench", locale)];
  const text = pageTextForPacks(locale, packs);
  const label = (credits: string | null) => credits === null ? text("workbench.settings-models.managed-credits-unavailable")
    : text("workbench.settings-models.managed-credits-value", { credits });

  test("initial credit display preserves small balances and amounts used · " + locale, () => {
    for (const [units, display] of examples) {
      const html = withPagePacks(locale, packs, () => renderModelSettingsDocument({
        providers: [], health: [], selected_provider_id: null, templates: [], managed: managed(units),
        primitives: { readText: text, icon: () => "", escape: String },
      }));
      assert.equal(/data-managed-available>([^<]+)</u.exec(html)?.[1], label(display));
      assert.equal(/data-managed-used>([^<]+)</u.exec(html)?.[1], label(display));
      assert.equal(html.includes("data-managed-low-credits"), units === "0");
    }
  });

  test("the refreshed credit card keeps the subscription precision for tiny amounts · " + locale, async () => {
    const slots = new Map<string, { textContent: string }>();
    const card = {
      dataset: { managedPending: "1" },
      querySelector(selector: string) {
        const slot = { textContent: "", replaceChildren() {}, firstElementChild: {} };
        slots.set(selector, slot);
        return slot;
      },
    };
    const root = {
      isConnected: true, querySelector: (selector: string) => selector === "[data-managed-track]" ? card : null,
      querySelectorAll: () => [], closest: () => null, addEventListener() {},
    };
    const view = browserModule("settings/subscription/view", { t: { text } });
    let amount: string | null = null;
    const request = async (path: string, options: { method: string }) => {
      assert.equal(path, "/api/settings/models/managed");
      assert.equal(options.method, "GET");
      return { managed: managed(amount) };
    };
    const model = browserModule("settings/models/entry", {
      t: { text }, window: { addEventListener() {} }, MutationObserver: class {},
      molisWorkRequest: Object.assign(request, { token: () => "test" }),
    });
    for (const [units, display] of examples) {
      amount = units;
      card.dataset.managedPending = "1";
      model.mount(root, {}, null);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(slots.get("[data-managed-available]")?.textContent, label(display));
      assert.equal(slots.get("[data-managed-used]")?.textContent, label(display));
      if (units && display && BigInt(units) > 0n && BigInt(units) < 1_000_000n) {
        assert.equal(view.formatCredit(units).text, display);
      }
    }
    assert.deepEqual({ ...view.formatCredit("84321") }, { text: "0.00084", exact: "0.00084321", approx: true });
  });
}
