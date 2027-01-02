import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mountStartEntries } from "../apps/workbench/src/browser/project-home-panels.js";
import type { HomeControl } from "../apps/workbench/src/browser/project-home-render.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const owner = "aa73aa23-114f-43a9-b759-b6e5da4bb539";
const installation = { scope: "project", manifest_digest: "digest-1", install_id: "inst", installation_generation: "gen-1" };
const subject = { kind: "coding_session", id: "created" };
const start = { kind: "invoke", installation, action: { ref: "sessions.create", provider_id: "example", primary: true } };
const retry = { kind: "open_result", installation, subject };
const stage = { kind: "stage", owner_plugin_id: owner, installation, item_id: subject.id };
const created = { kind: "invoked", retry_open: retry };
const display = { groups: [{ kind: "plugin", owner_plugin_id: owner, state: "ok", plugin_card: { start: [start] } }], display: { owners: { [owner]: { name: "Example" } } } };
type Action = { label: string; onClick(): void };

async function menu(t: TestContext, locale = "en") {
  const pack = shippedPagePack("workbench", locale), word = pageTextForPacks(locale, [pack]);
  t.after(installTextForTest({ locale, packs: [pack] }));
  const project = { projectId: "a" }, doc = { body: { dataset: project }, createElement: () => new Element() };
  class Element extends EventTarget {
    isConnected = true;
    ownerDocument = doc;
    style = { setProperty() {}, removeProperty() {} };
    dataset = { railStart: "" };
    buttons: Element[] = [];
    prepend(child: Element) { this.buttons.unshift(child); }
    closest() { return this; }
    querySelector() { return this; }
    querySelectorAll() { return this.buttons; }
    setAttribute() {}
    remove() { root.buttons = root.buttons.filter(item => item !== this); }
  }
  for (const [key, value] of Object.entries({ Element, document: doc, CSS: { escape: (s: string) => s } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  const root = new Element(), calls: HomeControl[] = [], reads: (boolean | undefined)[] = [], messages: { text: unknown; action?: Action }[] = [], opened: unknown[] = [];
  const host = {
    tab: 1, first: async (): Promise<unknown> => created, next: async (): Promise<unknown> => stage,
  };
  const panel = mountStartEntries({
    root: root as unknown as HTMLElement,
    async read<Result>(suffix: string, body: unknown, _signal?: AbortSignal, readOnly?: boolean) {
      if (!suffix) return display as Result;
      assert.equal(suffix, "/click");
      const control = body as HomeControl;
      calls.push(control);
      reads.push(readOnly);
      return await (control.target.kind === "open_result" ? host.next() : host.first()) as Result;
    },
    close() { panel.close(); },
    receipt(text, options?: { action?: Action }) { messages.push({ text, ...options }); },
    navigationFrom() {
      const tab = host.tab;
      return result => { if (tab !== host.tab) return false; opened.push(result); return true; };
    },
  });
  await panel.open();
  const press = async () => {
    const button = root.buttons[0];
    assert.ok(button?.dataset.railStart);
    root.dispatchEvent(Object.defineProperty(new Event("click"), "target", { value: button }));
    await setImmediate();
  };
  const openResult = () => {
    const latest = messages.at(-1);
    assert.equal(latest?.text, word("workbench.home.open-failed"));
    assert.ok(latest.action);
    assert.equal(latest.action.label, word("workbench.home.open-result"));
    latest.action.onClick();
  };
  return { host, project, calls, reads, messages, opened, press, openResult, word };
}

for (const locale of ["zh", "en", "ja"]) test("new from the plugin rail offers to open the same result without creating again in " + locale, async t => {
  const view = await menu(t, locale);
  await view.press();
  const read = Promise.withResolvers<unknown>();
  view.host.next = () => read.promise;
  view.openResult(); view.openResult(); await setImmediate();
  assert.deepEqual(view.calls, [{ owner_plugin_id: owner, target: start }, { owner_plugin_id: owner, target: retry }]);
  assert.deepEqual(view.opened, []);
  read.reject(new Error("Offline")); await setImmediate();
  assert.equal(view.messages.length, 2);
  view.host.next = async () => stage;
  view.openResult(); await setImmediate();
  assert.deepEqual(view.calls.slice(1), Array(2).fill({ owner_plugin_id: owner, target: retry }));
  assert.deepEqual(view.reads, [false, true, true], "only creation is a write");
  assert.deepEqual(view.opened, [stage]);
});

test("changing tabs does not navigate until the person opens the created result in the current pane", async t => {
  const view = await menu(t), creation = Promise.withResolvers<unknown>();
  view.host.first = () => creation.promise;
  await view.press();
  view.host.tab++;
  creation.resolve({ ...created, stage }); await setImmediate();
  assert.deepEqual(view.opened, []);
  view.openResult(); await setImmediate();
  assert.deepEqual(view.opened, [stage]);
  assert.deepEqual(view.calls.map(call => call.target.kind), ["invoke", "open_result"]);
});

for (const when of ["before", "during"]) test("leaving the original project " + when + " reopening prevents navigation", async t => {
  const view = await menu(t), read = Promise.withResolvers<unknown>();
  view.host.next = () => read.promise;
  await view.press();
  if (when === "before") view.project.projectId = "b";
  view.openResult(); await setImmediate();
  view.project.projectId = "b";
  read.resolve(stage); await setImmediate();
  assert.deepEqual(view.opened, []);
  assert.deepEqual(view.calls.map(call => call.target.kind), when === "before" ? ["invoke"] : ["invoke", "open_result"]);
});

for (const [name, result] of [
  ["normal opening", { ...created, stage }], ["missing result", { kind: "invoked" }],
  ["another start action", { kind: "invoked", retry_open: start }],
  ["different installation", { ...created, retry_open: { ...retry, installation: { ...installation, installation_generation: "gen-2" } } }],
] as const) test(name + " never offers to create again", async t => {
  const view = await menu(t);
  view.host.first = async () => result;
  await view.press();
  assert.deepEqual(view.opened, "stage" in result ? [stage] : []);
  assert.deepEqual(view.calls, [{ owner_plugin_id: owner, target: start }]);
  assert.equal(view.messages.at(-1)?.action, undefined);
});

test("a late creation receipt is silent in a different project", async t => {
  const view = await menu(t), creation = Promise.withResolvers<unknown>();
  view.host.first = () => creation.promise;
  await view.press();
  view.project.projectId = "b";
  creation.resolve({ ...created, stage }); await setImmediate();
  assert.deepEqual(view.opened, []);
  assert.deepEqual(view.messages, []);
  assert.deepEqual(view.calls, [{ owner_plugin_id: owner, target: start }]);
});

test("reopening stays on the original plugin and installation until the correct result can be read", async t => {
  const view = await menu(t);
  await view.press();
  for (const wrong of [{ ...stage, owner_plugin_id: "elsewhere" }, { ...stage, installation: { ...installation, install_id: "elsewhere" } }]) {
    view.host.next = async () => wrong;
    view.openResult(); await setImmediate();
    assert.deepEqual(view.opened, []);
  }
  view.host.next = async () => stage;
  view.openResult(); await setImmediate();
  assert.deepEqual(view.opened, [stage]);
  assert.deepEqual(view.calls.slice(1), Array(3).fill({ owner_plugin_id: owner, target: retry }));
});
