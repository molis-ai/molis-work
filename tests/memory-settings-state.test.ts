import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { browserModule, cachedPanel } from "./fixtures/workbench-browser-module.js";
import { pageText } from "./fixtures/page-text.js";

const t = { text: pageText("zh") };
const snapshot = (on: boolean) => {
  const prefs = { auto: on, form: true, learn_from_work: on, learn_from_ui: true, auto_merge: true };
  return {
    prefs, preference_setting: { key: "memory.personal_preferences", revision: on ? "a" : "b", value: prefs, layers: {} },
    readers: { assistant: on, plugins: true, plugin: {}, mcp_clients: false }, who: [{ reader: "assistant", name: "助理", opens: [], closed: [] }],
    unfinished: 0,
  };
};
type Request = (path: string, init?: { body: Record<string, unknown> }) => Promise<unknown>;

class Control {
  hidden = false;
  disabled = false;
  checked = false;
  textContent = "";
  innerHTML = "";
  value = "";
  children: Control[] = [];
  files: { name: string; text(): Promise<string> }[] = [];
  firstElementChild = { textContent: "", addEventListener() {} };
  handlers = new Map<string, (event: unknown) => void>();
  constructor(readonly key = "", readonly dataset: Record<string, string> = {}) {}
  addEventListener(type: string, handler: (event: unknown) => void) { this.handlers.set(type, handler); }
  replaceChildren(...children: Control[]) { this.children = children; }
  querySelector() { return null; }
  setAttribute() {}
  matches(selector: string) { return selector === this.key; }
  closest() { return this; }
  focus() {}
}
async function settings(request: Request, dataset: Record<string, string> = {}, locale: "zh" | "en" | "ja" = "zh") {
  const document = Object.assign(new EventTarget(), { createElement: () => new Control() });
  const nodes = new Map<string, Control>();
  const at = (key: string) => {
    if (!nodes.has(key)) nodes.set(key, new Control("[data-memory-" + key + "]"));
    return nodes.get(key)!;
  };
  const handlers = new Map<string, (event: unknown) => void>(), notices: string[] = [];
  const auto = new Control("", { memoryPref: "auto" });
  const root = {
    isConnected: true, contains: () => false, dataset,
    addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
    querySelector: (selector: string) => selector === "[data-memory-follow]" ? null : at(selector.slice("[data-memory-".length, -1)),
    querySelectorAll: (selector: string) => selector === "[data-memory-pref]" ? [auto] : [],
  };
  const { mount } = browserModule("settings/memory/entry", {
    t: { text: pageText(locale) }, document, crypto, AbortController, CustomEvent, Intl, URL, CSS: { escape: (value: string) => value }, window: { molisToast: (message: string) => notices.push(message) },
    format: { list: { text: (values: string[]) => values.join(", ") } },
    molisWorkRequest: Object.assign(request, { show(node: Control, error: Error) { node.textContent = error.message; } }),
  }) as typeof import("../apps/workbench/src/browser/settings/memory/entry.js");
  const panel = cachedPanel(root);
  mount(root as unknown as HTMLElement, panel.retain);
  await setImmediate();
  const change = (target: Control) => handlers.get("change")!({ target });
  const click = (name: string) => handlers.get("click")!({ target: at(name) });
  const file = (name: string, text: Promise<string>) => { at("import").files = [{ name, text: () => text }]; change(at("import")); };
  const choose = (memoryArg = "personal") => at("import-to").children[1]!.handlers.get("click")!({ target: { closest: () => ({ dataset: { memoryArg }, hasAttribute: () => false }) }, stopPropagation() {} });
  return { at, auto, click, change, document, notices, file, choose, panel };
}

for (const saved of [true, false]) test("memory settings catch up on return without hiding the result: " + (saved ? "saved" : "refused"), async () => {
  const delayed = Promise.withResolvers<void>();
  let reads = 0, saves = 0;
  const f = await settings(async (_path, init) => {
    if (init) { saves++; if (!saved) throw new Error("refused"); return snapshot(false); }
    const value = ++reads % 2 === 1;
    if (reads === 4) await delayed.promise;
    return snapshot(value);
  });
  const notify = () => f.document.dispatchEvent(new CustomEvent("molis-work:memory-changed"));
  f.panel.hide(); notify(); notify();
  assert.equal(reads, 1);
  f.panel.show(); await setImmediate();
  assert.equal(f.auto.checked, false);
  notify(); await setImmediate();
  assert.equal(f.auto.checked, true);
  f.auto.checked = false;
  f.change(f.auto);
  await setImmediate();
  assert.equal(reads, 4);
  f.panel.hide(); notify(); notify(); f.panel.show();
  delayed.resolve(); await setImmediate();
  assert.deepEqual([saves, reads, f.auto.checked], [1, 5, true], "a change during verification needs one more read, never another save");
  if (!saved) assert.deepEqual([f.at("error").hidden, f.at("error").textContent], [false, "refused"]);
  f.panel.close(); notify();
  assert.equal(reads, 5);
});

test("a saved memory preference remains visible after an unreadable list and retry reads only", async () => {
  let writes = 0, reads = 0;
  const f = await settings(async (path, init) => {
    if (init) { writes++; assert.equal(path, "/api/memory/prefs"); return snapshot(false); }
    if (++reads === 2) throw new Error("offline");
    return snapshot(reads === 1);
  });
  assert.equal(f.auto.checked, true);
  f.auto.checked = false;
  f.change(f.auto);
  await setImmediate();
  assert.equal(f.auto.checked, false);
  assert.equal(f.at("error").textContent, "offline");
  assert.ok(f.at("who").innerHTML.includes(t.text("workbench.memory-page.read-again")));
  f.click("read-again");
  await setImmediate();
  assert.deepEqual([writes, reads, f.auto.checked, f.at("error").hidden], [1, 3, false, true]);
});

