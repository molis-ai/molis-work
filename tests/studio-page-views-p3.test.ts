import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import "./fixtures/studio-page-words.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { MiniElement } from "./fixtures/mini-element.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { renewalLost, type StudioFacts, type StudioStage } from "../horizontal/plugin-studio/src/browser/facts.js";
import type { StudioHost } from "../horizontal/plugin-studio/src/browser/page.js";
import { keptData } from "../horizontal/plugin-studio/src/browser/picked.js";
import { toolPane } from "../horizontal/plugin-studio/src/browser/tool.js";
import { headView, startView } from "../horizontal/plugin-studio/src/browser/views.js";
import { markLayer } from "../apps/workbench/src/browser/plugin-frame/mark-layer.js";
import zhPack from "../horizontal/plugin-studio/locales/zh.json" with { type: "json" };

// Batch 114-2 P3 (PR 1): Source-level tests for toolPane (#5, #6, #12), markLayer (#7A), views (#10, #13).
// Kept separate from tests/studio-page-p3.test.ts so no file mixes src/ and built @molis-ai/molis-work-plugin-studio imports.

installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] });
const joinList = (items: readonly string[]) => items.join(", ");
Object.assign(globalThis, { format: { date: String, number: String, list: Object.assign(joinList, { text: joinList }) } });
Object.defineProperty(MiniElement.prototype, "ownerDocument", { get: () => document });
const settle = async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise<void>(done => setImmediate(done)); };

const makeFacts = (stage: StudioStage) => ({
  draft: { build_uuid: "b", plugin_uuid: "p", title: "Expenses" },
  builds: [{ version: "1" }],
  installed: stage === "trial" || stage === "kept" ? { trial: stage === "trial", content: "c1" } : null,
  session: null, waits: null, resting: false, stopped: false,
}) as unknown as StudioFacts;

