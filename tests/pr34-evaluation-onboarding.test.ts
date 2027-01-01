import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { host, installDom, makeRoot } from "./fixtures/evaluation-page.js";
import test from "node:test";
import type { EvaluationRoundView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { FakeEvent } from "./fixtures/fake-page.js";

function sampleRound(overrides: Partial<EvaluationRoundView> = {}): EvaluationRoundView {
  return {
    round_id: "r-1",
    scope: { kind: "all" },
    times: 1,
    state: "completed",
    started_at: "2026-12-10T08:00:00.000Z",
    ended_at: "2026-12-10T08:02:00.000Z",
    platform_version: "0.0.0",
    model: { provider_id: "p1", model_id: "m1", provider_name: "Test" },
    tally: { total: 2, passed: 2, failed: 0, unknown: 0 },
    usage: {
      elapsed_ms: 120_000,
      timed_runs: 2,
      model_requests: 2,
      requests_without_usage: 2,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      matched_prompt_tokens: 0, matched_cache_read_tokens: 0, requests_without_cache_pair: 2,
    },
    ...overrides,
  } as EvaluationRoundView;
}

test("evaluation cold start disables empty model/against tokens, gates ?draft on evaluation permission, and avoids displaying 0 for unreported usage", async () => {
  const { doc, translate } = installDom("en");
  const toasts: unknown[] = [];
  let evaluationAllowed = false;
  let draftCalls = 0;
  let rounds: EvaluationRoundView[] = [];
  const request = Object.assign(
    async (path: string) => {
      if (path === "/api/observation/settings") return { uses: { evaluation: evaluationAllowed } };
      if (path === "/api/observation/settings/set") { evaluationAllowed = true; return { uses: { evaluation: true } }; }
      if (path === "/api/evaluation/rounds/list") return { rounds, next_cursor: null };
      if (path === "/api/evaluation/rounds/get") return { round: rounds[0], sets: [], questions: [] };
      if (path === "/api/evaluation/samples/list") return { samples: [], results: {} };
      if (path === "/api/evaluation/experiments/list") return { experiments: [] };
      if (path === "/api/evaluation/samples/draft") {
        draftCalls += 1;
        return { materials: [], capabilities: [], missing: [] };
      }
      if (path === "/api/assistant/works/work-1") {
        return { rounds: [{ run_id: "run-1", text: "Check report", materials: [], started_at: "2026-12-10T08:00:00.000Z" }] };
      }
      throw new Error(`unexpected request: ${path}`);
    },
    { toast: (_target: unknown, error: unknown, fallback: string) => { toasts.push({ error, fallback }); } },
  );
  (globalThis as Record<string, unknown>).molisWorkRequest = request;

  const { mountEvaluation } = await import("../apps/workbench/src/browser/evaluation/page.js");

  // 1) ?draft must not bypass records-off, and must open once allowed.
  const { root } = makeRoot(doc);
  root.setAttribute("data-ev-draft", "personal:work-1:run-1");
  mountEvaluation(host(root));
  await flush();
  assert.equal(draftCalls, 0, "samples/draft must not be called while work records for evaluation are off");
  assert.equal(root.querySelector("[data-ev-side]"), null, "draft form must stay closed while records are off");
  const allowBtn = root.querySelector("[data-ev-allow]");
  assert.ok(allowBtn);
  allowBtn.click();
  await flush();
  assert.equal(draftCalls, 1, "allowing evaluation opens the pending ?draft");
  assert.ok(root.querySelector("[data-ev-side]"), "draft side panel opened after permission granted");

  // 2) Cold start: 0 models and 0 comparable rounds disable dead dropdown tokens.
  const { root: coldRoot } = makeRoot(doc);
  mountEvaluation(host(coldRoot));
  await flush();
  const modelToken = coldRoot.querySelector('[data-ev-pick="model"]')!;
  const againstToken = coldRoot.querySelector('[data-ev-pick="against"]')!;
  const timesToken = coldRoot.querySelector('[data-ev-pick="times"]')!;
  assert.equal(modelToken.hasAttribute("disabled"), true);
  assert.equal(modelToken.hasAttribute("aria-haspopup"), false);
  assert.equal(modelToken.getAttribute("title"), translate("workbench.settings-evaluation.model-none-note"));
  assert.equal(againstToken.hasAttribute("disabled"), true);
  assert.equal(againstToken.hasAttribute("aria-haspopup"), false);
  assert.equal(againstToken.getAttribute("title"), translate("workbench.settings-evaluation.against-none-note"));
  assert.equal(timesToken.hasAttribute("disabled"), false);
  assert.equal(timesToken.getAttribute("aria-haspopup"), "menu");
  modelToken.click();
  assert.equal(doc.querySelector("[data-ev-menu]"), null);

  // 3) Unreported usage shows "–" and no-usage cost summary instead of "0".
  rounds = [sampleRound()];
  const { root: usageRoot, body: usageBody } = makeRoot(doc);
  mountEvaluation(host(usageRoot));
  await flush();
  const html = usageBody.innerHTML;
  assert.ok(html.includes(translate("workbench.settings-evaluation.cost-last-no-usage", { minutes: { kind: "number", number: 2, style: "decimal" } })));
  assert.match(html, /Average tokens per question<\/td><td class="ev-num">–<\/td>/);
  assert.match(html, /Share of input read from cache<\/td><td class="ev-num">–<\/td>/);

  // 4) Partial usage marks the reported subtotal as partial.
  rounds = [sampleRound({
    usage: { elapsed_ms: 120_000, timed_runs: 2, model_requests: 2, requests_without_usage: 1, input_tokens: 200, output_tokens: 100, cache_read_tokens: 40,
      matched_prompt_tokens: 200, matched_cache_read_tokens: 40, requests_without_cache_pair: 1 },
  } as Partial<EvaluationRoundView>)];
  const { root: partialRoot, body: partialBody } = makeRoot(doc);
  mountEvaluation(host(partialRoot));
  await flush();
  assert.ok(partialBody.innerHTML.includes(translate("workbench.assistant-side-context.coverage-mark", { mark: translate("workbench.assistant-side-context.partial") })));
  assert.deepEqual(toasts, []);
});

test("evaluation anchored menu delegates to installAnchoredMenu without leaking document pointerdown listeners", async () => {
  const { doc } = installDom("en");
  const { openMenu } = await import("../apps/workbench/src/browser/evaluation/question.js");
  const a1 = doc.createElement("button");
  const a2 = doc.createElement("button");
  doc.body.append(a1, a2);

  let closed1 = 0;
  let closed2 = 0;
  let redrawn = 0;
  let picked = "";

  openMenu(host(a1), [{ label: "One", chosen: true, choose: () => { picked = "one"; } }], () => { redrawn += 1; }, () => { closed1 += 1; });
  assert.equal(doc.listeners.count("pointerdown"), 0, "must not attach manual document pointerdown listener");
  const menu = doc.querySelector("[data-ev-menu]")!;
  assert.equal(menu.classList.contains("mw-anchored-menu"), true);
  assert.equal(menu.getAttribute("popover"), "auto");
  assert.equal(a1.getAttribute("popovertarget"), menu.id);
  assert.equal(menu.querySelector('[data-at="0"]')?.getAttribute("role"), "menuitemcheckbox");
  await flush();
  assert.equal(a1.getAttribute("aria-expanded"), "true");

  // Opening a second menu closes the first and invokes its closed callback.
  openMenu(host(a2), [{ label: "Two", note: "Second option", chosen: false, choose: () => { picked = "two"; } }], () => { redrawn += 1; }, () => { closed2 += 1; });
  assert.equal(closed1, 1);
  assert.equal(a1.hasAttribute("popovertarget"), false);
  const menu2 = doc.querySelector("[data-ev-menu]")!;
  assert.equal(a2.getAttribute("popovertarget"), menu2.id);

  // Opening the same anchor again toggles it closed instead of reopening.
  openMenu(host(a2), [{ label: "Two", chosen: false, choose: () => {} }], () => {}, () => {});
  assert.equal(closed2, 1);
  assert.equal(doc.querySelector("[data-ev-menu]"), null);

  // Choosing an option closes, redraws, and calls closed once.
  let closed3 = 0;
  openMenu(host(a1), [{ label: "Pick me", chosen: false, choose: () => { picked = "picked"; } }], () => { redrawn += 1; }, () => { closed3 += 1; });
  const item = doc.querySelector('[data-at="0"]')!;
  item.click();
  await flush();
  assert.equal(picked, "picked");
  assert.equal(redrawn, 1);
  assert.equal(closed3, 1);
  assert.equal(doc.querySelector("[data-ev-menu]"), null);
  assert.equal(a1.hasAttribute("popovertarget"), false);
});

for (const count of [2, 4]) test(`VUX-28: a menu's own arrow move happens once and unhandled keys still work (${count} items)`, async () => {
  const { doc } = installDom();
  const { openMenu } = await import("../apps/workbench/src/browser/evaluation/question.js");
  const { moveFocusByArrow } = await import("../apps/workbench/src/browser/assistant/stage.js");
  const button = document.createElement("button");
  document.body.append(button);
  const options = Array.from({ length: count }, (_, index) => ({
    label: String(index + 1), chosen: false, choose: () => assert.fail("moving focus must not choose an action"),
  }));
  openMenu(button, options, () => {});
  await flush();
  const menu = document.querySelector<HTMLElement>("[data-ev-menu]")!;
  const items = [...menu.querySelectorAll<HTMLElement>("[data-at]")];
  const key = (key: string) => {
    const event = new FakeEvent("keydown", { key, bubbles: true, cancelable: true });
    doc.activeElement!.dispatchEvent(event);
    return event;
  };
  assert.equal(document.activeElement, items[0]);
  key("ArrowDown");
  assert.equal(document.activeElement, items[1], "the default behavior moves one item");
  key("Home");
  // The Assistant moves focus on its own menu before the same key bubbles up to the shared document.
  menu.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (moveFocusByArrow(items, document.activeElement, event.key)) event.preventDefault();
    }
  });
  key("ArrowDown");
  assert.equal(document.activeElement?.getAttribute("data-at"), "1", "one step down");
  key("ArrowUp");
  assert.equal(document.activeElement, items[0]);
  key("End");
  assert.equal(document.activeElement, items.at(-1));
  key("ArrowDown");
  assert.equal(document.activeElement, items[0]);
  assert.equal(key("Escape").defaultPrevented, false, "Escape is left to the native popover");
  menu.hidePopover();
  await flush();
  assert.equal(document.activeElement, button);
});

