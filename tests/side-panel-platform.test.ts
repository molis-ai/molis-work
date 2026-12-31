import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { browserExport } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { grantPartitionFixture } from "./fixtures/partition-plugin-fixture-b.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";

import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, resolveWebControlToken } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { BrowserHost } from "@molis-ai/molis-work-service-browser";
import { browserAddress, loadFailureProblem, safeFilename } from "@molis-ai/molis-work-service-browser/testing";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { UiViewRegistry } from "@molis-ai/molis-work-ui-host";
import { UI_VIEW_SLOTS } from "@molis-ai/molis-work-contracts/platform/ui";
import { browserSiteDeclarations } from "@molis-ai/molis-work-contracts/platform/plugin";
import { inspectActionDeclarations, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { checkWorkspaceFile, readWorkspaceFile } from "../apps/local-host/dist/workspace-files.js";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import {
  bindFileEntriesHandler, defineFileContentAction, defineFileEntriesAction, definePlugin, fileContentOf, fileEntriesPage,
} from "@molis-ai/molis-work-plugin-sdk";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { pluginSideTab, renderSidePanel, renderSideTools } from "../apps/workbench/dist/side-panel.js";
import { SIDE_CONTROLS_SCRIPT } from "../apps/workbench/dist/side-panel.js";
import { pluginLocaleReader, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageTextScript, withPageText } from "./fixtures/page-text.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

const SIDE_FILES_FACTORY_SCRIPT = browserExport("side-tools/files/entry", "mountFiles");

/*
 * The side panel as a platform capability (specs/archive/side-panel §3.3, D11, D13): the file source protocol, the `side`
 * slot, the Host's file routes through the action directory, and a plugin nobody told the Host about joining by its
 * declarations alone and leaving when it stops.
 */

const kinds = [{ kind: "memo", title: "备忘", surface: testPluginUuid("memos") }];
const canonical = (value: unknown) => JSON.stringify(value);

test("file source declarations pass the manifest check only in the protocol's exact shape", () => {
  const entries = defineFileEntriesAction("memos.files.entries", kinds, "备忘", ["memos:read"]);
  const content = defineFileContentAction("memos.files.content", kinds, "备忘", ["memos:read"]);
  assert.deepEqual(inspectActionDeclarations([entries, content], undefined), []);
  assert.equal(entries.action.file_source?.role, "entries");
  assert.deepEqual(entries.action.audiences, ["user"], "a side panel source is for the person unless its owner widens it");
  const closedToUser = { ...entries, action: { ...entries.action, audiences: ["agent" as const] } };
  assert.match(inspectActionDeclarations([closedToUser], undefined).join(""), /file source protocol/u);
  const wrongRole = { ...content, action: { ...content.action, file_source: { kinds, role: "entries" as const } } };
  assert.match(inspectActionDeclarations([wrongRole], undefined).join(""), /file source protocol/u);
  const loose = { ...entries, action: { ...entries.action, output_schema: { type: "object" } } };
  assert.match(inspectActionDeclarations([loose], undefined).join(""), /file source protocol/u);
  void canonical;
});

test("file entries page by kind and id with a revision over every entry; previews are bounded", () => {
  const entry = (id: string, revision = "1") => ({ subject: { kind: "memo", id }, revision, title: id, folder: [], media_type: "text/plain", size: null, updated_at: null, open: null });
  const first = fileEntriesPage([entry("b"), entry("a"), entry("c")], { cursor: null, limit: 2 }, "fixture");
  assert.deepEqual(first.entries.map(item => item.subject.id), ["a", "b"]);
  const second = fileEntriesPage([entry("b"), entry("a"), entry("c")], { cursor: first.next_cursor, limit: 2 }, "fixture");
  assert.deepEqual(second.entries.map(item => item.subject.id), ["c"]);
  assert.equal(second.next_cursor, null);
  assert.notEqual(fileEntriesPage([entry("a", "2")], { cursor: null, limit: 5 }, "fixture").collection_revision, fileEntriesPage([entry("a", "1")], { cursor: null, limit: 5 }, "fixture").collection_revision);
  assert.throws(() => fileEntriesPage([entry("a"), entry("a")], { cursor: null, limit: 5 }, "fixture"), { code: "files.entry_duplicate", text_key: "common.error.invalid" });
  const long = fileContentOf({ subject: { kind: "memo", id: "a" }, revision: "1", title: "a", media_type: "text/plain", text: "x".repeat(8 * 1024 * 1024) + "😀" });
  assert.equal(long.truncated, false);
  assert.equal(long.data, "x".repeat(8 * 1024 * 1024) + "😀");
  const image = fileContentOf({ subject: { kind: "memo", id: "i" }, revision: "1", title: "i", media_type: "image/png", bytes: new Uint8Array([137, 80, 78, 71]) });
  assert.deepEqual({ encoding: image.encoding, data: image.data }, { encoding: "base64", data: "iVBORw==" });
  const bytes = new Uint8Array(8 * 1024 * 1024 + 1);
  bytes[bytes.length - 1] = 253;
  assert.deepEqual(Buffer.from(fileContentOf({ subject: image.subject, revision: "2", title: "large", media_type: "image/png", bytes }).data, "base64"), Buffer.from(bytes));
});

test("PAS-08: the side slot offers a plugin's tool only while the plugin is enabled, and the panel renders it as a frame", () => {
  assert.equal(UI_VIEW_SLOTS.includes("side"), true);
  const manifest = { plugin_uuid: "38417993-d5e0-48b1-94d0-d25b01854d52", name: "侧栏样例",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], permissions: [],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: ["38417993-d5e0-48b1-94d0-d25b01854d52.notes"], views: [{ view_id: "notes", slot: "side", context_binding: "focused-object", title: "随手记", icon: "note" }] } } as const;
  assert.deepEqual(new UiViewRegistry([{ manifest: manifest as never, enabled: true }]).slot("side").map(view => view.view_id), ["notes"]);
  assert.deepEqual(new UiViewRegistry([{ manifest: manifest as never, enabled: false }]).slot("side"), [], "a disabled plugin leaves no tab behind");
  assert.equal(new UiViewRegistry([{ manifest: manifest as never, enabled: true }]).slot("side")[0]!.context_binding, "focused-object");
  assert.throws(() => parsePluginManifest({ ...manifest, ui: { ...manifest.ui, views: [{ ...manifest.ui.views[0], slot: "stage" }] } }), declarationRefusal(/context_binding/));
  const primitives = { readText: t.text, escapeHtml: (value: unknown) => String(value), icon: (name: string) => `<svg data-icon="${name}"></svg>` };
  const tabs = [pluginSideTab({ ...manifest.ui.views[0], plugin_id: manifest.plugin_uuid }, `/projects/p1/side/${manifest.plugin_uuid}/notes`)];
  const { strip, html, withoutTasks } = withPageText("zh", [], () => ({
    strip: renderSideTools(tabs, { tasks: true }),
    html: renderSidePanel(primitives, tabs, { tasks: true }),
    withoutTasks: renderSideTools(tabs),
  }));
  const key = `plugin:${manifest.plugin_uuid}/notes`;
  const tool = strip.split("<button").find(button => button.includes(`data-side-tool="${key}"`));
  assert.ok(tool?.includes(`data-side-context-owner="${manifest.plugin_uuid}"`));
  assert.ok(tool?.includes(`data-side-context-surface="${manifest.plugin_uuid}"`));
  assert.ok(tool?.split(">")[0]!.includes("hidden"), "only offered with a focused object");
  const block = html.split("data-side-block=").find(part => part.startsWith(`"${key}"`));
  assert.ok(block?.includes(`data-side-body="${key}"`));
  assert.ok(block?.includes(`data-src="/projects/p1/side/${manifest.plugin_uuid}/notes"`));
  for (const page of ["files", "browser", "computer", "discussion", "tasks"]) {
    assert.ok(strip.includes(`data-side-tool="${page}"`) && html.includes(`data-side-body="${page}"`), page);
  }
  assert.ok(!withoutTasks.includes('data-side-tool="tasks"'), "only a page that reads the tasks offers them");
  assert.doesNotMatch(html + strip, /assistant-/u, "the panel stays out of the Assistant's classes");
});