function stubDom(t: TestContext) {
  const held = ["document", "MutationObserver", "HTMLElement", "ResizeObserver", "MessageChannel", "getComputedStyle", "Path2D"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const observers: Array<() => void> = [];
  let active: MiniElement | null = null;
  const origFocus = MiniElement.prototype.focus;
  MiniElement.prototype.focus = function (this: MiniElement) { active = this; };
  const body = new MiniElement("body");
  Object.assign(globalThis, {
    HTMLElement: MiniElement,
    document: {
      body,
      createElement: (tag: string) => new MiniElement(tag),
      get activeElement() { return active; },
      set activeElement(el: MiniElement | null) { active = el; },
    },
    MutationObserver: class {
      constructor(private readonly cb: () => void) {}
      observe() { observers.push(this.cb); }
      disconnect() { const i = observers.indexOf(this.cb); if (i >= 0) observers.splice(i, 1); }
    },
    ResizeObserver: class { observe() {} disconnect() {} },
    MessageChannel: class { port1 = { onmessage: null as ((event: { data: unknown }) => void) | null, close() {} }; port2 = {}; },
    getComputedStyle: () => ({ backgroundColor: "#ffffff" }),
    Path2D: class {},
  });
  t.after(() => {
    MiniElement.prototype.focus = origFocus;
    for (const [name, was] of held) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  });
  return { observers, body, active: () => active, setActive: (el: MiniElement | null) => { active = el; } };
}

test("#5 #12 toolPane handles disabled official plugin, avoids streaming livelock on failed embed, distinguishes project-only/disabled/error, and retries via retryIfDown", async t => {
  const { observers } = stubDom(t);
  const kept = keptData({ read: async () => null, write: async () => {}, compareAndSwap: async () => true }, "b");

  // #5: official plugin disconnect clears 'changing' and calls trialChanged()
  {
    const root = new MiniElement("div"), head = new MiniElement("div");
    let refreshed = 0;
    const host = { view: { embed: () => ({ ready: Promise.resolve(), dispose() {}, mark: async () => null }) } } as unknown as StudioHost;
    const tool = toolPane(host, (async () => ({ spaces: [] })) as never, root as never, head as never, { build_uuid: "b", kept, trialChanged: () => { refreshed += 1; }, tried() {} });
    await tool.open(false);
    await tool.show(makeFacts("kept"), "kept", null);
    await settle();
    assert.equal(observers.length, 1);
    observers.splice(0).forEach(cb => cb());
    await settle();
    assert.ok(!root.textContent.includes("[plugin-builder.page.tool.changing]"), "official plugin disconnect must not show changing");
    assert.equal(refreshed, 1, "official plugin disconnect triggers refresh");
    tool.close(true);
  }

  // #12 + streaming livelock regression (I1) + retryIfDown
  {
    const root = new MiniElement("div"), head = new MiniElement("div");
    let embedShouldFail = true, embedCalls = 0, spacesCalls = 0;
    let spacesGate = Promise.withResolvers<{ spaces: Array<{ space: string; name: string; uses: []; has?: true }> }>();
    const call = async (action: string) => {
      if (action === "spaces.list") { spacesCalls += 1; return spacesGate.promise; }
      return {};
    };
    const host = {
      view: {
        embed: () => {
          embedCalls += 1;
          return { ready: embedShouldFail ? Promise.reject(new Error("not here")) : Promise.resolve(), dispose() {}, mark: async () => null };
        },
      },
    } as unknown as StudioHost;
    const tool = toolPane(host, call as never, root as never, head as never, { build_uuid: "b", kept, trialChanged() {}, tried() {} });
    await tool.open(false);
    const showing = tool.show(makeFacts("kept"), "kept", null);
    await settle();
    assert.equal(spacesCalls, 1, "embed failed and queried spaces.list once");
    // Simulate streaming paint() frames while spaces.list is still pending: must NOT restart embed/spaces.list
    await tool.show(makeFacts("kept"), "kept", null);
    await tool.show(makeFacts("kept"), "kept", null);
    assert.equal(embedCalls, 1, "streaming frames must not livelock embed while spaces.list is pending");
    assert.equal(spacesCalls, 1, "streaming frames must not livelock spaces.list");

    // Resolve spaces.list: enabled only in a project (not My Workbench)
    spacesGate.resolve({ spaces: [{ space: PERSONAL_SPACE_PROJECT_ID, name: "My Workbench", uses: [] }, { space: "proj-1", name: "Trip", uses: [], has: true }] });
    await showing;
    await settle();
    assert.ok(root.textContent.includes("[plugin-builder.page.tool.in-projects]"), "shows project-only message");
    assert.ok(!root.textContent.includes("[plugin-builder.page.tool.elsewhere]"), "does not claim installed in My Workbench");
    assert.equal(root.querySelector("[data-act=open-plugin]"), null, "does not show Open plugin button");

    // Disabled everywhere
    spacesGate = Promise.withResolvers();
    spacesGate.resolve({ spaces: [{ space: PERSONAL_SPACE_PROJECT_ID, name: "My Workbench", uses: [] }] });
    tool.again();
    await tool.show(makeFacts("kept"), "kept", null);
    await settle();
    assert.ok(root.textContent.includes("[plugin-builder.page.tool.disabled]"), "shows disabled message");
    assert.ok(root.querySelector("[data-act=tool-again]"), "offers Retry on disabled card");

    // spaces.list fails -> cannot-show + Retry
    spacesGate = Promise.withResolvers();
    spacesGate.reject(new Error("unavailable"));
    tool.again();
    await tool.show(makeFacts("kept"), "kept", null);
    await settle();
    assert.ok(root.textContent.includes("[plugin-builder.page.tool.cannot-show]"), "falls back to cannot-show on spaces.list error");
    assert.ok(root.querySelector("[data-act=tool-again]"), "offers Retry on spaces.list error");

    // Returning from Settings after re-enabling: retryIfDown() clears cached failed state so show() embeds again
    embedShouldFail = false;
    tool.retryIfDown();
    const beforeRetry = embedCalls;
    await tool.show(makeFacts("kept"), "kept", null);
    await settle();
    assert.equal(embedCalls, beforeRetry + 1, "retryIfDown triggers a fresh embed attempt");
    tool.close(true);
  }
});

test("#6 toolPane idle vs working sandbox start failure, busy flipping mid-flight, and Retry", async t => {
  stubDom(t);
  const root = new MiniElement("div"), head = new MiniElement("div");
  const kept = keptData({ read: async () => null, write: async () => {}, compareAndSwap: async () => true }, "b");
  let previewCalls = 0;
  let gate = Promise.withResolvers<unknown>();
  const call = async (action: string) => {
    if (action === "sandbox.preview") { previewCalls += 1; return gate.promise; }
    return { spaces: [] };
  };
  const host = { view: { embed: () => ({ ready: Promise.resolve(), dispose() {}, mark: async () => null }) } } as unknown as StudioHost;
  const tool = toolPane(host, call as never, root as never, head as never, { build_uuid: "b", kept, trialChanged() {}, tried() {} });
  await tool.open(false);

  // Start preview while busy=true, then agent goes idle (busy=false) BEFORE sandbox.preview resolves
  const first = tool.show(makeFacts("ready"), "ready", null, true);
  await settle();
  await tool.show(makeFacts("ready"), "ready", null, false);
  gate.resolve({ ok: false, problems: [{ code: "start-failed", text: "boom" }], version: "1", has_client: false, actions: [], views: [] });
  await first;
  await settle();
  assert.ok(root.textContent.includes("[plugin-builder.page.tool.cannot-start-idle]"), "uses current idle state even when busy flipped during sandbox.preview");
  assert.ok(root.querySelector("[data-act=tool-again]"), "offers Retry button");

  // Retry while busy=true -> shows working copy, then busy flips true -> false -> updates card to idle copy
  gate = Promise.withResolvers();
  gate.resolve({ ok: false, problems: [{ code: "start-failed", text: "boom" }], version: "1", has_client: false, actions: [], views: [] });
  tool.again();
  await tool.show(makeFacts("ready"), "ready", null, true);
  await settle();
  assert.equal(previewCalls, 2);
  assert.ok(root.textContent.includes("[plugin-builder.page.tool.cannot-start]"), "shows automatic replacement copy while working");
  assert.ok(root.querySelector("[data-act=tool-again]"), "offers Retry while working too");
  await tool.show(makeFacts("ready"), "ready", null, false);
  await settle();
  assert.ok(root.textContent.includes("[plugin-builder.page.tool.cannot-start-idle]"), "flips to idle copy when team stops working");
  tool.close(true);
});

test("#7A markLayer restores focus on Escape and inert Done-then-fail, and normalizes drawSketch failures", async t => {
  const dom = stubDom(t);
  const prior = new MiniElement("iframe");
  Object.defineProperty(prior, "isConnected", { get: () => true, configurable: true });
  dom.setActive(prior);

  // Escape restores prior focus
  {
    const over = new MiniElement("div");
    const frame = Object.assign(new MiniElement("iframe"), { clientWidth: 400, clientHeight: 300, contentWindow: { postMessage() {} } });
    const pending = markLayer(over as never, frame as never, "part", "Studio", new AbortController().signal);
    const layer = over.querySelector(".mw-pointing")!;
    assert.equal(dom.active(), layer, "layer took focus");
    layer.dispatchEvent({ type: "keydown", key: "Escape" });
    assert.equal(await pending, null);
    assert.equal(dom.active(), prior, "Escape restores focus to prior element");
  }

  // Drawing Done sets layer.inert=true (blurring to body) and drawSketch failure normalizes to workbench.plugin-frame.mark.unseen + restores focus
  {
    const over = new MiniElement("div");
    const frame = Object.assign(new MiniElement("iframe"), {
      clientWidth: 400, clientHeight: 300,
      contentWindow: {
        postMessage(_msg: unknown, _origin: string, ports: Array<{ onmessage?: ((e: { data: unknown }) => void) | null }>) {
          // Answer with a valid sketch so drawSketch runs (and fails on MiniElement canvas without getContext)
          setImmediate(() => ports[0]?.onmessage?.({ data: { width: 400, height: 300, shapes: [], parts: [] } }));
        },
      },
    });
    // Wire MessageChannel so port2 passes through to port1.onmessage
    globalThis.MessageChannel = class {
      port1 = { onmessage: null as ((e: { data: unknown }) => void) | null, close() {} };
      get port2() { return this.port1; }
    } as never;
    dom.setActive(prior);
    const pending = markLayer(over as never, frame as never, "drawing", "Studio", new AbortController().signal);
    const layer = over.querySelector(".mw-pointing")!;
    const doneBtn = layer.querySelector('[data-mark="done"]')!;
    doneBtn.disabled = false;
    // Clicking Done sets layer.inert = true; simulate browser blurring activeElement to document.body
    doneBtn.addEventListener("click", () => { dom.setActive(dom.body); });
    doneBtn.click();
    await assert.rejects(pending, (error: Error) => {
      assert.equal(error.message, "This page can’t be read right now. Open it again and try once more.", "raw drawSketch errors normalize to localized platform message");
      return true;
    });
    assert.equal(dom.active(), prior, "Done-then-fail restores focus to prior element even after layer.inert blurred to body");
  }
});

test("#10 lost trial renewal hides Trial active lead and Make permanent button, and clears once current:true", () => {
  const base = {
    draft: { build_uuid: "b", plugin_uuid: "p", title: "Expenses", created_at: "", updated_at: "" },
    installed: { trial: true, content: "c1", current: false, version: null, renewal: { state: "kept", reason: "Could not restore", lost: true }, found: null, tables_waiting: 0, tables_replacing: [], tables_untaken: [] },
    session: null, waits: null, resting: false, stopped: false,
    plan: { plan: null, chosen: {}, choose_again: false },
    qa: { version: "2", look: null, drawn: [], requirements: [] },
    builds: [{ kept_id: 2, version: "2", created_at: "", words: null, own: true, views: [], actions: [] }],
    uses: null,
  } as unknown as StudioFacts;
  assert.equal(renewalLost(base), true);
  const html = headView(base, {
    change: { stays: false, trying: false, shown: new Set() },
    stage: "trial", onTrial: null, working: false, busy: null, stopped: null, now: "", drawing: false,
    picking: { later: new Set(), rules: {} },
  });
  assert.ok(html.includes("[plugin-builder.page.update.lost]"), "shows lost renewal explanation");
  assert.ok(!html.includes("[plugin-builder.page.trial.title]"), "must not claim trial is active");
  assert.ok(!html.includes("[plugin-builder.page.trial.note]"), "must not show trial active note");
  assert.ok(!html.includes('data-act="keep"'), "must not offer Make permanent while previous version is lost");

  // Once the user manually installs that build via swap, current becomes true and renewalLost clears
  const swapped = { ...base, installed: { ...base.installed!, current: true } } as StudioFacts;
  assert.equal(renewalLost(swapped), false);
});

test("#13 startView renders a single list with neutral heading and kept marker in the left column", () => {
  const heldT = Object.getOwnPropertyDescriptor(globalThis, "t")!;
  const read = (key: string) => zhPack.messages[key as keyof typeof zhPack.messages] ?? `[${key}]`;
  Object.assign(globalThis, { t: Object.assign(read, { text: read }) });
  try {
    const html = startView([
      { build_uuid: "d1", plugin_uuid: "p1", title: "Drafting", created_at: "2027-01-02T10:00:00Z", updated_at: "2027-01-02T10:00:00Z" },
      { build_uuid: "d2", plugin_uuid: "p2", title: "Official", created_at: "2027-01-02T11:00:00Z", updated_at: "2027-01-02T11:00:00Z", kept: true },
    ], false);
    assert.equal(html.match(/<section class="as-drafts">/gu)?.length, 1, "keeps a single list section");
    assert.ok(html.includes(`<h2>${zhPack.messages["plugin-builder.page.start.list"]}</h2>`), "uses neutral heading");
    assert.ok(html.includes("已转正式"), "marks promoted official draft in left column");
  } finally {
    Object.defineProperty(globalThis, "t", heldT);
  }
});
