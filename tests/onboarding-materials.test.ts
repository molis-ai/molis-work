import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { bindActions } from "../apps/workbench/src/browser/onboarding/actions.js";
import { askView } from "../apps/workbench/src/browser/onboarding/ask.js";
import { createFlow } from "../apps/workbench/src/browser/onboarding/flow.js";
import { groupsOf, materialsView } from "../apps/workbench/src/browser/onboarding/materials.js";
import { createSelection, createSessions, included } from "../apps/workbench/src/browser/onboarding/selection.js";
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
    sources: (["files", "chat", "directory", "sessions"] as const).map(kind => ({ kind, selected: false })) };
  selection.config.ai_available = true;
  const saved: Source[][] = [], staged: [string, string][] = [], starts: Source[][] = [];
  const counts: string[] = [];
  const api = { save: async () => {}, upload: async (_path: string) => {}, count: async () => 3 };
  const globals = {
    document: { body: { dataset: { onboardingMode: "new-project" } }, addEventListener() {}, hidden: false },
    window: { addEventListener() {}, setTimeout: () => 1_000_001 },
    location: { search: "?journey=round&project=p" },
    molisWorkRequest: Object.assign(async (path: string, { body, file }: { body: { sources: Source[] }; file: File }) => {
      if (path.includes("/api/sessions/")) {
        counts.push(path); assert.equal(body, undefined);
        return { project_ai_reads: [{ current: true, allowed: true, counts: { ai_readable: await api.count() } }] };
      }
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
  let finishScan: (() => void) | undefined, pause = false;
  function render() {
    if (pause && progress.counting && !progress.counting.saving) uploads.stop();
    if (finishScan && !page.busy) { finishScan(); finishScan = undefined; pause = false; }
  }
  const uploads = createUploads(selection, progress, page, render, saves.save, store);
  const base = { selection, page, progress, saves, requests: journeyRequests(selection), choices: new Choices(),
    sources: createSelection(selection, false), render, firstRun: false, installWords: async () => false, store, sessions: createSessions(selection), directories: {} };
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
  const scanUntilPaint = async (start: () => Promise<void>, stop: boolean) => {
    const done = Promise.withResolvers<void>();
    finishScan = done.resolve; pause = stop;
    await start(); await done.promise;
    assert.equal(page.error, "");
  };
  return {
    selection, page, api, staged, saved, starts, word, press, counts, sessions: base.sessions,
    click: (action: string) => press({ action }),
    take: (kind: Kind, ...files: File[]) => emit("change", { dataset: { upload: kind }, files }),
    toggle: (kind: Kind, path: string, checked = false) => emit("change", { dataset: { file: kind, path }, id: "file", checked }),
    kept: (kind: Kind) => included(selection.source(kind)!).map(entry => entry.path),
    groups: () => groupsOf(host), view: () => materialsView(host, ""), ask: () => askView(host, null).left,
    pause: (kind: Kind, ...files: File[]) => scanUntilPaint(() => emit("change", { dataset: { upload: kind }, files }), true),
    resume: (kind: Kind, stop = false) => scanUntilPaint(() => press({ action: "continue-scan", kind }), stop),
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

// The first 2500 entries fit in the first scan step. Ignored folder markers pad it without staging thousands of files.
const scan = () => [file("a.txt"), file("b.txt"), ...Array<File>(2498).fill(file(".DS_Store")), file("tail.txt")];
for (const kind of ["files", "chat"] as const) {
  test("ONB-35 a paused " + kind + " scan survives adding files without reading any excluded ones", async t => {
    const r = round(t);
    await r.pause(kind, ...scan());
    assert.deepEqual(r.kept(kind), ["a.txt", "b.txt"]);
    await r.click("begin"); await r.toggle(kind, "a.txt"); await r.click("back");
    await r.take(kind, file("extra.txt"));
    assert.deepEqual(r.kept(kind), ["b.txt", "extra.txt"]);
    assert.ok(r.ask().includes("continue-scan"));
    await r.resume(kind);
    assert.deepEqual(r.kept(kind), ["b.txt", "extra.txt", "tail.txt"]);
    assert.ok(!r.ask().includes("continue-scan"));
    assert.equal(r.staged.length, 0);
    await r.click("begin"); await r.click("read");
    assert.deepEqual(r.staged.map(([name]) => name), ["b.txt", "extra.txt", "tail.txt"]);
    assert.deepEqual(r.starts[0]![0]!.excluded, ["a.txt"]);
  });

  test("ONB-35 removing paused " + kind + " cannot bring it back or resume another source", async t => {
    const r = round(t), other = kind === "files" ? "chat" : "files";
    await r.pause(other, ...scan()); await r.pause(kind, ...scan());
    await r.press({ remove: kind });
    await r.resume(kind);
    assert.deepEqual(r.kept(kind), []);
    assert.deepEqual(r.kept(other), ["a.txt", "b.txt"]);
    assert.ok(r.ask().includes("continue-scan"));
    await r.resume(other);
    assert.deepEqual(r.kept(other), ["a.txt", "b.txt", "tail.txt"]);
    assert.ok(!r.ask().includes("continue-scan"));
    await r.click("begin"); await r.click("read");
    assert.deepEqual(r.starts.map(sources => sources.map(source => source.kind)), [[other]]);
  });
}

test("ONB-35 replacing a paused folder discards its pending files and Continue action", async t => {
  const r = round(t);
  await r.pause("directory", ...scan());
  await r.take("directory", file("example.txt"));
  assert.ok(!r.ask().includes("continue-scan"));
  await r.resume("directory");
  assert.equal(r.page.error, "");
  assert.deepEqual(r.kept("directory"), ["example.txt"]);
});

test("ONB-35 excluded paths and remaining files survive a second pause during Continue", async t => {
  const r = round(t);
  await r.pause("files", ...scan(), ...Array<File>(2499).fill(file(".DS_Store")), file("last.txt"));
  await r.click("begin"); await r.toggle("files", "b.txt"); await r.click("back");
  await r.resume("files", true);
  assert.deepEqual(r.kept("files"), ["a.txt", "tail.txt"]);
  assert.ok(r.ask().includes("continue-scan"));
  await r.resume("files");
  assert.deepEqual(r.kept("files"), ["a.txt", "tail.txt", "last.txt"]);
  assert.ok(!r.ask().includes("continue-scan"));
  assert.equal(r.starts.length, 0);
});

for (const locale of ["zh", "en", "ja"]) test("ONB-35 Continue identifies each paused collection in " + locale, async t => {
  const r = round(t, locale);
  await r.pause("files", ...scan()); await r.pause("chat", ...scan());
  const fileLabel = r.word("workbench.context-onboarding.continue-counting", { name: r.word("workbench.arrange.source.files") });
  const chatLabel = r.word("workbench.context-onboarding.continue-counting", { name: r.word("workbench.context-onboarding.chat-history") });
  assert.notEqual(fileLabel, chatLabel);
  assert.ok(r.ask().includes(fileLabel) && r.ask().includes(chatLabel));
  await r.resume("files");
  assert.ok(!r.ask().includes(fileLabel) && r.ask().includes(chatLabel));
  assert.deepEqual(r.kept("files"), ["a.txt", "b.txt", "tail.txt"]);
  assert.deepEqual(r.kept("chat"), ["a.txt", "b.txt"]);
  await r.press({ remove: "chat" });
  assert.ok(!r.ask().includes(chatLabel));
});

test("ONB-35 a restored local list cannot add a pending file to a selection the Host no longer has", async t => {
  const r = round(t);
  await r.pause("files", ...scan());
  // Restoring the round found the old local scan but no longer has this source in the saved selection.
  r.selection.journey!.sources = [{ kind: "files", selected: false }];
  assert.ok(!r.ask().includes("continue-scan"));
  await r.take("files", file("new.txt"));
  assert.ok(!r.ask().includes("continue-scan"));
  await r.resume("files");
  assert.deepEqual(r.kept("files"), ["new.txt"]);
  await r.click("begin"); await r.click("read");
  assert.deepEqual(r.staged, [["new.txt", "new.txt"]]);
});

for (const locale of ["zh", "en", "ja"]) {
  test("external sessions explain a failed count, then an empty count, without changing access in " + locale, async t => {
    const r = round(t, locale);
    const none = r.word("workbench.context-onboarding.sessions-none"), permit = r.word("workbench.arrange.source.sessions-note");
    const original = r.word("workbench.context-onboarding.request-failed-try-again");
    r.api.count = async () => { throw new Error(original); };
    await r.sessions.refresh(); await r.press({ bring: "sessions" });
    assert.ok(r.ask().includes(original));
    assert.ok(!r.ask().includes(none) && !r.ask().includes(permit));
    assert.ok(r.ask().includes(r.word("workbench.arrange.source.sessions-retry")));
    const saved = r.saved.length;
    r.api.count = async () => 0;
    await r.click("sessions-refresh");
    assert.ok(r.ask().includes(none) && !r.ask().includes(original));
    const wait = Promise.withResolvers<number>();
    r.api.count = () => wait.promise;
    await r.click("sessions-refresh"); await r.click("sessions-refresh");
    wait.resolve(2); await setImmediate();
    await r.click("sessions-refresh");
    assert.equal(r.saved.length, saved);
    assert.equal(r.starts.length, 0);
    assert.deepEqual(r.counts, Array<string>(3).fill("/projects/p/api/sessions/scope?counts=1"));
    assert.ok(!r.ask().includes(none) && !r.ask().includes(permit));
    await r.click("begin");
    assert.equal(r.groups()[0]!.label, r.word("workbench.context-onboarding.sessions-n", { n: 2 }));
    await r.click("read");
    assert.deepEqual(r.starts.map(sources => sources.map(source => source.kind)), [["sessions"]]);
  });

  test("external sessions show the existing permit action only when needed in " + locale, async t => {
    const r = round(t, locale);
    r.selection.sessions = { allowed: false, readable: 0 };
    await r.press({ bring: "sessions" });
    assert.ok(r.ask().includes(r.word("workbench.context-onboarding.sessions-permit-allow")));
    assert.ok(!r.ask().includes(r.word("workbench.context-onboarding.sessions-none")));
    assert.deepEqual(r.counts, []); assert.deepEqual(r.starts, []);
  });
}

test("a session count failure in the materials list is not zero and leaves other material available", async t => {
  const r = round(t), failure = r.word("workbench.context-onboarding.request-failed-try-again");
  r.api.count = async () => { throw new Error(failure); };
  await r.sessions.refresh(); await r.press({ bring: "sessions" });
  await r.take("files", file("a.txt")); await r.click("begin");
  assert.ok(r.view().left.includes(failure) && r.view().actions!.includes("disabled"));
  assert.notEqual(r.groups().find(group => group.key === "source:sessions")!.label, r.word("workbench.context-onboarding.sessions-n", { n: 0 }));
  await r.click("sessions-refresh");
  assert.ok(r.view().left.includes(failure));
  await r.press({ group: "source:sessions" });
  assert.ok(!r.view().left.includes(failure) && !r.view().actions!.includes("disabled"));
  await r.click("sessions-refresh");
  assert.equal(r.counts.length, 2);
  await r.click("read");
  assert.deepEqual(r.staged, [["a.txt", "a.txt"]]);
  assert.deepEqual(r.starts.map(sources => sources.map(source => source.kind)), [["files"]]);
});