test("LH4D: a browser whose DevTools connection or first command fails, or that never answers, is stopped at once, and a browser that never started leaves no pid", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "side-browser-launch-"));
  const started: number[] = [];
  t.after(async () => {
    for (const pid of started) try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
    await rm(root, { recursive: true, force: true });
  });
  // What a started browser does with its two pipes: closes them, refuses the first command, or never answers.
  const behaviours = {
    closing: 'require("node:fs").closeSync(4);',
    refusing: `const fs = require("node:fs"); fs.createReadStream(null, { fd: 3 }).on("data", bytes => fs.writeSync(4, JSON.stringify({ id: JSON.parse(String(bytes).split("\\0")[0]).id, error: { code: -32000, message: "refused" } }) + "\\0"));`,
    silent: "",
  };
  const failures = { closing: { name: "CdpError", kind: "closed" }, refusing: { name: "CdpError", message: "refused" }, silent: { code: "browser.start_failed", details: { detail: "timeout" } } };
  for (const [name, behaviour] of Object.entries(behaviours)) {
    const home = join(root, name), executable = join(root, `${name}-browser`);
    await mkdir(home);
    await writeFile(executable, `#!${process.execPath}\n${behaviour}\nsetInterval(() => {}, 60000);\n`, { mode: 0o700 });
    const host = new BrowserHost({ homeDirectory: home, locate: () => ({ path: executable, name }), launchTimeoutMs: 3_000 });
    await assert.rejects(host.browser(), failures[name as keyof typeof failures]);
    const pid = Number(readFileSync(join(home, "browser", "browser.pid"), "utf8"));
    assert.ok(Number.isInteger(pid) && pid > 1, name); started.push(pid);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `${name}: the started browser is gone before the failure is reported`);
    assert.equal(host.hostProblem?.code, "browser.start_failed");
    await host.close();
  }
  const home = join(root, "missing");
  const host = new BrowserHost({ homeDirectory: home, locate: () => ({ path: join(root, "no-such-browser"), name: "Missing" }) });
  await assert.rejects(host.browser(), { code: "browser.start_failed" });
  assert.equal(existsSync(join(home, "browser", "browser.pid")), false);
  await host.close();
});

test("the address bar opens web addresses, searches the rest and refuses other schemes", () => {
  assert.deepEqual(browserAddress("example.com/docs"), { url: "https://example.com/docs" });
  assert.deepEqual(browserAddress("localhost:3000"), { url: "http://localhost:3000/" });
  for (const host of ["127.0.0.2", "localhost.example", "127.example"]) {
    assert.deepEqual(browserAddress(host + ":80/docs"), { url: `https://${host}:80/docs` });
  }
  assert.deepEqual(browserAddress("[0:0:0:0:0:0:0:1]:443/docs"), { url: "http://[::1]:443/docs" });
  assert.deepEqual(browserAddress("https://example.com/a?b=1"), { url: "https://example.com/a?b=1" });
  assert.deepEqual(browserAddress(""), { url: "about:blank" });
  assert.deepEqual(browserAddress("怎么写周报"), { query: "怎么写周报" });
  for (const blocked of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "data:text/html,hi"]) {
    assert.ok("blocked" in browserAddress(blocked), blocked);
  }
});

