import assert from "node:assert/strict";
import test from "node:test";
import { JUDGMENT_MODEL_SETTING as key, type ModelChoiceSetting } from "@molis-ai/molis-work-contracts/services/models";
import type { SettingLayerChange } from "@molis-ai/molis-work-contracts/platform/settings";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const option = (id: string) => id ? JSON.stringify(["fixture", id]) : "";
const model = (id: string): ModelChoiceSetting => id ? { provider_id: "fixture", model_id: id } : {};
type Change = SettingLayerChange<ModelChoiceSetting>;
type Write = { key: string; expected_revision: string; change: Change; recovery?: { previous: Change }; request_id: string };

function fixture(locale = "zh", initial = "a") {
  const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  let version = 1, stored = initial;
  const changeElsewhere = (id: string) => { stored = id; ++version; };
  const snapshot = () => ({ key, state: "ok", revision: String(version), value: model(stored) });
  const writes: Write[] = [];
  const toasts: string[] = [];
  let pageReads = 0, failPage = false, refuse = false, editing = false;
  let undo: (() => Promise<void>) | undefined;
  let beforeWrite: (() => void) | undefined, beforeRead: (() => Promise<void>) | undefined;
  const request = async (path: string, { body }: { body?: Write }) => {
    assert.equal(path, "/api/settings/model-preferences");
    if (!body) {
      const values = [snapshot()];
      await beforeRead?.();
      return { values };
    }
    assert.equal(body.key, key);
    writes.push(body);
    if (refuse) throw Error("refused");
    beforeWrite?.();
    const previous: Change = stored ? { set: model(stored) } : { inherit: true };
    if (body.recovery && JSON.stringify(body.recovery.previous) !== JSON.stringify(previous)) throw Error("changed");
    changeElsewhere("set" in body.change ? body.change.set.model_id ?? "" : "");
    return { values: [snapshot()], previous };
  };
  const handlers = new Map<string, (event: { target: object }) => void>();
  const channel = Object.assign(new EventTarget(), { postMessage() {} });
  class Button {
    textContent = "";
    disabled = false;
    dataset = {};
    private click?: () => void;
    closest() { return null; }
    addEventListener(name: string, run: () => void) { if (name === "click") this.click = run; }
    press() { if (!this.disabled) { this.click?.(); handlers.get("click")?.({ target: this }); } }
  }
  const makeSection = () => {
    const pick = {
      disabled: false, value: option(stored),
      options: ["", "a", "b", "c"].map(id => ({ value: option(id), defaultSelected: stored === id, dataset: {}, text: "Same label" })),
      get selectedOptions() { return this.options.filter(item => item.value === this.value); },
      closest(selector: string) { return selector === "[data-judgment-pick]" ? this : null; },
      dispatchEvent() {}, focus() {},
    };
    const error = {
      hidden: true, textContent: "", button: undefined as Button | undefined,
      replaceChildren(words: string, button?: Button) { this.textContent = words; this.button = button; },
    };
    return {
      pick, error, contains: () => false,
      querySelector(selector: string) {
        if (selector === "[data-judgment-key]:not([hidden])" && editing) return {};
        if (selector === "[data-judgment-error]") return error;
        if (selector === "[data-judgment-pick]") return pick;
        return null;
      },
      querySelectorAll: () => [pick],
      replaceWith(next: unknown) { section = next as typeof section; },
    };
  };
  let section = makeSection(), live = true;
  const box = {
    isConnected: true,
    querySelector: () => section,
    addEventListener(name: string, run: (event: { target: object }) => void) { handlers.set(name, run); },
  };
  const { bindJudgmentModel } = browserModule("settings/judgment-model", {
    Event, AbortController, crypto, t: { text }, document: { createElement: () => new Button() },
    window: { molisToast(message: string, opts: { undo?: () => Promise<void> }) { toasts.push(message); if (opts.undo) undo = opts.undo; } },
    molisWorkRequest: Object.assign(request, {
      token: () => "fixture",
      show(error: typeof section.error, problem: Error) { error.hidden = false; error.textContent = problem.message; },
    }),
  });
  bindJudgmentModel(box, async () => {
    ++pageReads;
    if (!live) return null;
    if (failPage) throw Error("offline");
    return editing ? null : { querySelector: makeSection };
  }, () => live, channel);
  const tick = () => new Promise<void>(resolve => setImmediate(resolve));
  return {
    text, writes, toasts, changeElsewhere, tick,
    get status() { return [stored, section.pick.value, pageReads, writes.length]; },
    get error() { return section.error; },
    set failPage(on: boolean) { failPage = on; },
    set refuse(on: boolean) { refuse = on; },
    set beforeWrite(run: () => void) { beforeWrite = run; },
    set beforeRead(run: () => Promise<void>) { beforeRead = run; },
    leave() { live = box.isConnected = false; },
    beginSetup() { editing = true; section.pick.value = "typesafe"; },
    changedInPeer() { channel.dispatchEvent(new MessageEvent("message", { data: key })); },
    takeBack() { assert.ok(undo); return undo(); },
    async choose(id: string) {
      assert.equal(section.pick.disabled, false);
      section.pick.value = option(id);
      handlers.get("change")!({ target: section.pick });
      await tick();
    },
  };
}

for (const later of [["c"], ["c", "b"]]) test("judgment undo leaves newer choices alone after " + later.join(" → "), async () => {
  const x = fixture();
  await x.choose("b");
  for (const id of later) x.changeElsewhere(id);
  await x.takeBack();
  assert.deepEqual(x.status, [later.at(-1), option(later.at(-1)!), 2, 1]);
});

