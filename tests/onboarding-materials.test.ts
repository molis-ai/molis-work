import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { bindActions } from "../apps/workbench/src/browser/onboarding/actions.js";
import { createFlow } from "../apps/workbench/src/browser/onboarding/flow.js";
import { groupsOf, materialsView } from "../apps/workbench/src/browser/onboarding/materials.js";
import { createSelection, included } from "../apps/workbench/src/browser/onboarding/selection.js";
import { Choices, createSaves, journeyRequests, Page, Progress, Selection, type Source } from "../apps/workbench/src/browser/onboarding/state.js";
import { createUploadStore, createUploads } from "../apps/workbench/src/browser/onboarding/uploads.js";
import { installPageClientText, pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

type Kind = "files" | "chat" | "directory";
const file = (name: string, text = name) => new File([text], name, { lastModified: 42 });

// Actual chooser, group and per-file actions, scan and save queue. Only the frame and Host are stand-ins.
function round(t: TestContext, locale = "en") {
  const packs = [shippedPagePack("workbench", locale)], word = pageTextForPacks(locale, packs);
  t.after(installPageClientText(locale, packs));
  const frame = new EventTarget(), selection = new Selection(), progress = new Progress(), page = new Page(), saves = createSaves(selection);
  selection.journey = { id: "round", project_id: "p", existing: true, project_title: "Example", phase: "selecting", summary: null, error: null, model: null,
    sources: (["files", "chat", "directory"] as const).map(kind => ({ kind, selected: false })) };
  selection.config.ai_available = true;
  const saved: Source[][] = [], staged: [string, string][] = [], starts: Source[][] = [];
  const api = { save: async () => {}, upload: async (_path: string) => {} };
  const globals = {
    document: { body: { dataset: { onboardingMode: "new-project" } }, addEventListener() {}, hidden: false },
    window: { addEventListener() {}, setTimeout: () => 1_000_001 },
    location: { search: "?journey=round&project=p" },
    molisWorkRequest: Object.assign(async (path: string, { body, file }: { body: { sources: Source[] }; file: File }) => {
      if (path.endsWith("/selection")) {
        await api.save(); saved.push(body.sources); return { ...selection.journey, sources: body.sources };
      }
      if (path.includes("/files?")) {
        const name = new URL(path, "http://local").searchParams.get("path")!;
        staged.push([name, await file.text()]); await api.upload(name); return { path: name, staged: "staged-" + name };
      }
      if (path.endsWith("/start")) {
        starts.push(saved.at(-1)!.filter(source => source.selected)); return { ...selection.journey, phase: "reading" };
      }
      throw new Error("Unexpected request " + path);
    }, { text: (error: Error) => error.message }),
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  const store = createUploadStore(selection, progress);
  const render = () => {};
  const uploads = createUploads(selection, progress, page, render, saves.save, store);
  const base = { selection, page, progress, saves, requests: journeyRequests(selection), choices: new Choices(),
    sources: createSelection(selection, false), render, firstRun: false, installWords: async () => false, store, sessions: {}, directories: {} };
  const flow = createFlow(base as unknown as Parameters<typeof createFlow>[0]);
  const host = { ...base, ...flow, frame, app: frame, flow, welcome: { endTyping: () => false }, uploads };
  bindActions(host as unknown as Parameters<typeof bindActions>[0]);
  const emit = async (event: string, target: object) => {
    frame.dispatchEvent(Object.defineProperty(new Event(event), "target", { value: target }));
    await setImmediate();
  };
  const press = (dataset: Record<string, string>) => {
    const button = { dataset, closest: (selector: string): object | null => selector === "button" ? button : null };
    return emit("click", button);
  };
  return {
    selection, page, api, staged, saved, starts, word, press,
    click: (action: string) => press({ action }),
    take: (kind: Kind, ...files: File[]) => emit("change", { dataset: { upload: kind }, files }),
    toggle: (kind: Kind, path: string, checked = false) => emit("change", { dataset: { file: kind, path }, id: "file", checked }),
    kept: (kind: Kind) => included(selection.source(kind)!).map(entry => entry.path),
    groups: () => groupsOf(host), view: () => materialsView(host, ""),
  };
}

for (const kind of ["files", "chat"] as const) {
  for (const locale of ["zh", "en", "ja"]) test("ONB-35 " + kind + " shows the actual selection, including none, in " + locale, async t => {
    const r = round(t, locale);
    await r.take(kind, file("a.txt"), file("b.txt")); await r.click("begin");
    const group = r.groups()[0]!;
    await r.toggle(kind, "b.txt");
    const label = r.word("workbench.arrange.materials.partial", { name: group.label, n: 1 });
    assert.ok(label.includes(group.label) && label.includes("1"));
    assert.equal(r.groups()[0]!.label, label);
    assert.ok(r.view().left.includes(label) && r.view().right!.includes(label));
    await r.toggle(kind, "a.txt");
    assert.ok(!r.groups()[0]!.on && r.view().actions!.includes("disabled"));
    assert.ok(r.view().left.includes(r.word("workbench.arrange.materials.choose")));
    await r.click("read"); // a late press of the earlier enabled button
    assert.equal(r.starts.length, 0); assert.equal(r.staged.length, 0);
    assert.equal(r.page.at, "materials");
    await r.press({ group: group.key });
    assert.equal(r.groups()[0]!.label, group.label);
    await r.click("read");
    assert.deepEqual(r.staged.map(([name]) => name), ["a.txt", "b.txt"]);
    assert.equal(r.starts.length, 1);
  });

  test("ONB-35 " + kind + " keeps excluded files when adding files of the same name and retrying a failed upload", async t => {
    const r = round(t);
    await r.take(kind, file("a.txt"), file("b.txt", "one")); await r.click("begin");
    await r.toggle(kind, "b.txt"); await r.click("back");
    await r.take(kind, file("b.txt", "one"), file("b.txt", "two")); await r.click("begin");
    assert.deepEqual(r.kept(kind), ["a.txt", "(2)/b.txt"]);
    r.api.upload = async path => { if (path !== "a.txt") throw new Error("interrupted"); };
    await r.click("read");
    assert.ok(r.page.error); assert.equal(r.starts.length, 0);
    r.api.upload = async () => {};
    await r.click("again");
    assert.deepEqual(r.staged, [["a.txt", "a.txt"], ["(2)/b.txt", "two"], ["(2)/b.txt", "two"]]);
    assert.deepEqual(r.starts.map(sources => sources[0]!.files?.map(entry => entry.path)), [["a.txt", "(2)/b.txt"]]);
    assert.deepEqual(r.starts[0]![0]!.excluded, ["b.txt"]);
  });

  test("ONB-35 " + kind + " whole and individual choices survive a slow preceding save", async t => {
    const r = round(t), wait = Promise.withResolvers<void>();
    await r.take(kind, file("a.txt"), file("b.txt"), file("c.txt")); await r.click("begin");
    r.api.save = () => wait.promise;
    await r.press({ group: r.groups()[0]!.key });
    await r.toggle(kind, "a.txt", true);
    await r.click("read");
    assert.equal(r.staged.length, 0);
    wait.resolve(); await setImmediate();
    assert.deepEqual(r.saved.at(-1)!.find(source => source.kind === kind)!.excluded, ["b.txt", "c.txt"]);
    await r.click("read");
    assert.deepEqual(r.staged, [["a.txt", "a.txt"]]); assert.equal(r.starts.length, 1);
  });
}

test("ONB-35 an unchecked group without local files cannot stop another group being read", async t => {
  const r = round(t);
  await r.take("chat", file("a.txt"), file("b.txt")); await r.take("files", file("c.txt")); await r.click("begin");
  const chat = r.selection.source("chat")!;
  chat.staged_digests = { "a.txt": "a", "b.txt": "b" };
  r.selection.uploads.delete("chat");
  await r.toggle("chat", "a.txt"); await r.toggle("chat", "b.txt");
  await r.click("read");
  assert.deepEqual(r.staged, [["c.txt", "c.txt"]]);
  assert.deepEqual(r.starts.map(sources => sources.map(source => source.kind)), [["files"]]);
});

test("ONB-35 replacing the entire folder does not exclude a new file by the old path", async t => {
  const r = round(t);
  await r.take("directory", file("a.txt"), file("b.txt", "old")); await r.click("begin");
  await r.toggle("directory", "b.txt"); await r.click("back");
  await r.take("directory", file("b.txt", "new")); await r.click("begin");
  await r.click("read");
  assert.deepEqual(r.staged, [["b.txt", "new"]]); assert.equal(r.starts.length, 1);
});

test("ONB-35 the previous list cannot change a read in flight, even after an upload has started", async t => {
  const r = round(t), wait = Promise.withResolvers<void>();
  await r.take("files", file("a.txt"), file("b.txt")); await r.click("begin");
  const group = r.groups()[0]!;
  await r.toggle("files", "b.txt");
  r.api.upload = () => wait.promise;
  await r.click("read");
  assert.deepEqual(r.staged, [["a.txt", "a.txt"]]);
  await r.toggle("files", "b.txt", true); await r.press({ group: group.key }); await r.click("read");
  wait.resolve(); await setImmediate();
  assert.equal(r.page.error, "");
  assert.deepEqual(r.starts.map(sources => sources[0]!.files?.map(entry => entry.path)), [["a.txt"]]);
  assert.deepEqual(r.starts[0]![0]!.excluded, ["b.txt"]);
});

test("ONB-35 a failed earlier save does not prevent the latest group and file choices from being saved", async t => {
  const r = round(t), first = Promise.withResolvers<void>();
  await r.take("files", file("a.txt"), file("b.txt")); await r.click("begin");
  r.api.save = () => first.promise;
  await r.toggle("files", "a.txt");
  await r.toggle("files", "b.txt");
  await r.toggle("files", "a.txt", true);
  r.api.save = async () => {};
  first.reject(new Error("save failed")); await setImmediate();
  assert.deepEqual(r.saved.at(-1)![0]!.excluded, ["b.txt"]);
  assert.equal(r.page.error, "");
  await r.click("read");
  assert.deepEqual(r.staged, [["a.txt", "a.txt"]]);
});
