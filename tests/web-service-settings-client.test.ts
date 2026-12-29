import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createUiFailureView, createUiRequest, type UiFetchInit } from "@molis-ai/molis-work-ui-host";
import { WEB_SERVICE_SETTINGS_SCRIPT } from "@molis-ai/molis-work-app-workbench/testing";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";

// DOM ports exercise the shipped script, not a substitute for the native App test.
class Element {
  visible = true;
  checkVisibility() { return this.visible; }
  textContent = ""; hidden = false; disabled = false; open = false; focused = false;
  className = ""; innerHTML = ""; dataset = { webServiceAction: "restart" };
  children: Element[] = [];
  nodes = new Map<string, Element>();
  listeners = new Map<string, (event: { preventDefault(): void }) => unknown>();
  setAttribute() {}
  querySelector(selector: string) {
    if (!this.nodes.has(selector)) this.nodes.set(selector, new Element());
    return this.nodes.get(selector)!;
  }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  replaceChildren() { this.children = []; }
  addEventListener(type: string, callback: (event: { preventDefault(): void }) => unknown) { this.listeners.set(type, callback); }
  fire(type: string) { return this.listeners.get(type)?.({ preventDefault() {} }); }
  showModal() { this.open = true; }
  close() { this.open = false; this.fire("close"); }
  focus() { this.focused = true; }
  closest(_selector: string): Element | null { return null; }
  replaceWith(next: Element) { this.children = next.children; }
}
const packs = chinesePagePacks();
const readText = pageTextForPacks("zh", packs);

/** The page's `molisWorkRequest`, built from the package's two public factories over the fixture's fake network (as the page program builds it). */
function pageRequest(fakeFetch: (url: string, init: UiFetchInit) => Promise<Response>) {
  const call = createUiRequest({ fetch: fakeFetch, origin: "http://127.0.0.1:4173", token: () => "token", newKey: () => "key", readText }, UI_HOST_CLIENT_CODES);
  const view = createUiFailureView({ createElement: () => ({ textContent: "", append() {}, setAttribute() {}, getAttribute: () => null, remove() {} }), copy: async () => {}, readText, setTimeout: () => 0, clearTimeout() {} });
  return Object.assign(call, { text: view.text, show: view.show, toast: view.toast });
}
const answer = (body: unknown, ok = true) => new Response(JSON.stringify(body), { status: ok ? 200 : 409 });
function fixture(failure?: "preview" | "confirm" | "restart" | "timeout" | "unowned" | "unchanged", hold?: { plan?: Promise<void>; read?: Promise<void> }) {
  const button = new Element(); button.textContent = "重启";
  const service = new Element(), updated = new Element();
  service.append(button);
  const stop = new Element(); stop.dataset.webServiceAction = "stop";
  updated.append(stop);
  const section = '[aria-labelledby="web-service-title"]';
  button.closest = (selector: string) => selector === "[data-web-service-action]" ? button : selector === section ? service : null;
  const documentListeners = new Map<string, (event: { target: Element; preventDefault(): void }) => unknown>();
  const body = new Element(); const error = new Element(); error.hidden = true;
  const notices: { message: string; tone?: string }[] = [], rereads: Element[] = [];
  const requests: { suffix: string; body: Record<string, unknown> }[] = [];
  let clock = 0; let healthReads = 0;
  vm.runInNewContext(pageTextScriptForPacks("zh", packs) + "\n" + WEB_SERVICE_SETTINGS_SCRIPT, {
    // The script delegates clicks from document to [data-web-service-action], as in the real page.
    document: { body, documentElement: {}, createElement: () => new Element(), importNode: (node: Element) => node,
      addEventListener: (type: string, callback: (event: { target: Element; preventDefault(): void }) => unknown) => { documentListeners.set(type, callback); },
      querySelectorAll: (s: string) => s === "[data-web-service-action]" ? [button] : [],
      querySelector: (s: string) => s === "[data-web-service-error]" ? error : null },
    setTimeout: (f: () => void, ms: number) => { if (ms === 500) { clock += 1000; f(); } },
    // A confirmed change reads the service page again in place, never the whole page.
    molisWorkRereadSettings: async (node: Element, replace?: (fresh: Element) => void) => {
      rereads.push(node);
      await hold?.read;
      const fresh = new Element();
      fresh.nodes.set(section, updated);
      replace?.(fresh);
    },
    Date: { now: () => clock }, AbortSignal,
    window: {
      confirm() { throw new Error("Native confirm must not be used"); },
      molisToast(message: string, options?: { tone?: string }) { notices.push({ message, tone: options?.tone }); },
    },
    molisWorkRequest: pageRequest(async (url, init) => {
      const path = new URL(url).pathname;
      if (path === "/health") {
        healthReads++;
        if (healthReads === 1) throw new Error("temporary disconnect");
        return answer({ status: "ok", service_process_id: failure === "timeout" || healthReads === 2 ? 100 : 200 });
      }
      if (path === "/api/settings/web-service") return answer({ state: "running", owned: failure !== "unowned" });
      assert.equal(init.headers["x-molis-work-page-session"], "token");
      const suffix = path.split("/").at(-1)!; const input = JSON.parse(String(init.body!));
      requests.push({ suffix, body: input });
      if (suffix === "plan") {
        await hold?.plan;
        if (failure === "unchanged") return answer({ status: "no_change", message: "服务已运行" });
      }
      const failed = failure === "preview" && suffix === "plan" || failure === "confirm" && suffix === "confirm";
      return answer(failed ? { error: "服务状态已变化，请重新预览" }
        : suffix === "plan" ? { status: "ready", plan_id: "plan-actual", message: "重启 Web", confirmation: "确认重启", changes: [{ operation: "restart", target: "<img src=x onerror=alert(1)>" }] }
        : { status: input.decision === "declined" ? "declined" : ["restart", "timeout", "unowned"].includes(failure ?? "") ? "restarting" : "restarted", previous_process_id: 100, message: "已重启" }, !failed);
    }),
  });
  const click = () => documentListeners.get("click")?.({ target: button, preventDefault() {} });
  const reenter = () => documentListeners.get("molis-work:settings-embed")?.({ target: body, preventDefault() {} });
  return { service, reenter, button, click, dialog: () => body.children[0]!, error, notices, requests, rereads };
}

