import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createUiFailureView, createUiRequest, type UiFetchInit } from "@molis-ai/molis-work-ui-host";
import { WEB_SERVICE_SETTINGS_SCRIPT } from "@molis-ai/molis-work-app-workbench/testing";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";

// DOM ports exercise the shipped script, not a substitute for the native App test.
class Element {
  textContent = ""; hidden = false; disabled = false; open = false; focused = false;
  className = ""; innerHTML = ""; dataset: Record<string, string> = { webServiceAction: "restart" };
  classList = { add() {}, remove() {} }; style: Record<string, string> = {};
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
}
const packs = chinesePagePacks();
const readText = pageTextForPacks("zh", packs);

/** The page's `molisWorkRequest`, built from the package's two public factories over the fixture's fake network (as the page program builds it). */
function pageRequest(fakeFetch: (url: string, init: UiFetchInit) => Promise<Response>, failed: (message: string) => void) {
  const call = createUiRequest({ fetch: fakeFetch, origin: "http://127.0.0.1:4173", token: () => "token", newKey: () => "key", readText }, UI_HOST_CLIENT_CODES);
  const view = createUiFailureView({ createElement: () => ({ textContent: "", append() {}, setAttribute() {}, getAttribute: () => null, remove() {} }), copy: async () => {}, readText, setTimeout: () => 0, clearTimeout() {} });
  const toast: typeof view.toast = (target, error, fallback, options) => { view.toast(target, error, fallback, options); failed(view.text(error, fallback)); };
  return Object.assign(call, { text: view.text, show: view.show, toast });
}
const answer = (body: unknown, ok = true) => new Response(JSON.stringify(body), { status: ok ? 200 : 409 });
function fixture(failure?: "preview" | "confirm" | "restart" | "timeout" | "unowned") {
  const button = new Element(); button.textContent = "重启";
  button.closest = (selector: string) => selector === "[data-web-service-action]" ? button : null;
  const documentListeners = new Map<string, (event: { target: Element; preventDefault(): void }) => unknown>();
  const body = new Element(); const error = new Element(); error.hidden = true;
  const notices: { message: string; tone?: string }[] = [], rereads: Element[] = [];
  const requests: { suffix: string; body: Record<string, unknown> }[] = [];
  let clock = 0; let healthReads = 0;
  vm.runInNewContext(pageTextScriptForPacks("zh", packs) + "\n" + WEB_SERVICE_SETTINGS_SCRIPT, {
    // The script delegates clicks from document to [data-web-service-action], as in the real page.
    document: { body, documentElement: {}, createElement: () => new Element(),
      addEventListener: (type: string, callback: (event: { target: Element; preventDefault(): void }) => unknown) => { documentListeners.set(type, callback); },
      querySelectorAll: (s: string) => s === "[data-web-service-action]" ? [button] : [],
      querySelector: (s: string) => s === "[data-web-service-error]" ? error : null },
    setTimeout: (f: () => void, ms: number) => { if (ms === 500) { clock += 1000; f(); } },
    // A confirmed change reads the service page again in place, never the whole page.
    molisWorkRereadSettings: async (node: Element) => { rereads.push(node); },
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
      const failed = failure === "preview" && suffix === "plan" || failure === "confirm" && suffix === "confirm";
      return answer(failed ? { error: "服务状态已变化，请重新预览" }
        : suffix === "plan" ? { status: "ready", plan_id: "plan-actual", message: "重启 Web", confirmation: "确认重启", changes: [{ operation: "restart", target: "<img src=x onerror=alert(1)>" }] }
        : { status: input.decision === "declined" ? "declined" : ["restart", "timeout", "unowned"].includes(failure ?? "") ? "restarting" : "restarted", previous_process_id: 100, message: "已重启" }, !failed);
    }, message => { notices.push({ message, tone: "error" }); }),
  });
  const click = () => documentListeners.get("click")?.({ target: button, preventDefault() {} });
  return { button, click, dialog: () => body.children[0]!, error, notices, requests, rereads };
}

for (const scenario of ["restart", "timeout", "unowned"] as const) {
  test(`pending restart ${scenario} requires a different healthy managed process before success`, async () => {
    const f = fixture(scenario); const pending = f.click(); await flush();
    f.dialog().querySelector("[data-service-apply]").fire("click"); await pending;
    assert.equal(f.requests.length, 2); // Polling must never repeat the mutation.
    assert.equal(f.button.disabled, false);
    assert.equal(f.notices.length, 2);
    assert.equal(f.notices[0]!.message, "正在重启后台服务，请稍候…");
    if (scenario === "restart") {
      assert.deepEqual(f.notices[1], { message: "常驻服务已重启，连接已恢复", tone: "success" });
      assert.deepEqual(f.rereads, [f.button]);
      assert.equal(f.error.hidden, true);
    } else {
      assert.equal(f.error.hidden, false); assert.equal(f.error.textContent, "还未确认服务重启成功，请刷新诊断页检查状态，不要连续重复重启。");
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
