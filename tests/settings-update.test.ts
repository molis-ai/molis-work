import assert from "node:assert/strict";
import test from "node:test";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

class Control {
  hidden = false;
  disabled = true;
  checked = false;
  textContent = "";
  wrapper = { hidden: false };
  listeners = new Map<string, () => unknown>();
  constructor(readonly dataset: { runningSetting?: string } = {}) {}
  removeAttribute() { this.hidden = false; }
  closest() { return this.wrapper; }
  addEventListener(name: string, run: () => unknown) { this.listeners.set(name, run); }
  fire(name: string) {
    assert.equal(this.disabled || this.hidden || this.wrapper.hidden, false);
    return this.listeners.get(name)!();
  }
}

type Settings = { launch_at_login: boolean | null; keep_running: boolean };
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function open(locale: string, read: () => Promise<Settings>) {
  const login = new Control({ runningSetting: "launch_at_login" }), keep = new Control({ runningSetting: "keep_running" });
  const retry = new Control(), error = new Control();
  error.hidden = retry.hidden = true;
  const nodes = new Map([["[data-running-switches]", new Control()], ["[data-running-error]", error], ["[data-running-reread]", retry]]);
  const root = { dataset: {}, querySelector: (selector: string) => nodes.get(selector), querySelectorAll: () => [login, keep] };
  const calls: { command: string; key?: string; value?: boolean }[] = [];
  const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const window = {};
  browserModule("settings-update", {
    HTMLElement: Control, window: Object.assign(window, { top: window }), location: { pathname: "/settings/update" },
    document: { querySelectorAll: () => [root] }, t: { text },
    __TAURI__: { core: { invoke(command: string, args: object) { calls.push({ command, ...args }); return read(); } } },
  });
  return { login, keep, retry, error, calls, text };
}

for (const locale of ["zh", "en", "ja"]) {
  test(`an unknown login item stays unavailable while the other setting works, then rereads without a write (${locale})`, async () => {
    let answer: Settings = { launch_at_login: null, keep_running: true };
    const f = open(locale, async () => answer);
    await flush();
    assert.equal(f.login.disabled, true);
    assert.equal(f.login.wrapper.hidden, true);
    assert.equal(f.keep.checked, true);
    assert.equal(f.error.hidden, false);
    assert.equal(f.error.textContent, f.text("workbench.settings-running.login-unknown"));
    assert.notEqual(f.error.textContent, f.text("common.text.unavailable"));
    answer = { ...answer, keep_running: false };
    f.keep.checked = false;
    await f.keep.fire("change");
    assert.equal(f.keep.disabled, false);
    assert.equal(f.keep.checked, false);
    assert.equal(f.login.disabled, true);
    answer = { ...answer, launch_at_login: true };
    await f.retry.fire("click");
    assert.deepEqual(f.calls, [
      { command: "runtime_settings_get" }, { command: "runtime_settings_set", key: "keep_running", value: false }, { command: "runtime_settings_get" },
    ]);
    assert.equal(f.login.disabled || f.login.wrapper.hidden, false);
    assert.equal(f.login.checked, true);
    assert.equal(f.retry.hidden && f.error.hidden, true);
  });
}

test("a failed read or refused change can be retried, and missing readback never repeats a login change", async () => {
  const answer = Promise.withResolvers<Settings>();
  let next = () => answer.promise;
  const f = open("zh", () => next());
  assert.equal(f.login.disabled && f.keep.disabled, true);
  answer.reject("offline");
  await flush();
  assert.equal(f.error.textContent, "offline");
  assert.equal(f.login.disabled && f.keep.disabled, true);
  next = async () => ({ launch_at_login: false, keep_running: true });
  await f.retry.fire("click");
  f.login.checked = true;
  next = async () => { throw "refused"; };
  await f.login.fire("change");
  assert.equal(f.login.checked, false);
  assert.equal(f.error.textContent, "refused");
  f.login.checked = true;
  next = async () => ({ launch_at_login: null, keep_running: true });
  await f.login.fire("change");
  assert.equal(f.login.disabled, true);
  const retry = Promise.withResolvers<Settings>();
  next = () => retry.promise;
  const reading = f.retry.fire("click");
  assert.equal(f.retry.disabled && f.keep.disabled, true);
  retry.resolve({ launch_at_login: false, keep_running: true });
  await reading;
  assert.equal(f.login.checked || f.login.disabled || f.login.wrapper.hidden, false);
  assert.deepEqual(f.calls.map(call => call.command), [
    "runtime_settings_get", "runtime_settings_get", "runtime_settings_set", "runtime_settings_set", "runtime_settings_get",
  ]);
});
