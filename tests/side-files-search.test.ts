import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserBundle } from "./fixtures/workbench-browser-module.js";

const entry = (title: string, folder = "Reports") => ({
  title, folder: [folder], subject: { kind: "workspace_file", id: "folder:" + folder + "/" + title },
});
const pageTwo = "/api/side/files/entries?source=folder&cursor=second";

async function files(locale: string, next: () => Promise<ReturnType<typeof entry>[]>) {
  const packs = [shippedPagePack("workbench", locale)];
  const calls: string[] = [];
  let typed!: () => void, click!: (event: unknown) => void, search!: () => Promise<void>;
  const node = { dataset: {}, querySelector: () => null, addEventListener() {} };
  const list = { ...node, innerHTML: "", setAttribute() {}, querySelectorAll: () => [] };
  const filter = {
    value: "", addEventListener(name: string, fn: typeof typed) { if (name === "input") typed = fn; },
  };
  const root = {
    querySelector: (key: string) => key === "[data-side-files-filter]" ? filter : key === "[data-side-files-list]" ? list : node,
    addEventListener(name: string, fn: typeof click) { if (name === "click") click = fn; },
  };
  const request = async (path: string) => {
    calls.push(path);
    if (path === "/api/side/files/sources?first_pages=1") {
      const page = { entries: Array.from({ length: 500 }, (_, i) => entry("A" + i + ".txt")), next_cursor: "second" };
      return { sources: [{ id: "folder", plugin_id: "system.materials", state: "ready", page }] };
    }
    if (path === "/api/knowledge/states") return { states: [], model_ready: false };
    if (path.startsWith("/api/knowledge/search?q=")) return { cards: [] };
    if (path === pageTwo) return { page: { entries: await next(), next_cursor: null } };
    throw new Error(path);
  };
  const { mountFiles } = runInNewContext(
    pageTextScriptForPacks(locale, packs) + "\n" + browserBundle("browser/side-tools/files/entry"), {
      document: { documentElement: {}, querySelector: () => root, addEventListener() {} },
      setTimeout(fn: typeof search) { search = fn; }, clearTimeout() {}, ResizeObserver: class { observe() {} },
      molisWorkRequest: request,
    },
  ) as { mountFiles(host: unknown): void };
  mountFiles({ route: (path: string) => path, kit: { materialsReader() {} } });
  const press = (key: string, dataset: object) => click({
    target: { nodeType: 1, closest: (selector: string) => selector === key ? { dataset } : null },
  });
  press("[data-side-files-action]", { sideFilesAction: "refresh" });
  await setImmediate();
  return {
    filter, list, calls, text: pageTextForPacks(locale, packs),
    async find(query: string) { filter.value = query; typed(); if (query) await search(); },
    async more() {
      assert.ok(list.innerHTML.includes('data-side-files-more="folder"'));
      press("[data-side-files-more]", { sideFilesMore: "folder" });
      await setImmediate();
    },
  };
}

for (const locale of ["zh", "en", "ja"]) test("file names beyond the first 500 are reachable while searching in " + locale, async () => {
  const view = await files(locale, async () => [entry("North.txt"), entry("Plans.txt", "North"), entry("South.txt")]);
  assert.ok(view.list.innerHTML.includes(view.text("workbench.side-panel-files.load-more")));
  await view.find("North");
  assert.ok(!view.list.innerHTML.includes(view.text("workbench.side-panel-files.nothing-found")));
  assert.ok(view.list.innerHTML.includes(view.text("workbench.side-panel-files.search-next-page")));
  assert.ok(!view.calls.includes(pageTwo));
  await view.more();
  assert.equal(view.filter.value, "North");
  assert.ok(view.list.innerHTML.includes("North.txt") && view.list.innerHTML.includes("Plans.txt"));
  assert.ok(!view.list.innerHTML.includes("South.txt") && !view.list.innerHTML.includes("data-side-files-more"));
  assert.equal(view.calls.filter(path => path === pageTwo).length, 1);
  await view.find("West");
  assert.ok(view.list.innerHTML.includes(view.text("workbench.side-panel-files.nothing-found")));
  await view.find("");
  assert.ok(view.list.innerHTML.includes("A499.txt") && view.list.innerHTML.includes("South.txt"));
});

test("next page errors preserve matching files, the query and a usable retry", async () => {
  let attempts = 0;
  const view = await files("en", async () => {
    if (++attempts === 1) throw new Error("read interrupted");
    return [entry("A499-b.txt")];
  });
  await view.find("A499");
  await view.more();
  assert.ok(view.list.innerHTML.includes("A499.txt") && view.list.innerHTML.includes("data-source-error"));
  await view.more();
  assert.equal(view.filter.value, "A499");
  assert.ok(view.list.innerHTML.includes("A499.txt") && view.list.innerHTML.includes("A499-b.txt"));
  assert.ok(!view.list.innerHTML.includes("data-source-error"));
  assert.equal(attempts, 2);
});
