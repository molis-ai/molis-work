// 设置 › 存储空间 (batch 111-3a): what the page says about the sizes GET /api/settings/storage answers, and that nothing of it loads before it is opened.
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextScript, withPageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { SETTINGS_CLIENT_SCRIPT } from "../apps/workbench/dist/browser-assets.js";
import { workbenchClientSource } from "../apps/workbench/dist/page-assets.js";
import { settingsClientAsset, type WebLocale, type WebPartitionStorageUse, type WebPluginStorageUse, type WebStorageUse } from "@molis-ai/molis-work-app-workbench";
import { renderStorageSettings } from "../apps/workbench/dist/settings-plugins.js";

const MB = 1e6;
const plugin = (plugin_id: string, title: string | null, data: number | null, files: number | null = 0, fixed = 0): WebPluginStorageUse => ({ plugin_id, title, data, files, fixed });
const space = (partition_id: string, title: string, plugins: WebPluginStorageUse[], rest: Partial<WebPartitionStorageUse> = {}): WebPartitionStorageUse =>
  ({ partition_id, title, personal: false, recycled: false, plugins, platform: 0, outputs: 0, ...rest });

const USE: WebStorageUse = {
  shared: 200 * MB,
  partitions: [
    space("personal", "Stored title", [plugin("pages", "Pages", 100 * MB, 50 * MB, 50 * MB)], { personal: true, platform: 10 * MB }),
    space("river", "River <b>", [plugin("pages", "Pages", 20 * MB), plugin("gone-1", null, 30 * MB), plugin("gone-2", null, 5 * MB), plugin("images", "Images", 300, 700 * MB)], { platform: 40 * MB, outputs: 5 * MB }),
    space("boat", "Boat", [plugin("images", "Images", null, 80 * MB)], { recycled: true }),
    space("lost", "Lost", [plugin("images", "Images", null, null)], { platform: null, outputs: null }),
  ],
};

function drawn(use: WebStorageUse, view: "space" | "plugin", locale: WebLocale = "en") {
  const page = createContext({ document: { documentElement: {} } });
  runInContext(pageTextScript(locale), page);
  const { renderStorageRows, storageTotal } = browserModule("settings/storage/entry", page) as typeof import("../apps/workbench/src/browser/settings/storage/entry.js");
  const html = renderStorageRows(use, view, (_key, first) => first);
  const words = (part: string) => part.replace(/<span class="mw-sr-only">[^<]*<\/span>/gu, "").replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ").trim();
  const rows = html.split('<li class="storage-row"').slice(1).map(row => ({
    head: words(row.slice(row.indexOf(">") + 1, row.indexOf("storage-row__body") === -1 ? undefined : row.lastIndexOf("<div", row.indexOf("storage-row__body")))),
    open: /aria-expanded="true"/u.test(row), hidden: /<div class="storage-row__body"[^>]* hidden/u.test(row),
    share: /width:([\d.]+)%/u.exec(row)?.[1],
    lines: [...row.matchAll(/<tr><th scope="row">([\s\S]*?)<\/tr>/gu)].map(line => words(line[1]!)),
    again: row.includes("data-storage-measure") }));
  return { html, rows, total: storageTotal(use) };
}

test("by space: the largest first and open, its plugins by size, then the space's own, then what is shared", () => {
  const { rows, total, html } = drawn(USE, "space");
  assert.deepEqual(rows.map(row => row.head), ["River &lt;b&gt; 800 MB", "My Workbench 210 MB", "Boat In trash At least 80 MB", "Lost Couldn’t read", "Shared across spaces Search, work records, installed plugins 200 MB"]);
  assert.deepEqual(rows.map(row => [row.open, row.hidden]), [[true, false], [false, true], [false, true], [false, true], [false, false]]);
  assert.deepEqual(rows[0]!.lines, ["Images 1 kB — 700 MB", "Plugins not installed here 35 MB — —", "Pages 20 MB — —", "Space data 40 MB — 5 MB"]);
  assert.deepEqual(rows[1]!.lines, ["Pages 100 MB 50 MB 50 MB", "Space data 10 MB — —"]);
  assert.deepEqual(rows.map(row => row.share && Math.round(Number(row.share))), [100, 26, 10, 0, undefined], "bars are measured against the largest row");
  assert.equal(total, "At least 1.3 GB");
  assert.doesNotMatch(html, /gone-1|River <b>/u, "no id stands in for a name, and a title is text");
});

