import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { runInThisContext } from "node:vm";
import "./fixtures/studio-page-words.js";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  AGENT_STUDIO_CLIENT_FACTORY_SCRIPT,
  PLUGIN_STUDIO_AGENT,
  PLUGIN_STUDIO_HOME_TABLES,
  PLUGIN_STUDIO_PERMISSIONS,
  pluginStudioActionProvider,
  renderAgentStudio,
} from "@molis-ai/molis-work-plugin-studio";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { MiniElement } from "./fixtures/mini-element.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import enPack from "../horizontal/plugin-studio/locales/en.json" with { type: "json" };

// Batch 114-2 P3 (PR 1): Built Studio client + actions behavioral regressions (#1-#4, #7B, #8, #13, #14).
// Source-level view/tool/mark-layer tests live in tests/studio-page-views-p3.test.ts (no mixed src/dist imports).

installTextForTest({ locale: "en", packs: [] });
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);
const joinList = (items: readonly string[]) => items.join(", ");
Object.assign(globalThis, { format: { date: String, number: String, list: Object.assign(joinList, { text: joinList }) } });
Object.defineProperty(MiniElement.prototype, "ownerDocument", { get: () => document });
const settle = async () => { for (let turn = 0; turn < 14; turn += 1) await new Promise<void>(done => setImmediate(done)); };

interface FakeComposer {
  adapter: { read(signal?: AbortSignal): Promise<string>; write(text: string): Promise<void>; sent?(): Promise<void> };
  submit: (submission: { text: string; materials: readonly unknown[]; request_id: string }) => Promise<unknown>;
  attachments?: { upload(file: File): Promise<{ state: string; ref: string; title: string }>; release?(ref: string): void };
  newDraftOnSend?: { checking: string; restore: string; returnToDraft: string };
  readyGate: ReturnType<typeof Promise.withResolvers<void>>;
  root: MiniElement;
  inserted: string[];
  attached: File[];
  focused: number;
  destroyed: boolean;
  held: string | null;
}

