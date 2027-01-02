import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserBundle } from "./fixtures/workbench-browser-module.js";

const record = (id: string) => ({
  subject: { kind: "file", id }, title: "Plans", brief: "Notes for " + id, keywords: ["2026, Q1"],
  state: "ready", excluded: false, error: null,
});
type Card = ReturnType<typeof record>;
type Selection = Card["subject"] & { source: string };

// The real side-panel card actions and keyword editor. Hold the replies separately from the selected file.
async function fixture(locale = "en", state = "ready") {
  const packs = [shippedPagePack("workbench", locale)];
  const pending = Promise.withResolvers<{ queued: number }>(), saving = Promise.withResolvers<void>();
  const sent: unknown[] = [], listeners = new Map<string, (event: unknown) => void | Promise<void>>();
  const status = { textContent: "", hidden: true, replaceChildren() { this.textContent = ""; } };
  const submit = { disabled: false }, keywords: { value: string }[] = [];
  const form = {
    isConnected: false,
    elements: { title: { value: "Plans" }, brief: { value: "Notes for A" } },
    querySelector: (selector: string) => selector === "[data-keyword-fields]" ? { append: (node: { value: string }) => keywords.push(node) }
      : selector === "[type=submit]" ? submit : status,
  };
  let markup = "";
  const box = {
    hidden: true, dataset: {} as Record<string, string>, cardRecord: undefined as Card | undefined,
    replaceChildren() { this.innerHTML = ""; },
    addEventListener(type: string, fn: (event: unknown) => void | Promise<void>) { listeners.set(type, fn); },
    set innerHTML(value: string) {
      markup = value;
      form.isConnected = value.includes("data-side-card-form");
      status.textContent = "";
      keywords.length = 0;
    },
    get innerHTML() { return markup; },
    querySelector: (selector: string) => selector === "[data-side-card-form]" ? (form.isConnected ? form : null)
      : selector === "[data-side-card-error]" ? status : selector === "input" ? { focus() {} } : null,
  };
  const { bindCard } = runInNewContext(
    pageTextScriptForPacks(locale, packs) + "\n" + browserBundle("browser/side-tools/files/card"), {
      document: { documentElement: { lang: locale }, createElement: () => ({ dataset: {}, setAttribute() {}, addEventListener() {} }) },
      molisWorkRequest: { show: (at: typeof status, error: Error) => { at.textContent = error.message; } },
    },
  ) as { bindCard(box: unknown, host: unknown): (kind: string, id: string, request: Selection) => Promise<void> };
  let current: Selection;
  const show = bindCard(box, {
    current: () => current,
    get: async () => {
      if (current.id === "unreadable") throw new Error("B unavailable");
      return { card: current.id === "empty" ? null : { ...record(current.id), state } };
    },
    post: async (path: string, body: { subject: Card["subject"] }) => {
      if (path === "/api/knowledge/organize") return pending.promise;
      assert.equal(path, "/api/knowledge/edit");
      sent.push(structuredClone(body));
      await saving.promise;
      return { ...record(body.subject.id), ...body };
    },
    stateText: (card: Card) => card.state, stateOf: () => undefined, paint() {},
  });
  const open = (id: string) => show("file", id, current = { source: "x", kind: "file", id });
  const click = (sideCard: string) => listeners.get("click")!({ target: { closest: () => ({ dataset: { sideCard } }) } });
  const save = () => listeners.get("submit")!({ target: form, preventDefault() {} });
  await open("A");
  click("organize");
  return { open, click, save, sent, box, status, form, keywords, pending, saving, text: pageTextForPacks(locale, packs) };
}

for (const id of ["B", "empty", "unreadable"]) test("an earlier card cannot replace the next preview: " + id, async () => {
  const view = await fixture();
  await view.open(id);
  view.pending.resolve({ queued: 1 });
  await setImmediate();
  if (id === "empty") assert.equal(view.box.hidden, true);
  else if (id === "unreadable") assert.equal(view.status.textContent, "B unavailable");
  else assert.ok(view.box.innerHTML.includes("Notes for B"));
  assert.ok(!view.box.innerHTML.includes("Notes for A"));
});

test("an earlier failure cannot replace the current card's read error", async () => {
  const view = await fixture();
  await view.open("unreadable");
  view.pending.reject(new Error("A unavailable"));
  await setImmediate();
  assert.equal(view.status.textContent, "B unavailable");
});

for (const language of ["zh", "en", "ja"]) test("only a queued card appears pending in " + language, async () => {
  const listed = await fixture(language, "listed");
  listed.pending.resolve({ queued: 0 });
  await setImmediate();
  assert.equal(listed.status.hidden, false);
  assert.equal(listed.status.textContent, listed.text("workbench.settings-page.nothing-organize"));
  assert.equal(listed.box.cardRecord?.state, "listed");

  const accepted = await fixture(language);
  accepted.pending.resolve({ queued: 1 });
  await setImmediate();
  assert.equal(accepted.box.cardRecord?.state, "pending");
  assert.equal(accepted.status.hidden, true);

  const moved = await fixture(language);
  await moved.open("B");
  moved.pending.resolve({ queued: 0 });
  await setImmediate();
  assert.equal(moved.status.hidden, true);
  assert.ok(moved.box.innerHTML.includes("Notes for B"));
});

for (const started of [false, true]) test("an organization reply preserves the open editor " + (started ? "during" : "before") + " save", async () => {
  const view = await fixture();
  view.click("edit");
  const brief = "原文  Draft\n次の週";
  view.form.elements.brief.value = brief;
  view.keywords[0]!.value = "2026, Q2";
  const sent = started ? view.save() : undefined;
  view.pending.resolve({ queued: 1 });
  await setImmediate();
  assert.equal(view.form.isConnected, true);
  assert.equal(view.form.elements.brief.value, brief);
  assert.equal(view.keywords[0]?.value, "2026, Q2");
  view.saving.resolve();
  await (started ? sent : view.save());
  assert.deepEqual(view.sent, [{ subject: record("A").subject, brief, keywords: ["2026, Q2"] }]);
  assert.equal(view.form.isConnected, false);
  assert.ok(view.box.innerHTML.includes(brief));
});