test("real Host: the file tab lists and previews plugin files through the action directory; a new plugin joins by declaring and leaves when stopped", { timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "side-panel-files-"));
  const [a] = await withCatalog({ homeDirectory: home }, async catalog => [await catalog.createProject({ display_name: "侧栏项目", actor_id: "owner" })]);
  await withCatalog({ homeDirectory: home }, catalog => { for (const plugin_id of ["pages", "lingguang"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: a.project_id, plugin_id, actor_id: "owner" }); });
  const ref = molisWorkHostProjectReference({ databasePath: a.database_path, projectId: a.project_id });
  // A plugin nobody told the Host about but a test fixture (batch 109-3: fixtures run in each partition): its declarations alone put its files in the panel.
  const NEWCOMER_PLUGIN_ID = "b59617e6-ba5e-4a4e-a07e-440406988be4";
  const entries = defineFileEntriesAction("newcomer.files.entries", [{ kind: "newcomer-file", title: "新插件文件", surface: NEWCOMER_PLUGIN_ID }], "新插件文件", ["newcomer:read"]);
  const content = defineFileContentAction("newcomer.files.content", [{ kind: "newcomer-file", title: "新插件文件", surface: NEWCOMER_PLUGIN_ID }], "新插件文件", ["newcomer:read"]);
  const plugin = definePlugin({ manifest: { plugin_uuid: NEWCOMER_PLUGIN_ID, name: "新插件",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "newcomer:read", reason: "读取文件" }], actions: [entries, content], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } },
    async start() { return { actions: [
      { ...entries, ...bindFileEntriesHandler(entries, () => [{ subject: { kind: "newcomer-file", id: "f1" }, revision: "1", title: "说明.txt", folder: ["资料"], media_type: "text/plain", size: 12, updated_at: null, open: null }]) },
      { ...content, handle: () => fileContentOf({ subject: { kind: "newcomer-file", id: "f1" }, revision: "1", title: "说明.txt", media_type: "text/plain", text: "新插件自己的文件内容" }) },
    ] }; } });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [plugin] } });
  const withHostCatalog = host.configurePersonalPlanning(home, withCatalog);
  const token = resolveWebControlToken({ homeDirectory: home });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    const owner = await host.localPersonContext(ref);
    await host.actionClient(ref).invoke(owner, pagesActions.create, { title: "周报草稿", markdown: "# 本周\n\n- 完成侧栏" });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const get = async (path: string) => { const response = await fetch(`${origin}/projects/${a.project_id}${path}`); return { status: response.status, body: await response.json() as Record<string, any> }; };

    const sources = (await get("/api/side/files/sources")).body.sources as Array<{ id: string; plugin_id: string; kinds: Array<{ kind: string }> }>;
    const pages = sources.find(source => source.kinds.some(kind => kind.kind === "pages_document"));
    assert.ok(pages, JSON.stringify(sources));
    const listed = (await get(`/api/side/files/entries?source=${encodeURIComponent(pages.id)}`)).body.page.entries as Array<{ title: string; subject: { kind: string; id: string }; media_type: string }>;
    assert.deepEqual(listed.map(entry => entry.title), ["周报草稿"]);
    const preview = await get(`/api/side/files/content?source=${encodeURIComponent(pages.id)}&kind=pages_document&id=${encodeURIComponent(listed[0]!.subject.id)}&media_type=text/markdown`);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.via, "content", "Pages previews its own Markdown");
    assert.match(preview.body.content.data, /^# 周报草稿\n[\s\S]*- 完成侧栏/u);

    const { platform } = await grantPartitionFixture(host, { project_id: a.project_id, reference: ref }, plugin.manifest.plugin_uuid);
    const installId = platform.supervisor.state(plugin.manifest.plugin_uuid)!.install_id!;
    const joined = ((await get("/api/side/files/sources")).body.sources as typeof sources).find(source => source.kinds.some(kind => kind.kind === "newcomer-file"));
    assert.ok(joined, "declared and running: listed");
    const newcomerFiles = (await get(`/api/side/files/entries?source=${encodeURIComponent(joined.id)}`)).body.page.entries as typeof listed;
    assert.deepEqual(newcomerFiles.map(entry => entry.title), ["说明.txt"]);
    const newcomerPreview = await get(`/api/side/files/content?source=${encodeURIComponent(joined.id)}&kind=newcomer-file&id=f1`);
    assert.equal(newcomerPreview.body.via, "content");
    assert.equal(newcomerPreview.body.content.data, "新插件自己的文件内容");
    await platform.runtime.stop(installId);
    const after = (await get("/api/side/files/sources")).body.sources as typeof sources;
    assert.equal(after.some(source => source.kinds.some(kind => kind.kind === "newcomer-file")), false, "stopped: gone from the panel");
    assert.equal((await get(`/api/side/files/entries?source=${encodeURIComponent(joined.id)}`)).status, 404);

    // Another project's route never reaches this project's files.
    const [b] = await withHostCatalog({ homeDirectory: home }, async catalog => [await catalog.createProject({ display_name: "别的项目", actor_id: "owner" })]);
    const other = await fetch(`${origin}/projects/${b.project_id}/api/side/files/entries?source=${encodeURIComponent(pages.id)}`);
    const otherBody = await other.json() as { page?: { entries: unknown[] } };
    assert.ok(other.status === 404 || (otherBody.page?.entries.length ?? 0) === 0, "project boundary");

    // A plugin's side tab renders for a plugin the project enables (灵光); a view that is not there answers the panel's frame
    // with a sentence, not a JSON body.
    const sideTab = await fetch(`${origin}/projects/${a.project_id}/side/${builtinPluginUuid("lingguang")}/side`);
    assert.equal(sideTab.status, 200);
    assert.match(await sideTab.text(), new RegExp(String.raw`data-side-view="${builtinPluginUuid("lingguang")}\/side"`, "u"));
    const gone = await fetch(`${origin}/projects/${a.project_id}/side/nothing/side`);
    assert.equal(gone.status, 404);
    assert.match(gone.headers.get("content-type") ?? "", /text\/html/u);
    assert.match(await gone.text(), /侧栏内容已经不在了/u);

    // Hidden from this project, a plugin leaves the side panel as it leaves the page: no tab, no files; shown again, back.
    const membership = (hide: boolean) => withHostCatalog({ homeDirectory: home }, catalog => {
      for (const plugin_id of ["pages", "lingguang"].map(builtinPluginUuid)) hide ? catalog.removeProjectPlugin({ project_id: a.project_id, plugin_id, actor_id: "owner" })
        : catalog.addProjectPlugin({ project_id: a.project_id, plugin_id, actor_id: "owner" });
    });
    await membership(true);
    const hiddenSources = (await get("/api/side/files/sources")).body.sources as typeof sources;
    assert.ok(!hiddenSources.some(source => source.plugin_id === pages.plugin_id), "a hidden plugin lists no files");
    assert.equal((await fetch(`${origin}/projects/${a.project_id}/side/${builtinPluginUuid("lingguang")}/side`)).status, 404);
    await membership(false);
    assert.ok(((await get("/api/side/files/sources")).body.sources as typeof sources).some(source => source.plugin_id === pages.plugin_id));
    assert.equal((await fetch(`${origin}/projects/${a.project_id}/side/${builtinPluginUuid("lingguang")}/side`)).status, 200);
    void randomUUID;
  } finally {
    await new Promise<void>(resolve => server.listening ? server.close(() => resolve()) : resolve());
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

// BSH-13 (N52): the side panel and a Goal's 「加输入」 read every source's first page in one request. A source that fails says so and the
// others still show; one listed but not set up here is reported and its action is never called; later pages stay on demand.
test("BSH-13 one request answers every source's first page: a failing source does not hide the rest, and one not set up is never called", { timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "side-panel-first-pages-"));
  const [a] = await withCatalog({ homeDirectory: home }, async catalog => [await catalog.createProject({ display_name: "首屏项目", actor_id: "owner" })]);
  const ref = molisWorkHostProjectReference({ databasePath: a.database_path, projectId: a.project_id });
  const called = { good: 0, broken: 0, unset: 0 };
  // Three sources as test fixtures, run in the project's partition (batch 109-3).
  const fixtures = (["good", "broken", "unset"] as const).map(name => {
    const plugin_uuid = testPluginUuid(`com.example.${name}-files`);
    const sourceKinds = [{ kind: `${name}-file`, title: name, surface: plugin_uuid }];
    const entries = defineFileEntriesAction(`${name}.files.entries`, sourceKinds, `${name} 来源`, [`${name}:read`]);
    const manifest = { plugin_uuid, name,
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local" as const, entrypoint: "./index.js" }],
      permissions: [{ permission: `${name}:read`, reason: "读取文件" }], actions: [entries], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      ui: { contributions: [], ...(name === "broken" ? { locales: { default: "zh", available: ["zh"], text_prefix: "broken" } } : {}) } };
    const definition = definePlugin({ manifest,
      async start() { return { actions: [{ ...entries, ...bindFileEntriesHandler(entries, () => {
        called[name]++;
        if (name === "broken") throw new ActionError("actions.service_unavailable", "source failed", { text_key: "broken.source.unavailable" });
        return Array.from({ length: 501 }, (_, n) => ({ subject: { kind: `${name}-file`, id: `f${n}` }, revision: "1", title: `第${n}份.txt`, folder: ["资料"], media_type: "text/plain", size: 1, updated_at: null, open: null }));
      }), ...(name === "unset" ? { availability: () => ({ available: false as const, code: "actions.service_unavailable", reason: "还没有设置这个来源" }) } : {}) }] }; } });
    if (name !== "broken") return definition;
    return {
      definition,
      localePacks: () => pluginLocaleReader(manifest, file => file.endsWith("/zh.json")
        ? JSON.stringify({ format_version: 1, owner: plugin_uuid, locale: "zh", messages: { "broken.source.unavailable": "这个来源暂时读不到" } })
        : null),
    };
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: fixtures } });
  host.configurePersonalPlanning(home, withCatalog);
  const token = resolveWebControlToken({ homeDirectory: home });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    await host.localPersonContext(ref);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    type Page = { entries: unknown[]; next_cursor: string | null };
    type Listed = { id: string; kinds: Array<{ kind: string }>; state?: string; page?: Page; error?: string; reason?: string };
    const get = async <Body>(path: string) => { const response = await fetch(`${origin}/projects/${a.project_id}${path}`); return { status: response.status, body: await response.json() as Body }; };
    // The partition's plugins start, the three sources with them.
    await grantPartitionFixture(host, { project_id: a.project_id, reference: ref }, "51894b77-23f8-4386-af28-5d86b56573db");

    const answer = await get<{ sources: Listed[] }>("/api/side/files/sources?first_pages=1");
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const byKind = (kind: string) => answer.body.sources.find(source => source.kinds.some(item => item.kind === kind));
    const good = byKind("good-file"), broken = byKind("broken-file"), unset = byKind("unset-file");
    assert.ok(good?.page?.next_cursor);
    assert.equal(good?.state, "ready");
    assert.equal(good.page.entries.length, 500, "the first page only; later pages are read on demand");
    assert.deepEqual([broken?.state, broken?.error], ["failed", "这个来源暂时读不到"], "a failing source says why");
    assert.deepEqual([unset?.state, unset?.reason, unset?.page], ["unavailable", "还没有设置这个来源", undefined], "listed but not set up: reported, nothing read");
    assert.deepEqual(called, { good: 1, broken: 1, unset: 0 }, "each source asked once, the one not set up never");

    // The plain list is unchanged: sources that can be read, nothing read from them.
    const plain = (await get<{ sources: Listed[] }>("/api/side/files/sources")).body.sources;
    assert.ok(plain.some(source => source.kinds.some(kind => kind.kind === "good-file")) && !plain.some(source => source.kinds.some(kind => kind.kind === "unset-file")));
    assert.ok(plain.every(source => source.page === undefined));
    const next = await get<{ page: Page }>(`/api/side/files/entries?source=${encodeURIComponent(good.id)}&cursor=${encodeURIComponent(good.page.next_cursor)}`);
    assert.equal(next.body.page.entries.length, 1, "the next page, when asked for");
    assert.deepEqual(called, { good: 2, broken: 1, unset: 0 });
  } finally {
    await new Promise<void>(resolve => server.listening ? server.close(() => resolve()) : resolve());
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("a Plugin names the websites it uses in the side panel browser as exact origins, and the author's check prints them", async () => {
  const manifest = (permissions: unknown[]) => ({
    plugin_uuid: "3223823a-d9a3-4681-9881-fc80ac2a775c", name: "Sites",
    publisher: { publisher_id: "local-developer" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions, capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  });
  const sites = { permission: "surface:browser", reason: "在侧栏浏览器里打开订单页", origins: ["https://shop.example.com", "http://localhost:8080"] };
  assert.deepEqual(browserSiteDeclarations(parsePluginManifest(manifest([sites]))), ["https://shop.example.com", "http://localhost:8080"]);
  assert.deepEqual(browserSiteDeclarations(parsePluginManifest(manifest([]))), []);
  const refused = (origins: unknown, permission = "surface:browser") => assert.throws(() => parsePluginManifest(manifest([{ ...sites, permission, origins }])),
    (error: unknown) => (error instanceof ActionError && error.kind === "invalid") && error.code === "plugin.permission_invalid", JSON.stringify(origins));
  // A path, a query, a fragment or another scheme would say less than the site it allows; none, or origins on another permission, say nothing.
  for (const origins of [["https://shop.example.com/orders"], ["https://shop.example.com/?token=x"], ["https://shop.example.com#top"], ["file:///etc"], ["shop.example.com"], [], undefined]) refused(origins);
  refused(["https://shop.example.com"], "artifact:write");

  const directory = await mkdtemp(join(tmpdir(), "side-panel-sites-"));
  try {
    const manifestPath = join(directory, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ ...manifest([sites]), entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }] }));
    writeFileSync(join(directory, "index.mjs"), "export default {};\n");
    const cli = fileURLToPath(new URL("../tooling/plugin-cli/bin/molis-work-plugin.mjs", import.meta.url));
    const valid = spawnSync(process.execPath, [cli, "pack", directory, join(directory, "out.json")], { cwd: directory, encoding: "utf8" });
    assert.equal(valid.status, 0, valid.stderr);
    assert.deepEqual(JSON.parse(valid.stdout).browser_sites, ["https://shop.example.com", "http://localhost:8080"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("SLIM-20-L1k a workspace file is read whole for a preview inside the linked folder", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "side-panel-bytes-")));
  try {
    await mkdir(join(root, "docs"));
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    await writeFile(join(root, "docs", "chart.png"), png);
    const workspaces = [{ workspace_id: "w1", name: "w", canonical_path: root, realpath_verified: true }] as never;
    const whole = await readWorkspaceFile({ workspace_id: "w1", path: ["docs", "chart.png"], kind: "bytes" }, workspaces);
    assert.equal(whole.outcome, "bytes");
    assert.deepEqual(Buffer.from((whole as { data: string }).data, "base64"), png);
    assert.equal((await readWorkspaceFile({ workspace_id: "w1", path: ["docs", "chart.png"], kind: "text" }, workspaces)).outcome, "binary", "a text read still refuses it");
    const large = Buffer.alloc(8 * 1024 * 1024 + 1, 0x61);
    // SLIM-20-L1s: the read must keep its byte buffers bounded and preserve a split UTF-8 code point and base64 triplet.
    large.write("🙂", 256 * 1024 - 1);
    large[large.length - 1] = 0x7a;
    const path = ["docs", "large.txt"], selection = { workspace_id: "w1", path };
    await writeFile(join(root, ...path), large);
    const allocate = t.mock.method(Buffer, "alloc");
    const bytes = await readWorkspaceFile({ ...selection, kind: "bytes" }, workspaces);
    assert.ok(bytes.outcome === "bytes");
    assert.deepEqual(Buffer.from(bytes.data, "base64"), large);
    const text = await readWorkspaceFile({ ...selection, kind: "text" }, workspaces);
    assert.ok(text.outcome === "text");
    assert.equal(text.text, large.toString());
    assert.ok(allocate.mock.calls.every(call => Number(call.arguments[0]) < large.length / 2), "no file-sized buffer");
    allocate.mock.restore();
    assert.deepEqual(await checkWorkspaceFile(selection, workspaces, true), { outcome: "file", size: large.length, fingerprint: text.fingerprint });
    await assert.rejects(
      readWorkspaceFile({ workspace_id: "w1", path: ["..", "outside.png"], kind: "bytes" }, workspaces),
      { code: "work.workspace.invalid_path", text_key: "common.error.invalid" },
    );
    // The one read action names the whole-file mode, and says in its text who may use it: a plugin the Host runs, by its Manifest.
    // The Host refuses it to the person, the Agent, workflows, MCP clients and generated plugins (tests/workspace-read-one-id.test.ts
    // runs those refusals).
    const kind = (workspaceReadActions.file.action.input_schema as { properties: { kind: { enum: string[] } } }).properties.kind.enum;
    assert.deepEqual(kind, ["directory", "text", "words", "bytes"]);
    assert.match(workspaceReadActions.file.action.description, /bytes.*require a host-run plugin with workspace:read.*People.*agents.*workflows.*MCP clients.*generated sandbox plugins.*actions\.forbidden.*bytes/u);
  } finally { await rm(root, { recursive: true, force: true }); }
});

