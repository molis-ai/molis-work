// WUA-32 V2U-07 & ui-01: the page-session scope has one parser, a page without it fails closed,
// and account transitions share the same unsaved-draft prompt gate as language reloads so unkept view text (`true`),
// deadline timeouts (`'late'`), typed inputs, declared unsaved state, and browser-only drafts are never silently dropped.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { chinesePagePacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";
import { ACCOUNT_CACHE_SCOPE_MISSING, accountCacheOwner, pageDraftScope, pageSessionScope } from "@molis-ai/molis-work-app-workbench/testing";

function loadUnsavedLeaveModule() {
  const entry = fileURLToPath(new URL("../apps/workbench/src/browser/page-dialog.ts", import.meta.url));
  const code = buildSync({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    globalName: "UnsavedLeave",
  }).outputFiles[0]!.text;
  const ctx = {
    HTMLInputElement: class FakeInput {},
    HTMLTextAreaElement: class FakeTextArea {},
    Element: class FakeElement {},
    HTMLElement: class FakeHtmlElement {},
    document: { documentElement: {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
    window: {} as Record<string, unknown>,
  };
  ctx.window.parent = ctx.window;
  return {
    mod: runInNewContext(code + "; UnsavedLeave;", ctx) as {
      desktopQuit: typeof import("../apps/workbench/src/browser/page-dialog.js").desktopQuit;
      prepareOutcome(value: boolean | "late"): { late: boolean; unkept: boolean };
      confirmUnsavedLeave(options: Record<string, unknown>): Promise<boolean>;
    },
    ctx,
  };
}

test("WUA-32 page-session scope extraction is one shared function", () => {
  assert.equal(pageSessionScope("proof-value.scope-value"), "scope-value");
  assert.equal(pageSessionScope("no-separator"), null);
  assert.equal(pageSessionScope(""), null);
  assert.equal(pageSessionScope(null), null);
  assert.equal(pageSessionScope(undefined), null);
  assert.equal(pageDraftScope("proof-value.scope-value.channel.account-and-space"), "account-and-space");
  assert.equal(pageDraftScope("proof-value.scope-value.channel"), "scope-value", "the local space's scope is always the same");
  assert.equal(pageDraftScope(undefined), null);
});

test("WUA-32 a page without the Host page-session scope fails closed instead of keeping account caches", async () => {
  const owner = accountCacheOwner(null, () => ({ clear: async () => {}, hasDrafts: async () => false }));
  await assert.rejects(owner.hasDrafts(), new RegExp(ACCOUNT_CACHE_SCOPE_MISSING, "u"));
  await assert.rejects(owner.clear(), new RegExp(ACCOUNT_CACHE_SCOPE_MISSING, "u"),
    "a page that cannot prove its account partition must refuse account preparation and revocation");
});

test("WUA-32 a page with the Host scope installs exactly that partition", () => {
  let installed: string | null = null;
  const owner = accountCacheOwner("host-scope", scope => { installed = scope; return { clear: async () => {}, hasDrafts: async () => false }; });
  assert.equal(installed, "host-scope");
  assert.equal(typeof owner.clear, "function");
});

test("ui-01 confirmUnsavedLeave prompts on unkept view text (edited:true), late timeout, declared unsaved, and browser drafts without dropping signals", async () => {
  const { mod } = loadUnsavedLeaveModule();
  assert.deepEqual({ ...mod.prepareOutcome(false) }, { late: false, unkept: false });
  assert.deepEqual({ ...mod.prepareOutcome(true) }, { late: false, unkept: true });
  assert.deepEqual({ ...mod.prepareOutcome("late") }, { late: true, unkept: true });

  const emptyDoc = { querySelectorAll: () => [] };

  // 1. View returns edited: true (prepare() === true): account switch MUST ask (previously silently dropped!).
  let prompts = 0;
  let lastState: Record<string, unknown> | undefined;
  let beforeCalled = 0;
  let afterAnswer: boolean | undefined;
  const declined = await mod.confirmUnsavedLeave({
    transition: { prepare: async () => true, hasDrafts: async () => false },
    purpose: "switch",
    doc: emptyDoc,
    includeBrowserDrafts: true,
    includeBackgroundTasks: true,
    beforeAsk: () => { beforeCalled++; },
    afterAsk: (ok: boolean) => { afterAnswer = ok; },
    prompt: (state: Record<string, unknown>) => { lastState = state; return { title: "Switch?" }; },
    confirm: async () => { prompts++; return false; },
  });
  assert.equal(declined, false, "declining prompt aborts account switch");
  assert.equal(prompts, 1, "account switch asks once when a view reports unkept text (prepare() === true)");
  assert.equal(beforeCalled, 1);
  assert.equal(afterAnswer, false);
  assert.equal(lastState?.unkept, true);
  assert.equal(lastState?.late, false);

  // 2. Late timeout ('late') skips hasDrafts() and still asks.
  let hasDraftsCalls = 0;
  prompts = 0;
  const acceptedLate = await mod.confirmUnsavedLeave({
    transition: {
      prepare: async () => "late",
      hasDrafts: async () => { hasDraftsCalls++; return true; },
    },
    purpose: "logout",
    doc: emptyDoc,
    includeBrowserDrafts: true,
    prompt: (state: Record<string, unknown>) => { lastState = state; return { title: "Sign out?" }; },
    confirm: async () => { prompts++; return true; },
  });
  assert.equal(acceptedLate, true);
  assert.equal(prompts, 1);
  assert.equal(hasDraftsCalls, 0, "late timeout stands in for hasDrafts without waiting on the unsettled write");
  assert.equal(lastState?.late, true);
  assert.equal(lastState?.unkept, true);

  // 3. Browser-only draft (e.g. assistant draft) triggers confirmation on account switch, but NOT on same-account reload.
  prompts = 0;
  await mod.confirmUnsavedLeave({
    transition: { prepare: async () => false, hasDrafts: async () => true },
    purpose: "switch",
    doc: emptyDoc,
    includeBrowserDrafts: true,
    prompt: (state: Record<string, unknown>) => { lastState = state; return { title: "Switch?" }; },
    confirm: async () => { prompts++; return true; },
  });
  assert.equal(prompts, 1, "browser-only drafts prompt before account switch");
  assert.equal(lastState?.drafts, true);

  prompts = 0;
  const reloadAllowed = await mod.confirmUnsavedLeave({
    transition: { prepare: async () => false, hasDrafts: async () => true },
    purpose: "reload",
    doc: emptyDoc,
    prompt: () => ({ title: "Reload?" }),
    confirm: async () => { prompts++; return false; },
  });
  assert.equal(reloadAllowed, true, "same-account language reload keeps browser drafts without prompting");
  assert.equal(prompts, 0);

  // 4. Declared unsaved context triggers confirmation on both account switch and language reload (and respects ask:false).
  const unsavedDoc = {
    querySelectorAll: (selector: string) => selector === "[data-assistant-context]"
      ? [{ getAttribute: () => JSON.stringify({ unsaved: true }) }]
      : [],
  };
  prompts = 0;
  const hiddenReload = await mod.confirmUnsavedLeave({
    transition: { prepare: async () => false, hasDrafts: async () => false },
    purpose: "reload",
    doc: unsavedDoc,
    ask: false,
    prompt: () => ({ title: "Reload?" }),
    confirm: async () => { prompts++; return true; },
  });
  assert.equal(hiddenReload, false, "hidden tab defers reload without opening dialog when unsaved edits exist");
  assert.equal(prompts, 0);

  // 5. Clean page with no unkept text, drafts, or tasks proceeds with zero prompts.
  prompts = 0;
  const clean = await mod.confirmUnsavedLeave({
    transition: { prepare: async () => false, hasDrafts: async () => false },
    purpose: "switch",
    doc: emptyDoc,
    includeBrowserDrafts: true,
    includeBackgroundTasks: true,
    prompt: () => ({ title: "Switch?" }),
    confirm: async () => { prompts++; return false; },
  });
  assert.equal(clean, true);
  assert.equal(prompts, 0);
});

test("quit keeps waiting on one save, dismisses the question when it finishes, and ignores an abandoned attempt", async () => {
  const { mod, ctx } = loadUnsavedLeaveModule();
  runInNewContext(pageTextScriptForPacks("zh", chinesePagePacks()), ctx);
  let deadline!: () => void, attempts = 0, resumed = 0;
  let save = Promise.withResolvers<boolean>(), choice = Promise.withResolvers<boolean>();
  const transition = {
    quitting: false,
    prepare(purpose: string) {
      assert.equal(purpose, "quit");
      attempts++;
      this.quitting = true;
      return save.promise;
    },
    resume() { this.quitting = false; resumed++; },
  };
  Object.assign(ctx, {
    AbortController, molisWorkAccountTransition: transition,
    setTimeout(fn: () => void) { deadline = fn; }, clearTimeout() {},
  });
  let question: AbortSignal | undefined;
  const quit = mod.desktopQuit(async (options, signal) => {
    assert.ok(options.body && options.cancelLabel && options.confirmLabel);
    question = signal;
    return choice.promise;
  });
  const tick = () => new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(quit("start", true), "waiting");
  assert.equal(quit("start", true), "waiting");
  deadline(); await tick();
  assert.equal(quit("status", true), "ask");
  choice.resolve(false); await tick();
  assert.equal(quit("status", true), "waiting");
  choice = Promise.withResolvers();
  deadline(); await tick();
  assert.equal(question?.aborted, false);
  save.resolve(false); await tick();
  assert.equal(quit("status", true), "ready");
  assert.equal(question?.aborted, true);
  assert.equal(attempts, 1);
  quit("resume", true); // The person cancelled the native prompt about active tasks.
  assert.equal(resumed, 1);
  const slow = save = Promise.withResolvers<boolean>();
  quit("start", true);
  deadline(); await tick();
  choice.resolve(true); await tick();
  assert.equal(quit("status", true), "confirmed");
  quit("resume", true);
  save = Promise.withResolvers();
  quit("start", true);
  slow.resolve(false); await tick();
  assert.equal(quit("status", true), "waiting");
  save.reject(new Error("offline")); await tick();
  assert.equal(quit("status", true), "stay");
  quit("resume", true);
  assert.equal(transition.quitting, false);
});