for (const scenario of ["restart", "timeout", "unowned"] as const) {
  test(`pending restart ${scenario} requires a different healthy managed process before success`, async () => {
    const f = fixture(scenario); const pending = f.click(); await flush();
    f.dialog().querySelector("[data-service-apply]").fire("click"); await pending;
    assert.equal(f.requests.length, 2); // Polling must never repeat the mutation.
    assert.equal(f.button.disabled, false);
    assert.equal(f.notices.length, 2);
    assert.equal(f.notices[0]!.message, readText("workbench.settings-web-service.restarting-service-waiting-new-process"));
    if (scenario === "restart") {
      assert.deepEqual(f.notices[1], { message: readText("workbench.settings-web-service.service-restarted-connection-restored"), tone: "success" });
      assert.deepEqual(f.rereads, [f.button]);
      assert.equal(f.error.hidden, true);
    } else {
      assert.equal(f.error.hidden, false); assert.equal(f.error.textContent, readText("workbench.settings-web-service.restart-has-not-been-verified-refresh-diagnostics-check"));
      assert.equal(f.rereads.length, 0);
      assert.deepEqual(f.notices[1], { message: f.error.textContent, tone: "error" });
      assert.ok(f.notices.every(notice => notice.tone !== "success"));
    }
  });
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

for (const choice of ["confirm", "cancel", "escape"] as const) {
  test(`service dialog ${choice} requires a real decision and consumes the same plan once`, async () => {
    const f = fixture(); const pending = f.click(); await flush();
    assert.equal(f.dialog().open, true); assert.equal(f.button.disabled, true);
    assert.equal(f.dialog().querySelector("[data-service-cancel]").focused, true);
    assert.equal(f.requests.length, 1);
    const path = f.dialog().querySelector("[data-service-changes]").children[0]!.children[1]!.children[0]!;
    assert.equal(path.textContent, "<img src=x onerror=alert(1)>"); assert.equal(path.innerHTML, "");
    await f.click(); assert.equal(f.requests.length, 1);
    const target = choice === "escape" ? f.dialog() : f.dialog().querySelector(choice === "confirm" ? "[data-service-apply]" : "[data-service-cancel]");
    target.fire(choice === "escape" ? "cancel" : "click");
    target.fire(choice === "escape" ? "cancel" : "click");
    await pending;
    assert.deepEqual(f.requests[1], { suffix: "confirm", body: { plan_id: "plan-actual", decision: choice === "confirm" ? "confirmed" : "declined" } });
    assert.equal(f.requests.length, 2); assert.equal(f.button.disabled, false); assert.equal(f.dialog().open, false);
    assert.equal(f.button.focused, true); assert.equal(f.rereads.length, choice === "confirm" ? 1 : 0);
    assert.deepEqual(f.notices, choice === "confirm" ? [{ message: "已重启", tone: "success" }] : []);
  });
}
for (const failure of ["preview", "confirm"] as const) {
  test(`service ${failure} failure leaves usable controls and never reports success`, async () => {
    const f = fixture(failure); const pending = f.click(); await flush();
    if (failure === "confirm") f.dialog().querySelector("[data-service-apply]").fire("click");
    await pending;
    assert.equal(f.error.hidden, false); assert.match(f.error.textContent, /重新预览/);
    assert.equal(f.button.disabled, false);
    assert.deepEqual(f.notices, [{ message: f.error.textContent, tone: "error" }]);
    assert.equal(f.rereads.length, 0);
  });
}

test("when the start button leads to a restart plan, the title and decision name the actual operation", async () => {
  const f = fixture();
  f.button.dataset.webServiceAction = "start";
  f.button.textContent = readText("workbench.settings-web-service.start");
  const pending = f.click();
  await flush();
  const operation = readText("workbench.settings-web-service.restart");
  assert.equal(f.dialog().querySelector("h2").textContent, readText("workbench.settings-web-service.preview-title", { operation }));
  const apply = f.dialog().querySelector("[data-service-apply]");
  assert.equal(apply.textContent, readText("workbench.settings-web-service.confirm-operation", { operation }));
  apply.fire("click");
  await pending;
  assert.deepEqual(f.requests.map(row => row.body), [{ action: "start" }, { plan_id: "plan-actual", decision: "confirmed" }]);
});

test("an already running service only rereads its section and shows current actions", async () => {
  const f = fixture("unchanged");
  f.button.dataset.webServiceAction = "start";
  await f.click();
  assert.deepEqual(f.requests, [{ suffix: "plan", body: { action: "start" } }]);
  assert.deepEqual(f.rereads, [f.button]);
  assert.deepEqual(f.service.children.map(child => child.dataset.webServiceAction), ["stop"]);
  assert.equal(f.dialog().open, false);
  assert.equal(f.button.disabled, false);
});

test("leaving an open dialog finishes the old preview before its delayed close event", async () => {
  const f = fixture();
  let settled = false;
  const first = Promise.resolve(f.click()).then(() => { settled = true; });
  await flush();
  const dialog = f.dialog();
  assert.ok(dialog.open);
  dialog.close = () => { dialog.open = false; };
  f.reenter();
  const second = f.click();
  await flush();
  assert.equal(settled, true);
  assert.ok(dialog.open);
  dialog.fire("close");
  assert.ok(dialog.open);
  assert.deepEqual(f.requests.map(r => r.suffix), ["plan", "plan"]);
  dialog.querySelector("[data-service-cancel]").fire("click");
  await Promise.all([first, second]);
  assert.deepEqual(f.requests[2], { suffix: "confirm", body: { plan_id: "plan-actual", decision: "declined" } });
  assert.equal(f.requests.length, 3);
});

test("a late preview cannot open a confirmation after leaving or reopening diagnostics", async () => {
  for (const again of [false, true]) {
    const plan = Promise.withResolvers<void>(), f = fixture(undefined, { plan: plan.promise });
    const pending = f.click();
    f.button.visible = false;
    if (again) { f.button.visible = true; f.reenter(); }
    plan.resolve();
    await flush();
    assert.equal(f.dialog().open, false);
    await pending;
    assert.equal(f.button.disabled, false);
    assert.equal(f.button.focused, false);
    assert.equal(f.requests.length, 1);
  }
});

test("a service read after reentry cannot replace a newer diagnostic result or reopen its action", async () => {
  const read = Promise.withResolvers<void>(), hold: { read?: Promise<void> } = { read: read.promise };
  const f = fixture("unchanged", hold);
  const first = f.click();
  await flush();
  assert.equal(f.rereads.length, 1);
  f.reenter();
  hold.read = undefined;
  await f.click();
  assert.equal(f.rereads.length, 2);
  const newButton = new Element();
  f.service.children = [newButton];
  read.resolve();
  await first;
  assert.equal(f.service.children[0], newButton);
  assert.deepEqual(f.requests.map(item => item.suffix), ["plan", "plan"]);
});

test("a failed read after confirmation keeps the receipt and never repeats the action", async () => {
  const read = Promise.withResolvers<void>();
  const f = fixture(undefined, { read: read.promise });
  const pending = f.click();
  await flush();
  f.dialog().querySelector("[data-service-apply]").fire("click");
  await flush();
  read.reject(new Error("offline"));
  await pending;
  assert.deepEqual(f.requests.map(item => item.suffix), ["plan", "confirm"]);
  assert.equal(f.rereads.length, 1);
  assert.deepEqual(f.notices.map(item => item.tone), ["success", "error"]);
  assert.equal(f.error.hidden, false);
  assert.equal(f.button.disabled, false);
});