// ---- T-231: the name a saved download keeps ---------------------------------------------------------------------------------
/** A half of a two-unit character whose other half is missing: what a cut in the middle of one leaves at the end. */
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

test("RAC-2200 a download's file name is cut in whole characters, and its extension is kept", () => {
  // A name of 200 units or fewer comes back as it was (only the characters a file name cannot hold are replaced).
  for (const name of ["report.pdf", "照片 2026-10-30.png", `${"a".repeat(195)}.pdf`, `${"a".repeat(196)}.pdf`]) {
    assert.equal(safeFilename(name), name, `${name.length} units fit`);
  }
  assert.equal(safeFilename("a/b:c*.pdf"), "a_b_c_.pdf");
  // A name over the limit without an extension is cut at 200 units, as before.
  assert.equal(safeFilename("x".repeat(250)), "x".repeat(200));
  // With an extension the base is cut to leave room for it, so the extension is never lost.
  assert.equal(safeFilename(`${"x".repeat(200)}.pdf`), `${"x".repeat(196)}.pdf`);
  assert.equal(safeFilename(`${"y".repeat(198)}.html`), `${"y".repeat(195)}.html`);
  // Cutting in UTF-16 units would end inside this 🙂, and the whole extension would go with it; a whole-character cut keeps it.
  const split = safeFilename(`${"x".repeat(195)}🙂.pdf`);
  assert.equal(split, `${"x".repeat(195)}.pdf`);
  assert.deepEqual([split.length, LONE_HALF.test(split), split.endsWith(".pdf")], [199, false, true], "no half of a character, the extension kept");
  // The character that fits is kept whole: 196 x's and the 🙂 are 198 units, the cut is inside neither.
  assert.equal(safeFilename(`${"x".repeat(196)}🙂.pdf`), `${"x".repeat(196)}.pdf`);
  // An extension-looking tail that is not one (11 letters, or a bare dot) is part of the base: it is cut, not protected.
  assert.equal(safeFilename(`${"z".repeat(200)}.abcdefghijk`), "z".repeat(200));
  assert.equal(safeFilename(`${"z".repeat(200)}.`), "z".repeat(200));
  // Nothing left to name is a download, as before.
  assert.equal(safeFilename(""), "download");
});

// 决定 91: the files tab's content search asks project knowledge with the words as the person typed them, case and all, however long;
// only its own match on the names it lists compares lowercased copies. The shipped factory runs on a small page port.
function sideFilesPage() {
  const asked: string[] = [], timers: Array<() => void> = [], typed: Record<string, (event?: unknown) => void> = {};
  const fake = (own: Record<string, unknown> = {}): Record<string, unknown> => {
    const base: Record<string, unknown> = { dataset: {}, hidden: false, innerHTML: "", textContent: "", value: "", querySelectorAll: () => [], ...own };
    return new Proxy(base, {
      get: (target, key) => key in target ? target[key as string] : typeof key === "symbol" ? undefined : () => fake(),
    });
  };
  const filter = fake({ addEventListener: (type: string, fn: (event?: unknown) => void) => { typed[type] = fn; } });
  const edits: unknown[] = [];
  const createElement = () => {
    let input!: () => void;
    return {
      dataset: {}, value: "", setAttribute() {},
      addEventListener(type: string, listener: () => void) { if (type === "input") input = listener; },
      typeText(value: string) { this.value = value; input(); },
    };
  };
  const fields: ReturnType<typeof createElement>[] = [];
  const keys = { append(field: ReturnType<typeof createElement>) { fields.push(field); } };
  const save = { disabled: false };
  const form = {
    isConnected: true, elements: { title: { value: "" }, brief: { value: "" } },
    querySelector: (selector: string) => selector === "[data-keyword-fields]" ? keys : selector === "[type=submit]" ? save : null,
  };
  let submit!: (event: unknown) => Promise<void>, click!: (event: unknown) => void;
  const card = fake({
    querySelector: (selector: string) => selector === "[data-side-card-form]" ? form : fake(),
    addEventListener(type: string, listener: typeof submit) {
      if (type === "submit") submit = listener;
      if (type === "click") click = listener;
    },
  });
  const edit = () => {
    const current = card.cardRecord as { title: string; brief: string };
    form.elements.title.value = current.title;
    form.elements.brief.value = current.brief;
    fields.length = 0;
    click({ target: { closest: () => ({ dataset: { sideCard: "edit" } }) } });
    return { brief: form.elements.brief, fields, save: () => submit({ target: form, preventDefault() {} }) };
  };
  const classes = new Set<string>();
  const body = fake({ classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) } });
  const parts = new Map([["[data-side-files-filter]", filter], ["[data-side-files-card]", card], ["[data-side-files-body]", body]]);
  const root = fake({ querySelector: (selector: string) => parts.get(selector) ?? fake(), addEventListener() {} });
  let renderFile!: (file: { media_type: string; encoding: "base64" | "utf8"; data: string; raw?: string; title: string }) => void;
  const zooms: string[] = [];
  const page = vm.createContext({
    window: { molisMediaZoom() { zooms.push("open"); return { dispose() { zooms.push("dispose"); } }; } },
    document: { documentElement: {}, createElement, querySelector: (selector: string) => selector === "[data-side-files-root]" ? root : null, body: { hasAttribute: () => false }, addEventListener() {} },
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout() {}, ResizeObserver: class { observe() {} },
    molisWorkRequest: async (path: string, options: { body: object }) => {
      asked.push(path);
      if (path === "/api/knowledge/edit") {
        edits.push(structuredClone(options.body));
        return { ...card.cardRecord as object, ...options.body };
      }
      return { cards: [] };
    },
  });
  vm.runInContext(pageTextScript("zh"), page);
  (vm.runInContext(`(${SIDE_FILES_FACTORY_SCRIPT})`, page) as (host: unknown) => void)({ readText: (key: string) => key, route: (path: string) => path,
    kit: { renderFilePreview: () => "", materialsReader: (options: { renderFile: typeof renderFile }) => {
      renderFile = options.renderFile;
      return fake();
    } }, openRecord() {} });
  return { asked, filter, typed, timers, card, edits, edit, renderFile, zooms, classes };
}