test("a memory reader's saved choice survives a later read failure and an earlier late result", async () => {
  const late = Promise.withResolvers<void>();
  let reads = 0;
  const f = await settings(async (_path, init) => {
    if (init) return { readers: snapshot(false).readers };
    if (++reads === 2) await late.promise;
    else if (reads === 3) throw new Error("offline");
    return snapshot(true);
  });
  const assistant = () => f.at("who").innerHTML.split("</label>")[0]!;
  assert.ok(assistant().includes("checked"));
  f.document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: {} }));
  f.change(new Control("", { memoryReader: "assistant" }));
  await setImmediate();
  late.resolve();
  await setImmediate();
  assert.equal(f.at("error").hidden, false);
  assert.ok(!assistant().includes("checked"));
  assert.equal(f.auto.checked, true, "the reader switch does not change formation");
});

test("cleanup pending or a partial import refreshes other views without announcing full success", async () => {
  let changes = 0;
  const f = await settings(async (_path, init) => {
    if (init) throw new Error("incomplete");
    return snapshot(true);
  });
  f.document.addEventListener("molis-work:memory-changed", () => changes++);
  f.click("forget"); f.click("forget-yes");
  await setImmediate();
  assert.equal(changes, 1);
  assert.equal(f.at("error").textContent, "incomplete");
  assert.deepEqual(f.notices, []);
  f.file("my.json", Promise.resolve("{}"));
  await setImmediate();
  f.choose();
  await setImmediate();
  assert.equal(changes, 2);
  assert.deepEqual(f.notices, []);
});

test("only the most recent memory file is offered, and a failed import keeps that file for an explicit retry", async () => {
  const first = Promise.withResolvers<string>(), writes: Record<string, unknown>[] = [];
  const f = await settings(async (_path, init) => {
    if (!init) return snapshot(true);
    writes.push(init.body);
    if (writes.length === 1) throw new Error("interrupted");
    return { written: 1, skipped: 0, refused: 0 };
  });
  f.file("old.json", first.promise);
  f.file("new.json", Promise.resolve('{"from":"new"}'));
  await setImmediate();
  first.resolve('{"from":"old"}');
  await setImmediate();
  assert.ok(f.at("import-to").children[0]!.textContent.includes("new.json"));
  f.choose();
  await setImmediate();
  assert.equal(f.at("import-to").hidden, false);
  assert.equal(writes.length, 1);
  f.choose();
  await setImmediate();
  assert.equal(f.at("import-to").hidden, true);
  assert.deepEqual(writes.map(one => (one.package as { from: string }).from), ["new", "new"]);
  assert.ok(writes[0]!.operation_id);
  assert.equal(writes[0]!.operation_id, writes[1]!.operation_id);
});

test("project settings offer only the current project, and a later file survives the previous import", async () => {
  const saving = Promise.withResolvers<void>(), writes: Record<string, unknown>[] = [];
  const f = await settings(async (_path, init) => {
    if (!init) return snapshot(true);
    writes.push(init.body);
    await saving.promise;
    return { written: 1, skipped: 0, refused: 0 };
  }, { memoryScope: "project", project: "river", memoryProjects: JSON.stringify([
    { project_id: "river", display_name: "River" }, { project_id: "sea", display_name: "Sea" },
  ]) });
  const picker = () => f.at("import-to").children[1]!;
  f.file("first.json", Promise.resolve('{"title":"one"}'));
  await setImmediate();
  f.choose("projects");
  assert.ok(picker().innerHTML.includes("River"));
  assert.ok(!picker().innerHTML.includes("Sea"));
  f.choose();
  f.file("second.json", Promise.resolve('{"title":"two"}'));
  await setImmediate();
  saving.resolve();
  await setImmediate();
  assert.equal(f.at("import-to").hidden, false);
  assert.ok(f.at("import-to").children[0]!.textContent.includes("second.json"));
  assert.equal(writes.length, 1);
  f.choose();
  await setImmediate();
  assert.notEqual(writes[0]!.operation_id, writes[1]!.operation_id);
});

for (const locale of ["zh", "en", "ja"] as const) test("the memory import receipt distinguishes new entries from existing ones: " + locale, async () => {
  const writes: Record<string, unknown>[] = [], say = pageText(locale);
  const f = await settings(async (_path, init) => {
    if (!init) return snapshot(true);
    writes.push(init.body);
    return { written: 1, skipped: 2, refused: 0 };
  }, {}, locale);
  const file = "Riverside  週報 🍵.json";
  f.file(file, Promise.resolve('{"entries":[{"text":"one"},{"text":"two"},{"text":"three"}]}'));
  await setImmediate();
  assert.equal(f.at("import-to").children[0]!.textContent, say("workbench.settings-memory.import-where", { file }));
  assert.equal(writes.length, 0);
  f.choose("everywhere"); await setImmediate();
  assert.equal(writes.length, 1);
  assert.deepEqual(Array.from(writes[0]!.spaces as string[]), ["*"]);
  assert.equal(f.at("import-to").hidden, true);
  assert.equal(f.notices.length, 1);
  assert.ok(f.notices[0]!.includes(say("workbench.settings-memory.imported-n", { count: 1 })));
  assert.ok(f.notices[0]!.includes(say("workbench.settings-memory.imported-skipped", { count: 2 })));
});