test("judgment undo restores what the write actually replaced, even when another write won after the first read", async () => {
  const x = fixture();
  x.beforeWrite = () => { if (x.writes.length === 1) x.changeElsewhere("c"); };
  await x.choose("b");
  await x.takeBack();
  assert.deepEqual(x.status, ["c", option("c"), 2, 2]);
  assert.equal(x.writes[1]?.expected_revision, "3");
  assert.equal(x.writes[1]?.recovery && JSON.stringify(x.writes[1].recovery.previous), JSON.stringify({ set: model("b") }));
});

test("judgment undo restores the inherited setting, without pinning the old default", async () => {
  const x = fixture("zh", "");
  await x.choose("a");
  await x.takeBack();
  assert.deepEqual(x.status, ["", "", 2, 2]);
  assert.ok(x.writes[1] && "inherit" in x.writes[1].change);
});

test("a change during the undo write is preserved and not retried", async () => {
  const x = fixture();
  await x.choose("b");
  x.beforeWrite = () => x.changeElsewhere("c");
  await x.takeBack();
  assert.deepEqual(x.status, ["c", option("c"), 2, 2]);
});

test("leaving while the undo reads prevents another submission", async () => {
  const x = fixture();
  await x.choose("b");
  const gate = Promise.withResolvers<void>();
  x.beforeRead = () => gate.promise;
  const pending = x.takeBack();
  x.leave();
  gate.resolve();
  await pending;
  assert.deepEqual(x.status, ["b", option("b"), 1, 1]);
});

for (const locale of ["zh", "en", "ja"]) test("judgment stays saved after a page failure, retry reads only · " + locale, async () => {
  const x = fixture(locale);
  x.failPage = true;
  await x.choose("b");
  assert.deepEqual(x.status, ["b", option("b"), 1, 1]);
  assert.equal(x.error.hidden, false);
  assert.equal(x.error.textContent, x.text("workbench.connection-lines.judgment-saved-refresh-failed"));
  assert.equal(x.toasts[0], x.text("workbench.connection-lines.judgment-switched"));
  assert.ok(x.error.button);
  x.error.button.press();
  await x.tick();
  assert.deepEqual(x.status, ["b", option("b"), 2, 1]);
  x.failPage = false;
  x.error.button!.press();
  await x.tick();
  assert.deepEqual(x.status, ["b", option("b"), 3, 1]);
  assert.equal(x.error.hidden, true);
  await x.takeBack();
  assert.deepEqual(x.status, ["a", option("a"), 4, 2]);
});

test("a refused choice rolls back to the latest confirmed option even after a failed page read", async () => {
  const x = fixture();
  x.failPage = true;
  await x.choose("b");
  x.refuse = true;
  await x.choose("c");
  assert.deepEqual(x.status, ["b", option("b"), 1, 2]);
  assert.equal(x.error.textContent, "refused");
  assert.equal(x.toasts.length, 1);
});

test("an undo remains confirmed when only the redraw failed, and a double retry only reloads once", async () => {
  const x = fixture();
  await x.choose("b");
  x.failPage = true;
  await x.takeBack();
  assert.deepEqual(x.status, ["a", option("a"), 2, 2]);
  assert.equal(x.error.textContent, x.text("workbench.connection-lines.judgment-saved-refresh-failed"));
  x.failPage = false;
  const retry = x.error.button!;
  retry.press();
  retry.press();
  await x.tick();
  assert.deepEqual(x.status, ["a", option("a"), 3, 2]);
  assert.equal(x.error.hidden, true);
});

test("newer input and a repeat click do not let a delayed undo repaint, submit, or report over the new choice", async () => {
  const x = fixture();
  await x.choose("b");
  const gate = Promise.withResolvers<void>();
  x.beforeRead = () => gate.promise;
  const pending = x.takeBack();
  await x.takeBack();
  x.beforeRead = async () => {};
  await x.choose("c");
  gate.resolve();
  await pending;
  assert.deepEqual(x.status, ["c", option("c"), 2, 2]);
  assert.deepEqual(x.toasts, Array(2).fill(x.text("workbench.connection-lines.judgment-switched")));
});

test("a peer write during the undo check invalidates even a matching but late snapshot", async () => {
  const x = fixture();
  await x.choose("b");
  const gate = Promise.withResolvers<void>();
  x.beforeRead = () => gate.promise;
  const pending = x.takeBack();
  x.changeElsewhere("c");
  x.changeElsewhere("b");
  x.changedInPeer();
  gate.resolve();
  await pending;
  assert.deepEqual(x.status, ["b", option("b"), 2, 1]);
  assert.equal(x.toasts.at(-1), x.text("common.error.setting-undo-changed"));
});

test("a refused undo does not make two refresh attempts after a page error", async () => {
  const x = fixture();
  await x.choose("b");
  x.changeElsewhere("c");
  x.failPage = true;
  await x.takeBack();
  assert.deepEqual(x.status, ["c", option("b"), 2, 1]);
  assert.equal(x.toasts.at(-1), x.text("common.error.setting-undo-changed"));
});

test("a completed write still informs the owning panel while it is detached", async () => {
  const x = fixture();
  x.beforeWrite = () => x.leave();
  await x.choose("b");
  assert.deepEqual(x.status, ["b", option("b"), 1, 1]);
});

test("undo reads the current setting without moving a form already being edited", async () => {
  const x = fixture();
  await x.choose("b");
  x.beginSetup();
  await x.takeBack();
  assert.deepEqual(x.status, ["a", "typesafe", 2, 2]);
});