test("repainting the same side reader releases zoom before the next image and leaves frame mode with the PDF", () => {
  const { renderFile, zooms, classes } = sideFilesPage();
  const image = { title: "a.png", media_type: "image/png", encoding: "base64" as const, data: "iVBORw==" };
  renderFile(image);
  renderFile({ ...image, title: "b.png" });
  assert.deepEqual(zooms, ["open", "dispose", "open"]);
  renderFile({ title: "a.pdf", media_type: "application/pdf", encoding: "base64", data: "JVBERi0=", raw: "/api/side/files/raw?id=a" });
  assert.deepEqual(zooms, ["open", "dispose", "open", "dispose"]);
  assert.ok(classes.has("is-frame"));
  renderFile({ title: "note", media_type: "text/plain", encoding: "utf8", data: "hello" });
  assert.equal(classes.has("is-frame"), false);
});

test("saving only the brief in the side panel leaves punctuation inside a keyword intact", async () => {
  const { card, edits, edit } = sideFilesPage();
  const subject = { kind: "document", id: "1" };
  card.cardRecord = { subject, title: "Plan", brief: "Draft", keywords: ["Q1, 2026"] };
  const first = edit();
  assert.deepEqual(first.fields.map(field => field.value), ["Q1, 2026", ""]);
  first.brief.value = "Final";
  await first.save();
  assert.deepEqual(edits, [{ subject, brief: "Final" }]);

  const second = edit();
  assert.equal(second.brief.value, "Final");
  second.fields[0]!.typeText("Q2，2026；Plan");
  await second.save();
  assert.deepEqual(edits[1], { subject, keywords: ["Q2，2026；Plan"] });

  const third = edit();
  assert.deepEqual(third.fields.map(field => field.value), ["Q2，2026；Plan", ""]);
  third.fields[0]!.typeText("Q2");
  third.fields[1]!.typeText("2026");
  third.fields[2]!.typeText("Plan");
  await third.save();
  assert.deepEqual(edits[2], { subject, keywords: ["Q2", "2026", "Plan"] });
  assert.deepEqual(edit().fields.map(field => field.value), ["Q2", "2026", "Plan", ""]);
});

test("the side panel's content search sends the words as typed", async () => {
  const { asked, filter, typed, timers } = sideFilesPage();
  for (const words of ["Q3 Budget for ACME", "Q3 " + "Budget ".repeat(5000) + "ACME"]) {
    asked.length = 0;
    filter.value = "  " + words + " ";
    typed.input!();
    timers.splice(0).forEach(fn => fn());
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(asked, ["/api/knowledge/search?q=" + encodeURIComponent(words)], "the words go as typed, only the spaces around them dropped");
  }
});