test("a place that could not be read is never shown as empty, and can be measured again where it is", () => {
  const { rows, html } = drawn(USE, "space");
  assert.deepEqual(rows[2]!.lines, ["Images Couldn’t read — 80 MB", "Space data — — —"]);
  assert.deepEqual(rows.map(row => row.again), [false, false, true, true, false]);
  assert.match(html, /1 item could not be read/u);
  assert.match(html, /4 items could not be read/u);
  assert.match(html, /<span aria-hidden="true">—<\/span><span class="mw-sr-only">None<\/span>/u, "nothing there is said aloud too");
  const unshared = drawn({ partitions: [], shared: null }, "space");
  assert.deepEqual(unshared.rows.map(row => [row.head.replace(/ 1 item.*/u, ""), row.again]), [["Shared across spaces Search, work records, installed plugins Couldn’t read", true]]);
});

test("by plugin: the same numbers the other way round, adding up to the same total", () => {
  const { rows, total } = drawn(USE, "plugin");
  assert.deepEqual(rows.map(row => row.head), ["Images At least 780 MB", "Pages 220 MB", "Plugins not installed here 35 MB", "Space data At least 55 MB", "Shared across spaces Search, work records, installed plugins 200 MB"]);
  assert.deepEqual(rows[0]!.lines, ["River &lt;b&gt; 1 kB — 700 MB", "Boat In trash Couldn’t read — 80 MB", "Lost Couldn’t read — Couldn’t read"]);
  assert.deepEqual(rows[1]!.lines, ["My Workbench 100 MB 50 MB 50 MB", "River &lt;b&gt; 20 MB — —"]);
  assert.equal(total, drawn(USE, "space").total);
});

test("sizes and names are in the page's language", () => {
  assert.deepEqual(drawn(USE, "space", "zh").rows.map(row => row.head), ["River &lt;b&gt; 800 MB", "我的工作台 210 MB", "Boat 已移入回收站 至少 80 MB", "Lost 无法读取", "各空间共用 搜索、工作记录、已安装的插件 200 MB"]);
  assert.equal(drawn(USE, "space", "ja").total, "少なくとも 1.3 GB");
});

test("the page opens with nothing measured, offers no clean-up and leads to where space is freed", () => {
  const html = withPageText("zh", [], () => renderStorageSettings("river"));
  assert.match(html, /role="status">[\s\S]*正在统计…/u);
  assert.match(html, /aria-busy="true"/u);
  const views = html.split("data-storage-views")[1]!.split("</div>")[0]!;
  assert.ok(views.startsWith(" hidden>"));
  assert.deepEqual([...views.matchAll(/aria-pressed="(true|false)" data-storage-by="(space|plugin)"/gu)].map(match => match.slice(1)),
    [["true", "space"], ["false", "plugin"]]);
  for (const [href, label] of [["/projects/river/settings/plugins", "卸载插件"], ["/settings/projects", "删除项目"], ["/settings/deleted", "最近删除"]]) {
    assert.ok(html.includes(`href="${href}"`) && html.includes(`aria-label="${label}"`));
  }
  assert.equal((html.match(/<button/gu) ?? []).length, 4, "two views, measure and retry: nothing here deletes");
  assert.match(withPageText("zh", [], () => renderStorageSettings(null)), /href="\/projects\/personal\/settings\/plugins"/u);
});

test("the program and its styles are a file of their own, loaded when the page is opened", () => {
  const program = settingsClientAsset("/assets/molis-work-settings-storage.js");
  assert.ok(program?.includes("/api/settings/storage") && program.includes(".storage-row"));
  for (const [name, script] of [["the workbench", workbenchClientSource()], ["a settings page", SETTINGS_CLIENT_SCRIPT]] as const) {
    assert.ok(script.includes("data-storage-settings"), `${name} knows when to load it`);
    assert.doesNotMatch(script, /api\/settings\/storage|storage-row/u, `${name} does not carry it`);
  }
});
