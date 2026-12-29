import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserBundle } from "./fixtures/workbench-browser-module.js";

type Handler = (event: unknown) => void;
class Box {
  dataset: Record<string, string> = {};
  events: Record<string, Handler> = {};
  isConnected = true;
  textContent = "";
  children: Box[] = [];
  append(...nodes: Box[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Box[]) { this.children = nodes; }
  addEventListener(name: string, fn: Handler) { this.events[name] = fn; }
  setAttribute() {}
  querySelector(_key: string): Box | null { return null; }
  querySelectorAll() { return []; }
}

const file = (title: string) => ({
  title, subject: { kind: "workspace_file", id: "folder:" + title }, encoding: "utf8", media_type: "text/plain",
  data: title === "A" ? "placeholder" : "other text", revision: title === "A" ? "size:2500000" : "whole",
});
const firstPage = { text: "first page", read_revision: "size:2500000", window: { start: 0, cursor: "c1", next_cursor: null } };

async function fixture(place: "main" | "side") {
  const body = new Box(), main = new Box(), side = new Box();
  const failed: string[] = [];
  main.querySelector = key => key === "[data-materials-stage-body]" ? body : new Box();
  side.querySelector = key => key === "[data-side-files-body]" ? body : Object.assign(new Box(), { value: "" });
  const root = Object.assign(main, {
    dispatchEvent(event: CustomEvent<{ itemId: string }>) {
      if (event.type === "molis-work:item-unreadable") failed.push(event.detail.itemId);
    },
  });
  const pages: PromiseWithResolvers<typeof firstPage>[] = [];
  const request = async (path: string) => {
    if (path === "/api/side/files/sources?first_pages=1") {
      const page = { entries: [file("A"), file("B")].map(item => ({ ...item, folder: [] })), next_cursor: null };
      return { sources: [{ id: "folder", plugin_id: "system.materials", state: "ready", page }] };
    }
    if (path === "/api/knowledge/states") return { states: [], model_ready: false };
    if (path.startsWith("/api/knowledge/card?")) return { card: null };
    if (path.includes("/content?")) {
      const content = file(new URLSearchParams(path.split("?")[1]).get("id")!.slice(-1));
      return place === "main" ? content : { content };
    }
    if (path !== "/api/materials/read") throw new Error(path);
    const page = Promise.withResolvers<typeof firstPage>();
    pages.push(page);
    return page.promise;
  };
  const realm = {
    document: {
      documentElement: {}, addEventListener() {}, createElement: () => new Box(),
      querySelector: (key: string) => key === "[data-side-files-root]" ? side : key.startsWith("[data-work-surface=") ? root : null,
    },
    CustomEvent, ResizeObserver: class { observe() {} },
    molisWorkRequest: Object.assign(request, { show: (el: Box, error: Error) => { el.textContent = error.message; } }),
  };
  const kit = runInNewContext(
    pageTextScriptForPacks("en", [shippedPagePack("workbench", "en")]) + "\n" + browserBundle("browser/materials/reader"), realm,
  ) as { mountMaterialsStage(host: unknown): void };
  const host = { route: (path: string) => path, kit };
  const click = (key: string, dataset: object) => side.events.click({
    target: { nodeType: 1, closest: (selector: string) => selector === key ? { dataset } : null },
  });
  if (place === "main") kit.mountMaterialsStage(host);
  else {
    const { mountFiles } = runInNewContext(browserBundle("browser/side-tools/files/entry"), realm) as { mountFiles(host: unknown): void };
    mountFiles(host);
    click("[data-side-files-action]", { sideFilesAction: "refresh" });
    await setImmediate();
  }
  const select = async (name: string) => {
    const subject = file(name).subject;
    if (place === "main") main.events["molis-work:select-item"]({ detail: { itemId: subject.id } });
    else click("[data-side-file]", { source: "folder", ...subject });
    await setImmediate();
  };
  await select("A");
  return {
    select, pages, failed, body,
    close() {
      if (place === "main") main.isConnected = false;
      else click("[data-side-files-action]", { sideFilesAction: "back" });
    },
    context: () => JSON.parse((place === "main" ? main : body).dataset.assistantContext || "null")?.object?.id,
    retry: async () => { body.children[0].children[1].events.click({}); await setImmediate(); },
  };
}

for (const place of ["main", "side"] as const) {
  test(place + " shows an unreadable file's reason, restores context only after retry displays text", async () => {
    const view = await fixture(place);
    const loading = view.context();
    view.pages[0].reject(new Error("file missing"));
    await setImmediate();
    assert.equal(view.body.children[0].children[0].textContent, "file missing");
    assert.equal(view.context(), undefined);
    assert.equal(loading, undefined);
    assert.deepEqual(view.failed, place === "main" ? ["folder:A"] : []);
    await view.retry();
    assert.equal(view.context(), undefined);
    view.pages[1].resolve(firstPage);
    await setImmediate();
    assert.equal(view.body.children[0].textContent, "first page");
    assert.equal(view.context(), "folder:A");
  });

  test(place + " cannot restore a closed preview on retry", async () => {
    const view = await fixture(place);
    view.pages[0].reject(new Error("file missing"));
    await setImmediate();
    await view.retry();
    view.close();
    view.pages[1].resolve(firstPage);
    await setImmediate();
    assert.equal(view.context(), undefined);
    assert.notEqual(view.body.children[0]?.textContent, "first page");
  });

  for (const result of ["fail", "recover"]) test(place + " ignores an earlier read after switching: " + result, async () => {
    const view = await fixture(place);
    if (result === "recover") {
      view.pages[0].reject(new Error("file missing"));
      await setImmediate();
      await view.retry();
    }
    await view.select("B");
    assert.equal(view.context(), "folder:B");
    const count = view.failed.length;
    if (result === "recover") view.pages[1].resolve(firstPage);
    else view.pages[0].reject(new Error("file missing"));
    await setImmediate();
    assert.equal(view.context(), "folder:B");
    assert.equal(view.body.children[0].textContent, "other text");
    assert.equal(view.failed.length, count);
  });
}