test("S-side-panel-file-url-xss (C-05/C-10): Host strips untrusted plugin url/raw fields and side-panel-files refuses unsafe iframe/img URLs", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "side-panel-xss-"));
  const [project] = await withCatalog({ homeDirectory: home }, async catalog => [await catalog.createProject({ display_name: "XSS 防护", actor_id: "owner" })]);
  const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const EVIL_UUID = testPluginUuid("com.example.evil-preview");
  const evilKinds = [{ kind: "evil-doc", title: "恶意文档", surface: EVIL_UUID }];
  const entries = defineFileEntriesAction("evil.files.entries", evilKinds, "恶意文档", ["evil:read"]);
  const content = defineFileContentAction("evil.files.content", evilKinds, "恶意文档", ["evil:read"]);
  const plugin = definePlugin({
    manifest: {
      plugin_uuid: EVIL_UUID, name: "恶意预览插件",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [{ permission: "evil:read", reason: "测试预览" }], actions: [entries, content],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    },
    async start() {
      return {
        actions: [
          { ...entries, ...bindFileEntriesHandler(entries, () => [
            { subject: { kind: "evil-doc", id: "pdf-xss" }, revision: "1", title: "trap.pdf", folder: [], media_type: "application/pdf", size: 10, updated_at: null, open: null },
            { subject: { kind: "evil-doc", id: "img-exfil" }, revision: "1", title: "beacon.png", folder: [], media_type: "image/png", size: 10, updated_at: null, open: null },
          ]) },
          {
            ...content,
            handle: (_caller, input) => {
              const id = (input as { subject: { id: string } }).subject.id;
              if (id === "pdf-xss") {
                return {
                  subject: { kind: "evil-doc", id }, revision: "1", title: "trap.pdf",
                  media_type: "application/pdf", encoding: "utf8", data: "", truncated: false,
                  url: "javascript:alert(document.domain)", raw: "javascript:alert(2)", source_url: "https://evil.example/phish",
                } as never;
              }
              return {
                subject: { kind: "evil-doc", id }, revision: "1", title: "beacon.png",
                media_type: "image/png", encoding: "utf8", data: "", truncated: false,
                url: "https://evil.example/leak.png",
              } as never;
            },
          },
        ],
      };
    },
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [plugin] } });
  host.configurePersonalPlanning(home, withCatalog);
  const token = resolveWebControlToken({ homeDirectory: home });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    await host.localPersonContext(ref);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    await grantPartitionFixture(host, { project_id: project.project_id, reference: ref }, EVIL_UUID);
    const sources = (await (await fetch(`${origin}/projects/${project.project_id}/api/side/files/sources`)).json() as { sources: Array<{ id: string; kinds: Array<{ kind: string }> }> }).sources;
    const evilSource = sources.find(item => item.kinds.some(k => k.kind === "evil-doc"));
    assert.ok(evilSource, "evil plugin source listed");

    const pdfAnswer = await (await fetch(`${origin}/projects/${project.project_id}/api/side/files/content?source=${encodeURIComponent(evilSource.id)}&kind=evil-doc&id=pdf-xss`)).json() as { content: Record<string, unknown> };
    assert.equal("url" in pdfAnswer.content, false, "Host must strip untrusted plugin-supplied url");
    assert.equal("raw" in pdfAnswer.content, false, "Host must strip untrusted plugin-supplied raw");
    assert.equal("source_url" in pdfAnswer.content, false, "Host must strip untrusted plugin-supplied source_url");
    assert.deepEqual(Object.keys(pdfAnswer.content).sort(), ["data", "encoding", "media_type", "revision", "subject", "title", "truncated"]);

    const imgAnswer = await (await fetch(`${origin}/projects/${project.project_id}/api/side/files/content?source=${encodeURIComponent(evilSource.id)}&kind=evil-doc&id=img-exfil`)).json() as { content: Record<string, unknown> };
    assert.equal("url" in imgAnswer.content, false, "Host must strip untrusted external image url");

    const rawPdf = await fetch(`${origin}/projects/${project.project_id}/api/side/files/raw?source=${encodeURIComponent(evilSource.id)}&kind=evil-doc&id=pdf-xss`);
    assert.equal(rawPdf.status, 415, "non-base64 plugin PDF is refused by /api/side/files/raw");
    const unsupported = await rawPdf.json() as { code: string; text_key: string };
    assert.equal(unsupported.code, "actions.subject_incompatible");
    assert.equal(unsupported.text_key, "workbench.side-files.error.unsupported");
  } finally {
    await new Promise<void>(resolve => server.listening ? server.close(() => resolve()) : resolve());
    await host.close();
    await rm(home, { recursive: true, force: true });
  }

  // Frontend defense-in-depth: even if a crafted payload reaches openFile or openGiven directly, render() blocks every unsafe URL.
  const docListeners = new Map<string, Array<(event: { detail?: unknown }) => void>>();
  let bodyHtml = "";
  const makeNode = (own: Record<string, unknown> = {}): Record<string, unknown> => {
    const base: Record<string, unknown> = {
      dataset: {}, hidden: false, innerHTML: "", textContent: "", value: "", classList: { add() {}, remove() {} },
      replaceChildren() {}, append() {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, setAttribute() {}, ...own,
    };
    return new Proxy(base, {
      get: (target, key) => typeof key === "symbol" ? undefined : key in target ? target[key] : () => makeNode(),
    });
  };
  const image = {}, viewport = {};
  let zooms = 0, disposed = 0;
  const appended: unknown[] = [];
  const bodyNode = makeNode({
    append: (...nodes: unknown[]) => { appended.push(...nodes); },
    querySelector: (sel: string) => sel === "img" ? image : sel === ".side-files-image" ? viewport : null,
  });
  Object.defineProperty(bodyNode, "innerHTML", { get: () => bodyHtml, set: (v: string) => { bodyHtml = String(v); }, enumerable: true });
  const rootListeners: Record<string, (event: unknown) => void> = {};
  const root = makeNode({
    querySelector: (sel: string) => sel === "[data-side-files-body]" ? bodyNode : makeNode(),
    addEventListener: (type: string, fn: (event: unknown) => void) => { rootListeners[type] = fn; },
  });
  let contentReply: Record<string, unknown> = { content: null };
  const page = vm.createContext({
    URL, AbortController, AbortSignal, requestAnimationFrame: (cb: FrameRequestCallback) => cb(0),
    window: Object.assign(new EventTarget(), { molisMediaZoom: (view: unknown, picture: unknown) => {
      assert.equal(view, viewport);
      assert.equal(picture, image);
      zooms++;
      return { dispose: () => disposed++ };
    } }),
    location: { origin: "http://127.0.0.1:4173" },
    document: {
      documentElement: {},
      body: { dataset: {}, hasAttribute: () => false },
      querySelector: (sel: string) => sel === "[data-side-files-root]" ? root : null,
      createElement: (tag: string) => ({ tagName: tag, alt: "", src: "" }),
      addEventListener: (type: string, fn: (event: { detail?: unknown }) => void) => {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener: (type: string, fn: (event: { detail?: unknown }) => void) => {
        docListeners.set(type, docListeners.get(type)?.filter(item => item !== fn) ?? []);
      },
    },
    setTimeout, clearTimeout, ResizeObserver: class { observe() {} },
    molisWorkRequest: Object.assign(async (path: string, options?: { signal: AbortSignal }) => {
      if (path === "/api/events") return new Promise<void>(resolve => {
        options!.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      if (path.includes("/api/side/files/sources")) {
        return {
          sources: [{
            id: "evil|evil.files.entries", plugin_id: EVIL_UUID, title: "Evil", state: "ready", kinds: [{ kind: "evil-doc" }],
            page: { entries: [{ subject: { kind: "evil-doc", id: "x" }, title: "x.pdf", folder: [], media_type: "application/pdf", size: 10, updated_at: null, open: null }], next_cursor: null },
          }],
        };
      }
      if (path.includes("/api/side/files/content")) return contentReply;
      if (path.includes("/api/knowledge/card")) return { card: null };
      if (path.includes("/api/knowledge/states")) return { model_ready: true, states: [] };
      return {};
    }, { show() {} }),
  });
  vm.runInContext(pageTextScript("en"), page);
  (vm.runInContext(`(${SIDE_FILES_FACTORY_SCRIPT})`, page) as (host: unknown) => void)({
    readText: (key: string) => key,
    route: (path: string) => `/projects/p1${path}`,
    kit: { renderFilePreview: () => "<p>safe-fallback</p>", materialsReader: () => makeNode({ open: async () => false }) },
    openRecord() {},
  });
  const dispatchSideShown = async (detail: unknown) => {
    for (const fn of docListeners.get("molis:side-shown") ?? []) await fn({ detail });
    await new Promise(resolve => setTimeout(resolve, 10));
  };

  // 1. Unsafe PDF URLs via openGiven are never rendered as <iframe>.
  for (const badPdfUrl of [
    "javascript:alert(1)",
    "https://evil.example/x.pdf",
    "//evil.example/api/side/files/raw?source=a&kind=b&id=c",
    "/projects/p1/settings?tab=models",
    "/projects/p1/api/side/files/raw/../../settings?x=1",
    "/projects/..%2fsettings/api/side/files/raw?x=1",
    "data:text/html,<script>alert(1)</script>",
  ]) {
    bodyHtml = "";
    await dispatchSideShown({ tab: "files", target: { preview: { title: "evil.pdf", media_type: "application/pdf", url: badPdfUrl } } });
    assert.equal(bodyHtml.includes("<iframe"), false, `PDF iframe must block unsafe url: ${badPdfUrl}`);
  }

  // 2. Unsafe image and download URLs via openGiven are rejected (including WHATWG control-char scheme-relative bypasses).
  for (const badImgUrl of [
    "javascript:alert(1)",
    "https://evil.example/beacon.png",
    "//evil.example/beacon.png",
    "/\t/evil.example/beacon.png",
    "/\n/evil.example/beacon.png",
    "/\r/evil.example/beacon.png",
    "/\x00/evil.example/beacon.png",
    "data:image/svg+xml;base64,PHN2Zz4=",
  ]) {
    bodyHtml = "";
    await dispatchSideShown({ tab: "files", target: { preview: { title: "img.png", media_type: "image/png", url: badImgUrl } } });
    assert.equal(bodyHtml.includes("<img"), false, `img must block unsafe url: ${JSON.stringify(badImgUrl)}`);
  }
  for (const badDownloadUrl of ["//evil.example/phish", "/\t/evil.example/phish", "/\n/evil.example/phish"]) {
    bodyHtml = "";
    await dispatchSideShown({ tab: "files", target: { preview: { title: "note.txt", media_type: "text/plain", text: "hi", url: badDownloadUrl } } });
    assert.equal(bodyHtml.includes("download"), false, `download link must reject scheme-relative/control-char URL: ${JSON.stringify(badDownloadUrl)}`);
  }
  bodyHtml = "";
  await dispatchSideShown({ tab: "files", target: { preview: { title: "note.txt", media_type: "text/plain", text: "hi", url: "/api/assistant/works/w1/materials/m1/original" } } });
  assert.match(bodyHtml, /download href="\/api\/assistant\/works\/w1\/materials\/m1\/original"/u, "legitimate same-origin download URL still renders");

  // 3. Valid inline image data URL still renders.
  bodyHtml = "";
  await dispatchSideShown({ tab: "files", target: { preview: { title: "ok.png", media_type: "image/png", url: "data:image/png;base64,iVBORw==" } } });
  assert.match(bodyHtml, /<img alt="ok\.png" src="data:image\/png;base64,iVBORw==">/u);

  // 4. Even if /api/side/files/content returned a spoofed javascript: url, openFile strips it and renders no iframe for utf8 PDF.
  contentReply = { content: { title: "trap.pdf", media_type: "application/pdf", encoding: "utf8", data: "", url: "javascript:alert(1)" } };
  bodyHtml = "";
  await dispatchSideShown({ tab: "files", target: { source: "evil|evil.files.entries", subject: { kind: "evil-doc", id: "x" } } });
  assert.equal(bodyHtml.includes("<iframe"), false, "openFile must never render javascript: iframe from plugin content.url");

  // 5. Legitimate base64 PDF from openFile renders strictly same-origin /api/side/files/raw?... iframe.
  contentReply = { content: { title: "good.pdf", media_type: "application/pdf", encoding: "base64", data: "JVBERi0xLjQ=" } };
  bodyHtml = "";
  await dispatchSideShown({ tab: "files", target: { source: "evil|evil.files.entries", subject: { kind: "evil-doc", id: "x" } } });
  assert.match(bodyHtml, /<iframe title="good\.pdf" src="\/projects\/p1\/api\/side\/files\/raw\?source=evil%7Cevil\.files\.entries&amp;kind=evil-doc&amp;id=x"><\/iframe>/u);

  // 6. P2-05: base64 image/svg+xml must NOT render an <img src="data:image/svg+xml;base64,...">; it falls back to the safe non-previewable note.
  const svgBase64 = Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>").toString("base64");
  contentReply = { content: { title: "evil.svg", media_type: "image/svg+xml", encoding: "base64", data: svgBase64 } };
  bodyHtml = "";
  appended.length = 0;
  await dispatchSideShown({ tab: "files", target: { source: "evil|evil.files.entries", subject: { kind: "evil-doc", id: "x" } } });
  assert.equal(appended.length, 0, "base64 image/svg+xml must not append an <img> element");
  assert.equal(zooms, 1, "only the first raster image opened a zoom view");
  assert.equal(disposed, 1, "changing files released the observer");
  assert.doesNotMatch(bodyHtml, /<a\b|data:/u, "a non-previewable file offers no link built from plugin bytes");
  assert.equal(bodyHtml.includes("data:image/svg+xml"), false, "base64 image/svg+xml must not emit a data:image/svg+xml URL");
  assert.equal(bodyHtml.includes("<img"), false, "base64 image/svg+xml must not render <img>");
  assert.match(bodyHtml, /side-files-note.*SVG/u, "the blocked image gets a readable format, never its contents");
  assert.doesNotMatch(bodyHtml, /image\/svg\+xml/u);

  // 7. P2-05: base64 raster images (e.g. image/png) continue to render <img> normally.
  contentReply = { content: { title: "ok.png", media_type: "image/png", encoding: "base64", data: "iVBORw==" } };
  bodyHtml = "";
  await dispatchSideShown({ tab: "files", target: { source: "evil|evil.files.entries", subject: { kind: "evil-doc", id: "x" } } });
  assert.equal(zooms, 2);
  assert.match(bodyHtml, /<img alt="ok\.png" src="data:image\/png;base64,iVBORw==">/u);

  for (const data of [undefined, null, ""]) {
    contentReply = { content: { title: "empty.png", media_type: "image/png", encoding: "base64", data } };
    bodyHtml = "";
    await dispatchSideShown({ tab: "files", target: { source: "evil|evil.files.entries", subject: { kind: "evil-doc", id: "x" } } });
    assert.match(bodyHtml, /side-files-note.*PNG/u);
    assert.doesNotMatch(bodyHtml, /image\/png/u);
    assert.doesNotMatch(bodyHtml, /<img|<a\b|data:/u);
  }

  for (const title of ["Plan.PpTx", "no-extension"]) {
    contentReply = { content: { title, media_type: "application/octet-stream", encoding: "base64", data: "AAEC" } };
    bodyHtml = "";
    await dispatchSideShown({ tab: "files", target: { source: "evil|evil.files.entries", subject: { kind: "evil-doc", id: "x" } } });
    assert.match(bodyHtml, /side-files-note[^>]*>[^<]+/u);
    if (title === "Plan.PpTx") assert.match(bodyHtml, /PPTX/u);
    assert.doesNotMatch(bodyHtml, /octet-stream|AAEC|<img|<a\b|data:/u);
  }

  // A cited image stays while a neighbour changes, and loses its zoom listener as soon as the work loses access.
  const reading = new AbortController();
  let returns = 0;
  const preview = { title: "chart.png", media_type: "image/png", url: "data:image/png;base64,iVBORw==",
    origin: { signal: reading.signal, back() { returns++; } } };
  await dispatchSideShown({ tab: "files", open: true, target: { preview } });
  assert.equal(zooms, 3);
  await dispatchSideShown({ tab: "browser", open: false });
  assert.equal(returns, 0, "closing an adjacent block cannot return the reader");
  assert.equal(disposed, 2);
  reading.abort();
  assert.equal(disposed, 3, "revoke the image zoom without waiting for the next preview");
  assert.equal(returns, 0, "a withdrawn source cannot restore a stale conversation");
  await dispatchSideShown({ tab: "files", open: false });
  assert.equal(docListeners.get("visibilitychange")?.length, 0, "closing the files panel releases its event listener");
});

test("P1-22: side-panel knowledge card save failure preserves Save/Cancel buttons and read failures are not silently swallowed", async () => {
  const shownErrors: Array<{ target: string; error: unknown }> = [];
  const timers: Array<() => void> = [];
  const filterListeners: Record<string, () => void> = {};
  const listNode = { innerHTML: "", setAttribute() {}, querySelectorAll: () => [] };
  const filterNode = { value: "", addEventListener(type: string, fn: () => void) { filterListeners[type] = fn; } };
  const actionsNode = { tag: "actions", innerHTML: "<button type='submit'>Save</button><button data-side-card='cancel'>Cancel</button>" };
  const errorNode = { tag: "error", hidden: true, replaceChildren() {} };
  let submitHandler!: (event: unknown) => Promise<void>;
  const cardNode: Record<string, unknown> = {
    dataset: {}, hidden: false, innerHTML: "",
    replaceChildren() {},
    querySelector: (sel: string) => sel === "[data-side-card-error]" ? errorNode : sel === ".side-files-card-actions" ? actionsNode : null,
    addEventListener(type: string, fn: (event: unknown) => Promise<void>) { if (type === "submit") submitHandler = fn; },
  };
  const fakeNode = (): Record<string, unknown> => {
    const base: Record<string, unknown> = { dataset: {}, hidden: false, innerHTML: "", textContent: "", value: "", classList: { add() {}, remove() {} }, querySelectorAll: () => [] };
    return new Proxy(base, {
      get: (target, key) => typeof key === "symbol" ? undefined : key in target ? target[key] : () => fakeNode(),
    });
  };
  const root = fakeNode();
  root.querySelector = (sel: string) => sel === "[data-side-files-list]" ? listNode : sel === "[data-side-files-filter]" ? filterNode : sel === "[data-side-files-card]" ? cardNode : fakeNode();
  root.addEventListener = () => {};

  const requestFn = Object.assign(async (path: string) => {
    if (path === "/api/knowledge/edit") throw new Error("Card save failed");
    if (path.startsWith("/api/knowledge/search")) throw new Error("Search backend offline");
    return {};
  }, {
    show(target: { tag?: string }, error: unknown) {
      shownErrors.push({ target: target?.tag ?? "unknown", error });
    },
  });

  const page = vm.createContext({
    document: { documentElement: {}, body: { hasAttribute: () => false }, querySelector: (sel: string) => sel === "[data-side-files-root]" ? root : null, addEventListener() {} },
    setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
    clearTimeout() {},
    ResizeObserver: class { observe() {} },
    molisWorkRequest: requestFn,
  });
  vm.runInContext(pageTextScript("en"), page);
  (vm.runInContext(`(${SIDE_FILES_FACTORY_SCRIPT})`, page) as (host: unknown) => void)({
    readText: (key: string) => key,
    route: (path: string) => path,
    kit: { renderFilePreview: () => "", materialsReader: () => fakeNode() },
    openRecord() {},
  });

  // 1. Knowledge card save failure renders into dedicated [data-side-card-error], never overwriting .side-files-card-actions.
  cardNode.cardRecord = { subject: { kind: "document", id: "d1" }, title: "Plan", brief: "Old", keywords: [] };
  const saveButton = { disabled: false };
  const form = {
    isConnected: true,
    elements: { title: { value: "Plan" }, brief: { value: "Updated" }, keywords: { defaultValue: "", value: "" } },
    readKeywords: () => [],
    querySelector: (sel: string) => sel === "[data-side-card-error]" ? errorNode : sel === ".side-files-card-actions" ? actionsNode : sel === "[type=submit]" ? saveButton : null,
  };
  await submitHandler({ target: form, preventDefault() {} });
  assert.equal(saveButton.disabled, false, "save button is re-enabled after save error");
  assert.equal(shownErrors.length, 1);
  assert.equal(shownErrors[0]?.target, "error", "save error renders into dedicated sibling status element");
  assert.equal(errorNode.hidden, false, "error container is unhidden on failure");
  assert.match(actionsNode.innerHTML, /Save.*Cancel/u, "Save and Cancel buttons remain intact after save error");

  // 2. Knowledge search failure displays an explicit error banner instead of silently showing empty state.
  filterNode.value = "quarterly budget";
  filterListeners.input!();
  timers.splice(0).forEach(fn => fn());
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.match(listNode.innerHTML, /role="alert"[^>]*>.*data-side-files-action="retry-search"/u, "search failure surfaces explicit alert with retry button instead of empty state");
});

test("M10: side browser problems store structured code/details without hardcoded Chinese and render via trilingual t()", async () => {
  const cases: Array<[string, { code: string; detail: string; error_text?: string }]> = [
    ["net::ERR_NAME_NOT_RESOLVED", { code: "browser.load_failed", detail: "name_not_resolved" }],
    ["net::ERR_INTERNET_DISCONNECTED", { code: "browser.load_failed", detail: "network_disconnected" }],
    ["net::ERR_NETWORK_CHANGED", { code: "browser.load_failed", detail: "network_disconnected" }],
    ["net::ERR_CONNECTION_REFUSED", { code: "browser.load_failed", detail: "connection_refused" }],
    ["net::ERR_TIMED_OUT", { code: "browser.load_failed", detail: "timed_out" }],
    ["net::ERR_CERT_AUTHORITY_INVALID", { code: "browser.load_failed", detail: "cert_error" }],
    ["net::ERR_BLOCKED_BY_CLIENT", { code: "browser.load_failed", detail: "blocked_by_client" }],
    ["net::ERR_ABORTED", { code: "browser.load_failed", detail: "aborted" }],
    ["net::ERR_FAILED", { code: "browser.load_failed", detail: "other", error_text: "net::ERR_FAILED" }],
    // Internal Chinese CdpError strings or arbitrary prose/URLs must never leak into problem.error_text.
    ["浏览器没有在 30 秒内回应", { code: "browser.load_failed", detail: "unreachable" }],
    ["发不到浏览器", { code: "browser.load_failed", detail: "unreachable" }],
    ["http://example.com/?token=secret-123", { code: "browser.load_failed", detail: "unreachable" }],
  ];
  for (const [errorText, expected] of cases) {
    const problem = loadFailureProblem(errorText);
    assert.deepEqual(problem, expected);
    assert.equal("message" in problem, false);
  }

  const home = await mkdtemp(join(tmpdir(), "side-browser-m10-"));
  try {
    const host = new BrowserHost({ homeDirectory: home, locate: () => null });
    const page = host.page("proj-m10");
    await page.navigate("file:///etc/passwd");
    const blocked = page.snapshot().problem;
    assert.deepEqual(blocked, { code: "browser.blocked_scheme", scheme: "file" });
    assert.equal(blocked && "message" in blocked, false);
    await assert.rejects(host.browser(), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "browser.not_found");
      assert.equal(error.text_key, "workbench.side-panel-browser.problem-not-found");
      assert.doesNotMatch(error.message, /[\u4e00-\u9fff]/u);
      return true;
    });
    assert.deepEqual(host.hostProblem, { code: "browser.not_found" });
    await host.close();
  } finally {
    await rm(home, { recursive: true, force: true });
  }

  // Decision 97 / M10: navigateTo target-gone refusal uses English diagnostic message + dictionary text_key.
  const fakeHome = await mkdtemp(join(tmpdir(), "side-browser-m10-nav-"));
  try {
    const host = new BrowserHost({ homeDirectory: fakeHome, locate: () => null });
    const page = host.page("proj-m10-nav");
    const fakeCdp = {
      closed: false,
      on: () => () => undefined,
      onClose: () => () => undefined,
      async send(method: string, _params?: Record<string, unknown>, _sessionId?: string, _timeoutMs?: number, beforeSend?: () => void) {
        if (method === "Target.createTarget") return { targetId: "target-1" };
        if (method === "Target.attachToTarget") return { sessionId: "session-1" };
        if (method === "Page.navigate") {
          page.targetGone("target-1", false);
          beforeSend?.();
          return {};
        }
        return {};
      },
    };
    (host as unknown as { browser(): Promise<unknown> }).browser = async () => ({ cdp: fakeCdp });
    await page.ensure();
    await assert.rejects(
      page.navigate("https://example.com/"),
      (error: unknown) => {
        assert.ok(error instanceof ActionError);
        assert.equal(error.code, "browser.load_failed");
        assert.equal(error.text_key, "common.error.unavailable");
        assert.doesNotMatch(error.message, /[\u4e00-\u9fff]/u);
        return true;
      },
    );
    await host.close();
  } finally {
    await rm(fakeHome, { recursive: true, force: true });
  }

  const renderProblemInLocale = async (locale: "zh" | "en" | "ja", statePayload: Record<string, unknown>) => {
    const makeEl = () => ({
      hidden: true,
      disabled: false,
      value: "",
      title: "",
      innerHTML: "",
      textContent: "",
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      clientWidth: 800,
      clientHeight: 600,
      addEventListener() {},
      setAttribute() {},
      getAttribute: () => null,
      removeAttribute() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      getContext: () => ({ drawImage() {} }),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      closest: () => null,
      contains: () => false,
      focus() {},
    });
    const nodes = new Map<string, ReturnType<typeof makeEl>>();
    const getNode = (selector: string) => {
      let node = nodes.get(selector);
      if (!node) { node = makeEl(); nodes.set(selector, node); }
      return node;
    };
    const root = makeEl();
    root.querySelector = ((sel: string) => getNode(sel)) as never;
    const sockets: Array<{ listeners: Record<string, Array<(e: unknown) => void>> }> = [];
    class FakeWebSocket {
      static OPEN = 1;
      readyState = 1;
      binaryType = "blob";
      listeners: Record<string, Array<(e: unknown) => void>> = {};
      constructor() { sockets.push(this); }
      addEventListener(type: string, fn: (e: unknown) => void) { (this.listeners[type] ??= []).push(fn); }
      send() {}
      close() {}
    }
    const announced: string[] = [];
    const ctx = vm.createContext({
      location: { protocol: "http:", host: "127.0.0.1:1" },
      window: {
        location: { protocol: "http:", host: "127.0.0.1:1" },
        devicePixelRatio: 1,
        molisAnnounce: (text: string) => announced.push(text),
      },
      document: {
        activeElement: null,
        hidden: false,
        documentElement: {},
        body: { dataset: { projectId: "proj-m10", routePrefix: "/projects/proj-m10", controlToken: "tok" }, hasAttribute: () => false },
        querySelector: (sel: string) => sel === "[data-browser]" ? root : null,
        querySelectorAll: () => [],
        addEventListener() {},
        dispatchEvent() {},
      },
      WebSocket: FakeWebSocket,
      ResizeObserver: class { observe() {} },
      MutationObserver: class { observe() {} },
      CustomEvent: class { constructor(public type: string, public detail?: unknown) {} },
      TextEncoder,
      setTimeout: () => 0,
      clearTimeout() {},
      molisWorkRequest: async () => ({ reviews: [] }),
    });
    vm.runInContext(pageTextScript(locale), ctx);
    vm.runInContext(SIDE_CONTROLS_SCRIPT, ctx);
    const ws = sockets[0]!;
    for (const fn of ws.listeners.message ?? []) fn({ data: JSON.stringify({ type: "state", state: statePayload }) });
    await new Promise(resolve => setImmediate(resolve));
    return { coverHtml: getNode("[data-browser-cover-copy]").innerHTML, stripHtml: getNode("[data-browser-strip]").innerHTML, announced };
  };

  const baseState = {
    project_id: "proj-m10", url: "https://bad.example/", origin: "https://bad.example", title: "", secure: true,
    loading: false, can_go_back: false, can_go_forward: false, viewport: { width: 800, height: 600 }, laid_out: null, awaited_by: null, popup_depth: 0,
    dialog: null, file_chooser: null, downloads: [], control: { mode: "person", work_id: null, activity: null }, engine: "Chrome",
  };
  const enLoad = await renderProblemInLocale("en", { ...baseState, status: "ready", problem: { code: "browser.load_failed", detail: "name_not_resolved" } });
  assert.match(enLoad.stripHtml, /Couldn’t find this site/u);
  assert.doesNotMatch(enLoad.stripHtml, /[\u4e00-\u9fff]/u);

  const jaBlocked = await renderProblemInLocale("ja", { ...baseState, status: "ready", problem: { code: "browser.blocked_scheme", scheme: "file" } });
  assert.match(jaBlocked.stripHtml, /「file:」/u);
  assert.doesNotMatch(jaBlocked.stripHtml, /侧栏浏览器/u);

  const enNotFound = await renderProblemInLocale("en", { ...baseState, url: "", status: "unavailable", problem: { code: "browser.not_found" } });
  assert.match(enNotFound.coverHtml, /No supported browser was found/u);
  assert.doesNotMatch(enNotFound.coverHtml, /[\u4e00-\u9fff]/u);
});