test("evaluation form paginates beyond 20 earlier_rounds, stops on cursor cycles, validates empty paste, and catches file.text() errors", async () => {
  const { doc, translate } = installDom("en");
  const toasts: Array<{ error: unknown; fallback: string }> = [];
  const requestedBefore: string[] = [];
  let mode: "deep" | "cycle" = "deep";

  (globalThis as Record<string, unknown>).molisWorkRequest = Object.assign(
    async (path: string) => {
      if (path === "/api/evaluation/samples/draft") return { materials: [], capabilities: [], missing: [] };
      if (path === "/api/assistant/works/w1") return { rounds: [], earlier_rounds: "p1" };
      const match = path.match(/\?before=(.+)$/);
      if (match) {
        const cursor = decodeURIComponent(match[1]!);
        requestedBefore.push(cursor);
        if (mode === "cycle") return { rounds: [], earlier_rounds: cursor === "p1" ? "p2" : "p1" };
        const num = Number(cursor.slice(1));
        if (num < 25) return { rounds: [], earlier_rounds: `p${num + 1}` };
        return { rounds: [{ run_id: "run-deep", text: "Deep round", materials: [], started_at: "2026-12-01T00:00:00.000Z" }] };
      }
      throw new Error(`unexpected path: ${path}`);
    },
    { toast: (_target: unknown, error: unknown, fallback: string) => { toasts.push({ error, fallback }); } },
  );

  const { openForm } = await import("../apps/workbench/src/browser/evaluation/form.js");
  const root = doc.createElement("section");
  doc.body.append(root);

  // 1) Deep pagination (> 20 pages) succeeds.
  openForm(host(root), { mode: "from", draft: "personal:w1:run-deep" }, async () => {});
  await flush();
  assert.equal(requestedBefore.length, 25);
  assert.equal(root.querySelector("[data-ev-request]")?.value, "Deep round");

  // 2) Cursor cycle stops cleanly and reports round-gone instead of looping forever.
  mode = "cycle";
  requestedBefore.length = 0;
  openForm(host(root), { mode: "from", draft: "personal:w1:run-missing" }, async () => {});
  await flush();
  assert.equal(requestedBefore.length, 2);
  assert.equal(toasts.length, 1);
  assert.equal((toasts[0]!.error as Error).message, translate("workbench.settings-evaluation.round-gone"));

  // 3) Empty paste shows validation alert; valid paste adds the material.
  openForm(host(root), { mode: "write" }, async () => {});
  await flush();
  root.querySelector("[data-ev-add-material]")!.click();
  doc.querySelector('[data-at="0"]')!.click();
  root.querySelector("[data-ev-paste-add]")!.click();
  assert.equal(root.querySelector('[role="alert"]')?.textContent, translate("workbench.settings-evaluation.paste-required"));
  root.querySelector("[data-ev-paste-title]")!.value = "Notes";
  root.querySelector("[data-ev-paste-text]")!.value = "Body content";
  root.querySelector("[data-ev-paste-add]")!.click();
  assert.equal(root.querySelector('[role="alert"]'), null);
  assert.ok(root.innerHTML.includes("Notes"));

  // 4) file.text() rejection is caught and surfaced via toast.
  const fileFailure = new Error("disk unreadable");
  const create = doc.createElement.bind(doc);
  doc.createElement = tag => {
    const element = create(tag);
    if (tag === "input") {
      element.files = [{ name: "broken.txt", text: () => Promise.reject(fileFailure) }];
      // The person picks the file in the system's own window.
      element.click = () => { element.dispatchEvent(new FakeEvent("change")); };
    }
    return element;
  };
  root.querySelector("[data-ev-add-material]")!.click();
  doc.querySelector('[data-at="1"]')!.click();
  await flush();
  assert.equal(toasts.length, 2);
  assert.equal(toasts[1]!.error, fileFailure);
});
