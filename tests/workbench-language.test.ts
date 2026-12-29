import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { renderLanguageHead, workbenchLanguageResource } from "../apps/workbench/dist/language-resource.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

/** A second window with the actual startup language resource. Only its notice and HTTP timings are controlled. */
function follower(tag: string) {
  const asset = workbenchLanguageResource(renderLanguageHead(tag).split('"')[1]!);
  assert.ok(asset);
  const script = { getAttribute: () => asset.href };
  const window = new EventTarget();
  Object.assign(window, { parent: window, top: window });
  let channel!: EventTarget;
  class Channel extends EventTarget { constructor() { super(); channel = this; } }
  const reads: PromiseWithResolvers<unknown>[] = [], reloads: string[] = [];
  const location = { pathname: "/projects/test/", reload: () => reloads.push(location.pathname) };
  const document = Object.assign(new EventTarget(), {
    currentScript: script, querySelector: (s: string) => s === "script[data-ui-language-resource]" ? script : null,
    documentElement: { dataset: {} }, querySelectorAll: () => [], visibilityState: "visible",
  });
  const page = {
    window, document, location, addEventListener: window.addEventListener.bind(window),
    BroadcastChannel: Channel, navigator: { languages: [tag] }, sessionStorage: { setItem() {} },
    molisWorkRequest(path: string, init: { body?: unknown }) {
      assert.equal(path, "/api/ui/locale");
      assert.equal(init.body, undefined, "following never writes another preference");
      const reply = Promise.withResolvers<unknown>();
      reads.push(reply);
      return reply.promise;
    },
  };
  browserModule("language-entry", page);
  runInNewContext(asset.body, page);
  return {
    reads, reloads, document, window, page,
    send: () => channel.dispatchEvent(new Event("message")),
    async answer(index: number, language: string | null) {
      const reply = reads[index];
      assert.ok(reply);
      if (language) reply.resolve({ tag: language, preference: language, source: "explicit" });
      else reply.reject(new Error("offline"));
      await setImmediate();
    },
  };
}

for (const tag of ["zh", "en", "ja"]) {
  test("FSS-35 a language change during a slow read reaches the " + tag + " window once", async () => {
    const p = follower(tag);
    p.send(); p.send(); p.send();
    assert.equal(p.reads.length, 1);
    await p.answer(0, tag);
    assert.equal(p.reads.length, 2);
    await p.answer(1, tag === "en" ? "ja" : "en");
    assert.deepEqual(p.reloads, ["/projects/test/"]);
  });
}

test("FSS-35 a failed preference read still follows a later change", async () => {
  const p = follower("zh");
  p.send(); p.send();
  await p.answer(0, null);
  await p.answer(1, "ja");
  assert.deepEqual(p.reloads, ["/projects/test/"]);
});

test("FSS-35 switching back does not ask to discard a draft for a superseded language", async () => {
  const p = follower("en");
  let prepared = 0;
  Object.assign(p.page, { molisWorkAccountTransition: { prepare() { prepared++; return false; } } });
  p.send(); p.send();
  await p.answer(0, "ja");
  assert.equal(prepared, 0);
  await p.answer(1, "en");
  assert.equal(prepared, 0);
  assert.deepEqual(p.reloads, []);
});

test("FSS-35 returning while drafts are being checked asks once, and cancel keeps the original text and focus", async () => {
  const p = follower("ja");
  let focused = "", prompted = 0;
  class Element extends EventTarget {
    dataset = {};
    isConnected = true;
    constructor(readonly tag: string) { super(); }
    append() {} setAttribute() {} close() {} remove() {}
    focus() { focused = this.tag; }
    showModal() { prompted++; }
  }
  const field = Object.assign(new Element("textarea"), { value: "Notes  原文\n続きを書く" });
  const shown: Element[] = [];
  Object.assign(p.document, {
    visibilityState: "hidden", activeElement: field, body: new Element("body"),
    createElement(tag: string) { const element = new Element(tag); shown.push(element); return element; },
  });
  const preparing = Promise.withResolvers<boolean>();
  const transition = {
    reloading: false,
    prepare() { this.reloading = true; return preparing.promise; },
    resume() { this.reloading = false; },
  };
  Object.assign(p.page, { HTMLElement: Element, crypto: { randomUUID: () => "draft" }, molisWorkAccountTransition: transition });
  p.send();
  await p.answer(0, "en");
  assert.ok(transition.reloading);
  p.document.visibilityState = "visible";
  p.window.dispatchEvent(new Event("visibilitychange"));
  preparing.resolve(true);
  await setImmediate();
  assert.equal(prompted, 0);
  await p.answer(1, "en");
  assert.equal(prompted, 1);
  assert.equal(focused, "button");
  shown.find(node => node.tag === "dialog")!.dispatchEvent(new Event("cancel", { cancelable: true }));
  await setImmediate();
  assert.deepEqual(p.reloads, []);
  assert.equal(transition.reloading, false);
  assert.equal(field.value, "Notes  原文\n続きを書く");
  assert.equal(focused, "textarea");
});