function studioWorld(t: TestContext, { deferredReady = false }: { deferredReady?: boolean } = {}) {
  const held = ["document", "window", "matchMedia", "MutationObserver", "ResizeObserver", "molisWorkRequest", "molisComposer", "HTMLElement", "HTMLTextAreaElement", "Event"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  class Watches { observe() {} disconnect() {} }
  let active: MiniElement | null = null;
  let docHasFocus = true;
  const origFocus = MiniElement.prototype.focus;
  MiniElement.prototype.focus = function (this: MiniElement) { active = this; };
  const doc = {
    body: new MiniElement("body"),
    createElement: (tag: string) => new MiniElement(tag),
    get activeElement() { return active; },
    set activeElement(el: MiniElement | null) { active = el; },
    hasFocus: () => docHasFocus,
    addEventListener() {},
    removeEventListener() {},
  };
  const toasts: Array<{ error: unknown; fallback?: string; steps?: { retry?: () => void } }> = [];
  const composers: FakeComposer[] = [];
  Object.assign(globalThis, {
    document: doc,
    window: globalThis,
    HTMLElement: MiniElement,
    HTMLTextAreaElement: MiniElement,
    matchMedia: () => ({ matches: true }),
    MutationObserver: Watches,
    ResizeObserver: Watches,
    molisWorkRequest: {
      show: (_at: unknown, error: unknown, fallback?: string, options?: { steps?: { retry?: () => void } }) => { toasts.push({ error, fallback, steps: options?.steps }); },
      toast: (_at: unknown, error: unknown, fallback?: string, options?: { steps?: { retry?: () => void } }) => { toasts.push({ error, fallback, steps: options?.steps }); },
    },
    molisComposer: (rootEl: MiniElement, options: { draft?: { adapter: FakeComposer["adapter"] }; submit: FakeComposer["submit"]; attachments?: FakeComposer["attachments"]; newDraftOnSend?: FakeComposer["newDraftOnSend"] }) => {
      const readyGate = Promise.withResolvers<void>();
      if (!deferredReady) readyGate.resolve();
      const one: FakeComposer = {
        adapter: options.draft!.adapter, submit: options.submit, attachments: options.attachments,
        newDraftOnSend: options.newDraftOnSend, readyGate, root: rootEl,
        inserted: [], attached: [], focused: 0, destroyed: false, held: null,
      };
      composers.push(one);
      return {
        ready: () => readyGate.promise,
        setRunning() {},
        hold(reason: string | null) { one.held = reason; },
        refresh() {},
        focus() { one.focused += 1; },
        insert(text: string) { one.inserted.push(text); },
        attach(files: readonly File[]) { one.attached.push(...files); },
        materials: () => [],
        files: () => [],
        destroy() { one.destroyed = true; },
      };
    },
  });
  t.after(() => {
    MiniElement.prototype.focus = origFocus;
    for (const [name, was] of held) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  });

  const draft = { build_uuid: "b", plugin_uuid: "p", title: "Expenses", created_at: "2027-01-01T00:00:00Z", updated_at: "2027-01-01T00:00:00Z" };
  const shelf = new Map<string, string>();
  const h = {
    draft,
    shelf,
    toasts,
    composers,
    calls: [] as Array<{ action: string; input: Record<string, unknown> }>,
    overrides: new Map<string, (input: Record<string, unknown>) => unknown>(),
    installed: null as Record<string, unknown> | null,
    plan: { plan: null as unknown, chosen: {}, choose_again: false },
    qa: { version: "1", look: null, drawn: [] as string[], requirements: [] as unknown[] },
    packageInstall: async (_place: unknown, _target: unknown) => ({ status: "cancelled" }),
    markResult: async (_way: string): Promise<unknown> => null,
    active: () => active,
    setActive: (el: MiniElement | null) => { active = el; },
    setHasFocus: (v: boolean) => { docHasFocus = v; },
    stands: [] as string[],
  };
  let created = 0;
  const defaults: Record<string, (input: Record<string, unknown>) => unknown> = {
    "drafts.list": () => ({ drafts: [draft] }),
    "drafts.create": () => { const n = ++created; return { draft: { ...draft, build_uuid: `b-new-${n}`, plugin_uuid: `p-new-${n}` } }; },
    "drafts.get": ({ build_uuid }) => ({ draft: String(build_uuid).startsWith("b-new-") ? { ...draft, build_uuid: String(build_uuid), plugin_uuid: `p-${build_uuid}` } : draft, installed: h.installed }),
    "session.get": () => ({ session: null, waits: null, resting: false, stopped: false }),
    "session.send": () => ({ session_id: "s1", run_id: "r1" }),
    "plan.get": () => h.plan,
    "requirements.get": () => h.qa,
    "builds.list": () => ({ builds: [{ kept_id: 1, version: "1", created_at: "2027-01-01T00:00:00Z", words: null, own: true, views: [], actions: [] }] }),
    "earlier.get": () => ({ earlier: null, follow: [] }),
    "uses.read": () => ({ from: "package", uses: [], made: { pages: ["Main"], does: ["Track"] }, offers: [] }),
    package: () => ({ bundle: {} }),
    "tables.move": () => ({ sheets: [] }),
    "files.attach": () => ({ attachment: { ref: { subject: { kind: "attachment", id: "a1" }, pin: { mode: "current" } } } }),
    "files.read": () => ({ files: [{ path: "src/index.ts", bytes: 10 }], text: "export default {};" }),
    "qa.person": () => h.qa,
    "sandbox.preview": () => ({ ok: true, problems: [], version: "1", has_client: true, preview_url: "/start", actions: [], views: [] }),
    "spaces.list": () => ({ spaces: [{ space: PERSONAL_SPACE_PROJECT_ID, name: "Mine", uses: [], has: true }] }),
    "spaces.try": ({ space }) => ({ ok: true, problems: [], version: "1", has_client: true, preview_url: `/${space}`, actions: [], views: [], beside: [] }),
  };
  const drafts = {
    read: async (key: string) => shelf.get(key) ?? null,
    write: async (key: string, value: string | null) => { if (value === null) shelf.delete(key); else shelf.set(key, value); },
    compareAndSwap: async (key: string, expected: string | null, value: string | null) => { const is = (shelf.get(key) ?? null) === expected; if (is) await drafts.write(key, value); return is; },
  };
  const load = async () => {
    const root = new MiniElement("body"), life = new AbortController(), ends: (() => void)[] = [];
    root.innerHTML = renderAgentStudio();
    const shown = new Set<string>();
    let onRefresh: () => unknown = () => undefined;
    const host = {
      root, drafts, interaction: {}, openPlugin() {}, showToast() {}, confirm: async () => true,
      packageInstall: (place: unknown, target: unknown) => h.packageInstall(place, target),
      scope: { signal: life.signal, alive: true, visible: true, own: (end: () => void) => { ends.push(end); }, whenVisible: (run: () => void) => { run(); }, frame: (run: () => void) => { setImmediate(run); }, listen() {} },
      onRefresh: (run: () => unknown) => { onRefresh = run; return () => undefined; },
      receipts: { line: () => null, release() {} },
      runs: { follow: () => () => undefined },
      boards: { follow: () => () => undefined },
      invokeAction: async ({ capability_id }: { capability_id: string }, input: Record<string, unknown>) => {
        const action = capability_id.replace("plugin_builder.", "");
        h.calls.push({ action, input });
        const handler = h.overrides.get(action) ?? defaults[action];
        if (!handler) throw new Error(`unexpected ${action}`);
        return handler(input);
      },
      view: {
        embed: (_place: MiniElement, target: { sandbox?: string; surface?: string }) => {
          const at = target.sandbox ?? `plugin ${target.surface}`;
          shown.add(at);
          h.stands = [...shown];
          return { ready: Promise.resolve(), dispose() { shown.delete(at); h.stands = [...shown]; }, mark: (way: string) => h.markResult(way) };
        },
      },
    };
    (runInThisContext(`(${AGENT_STUDIO_CLIENT_FACTORY_SCRIPT.replace(/;\s*$/u, "")})`) as (host: unknown) => void)(host);
    await settle();
    return {
      root,
      studio: () => root.querySelector("[data-agent-studio]")!,
      refresh: async () => { onRefresh(); await settle(); },
      press: async (selector: string) => {
        const button = root.querySelector(selector);
        assert.ok(button, `${selector} should exist`);
        active = button;
        button.click();
        await settle();
      },
      gone: () => { life.abort(); for (const end of ends) end(); },
    };
  };
  return Object.assign(h, { load });
}

test("#1 retry on failed openDraft re-opens the draft and preserves reload space-copy restoration", async t => {
  const h = studioWorld(t);
  h.installed = { trial: false, content: "c1", current: true, version: "1", renewal: null, found: null, tables_waiting: 0, tables_replacing: [], tables_untaken: [] };
  // Simulate a page reload while a space copy ("trip") was open and persisted.
  h.shelf.set("studio-open", "b");
  h.shelf.set("studio-data:b", JSON.stringify({ kind: "space", space: "trip", name: "Trip" }));
  h.overrides.set("spaces.list", () => ({ spaces: [{ space: "trip", name: "Trip", uses: [], stands: true }, { space: PERSONAL_SPACE_PROJECT_ID, name: "Mine", uses: [], has: true }] }));
  let failOnce = true;
  h.overrides.set("drafts.get", () => {
    if (failOnce) { failOnce = false; throw Object.assign(new Error("Host busy"), { recovery: "retry", status: 503 }); }
    return { draft: h.draft, installed: h.installed };
  });

  const page = await h.load();
  assert.equal(page.root.querySelector("[data-studio-start]")!.hidden, false, "fell back to start page");
  assert.equal(h.toasts.length, 1);
  assert.equal(typeof h.toasts[0]!.steps?.retry, "function");
  h.toasts[0]!.steps!.retry!();
  await settle();
  assert.equal(page.root.querySelector("[data-studio-work]")!.hidden, false, "retry should re-open the failed draft");
  assert.deepEqual(h.stands, ["/trip"], "retry after reload preserves again=true and restores the space copy instead of switching to real data");
  page.gone();
});

test("#2 start-to-draft composer handoff handles newDraftOnSend, incremental flush, deferred ready extraFiles, unknown recovery, and fresh start slot", async t => {
  const h = studioWorld(t, { deferredReady: true }), page = await h.load();
  const start1 = h.composers.at(-1)!;
  assert.ok(start1.newDraftOnSend, "start composer uses newDraftOnSend so typing after Send never concatenates onto the sent first sentence");
  start1.readyGate.resolve();

  // Case A: typing during submit ("foo"), adding an extra file, then incremental flush ("foo bar") on unmount after draft read() already loaded "foo"
  const gate = Promise.withResolvers<void>();
  h.overrides.set("session.send", async () => { await gate.promise; return { session_id: "s1", run_id: "r1" }; });
  const sending = start1.submit({ text: "First message", materials: [], request_id: "req-1" });
  await settle();
  await start1.adapter.write("foo");
  const extra = new File(["csv"], "extra.csv", { type: "text/csv" });
  await start1.attachments!.upload(extra);
  gate.resolve();
  assert.deepEqual(await sending, { state: "sent" });
  await settle();
  await new Promise(resolve => setTimeout(resolve, 20));
  await settle();

  const draft1 = h.composers.at(-1)!;
  assert.notEqual(draft1, start1, "switched to the newly created draft composer");
  assert.deepEqual(draft1.attached, [], "extraFiles must wait for composer.ready() so remote bridge does not drop composer-attach");
  assert.equal(await draft1.adapter.read(), "foo", "initial carried text is read by the new draft");
  const field1 = draft1.root.querySelector(".mw-composer__input")!;
  field1.value = "foo";
  // Simulate parent composer release() flushing newer incremental text "foo bar" after draft1.read() completed
  await start1.adapter.write("foo bar");
  assert.equal(h.shelf.get("studio-say:start") ?? null, null, "start draft is cleared");
  draft1.readyGate.resolve();
  await settle();
  assert.deepEqual(draft1.attached, [extra], "extraFiles attaches once composer.ready() resolves");
  assert.equal(field1.value, "foo bar", "incremental flush replaces field text without duplicating or dropping suffix");
  assert.ok(draft1.focused >= 1, "draft composer receives focus when carried text arrives");

  // Returning to Start must use a fresh adapter so no parked ghost attachments reappear on Start
  await page.press("[data-act=home]");
  const start2 = h.composers.at(-1)!;
  assert.notEqual(start2.adapter, start1.adapter, "returning to Start allocates a fresh start draft adapter");
  start2.readyGate.resolve();

  // Case B: normal send without extra typing + post-sent <500ms flush still refocuses
  h.overrides.delete("session.send");
  assert.deepEqual(await start2.submit({ text: "Second draft", materials: [], request_id: "req-2" }), { state: "sent" });
  await start2.adapter.sent?.();
  await settle();
  await new Promise(resolve => setTimeout(resolve, 20));
  await settle();
  const draft2 = h.composers.at(-1)!;
  assert.equal(await draft2.adapter.read(), "", "normal send without extra typing leaves new draft empty");
  draft2.readyGate.resolve();
  await settle();
  assert.equal(draft2.focused, 0, "no forced focus when nothing was carried");
  await start2.adapter.write("Typed right after send");
  await settle();
  assert.equal(draft2.root.querySelector(".mw-composer__input")!.value, "Typed right after send");
  assert.ok(draft2.focused >= 1, "late <500ms post-sent flush still focuses the new draft composer");

  // Case C: unknown -> user edits while unknown -> check() resolves "sent" -> carries edits
  await page.press("[data-act=home]");
  const start3 = h.composers.at(-1)!;
  start3.readyGate.resolve();
  h.overrides.set("session.send", () => { throw Object.assign(new Error("timeout"), { status: 504 }); });
  h.overrides.set("session.get", () => ({ session: { session: { runtime_id: "prologue", session_id: "s3" }, title: "", runs: [], latest_run: { ref: { session_id: "s3", run_id: "r3" }, phase: "completed", ended_at: "2027-01-01T00:00:00Z", frozen: { text_materials: [] }, original_input: { ref: { input_id: "req-3" }, text: "Third draft", written_by: "person" }, awaiting_input: [], turns: [], activity: [] } }, waits: null, resting: false, stopped: false }));
  const unknownOutcome = await start3.submit({ text: "Third draft", materials: [], request_id: "req-3" }) as { state: string; check(): Promise<string> };
  assert.equal(unknownOutcome.state, "unknown");
  await start3.adapter.write("Edited during unknown");
  assert.equal(await unknownOutcome.check(), "sent");
  await settle();
  await new Promise(resolve => setTimeout(resolve, 20));
  await settle();
  assert.equal(page.root.querySelector("[data-studio-work]")!.hidden, false, "opened newly confirmed draft");
  const draft3 = h.composers.at(-1)!;
  assert.notEqual(draft3, start3, "switched to draft3 composer");
  assert.equal(await draft3.adapter.read(), "Edited during unknown", "edits written while send was unknown transfer once confirmed sent");
  assert.equal(h.shelf.get("studio-say:start") ?? null, null, "start draft cleared after unknown confirmation");
  page.gone();
});

test("#3 clicking multiple 'needs your confirmation' items rapidly sends each item with per-row loading feedback", async t => {
  const h = studioWorld(t);
  h.installed = { trial: true, content: "c1", current: true, version: "1", renewal: null, found: null, tables_waiting: 0, tables_replacing: [], tables_untaken: [] };
  h.qa = {
    version: "1", look: null, drawn: [],
    requirements: [
      { requirement_id: "r1", via: "person", where: "Its page", keeps: "plugin", statement: "First check", expected: "Check A", result: "unverifiable" },
      { requirement_id: "r2", via: "person", where: "Its page", keeps: "plugin", statement: "Second check", expected: "Check B", result: "unverifiable" },
    ],
  };
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  h.overrides.set("qa.person", async input => {
    const id = String(input.requirement_id);
    const gate = Promise.withResolvers<void>();
    gates.set(id, gate);
    await gate.promise;
    return h.qa;
  });
  const page = await h.load();
  await page.press("[data-act=open]");
  const findSeen = (root: MiniElement, prefix: string) => root.querySelectorAll("[data-act=seen]").find(one => one.dataset.value?.startsWith(prefix));
  const btn1 = findSeen(page.root, "r1 right ");
  const btn2 = findSeen(page.root, "r2 right ");
  assert.ok(btn1 && btn2, "both confirmation buttons should be rendered");
  btn1.click();
  await settle();
  const btn1Loading = findSeen(page.root, "r1 right ");
  const btn1Sibling = findSeen(page.root, "r1 wrong ");
  assert.ok(btn1Loading?.disabled && btn1Loading.querySelector('[data-slot="button-loading-indicator"]'), "first item shows loading state while saving");
  assert.equal(btn1Sibling?.disabled, true, "sibling button on the saving row is disabled");
  const btn2Now = findSeen(page.root, "r2 right ")!;
  assert.equal(btn2Now.disabled, false, "other rows remain clickable");
  btn2Now.click();
  await settle();
  assert.deepEqual([...gates.keys()], ["r1", "r2"], "second item click must not be silently dropped while first is saving");
  for (const gate of gates.values()) gate.resolve();
  await settle();
  page.gone();
});

test("#4 pressing 'Back to tool' or switching files ignores stale in-flight files.read responses", async t => {
  const h = studioWorld(t), page = await h.load();
  await page.press("[data-act=open]");
  let callNum = 0;
  const secondFile = Promise.withResolvers<unknown>();
  h.overrides.set("files.read", () => {
    callNum += 1;
    if (callNum === 1) return { files: [{ path: "src/index.ts", bytes: 10 }, { path: "src/client.ts", bytes: 20 }] };
    return secondFile.promise;
  });
  await page.press("#as-more [data-act=code]");
  assert.ok(page.root.querySelector("[data-code]"), "code view opened");
  await page.press("[data-act=tool]");
  assert.equal(page.root.querySelector("[data-code]"), null, "code view closed");
  secondFile.resolve({ files: [{ path: "src/index.ts", bytes: 10 }], text: "late content" });
  await settle();
  assert.equal(page.root.querySelector("[data-code]"), null, "late files.read must not pop code view back open");

  // Rapid file switch client.ts -> index.ts ignores late client.ts
  const files = [{ path: "src/index.ts", bytes: 10 }, { path: "src/client.ts", bytes: 20 }];
  h.overrides.set("files.read", ({ path }) => ({ files, ...(path ? { text: "INITIAL" } : {}) }));
  await page.press("#as-more [data-act=code]");
  const fileClient = Promise.withResolvers<unknown>();
  const fileIndex = Promise.withResolvers<unknown>();
  h.overrides.set("files.read", ({ path }) => (path === "src/client.ts" ? fileClient.promise : fileIndex.promise));
  const clientBtn = page.root.querySelectorAll("[data-act=file]").find(one => one.dataset.value === "src/client.ts");
  const indexBtn = page.root.querySelectorAll("[data-act=file]").find(one => one.dataset.value === "src/index.ts");
  assert.ok(clientBtn && indexBtn, "file navigation buttons rendered");
  clientBtn.click();
  await settle();
  indexBtn.click();
  await settle();
  fileIndex.resolve({ files, text: "INDEX_LATEST" });
  await settle();
  fileClient.resolve({ files, text: "CLIENT_STALE" });
  await settle();
  assert.ok(page.root.querySelector("[data-code]")!.textContent.includes("INDEX_LATEST"), "latest clicked file stays shown");
  assert.ok(!page.root.querySelector("[data-code]")!.textContent.includes("CLIENT_STALE"), "stale earlier file does not overwrite");
  page.gone();
});

test("#7B showOnTool restores focus to trigger button on cancel and preserves platform error reason", async t => {
  const h = studioWorld(t), page = await h.load();
  await page.press("[data-act=open]");
  const trigger = page.root.querySelector("[data-act=show-part]")!;
  h.markResult = async () => { h.setActive(document.body as never); return null; };
  await page.press("[data-act=show-part]");
  assert.equal(h.active(), trigger, "cancelling mark must restore focus to trigger button");

  h.markResult = async () => { throw new Error("This page can't be read right now."); };
  await page.press("[data-act=show-part]");
  assert.equal((h.toasts.at(-1)?.error as Error | undefined)?.message, "This page can't be read right now.", "platform reason must be passed to toast instead of discarded");
  page.gone();
});

test("#8 focus stays inside studio after drawing pad (cancel/Escape/send), install sheet, put-in, and swap-tables", async t => {
  const h = studioWorld(t);
  h.plan = {
    plan: { steps: [], options: [{ id: "o1", title: "Way 1", why: "Good" }], pages: [], rules: [], uses: [] },
    chosen: {},
    choose_again: false,
  };
  const page = await h.load();
  await page.press("[data-act=open]");

  // 8A: Drawing pad cancel repaints synchronously even if refresh would fail, and returns focus to [data-act=draw]; Escape also cancels
  await page.press("[data-act=draw]");
  assert.ok(page.studio().contains(h.active()), "opening drawing pad keeps focus in studio");
  h.overrides.set("drafts.get", () => { throw new Error("network down"); });
  h.setActive(document.body as never);
  await page.press("[data-act=pad-leave]");
  assert.equal(h.active(), page.root.querySelector("[data-act=draw]"), "cancelling drawing pad repaints and returns focus to draw button without waiting on refresh");
  h.overrides.delete("drafts.get");

  await page.press("[data-act=draw]");
  const pad = page.root.querySelector(".as-pad")!;
  pad.dispatchEvent({ type: "keydown", key: "Escape" });
  await settle();
  assert.equal(page.root.querySelector(".as-pad"), null, "Escape closes drawing pad");
  assert.equal(h.active(), page.root.querySelector("[data-act=draw]"), "Escape returns focus to draw button");

  // If document lost focus (e.g. user clicked parent composer) before draw finishes, do not steal focus back
  await page.press("[data-act=draw]");
  const padLeave = page.root.querySelector("[data-act=pad-leave]")!;
  h.setHasFocus(false);
  h.setActive(document.body as never);
  padLeave.click();
  await settle();
  assert.equal(h.active(), document.body, "does not steal focus when iframe is not focused");
  h.setHasFocus(true);

  // 8B: Install sheet cancel returns focus to [data-act=try]; install keeps focus inside studio
  h.plan = { plan: { steps: [], options: [{ id: "o1", title: "Way 1", why: "Good" }], pages: [], rules: [], uses: [] }, chosen: { option: "o1" }, choose_again: false };
  await page.refresh();
  h.packageInstall = async () => { h.setActive(document.body as never); return { status: "cancelled" }; };
  await page.press("[data-act=try]");
  assert.equal(h.active(), page.root.querySelector("[data-act=try]"), "cancelling install sheet returns focus to trigger button");

  h.packageInstall = async () => {
    h.setActive(document.body as never);
    h.installed = { trial: true, content: "c1", current: true, version: "1", renewal: null, found: null, tables_waiting: 1, tables_replacing: ["old.xlsx"], tables_untaken: [] };
    return { status: "installed" };
  };
  await page.press("[data-act=try]");
  assert.ok(page.studio().contains(h.active()), "completing install sheet keeps focus inside studio");

  // 8C: 'put-in' and 'swap-tables' keep focus inside studio after their prompts disappear
  h.overrides.set("tables.move", ({ replace }) => {
    if (replace) h.installed = { ...h.installed!, tables_replacing: [] };
    else h.installed = { ...h.installed!, tables_waiting: 0 };
    return { sheets: [] };
  });
  await page.press("[data-act=put-in]");
  assert.equal(page.root.querySelector("[data-act=put-in]"), null, "put-in prompt removed");
  assert.ok(page.studio().contains(h.active()), "completing put-in keeps focus inside studio");

  await page.press("[data-act=swap-tables]");
  assert.equal(page.root.querySelector("[data-act=swap-tables]"), null, "swap-tables prompt removed");
  assert.ok(page.studio().contains(h.active()), "completing swap-tables keeps focus inside studio");
  page.gone();
});

test("#13 drafts.list marks promoted official drafts with kept:true and leaves trial/in-progress unmarked", async t => {
  const home = mkdtempSync(join(tmpdir(), "studio-p3-list-"));
  const personal = join(home, "personal");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const installedMap = new Map<string, { trial: boolean }>();
  const provider = pluginStudioActionProvider(home, () => personal, {
    catalog: () => ({
      installed: (pluginUuid: string) => {
        const entry = installedMap.get(pluginUuid);
        return entry ? { manifest: { plugin_uuid: pluginUuid } as never, trial: entry.trial, content: "c", off: [] } : undefined;
      },
    } as never),
  });
  const caller = {
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user",
    principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale: "en",
    beforeEffect: async () => {},
  } as unknown as ActionExecutionContext;
  const run = async <T>(id: string, input: Record<string, unknown>): Promise<T> => {
    const handler = provider.handlers.find(one => one.capability_id === id);
    assert.ok(handler, `action ${id} registered`);
    return await handler.handle(caller, input) as T;
  };
  const { draft: drafting } = await run<{ draft: { build_uuid: string; plugin_uuid: string } }>("plugin_builder.drafts.create", { title: "Drafting" });
  const { draft: active } = await run<{ draft: { build_uuid: string; plugin_uuid: string } }>("plugin_builder.drafts.create", { title: "On trial" });
  const { draft: promoted } = await run<{ draft: { build_uuid: string; plugin_uuid: string } }>("plugin_builder.drafts.create", { title: "Official" });
  installedMap.set(active.plugin_uuid, { trial: true });
  installedMap.set(promoted.plugin_uuid, { trial: false });

  const { drafts } = await run<{ drafts: Array<{ build_uuid: string; kept?: boolean }> }>("plugin_builder.drafts.list", {});
  const byId = new Map(drafts.map(one => [one.build_uuid, one]));
  assert.equal(byId.get(promoted.build_uuid)?.kept, true, "promoted official draft marked kept: true");
  assert.equal(byId.get(active.build_uuid)?.kept, undefined, "trial draft not marked kept");
  assert.equal(byId.get(drafting.build_uuid)?.kept, undefined, "uninstalled draft not marked kept");
});

test("#14 English Studio lead role name is consistent across PLUGIN_STUDIO_AGENT and English locale entries", () => {
  const expected = enPack.messages["plugin-builder.page.receiver"];
  assert.equal(PLUGIN_STUDIO_AGENT.roles[0]!.name, expected);
  assert.equal(enPack.messages["plugin-builder.agent-role.plugin-builder.name"], expected);
  assert.equal(enPack.messages["plugin-builder.agent-prompt.plugin-builder.title"], expected);
});
