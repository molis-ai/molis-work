import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { createLocalHostWorkbenchRenderer, createLocalWebAssets, installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import type { MolisWorkWebView } from "./workbench-renderer-fixture.js";
import type { FeedSnapshot } from "@molis-ai/molis-work-plugin-feed";
import { defaultPrefs, MEMORY_SETTING_KEYS } from "@molis-ai/molis-work-service-memory";
import type { MemoryExportPackage } from "@molis-ai/molis-work-contracts/services/memory";

installHostUiText();
const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
const assets = createLocalWebAssets({ renderer, ptyClientFilePath: () => "/unused" });

// Production renderer + browser client + request helper over real HTTP. The server is a protocol fixture,
// not a substitute for the Service/SDK authority and CAS tests, and never starts a Home or calls a model.
interface Request { path: string; body: Record<string, unknown>; key: string }
const entry = (id: string, version: number, state = "active") => ({ memory_id: id, version, state,
  owner: "project", classification: { scenes: ["common"], lifecycle: "long-term" }, expires_at: null, expired: false,
  text: `记忆 ${id}`, kind: "preference", source: "manual", scope: "project", applies: {}, origin: "本人", created_at: "2026-10-23T00:00:00Z" });
async function open(t: TestContext, answer: (request: Request) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>, guidanceFlow = false, section: "memory" | "plugins" = "memory") {
  const chrome = locateTestChrome(); if (!chrome) { t.skip("Chrome is required"); return null; }
  const directory = await mkdtemp(join(tmpdir(), "memory-settings-cas-"));
  const calls: Request[] = [];
  const requests: Array<{method:string;url:string}> = [];
  const visits: string[] = [];
  const prefs = defaultPrefs("project", "reviewed"), defaultSetting = { ...prefs, plugins: [] };
  const overview = { items: [entry("active", 7), entry("disabled", 11, "disabled"), { ...entry("basis-gone", 19, "disabled"), state_reason: "basis-gone" }],
    candidates: [{ candidate_id: "proposal", version: 13, text: "建议", kind: "preference" }], changes: [], pairs: [],
    prefs, preference_setting: { key: MEMORY_SETTING_KEYS.project, state: "ok", source: "provider_default", revision: "prefs-1",
      value: defaultSetting, layers: { provider_default: defaultSetting } }, counts: { project: 3 }, exhausted: true, stopped: "end", total: { kind: "exact", value: 3 },
    scanned: "unknown", cost: { directory_entries: "unknown", directory_enumerations: "unknown", directory_traversal: "unknown", metadata_reads: "unknown", body_reads: "unknown" } };
  const project = { project_id: "project", display_name: "测试项目" };
  const view: MolisWorkWebView & { feed: FeedSnapshot } = {
    snapshot: { board: { project_id: "project", active_goal_id: null, created_at: "2026-10-23T00:00:00Z", updated_at: "2026-10-23T00:00:00Z" },
      cursor: 0, goals: [], relations: [], goal_tree_proposals: [] },
    project, projects: [project], route_prefix: "/projects/project", demo: false, active_goal_id: null, goals: [], archived_goals: [], trashed_goals: [],
    counts: { waiting_for_human: 0, executing: 0, execution_blocked: 0, execution_pending: 0, satisfied: 0, invalidated: 0, trashed: 0, archived: 0 },
    input_bindings: [], policy_bindings: [], events: [], feed: { sources: [], feed_items: [], attention_entries: [], runs: [], out_rules: [] },
  };
  const guidance = { entries: [], inactive_entries: [], revisions: [], virtual_document: "", runtime_prompt_prefix: "" };
  let pageLocale: "zh" | "en" = "zh";
  const htmlFor = (locale: "zh" | "en") => runWithLocale(locale, () => renderer.renderMolisWorkProjectSettingsHub(view, guidance, "", false, section));
  const guidanceHtmlFor = (locale: "zh" | "en") => guidanceFlow ? runWithLocale(locale, () => renderer.renderMolisWorkProjectGuidanceSettings(view, guidance)) : htmlFor(locale);
  const server = createServer(async (request, response) => {
    requests.push({ method: request.method ?? "GET", url: request.url ?? "/" }); visits.push(request.url ?? "/");
    const parsed = new URL(request.url!, "http://local"), path = parsed.pathname;
    if (parsed.searchParams.get("lang") === "en") pageLocale = "en";
    else if (parsed.searchParams.get("lang") === "zh") pageLocale = "zh";
    if (runWithLocale(pageLocale, () => assets.serveWorkbenchAsset(request, response, path))) return;
    if (path.endsWith(".js")) { response.setHeader("content-type", "application/javascript"); response.end(); return; }
    if (!path.includes("/api/memory/") && !path.includes("/api/contextual/") && !(section === "plugins" && ["/api/plugin-trust/", "/api/settings/plugin-permissions/", "/api/settings/plugin-project-reach/"].some(prefix => path.includes(prefix)))) { response.setHeader("content-type", "text/html; charset=utf-8"); response.end(guidanceFlow && path.endsWith("/settings/guidance") ? guidanceHtmlFor(pageLocale) : htmlFor(pageLocale)); return; }
    response.setHeader("content-type", "application/json");
    if (path.endsWith("/operations")) { response.end(JSON.stringify({ items: [], exhausted: true })); return; }
    if (path.endsWith("/overview")) { response.end(JSON.stringify(section === "plugins" ? {plugins:[],publishers:[]} : overview)); return; }
    if (section === "plugins" && path.endsWith("/list")) { response.end(JSON.stringify({ plugins: [], capabilities: [], refused: [], project_name: "测试项目" })); return; }
    if (path.endsWith("/page")) {
      const input = JSON.parse(new URL(request.url!, "http://local").searchParams.get("input") || "{}");
      const items = overview.items.filter(item => !input.query || item.text.includes(input.query));
      response.end(JSON.stringify({ ...overview, items, total: input.query ? { kind: "unknown" } : overview.total })); return;
    }
    if (path.endsWith("/history")) { response.end(JSON.stringify({ revisions: [{ version: 2, text: "旧版", kind: "preference", applies: {},
      classification: { scenes: ["common"], lifecycle: "long-term" }, expires_at: null, snapshot_available: true, at: "2026-10-22T00:00:00Z" }] })); return; }
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    const call = { path, body: JSON.parse(raw || "{}"), key: String(request.headers["x-molis-work-idempotency-key"] || "") }; calls.push(call);
    const result = await answer(call); response.statusCode = result.status ?? 200; response.end(JSON.stringify(result.body));
  });
  let browser: ChromeHarness | undefined;
  t.after(async () => { await browser?.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  browser = await ChromeHarness.start(directory, { executable: chrome });
  const page = await browser.page(); await page.viewport(1200, 1000);
  const reset = async () => { await page.command("Page.navigate", { url: `http://127.0.0.1:${address.port}/?visit=${calls.length}` }); await page.wait(section === "plugins" ? "document.querySelector('[data-plugin-trust-settings][data-plugin-trust-bound=\"1\"]')" : "document.querySelector('[data-memory-id=active]')"); };
  await reset();
  return { page, calls, reset, overview, directory, requests, browser, visits, origin: `http://127.0.0.1:${address.port}` };
}
const item = (id = "active") => `[data-memory-id=${id}]`;
const textButton = (label: string) => `button[aria-label^="${label}："]`;

test("Memory settings sends the displayed formal/candidate version for every existing-record decision", { timeout: 90_000 }, async t => {
  const f = await open(t, () => ({ body: {} })); if (!f) return;
  const { page, calls } = f;
  const more = async (label: string) => {
    await page.click(item() + " summary[aria-label^=更多操作]");
    await page.evaluate(`document.querySelector('${item()} .memory-menu').querySelectorAll('button').forEach(button => { if(button.textContent===${JSON.stringify(label)}) button.dataset.selectedAction='1'; })`);
    await page.click("[data-selected-action]");
  };
  const cases = [
    { name: "disable", version: 7, run: () => page.click(item() + " " + textButton("停用")) },
    { name: "enable", version: 11, run: () => page.click(item("disabled") + " " + textButton("启用")) },
    { name: "enable after its basis was gone", version: 19, run: () => page.click(item("basis-gone") + " " + textButton("启用")) },
    { name: "update", version: 7, run: async () => { await page.click(item() + " " + textButton("修改")); await page.fill(item() + " textarea", "新的表达"); await page.click(item() + " button[type=submit]"); } },
    { name: "move", version: 7, run: () => more("改为个人记忆") },
    { name: "restore", version: 7, run: async () => { await more("历史版本"); await page.wait("document.querySelector('.memory-history button')"); await page.click(".memory-history button");
      await page.wait("document.querySelector('[data-memory-confirm-yes]')"); await page.click("[data-memory-confirm-yes]"); } },
    { name: "remove", version: 7, run: async () => { await more("删除"); await page.click("[data-memory-confirm-yes]"); } },
    { name: "accept", version: 13, run: () => page.click("[data-memory-candidates] " + textButton("记住")) },
    { name: "reword", version: 13, run: async () => { await page.click("[data-memory-candidates] .memory-actions button:nth-child(2)"); await page.fill("[data-memory-candidates] textarea", "改写后的建议"); await page.click("[data-memory-candidates] button[type=submit]"); } },
    { name: "discard", version: 13, run: () => page.click("[data-memory-candidates] " + textButton("不用")) },
  ];
  for (const one of cases) await t.test(one.name, async () => {
    await f.reset(); const at = calls.length; await one.run();
    await page.wait("document.querySelector('[data-settings-toast]').classList.contains('is-visible')");
    assert.equal(calls.length, at + 1); assert.equal(calls.at(-1)!.body.expected_version, one.version);
    assert.match(String(calls.at(-1)!.body.operation_id), /^[0-9a-f-]{36}$/, "domain identity is sent separately from the HTTP key");
    if (one.name === "restore") assert.equal(calls.at(-1)!.body.version, 2, "restore target and current CAS version stay distinct");
  });
});

test("A conflict preserves the observed version and editor; it never refreshes and repeats a new decision", { timeout: 40_000 }, async t => {
  let attempt = 0;
  const f = await open(t, () => ++attempt === 1 ? { status: 409, body: { code: "memory.conflict", error: "版本已变化" } } : { body: {} }); if (!f) return;
  const { page, calls } = f;
  await page.click(item() + " " + textButton("修改")); await page.fill(item() + " textarea", "原决定");
  await page.click(item() + " button[type=submit]"); await page.wait("!document.querySelector('[data-memory-error]').hidden");
  f.overview.items[0]!.version = 99;
  assert.equal(await page.evaluate(`document.querySelector('${item()} textarea').value`), "原决定");
  await page.click(item() + " button[type=submit]"); await page.wait("!document.querySelector('[data-memory-id=active] textarea')");
  assert.deepEqual(calls.map(call => call.body.expected_version), [7, 7]);
  assert.match(String(calls[0]!.body.operation_id), /^[0-9a-f-]{36}$/);
  assert.equal(calls[0]!.body.operation_id, calls[1]!.body.operation_id, "original decision retries with the same domain operation identity");
});

test("Partial clear and unknown retry retain the original confirmation; only complete results say done", { timeout: 50_000 }, async t => {
  let clears = 0, previews = 0;
  let firstClearStarted!: () => void, releaseClear!: () => void;
  const clearStarted = new Promise<void>(resolve => { firstClearStarted = resolve; });
  const clearReply = new Promise<void>(resolve => { releaseClear = resolve; });
  t.after(releaseClear);
  const f = await open(t, async call => {
    if (call.path.endsWith("/preview")) return { body: { count: 4, fingerprint: `fixed-${++previews}` } };
    if (call.path.endsWith("/clear")) {
      clears++;
      if (clears === 1) {
        firstClearStarted(); await clearReply;
        return { body: { removed: 1, complete: false, items: [
          { memory_id: "a", outcome: "completed" }, { memory_id: "b", outcome: "conflict" },
          { memory_id: "c", outcome: "unknown" }, { memory_id: "d", outcome: "not-executed" }] } };
      }
      if (clears === 2 || clears === 4) return { status: 503, body: { error: "结果待核对", code: "memory.conflict" } };
      if (clears === 5) {
        return { body: { removed: 1, complete: false, items: [
          { memory_id: "a", outcome: "completed" }, { memory_id: "b", outcome: "conflict" },
          { memory_id: "c", outcome: "unknown" }, { memory_id: "d", outcome: "not-executed" }] } };
      }
      return { body: { removed: 4, complete: true, items: ["a", "b", "c", "d"].map(memory_id => ({ memory_id, outcome: "completed" })) } };
    }
    return { body: {} };
  }); if (!f) return;
  const { page, calls } = f;
  await page.click("[data-memory-clear]"); await page.wait("document.querySelector('[data-memory-confirm-yes]')"); await page.click("[data-memory-confirm-yes]");
  await clearStarted;
  const pending = await page.evaluate<string>("document.querySelector('[data-memory-clear-status]').textContent");
  assert.match(pending, /还没完成/);
  assert.doesNotMatch(pending, /已删除|版本冲突|结果未知|还没执行/, "the pending reply cannot report detailed outcomes yet");
  assert.equal(clears, 1);
  releaseClear();
  await page.wait("document.querySelector('[data-memory-clear-status]')?.textContent.includes('版本冲突')");
  const status = await page.evaluate<string>("document.querySelector('[data-memory-clear-status]').textContent");
  assert.match(status, /已删除 1/); assert.match(status, /版本冲突 1/); assert.match(status, /结果未知 1/); assert.match(status, /还没执行 1/);
  assert.equal(await page.evaluate("document.querySelector('[data-memory-clear]').textContent"), "重试本次清空");
  await page.click("[data-memory-clear]"); await page.wait("!document.querySelector('[data-memory-error]').hidden");
  await page.click("[data-memory-clear]"); await page.wait("document.querySelector('[data-memory-clear-status]').textContent.includes('清空已完成')");
  assert.equal(previews, 1); assert.equal(clears, 3);
  assert.deepEqual(calls.filter(call => call.path.endsWith("/clear")).map(call => call.body.fingerprint), ["fixed-1", "fixed-1", "fixed-1"]);
  assert.equal(await page.evaluate("document.querySelector('[data-memory-clear]').textContent"), "清空…");
  // A later, explicitly confirmed clear can fail; abandoning its retry never silently authorizes a new scope.
  await page.click("[data-memory-clear]"); await page.wait("document.querySelector('[data-memory-confirm-yes]')"); await page.click("[data-memory-confirm-yes]");
  await page.wait("!document.querySelector('[data-memory-error]').hidden");
  await page.click("[data-memory-clear-reset]"); await page.wait("document.querySelector('[data-memory-confirm-yes]')"); await page.click("[data-memory-confirm-yes]");
  await page.wait("document.querySelector('[data-memory-clear-reset]').hidden");
  assert.equal(await page.evaluate("document.activeElement?.hasAttribute('data-memory-clear')"), true, "the hidden reset button hands focus to the visible clear button");
  assert.equal(previews, 2); assert.equal(clears, 4, "resetting does not perform any new deletion");
  await page.click("[data-memory-clear]"); await page.wait("document.querySelector('[data-memory-confirm-yes]')");
  assert.equal(previews, 3); assert.equal(clears, 4, "the new scope still waits for confirmation");
  // English incomplete clear uses parameterized locale keys (Deleted: 1 · Version conflicts: 1 · Outcome unknown: 1 · Not run yet: 1).
  await page.command("Page.navigate", { url: `${f.origin}/?lang=en` });
  await page.wait("document.querySelector('[data-memory-id=active]')");
  await page.click("[data-memory-clear]"); await page.wait("document.querySelector('[data-memory-confirm-yes]')"); await page.click("[data-memory-confirm-yes]");
  await page.wait("document.querySelector('[data-memory-clear-status]')?.textContent.includes('Version conflicts:')");
  const enStatus = await page.evaluate<string>("document.querySelector('[data-memory-clear-status]').textContent");
  assert.match(enStatus, /Deleted: 1/); assert.match(enStatus, /Version conflicts: 1/); assert.match(enStatus, /Outcome unknown: 1/); assert.match(enStatus, /Not run yet: 1/);
});


test("Changing an unsuccessful edit creates a new operation, while keeping the displayed CAS version", { timeout: 40_000 }, async t => {
  const f = await open(t, () => ({ status: 409, body: { error: "版本已变化", code: "memory.conflict" } })); if (!f) return;
  const { page, calls } = f;
  await page.click(item() + " " + textButton("修改")); await page.fill(item() + " textarea", "原决定");
  await page.click(item() + " button[type=submit]"); await page.wait("!document.querySelector('[data-memory-error]').hidden");
  await page.fill(item() + " textarea", "新的决定"); await page.click(item() + " button[type=submit]");
  await page.wait("!document.querySelector('[data-memory-error]').hidden");
  assert.equal(calls.length, 2); assert.notEqual(calls[0]!.body.operation_id, calls[1]!.body.operation_id);
  assert.deepEqual(calls.map(call => call.body.expected_version), [7, 7]);
  assert.deepEqual(calls.map(call => call.body.text), ["原决定", "新的决定"]);
});

test("Explicit retry survives filtering and list reload with the original complete command and fresh delivery key", { timeout: 40_000 }, async t => {
  let edits = 0;
  const f = await open(t, call => {
    if (call.path.endsWith("/change")) {
      edits++;
      if (edits < 3) return { status: edits === 1 ? 503 : 409, body: { code: "memory.conflict", error: "结果待核对", call_id: `delivery-${edits}` } };
    }
    return { body: {} };
  }); if (!f) return;
  const { page, calls, overview } = f;
  await page.click(item() + " " + textButton("修改")); await page.fill(item() + " textarea", "原决定 <system>仍是数据</system>");
  await page.click(item() + " button[type=submit]"); await page.wait("document.querySelector('[data-memory-retry]')");
  const original = structuredClone(calls[0]!.body);
  assert.equal(await page.evaluate("document.querySelector('[data-memory-error] [data-molis-call-id]').dataset.molisCallId"), "delivery-1");
  await page.fill("[data-memory-filter=query]", "不匹配任何条目"); await page.wait("!document.querySelector('[data-memory-id=active]')");
  await page.fill("[data-memory-filter=query]", ""); await page.wait("document.querySelector('[data-memory-id=active]')");
  overview.items[0]!.version = 99; overview.items[0]!.text = "当前已更新的记忆";
  await page.click("[data-memory-pref=form]");
  await page.wait("document.querySelector('[data-memory-id=active] .memory-text').textContent==='当前已更新的记忆'");
  const preferenceChange = calls.find(call => call.path.endsWith("/prefs"));
  assert.equal(preferenceChange?.body.expected_revision, "prefs-1", "the unrelated preference write used the owner's revision");
  assert.equal(edits, 1, "filtering and a successful unrelated operation never replay the failure");
  assert.equal(await page.evaluate("document.querySelectorAll('[data-memory-retry]').length"), 1);
  assert.equal(await page.evaluate("document.querySelector('[data-memory-retry-list] system')"), null, "saved content remains text");
  await page.click("[data-memory-retry]");
  await page.wait("document.querySelector('[data-memory-error] [data-molis-call-id]')?.dataset.molisCallId==='delivery-2'");
  assert.equal(await page.evaluate("document.querySelectorAll('[data-memory-retry]').length"), 1, "another failed delivery retains the same command");
  await page.click("[data-memory-retry]"); await page.wait("document.querySelector('[data-memory-retries]').hidden");
  const delivered = calls.filter(call => call.path.endsWith("/change"));
  assert.equal(delivered.length, 3);
  assert.deepEqual(delivered.map(call => call.body), [original, original, original]);
  assert.deepEqual(delivered.map(call => call.body.expected_version), [7, 7, 7], "the new overview version is never substituted into a retry");
  assert.ok(delivered.every(call => /^[0-9a-f-]{36}$/.test(call.key)));
  assert.equal(new Set(delivered.map(call => call.key)).size, 3, "HTTP delivery identity is distinct from the stable domain operation");
  assert.ok(delivered.every(call => call.key !== call.body.operation_id && !("call_id" in call.body)));
});

test("Failed decisions on different objects remain independently retryable until each succeeds", { timeout: 40_000 }, async t => {
  const seen = new Set<string>();
  const f = await open(t, call => {
    const id = String(call.body.operation_id);
    if (!seen.has(id)) { seen.add(id); return { status: 503, body: { code: "memory.conflict", error: "结果待核对" } }; }
    return { body: {} };
  }); if (!f) return;
  const { page, calls } = f;
  await page.click(item() + " " + textButton("停用")); await page.wait("document.querySelectorAll('[data-memory-retry]').length===1");
  await page.click(item("disabled") + " " + textButton("启用")); await page.wait("document.querySelectorAll('[data-memory-retry]').length===2");
  assert.notEqual(calls[0]!.body.operation_id, calls[1]!.body.operation_id);
  const commands = calls.map(call => structuredClone(call.body));
  await page.evaluate("document.querySelector('[data-memory-id=active]').dataset.beforeRetry='1'");
  await page.click("[data-memory-retry-list] li:first-child [data-memory-retry]");
  await page.wait("document.querySelectorAll('[data-memory-retry]').length===1 && !document.querySelector('[data-before-retry]')");
  assert.match(await page.evaluate<string>("document.querySelector('[data-memory-retry-list]').textContent"), /记忆 disabled/);
  await page.evaluate("document.querySelector('[data-memory-id=active]').dataset.beforeRetry='1'");
  await page.click("[data-memory-retry]"); await page.wait("document.querySelector('[data-memory-retries]').hidden && !document.querySelector('[data-before-retry]')");
  assert.deepEqual(calls.map(call => call.body), [commands[0], commands[1], commands[0], commands[1]]);
  await page.click(item() + " " + textButton("停用")); await page.wait("document.querySelector('[data-memory-retry]')");
  assert.notEqual(calls[4]!.body.operation_id, commands[0]!.operation_id, "a later decision is new after the earlier one completed");
  await f.reset();
  assert.equal(await page.evaluate("document.querySelector('[data-memory-retries]').hidden"), true, "browser navigation does not promise persistence");
});

test("Import retry retains the selected package after the file input clears and reports refused entries accurately", { timeout: 40_000 }, async t => {
  let attempts = 0;
  const f = await open(t, () => ++attempts === 1
    ? { status: 503, body: { code: "memory.conflict", error: "结果待核对" } }
    : { body: { written: 1, skipped: 1, refused: 1 } }); if (!f) return;
  const { page, calls, directory } = f;
  const pack: MemoryExportPackage = { format: "molis.memory", version: 1, exported_at: "2026-10-23T00:00:00Z", scope: "project", redactions: [],
    entries: ["导入原文", "已有原文", "暂不导入"].map(text => ({ text, kind: "preference", applies: {}, source: "manual", basis: "explicit", origin: "本人", expires_at: null })) };
  const file = join(directory, "memory.json"); await writeFile(file, JSON.stringify(pack));
  const document = await page.command<{ root: { nodeId: number } }>("DOM.getDocument");
  const input = await page.command<{ nodeId: number }>("DOM.querySelector", { nodeId: document.root.nodeId, selector: "[data-memory-import]" });
  await page.command("DOM.setFileInputFiles", { nodeId: input.nodeId, files: [file] });
  await page.wait("document.querySelector('[data-memory-retry]')");
  assert.equal(await page.evaluate("document.querySelector('[data-memory-import]').files.length"), 0);
  await writeFile(file, JSON.stringify({ ...pack, entries: [] }));
  await page.fill("[data-memory-filter=query]", "其他内容");
  await page.click("[data-memory-retry]"); await page.wait("document.querySelector('[data-memory-retries]').hidden");
  assert.equal(calls.length, 2); assert.deepEqual(calls[0]!.body.package, pack);
  assert.deepEqual(calls[1]!.body, calls[0]!.body, "retry does not reread the file or create another import operation");
  assert.notEqual(calls[1]!.key, calls[0]!.key);
  const status = await page.evaluate<string>("document.querySelector('[data-settings-toast]').textContent");
  assert.match(status, /导入 1/); assert.match(status, /跳过 1/); assert.match(status, /没有导入 1/);
  assert.doesNotMatch(status, /这次操作已完成/);
});


test("B4 v2 clear retry cards show changing partial results without success until the original clear is complete", { timeout: 40_000 }, async t => {
  let clears = 0;
  const f = await open(t, call => {
    if (call.path.endsWith("/preview")) return { body: { count: 4, fingerprint: "clear-card-fixed" } };
    if (call.path.endsWith("/clear")) {
      clears++;
      const outcomes = clears === 1 ? ["completed", "conflict", "unknown", "not-executed"]
        : clears === 2 ? ["completed", "completed", "unknown", "not-executed"] : ["completed", "completed", "completed", "completed"];
      return { body: { removed: outcomes.filter(one => one === "completed").length, complete: clears === 3,
        items: outcomes.map((outcome, index) => ({ memory_id: String(index), outcome })) } };
    }
    return { body: {} };
  }); if (!f) return;
  const { page, calls } = f;
  await page.click("[data-memory-clear]"); await page.wait("document.querySelector('[data-memory-confirm-yes]')"); await page.click("[data-memory-confirm-yes]");
  await page.wait("document.querySelector('[data-memory-clear-status]')?.textContent.includes('版本冲突 1') && document.querySelector('[data-memory-list]')?.getAttribute('aria-busy') === 'false'");
  await page.click("[data-memory-retry]");
  await page.wait("document.querySelector('[data-memory-clear-status]')?.textContent.includes('已删除 2') || document.querySelector('[data-settings-toast]').textContent.includes('这次操作已完成')");
  const status = await page.evaluate<string>("document.querySelector('[data-memory-clear-status]').textContent");
  assert.match(status, /已删除 2/); assert.match(status, /版本冲突 0/); assert.match(status, /结果未知 1/); assert.match(status, /还没执行 1/);
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('[data-settings-toast]').textContent"), /这次操作已完成|清空已完成/);
  assert.equal(await page.evaluate("document.querySelector('[data-memory-retries]').hidden"), false);
  assert.equal(await page.evaluate("document.querySelector('[data-memory-clear]').textContent"), "重试本次清空");
  await page.click("[data-memory-retry]");
  await page.wait("document.querySelector('[data-memory-retries]').hidden && document.querySelector('[data-settings-toast]').textContent.includes('清空已完成')");
  assert.deepEqual(calls.filter(call => call.path.endsWith("/clear")).map(call => call.body.fingerprint), ["clear-card-fixed", "clear-card-fixed", "clear-card-fixed"]);
});

test("D0194/D0224 the confirm dialog returns focus: Escape to the row's more button, a gone trigger to the add button, and never stealing focus", { timeout: 90_000 }, async t => {
  // Each confirmed delete's reply is held on the server. Both hold pairs are allocated before any request exists —
  // the handler only resolves arrival on its own pair and opens its own gate — so the awaiting side never reads an
  // unallocated slot, and a gate is released only after the request it pairs with is demonstrably on the server.
  const hold = () => {
    let arrived!: () => void, release!: () => void;
    return {
      onArrival: new Promise<void>(resolve => { arrived = resolve; }),
      gate: new Promise<void>(resolve => { release = resolve; }),
      arrived: () => arrived(),
      release: () => release(),
    };
  };
  const [first, second] = [hold(), hold()];
  let deletions = 0;
  const f = await open(t, async call => {
    if (call.path.endsWith("/change") && call.body.action === "remove") {
      const active = deletions === 0 ? first : second;
      deletions += 1;
      active.arrived();
      await active.gate;
      return { body: {} };
    }
    return { body: {} };
  }); if (!f) return;
  const { page } = f;
  const pressEscape = async () => {
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  };
  const menuDelete = async (id: string) => {
    await page.click(item(id) + " summary[aria-label^=更多操作]");
    await page.evaluate(`document.querySelector('${item(id)} .memory-menu').querySelectorAll('button').forEach(button => { if (button.textContent === '删除') button.dataset.chosenDelete = '1'; })`);
    await page.click("[data-chosen-delete]");
    await page.wait("document.querySelector('[data-memory-confirm-yes]')");
  };
  const focusEvidence = "(() => { const node = document.activeElement; if (!node) return null; const fold = node.closest('details');"
    + " return { tag: node.tagName, label: node.getAttribute?.('aria-label'), open: fold ? fold.open : null, rects: node.getClientRects?.().length ?? 0 }; })()";

  // The delete ask names the memory inside one translated sentence (D0224), and Escape hands focus to the row's more
  // button (D0194): the menu item it opened from is hidden once the menu closes, so the more button is what comes back.
  await menuDelete("active");
  assert.match(await page.evaluate<string>("document.querySelector('.memory-confirm header p').textContent"), /「记忆 active」/);
  await pressEscape();
  try {
    await page.wait(`document.activeElement?.tagName === 'SUMMARY' && (document.activeElement.getAttribute('aria-label') || '').startsWith('更多操作')`);
  } catch (error) {
    const evidence = await page.evaluate<Record<string, unknown> | null>(focusEvidence);
    throw new Error(`focus did not return to the row's more button, activeElement: ${JSON.stringify(evidence)}`, { cause: error });
  }

  // While the confirmed delete's repaint is still in flight, focus the person has already moved somewhere visible is never taken.
  await menuDelete("active");
  await page.click("[data-memory-confirm-yes]");
  await page.wait("!document.querySelector('.memory-confirm')");
  await first.onArrival;
  await page.evaluate("document.querySelector('[data-memory-export]').focus()");
  f.overview.items = f.overview.items.filter(one => one.memory_id !== "active");
  first.release();
  // A removal in flight clears every displayed copy (B4), so "active is gone" holds at once; wait for the reread that brings the rest back.
  await page.wait("!document.querySelector('[data-memory-id=active]') && document.querySelector('[data-memory-id=disabled]') && document.querySelector('[data-memory-list]')?.getAttribute('aria-busy') === 'false'");
  assert.equal(await page.evaluate("document.activeElement?.hasAttribute('data-memory-export')"), true, "focus the person moved stays put");

  // A confirmed delete repaints the list and takes the row's more button away: focus lands on the page's add button.
  await menuDelete("disabled");
  await page.click("[data-memory-confirm-yes]");
  await page.wait("!document.querySelector('.memory-confirm')");
  await second.onArrival;
  f.overview.items = f.overview.items.filter(one => one.memory_id !== "disabled");
  second.release();
  await page.wait("document.activeElement?.hasAttribute('data-memory-add')");
});


test("D0225 memory promotion navigates with only an opaque reference, fills an unsaved guidance draft and removes the reference before reload", { timeout: 60_000 }, async t => {
  const text = "PRIVATE_DRAFT_&?中文🧪".repeat(40), reference = "one-time-project-guidance-reference";
  let held: string | undefined;
  const f = await open(t, call => {
    if (call.path.endsWith("/draft-reference/issue")) { assert.deepEqual(call.body, { purpose: "project-guidance", text: JSON.stringify(["active", 7]) }); held = String(call.body.text); return { body: { reference } }; }
    if (call.path.endsWith("/draft-reference/take")) { assert.deepEqual(call.body, { purpose: "project-guidance", reference }); assert.equal(held, JSON.stringify(["active", 7])); const payload = held; held = undefined; return { body: { text: payload } }; }
    return { status: 500, body: { error: "Unexpected mutation" } };
  }, true);
  if (!f) return;
  await f.page.command("Page.enable");
  f.overview.items[0]!.text = text;
  await f.reset();
  await f.page.click(item() + " summary[aria-label^=更多操作]");
  await f.page.evaluate(`document.querySelector('${item()} .memory-menu').querySelectorAll('button').forEach(button=>{if(button.textContent==='升级为项目说明')button.dataset.promoteGuidance='1'})`);
  const navigation = f.browser.event("Page.domContentEventFired");
  await f.page.click("[data-promote-guidance]"); await navigation;
  await f.page.wait("document.querySelector('[data-guidance-form] [name=content]')?.value.startsWith('PRIVATE_DRAFT_')");
  assert.equal(await f.page.evaluate("document.querySelector('[data-guidance-form] [name=content]').value"), text);
  assert.equal(await f.page.evaluate("document.querySelector('[data-guidance-form] [name=reason]').value"), "由项目记忆升级为项目说明");
  assert.equal(await f.page.evaluate("location.search"), "", "one-time reference is removed from browser history");
  const target = f.requests.find(request => request.method === "GET" && request.url.startsWith("/projects/project/settings/guidance"));
  assert.ok(target);
  const url = new URL(target.url, "http://fixture");
  assert.deepEqual([...url.searchParams.keys()], ["draft_ref"]); assert.equal(url.searchParams.get("draft_ref"), reference);
  assert.ok(f.requests.every(request => !request.url.includes("PRIVATE_DRAFT_") && !request.url.includes(encodeURIComponent(text))));
  assert.deepEqual(f.calls.map(call => call.path), ["/projects/project/api/contextual/draft-reference/issue", "/projects/project/api/contextual/draft-reference/take"], "promotion never auto-saves guidance or mutates the original memory");
  const reloaded = f.browser.event("Page.domContentEventFired"); await f.page.command("Page.reload"); await reloaded;
  await f.page.wait("document.querySelector('[data-guidance-form]')");
  assert.equal(await f.page.evaluate("document.querySelector('[data-guidance-form] [name=content]').value"), "");
  assert.equal(f.calls.length, 2, "reload cannot consume or restore the one-time draft again");
});

// D0246/D0247: production settings renderer and client, with the install action response as a protocol fixture.
test("D0246/D0247 installation review reveals the full signed body as inert text before confirmation", { timeout: 40_000 }, async t => {
  const excerpt = "🙂".repeat(200);
  const body = excerpt + '<img src="/injected" onerror="globalThis.installInjected=true"> signed tail';
  const f = await open(t, call => {
    assert.ok(call.path.endsWith("/install/preview"), `review must not confirm installation: ${call.path}`);
    return { body: { preview_id: "review", name: "审阅测试", runtime_scope: "project", publisher: { key_id: "test-key", pinned_label: "测试发布者" },
      preview: { plugin_id: "884fd18d-8ea6-41e0-a481-49b57b410149", version: "1.0.0", permissions: [], jobs: [] }, skills: [], effects: {},
      agent_bodies: [{ kind: "role", name: "签名角色", change: "changed", excerpt, body, truncated: true, total_chars: Array.from(body).length }] } };
  }, false, "plugins");
  if (!f) return;
  const file = join(f.directory, "plugin.json"); await writeFile(file, JSON.stringify({ fixture: "signed package protocol" }));
  const doc = await f.page.command<{root:{nodeId:number}}>("DOM.getDocument");
  const input = await f.page.command<{nodeId:number}>("DOM.querySelector", {nodeId:doc.root.nodeId, selector:"[data-plugin-trust-pick]"});
  await f.page.command("DOM.setFileInputFiles", {nodeId:input.nodeId, files:[file]});
  await f.page.wait("document.querySelector('.plugin-trust-agent-body details')");
  assert.equal(await f.page.evaluate("document.querySelector('.plugin-trust-agent-body > pre').textContent"), excerpt);
  assert.match(await f.page.evaluate<string>("document.querySelector('.plugin-trust-agent-body').textContent"), /正文已截断/);
  assert.equal(await f.page.evaluate("document.querySelector('.plugin-trust-agent-body details').open"), false);
  await f.page.click(".plugin-trust-agent-body summary");
  assert.equal(await f.page.evaluate("document.querySelector('.plugin-trust-agent-body details').open"), true);
  assert.equal(await f.page.evaluate("document.querySelector('.plugin-trust-agent-body details pre').textContent"), body);
  assert.equal(await f.page.evaluate("Boolean(document.querySelector('.plugin-trust-agent-body img') || globalThis.installInjected)"), false);
  assert.equal(f.requests.some(r => r.url.includes("injected")), false);
  assert.equal(f.calls.length, 1, "opening full text makes no install request");
});

// D0191 / D0225: the opaque one-time reference holds only the Memory identity/version; the owner refuses stale source content.
test("D0191 D0225 Memory promotion resolves a one-time versioned reference and refuses a changed or deleted memory", { timeout: 60_000 }, async t => {
  const pending = new Map<string, string>(); let sequence = 0;
  const f = await open(t, call => {
    if (call.path.endsWith("/draft-reference/issue")) { const reference = "memory-ref-" + ++sequence; pending.set(reference, String(call.body.text)); return { body: { reference } }; }
    if (call.path.endsWith("/draft-reference/take")) { const reference = String(call.body.reference), text = pending.get(reference); pending.delete(reference); return { body: { text } }; }
    return { status: 500, body: { error: "Unexpected mutation" } };
  }, true); if (!f) return;
  await f.page.command("Page.enable");
  const text = "需要保密的项目约定🙂".repeat(200);
  f.overview.items[0]!.text = text;
  await f.reset();
  await f.page.click(item() + " summary[aria-label^=更多操作]");
  await f.page.evaluate("[...document.querySelectorAll('[data-memory-id=active] .mw-menu__item')].find(button => button.textContent === '升级为项目说明').dataset.promoteGuidance='1'");
  const navigation = f.browser.event("Page.domContentEventFired");
  await f.page.click("[data-promote-guidance]"); await navigation;
  await f.page.wait("document.querySelector('[data-guidance-editor]')?.hidden === false");
  assert.equal(await f.page.evaluate("document.querySelector('[data-guidance-form]').elements.content.value"), text);
  const visit = f.visits.find(path => path.includes("draft_ref="))!;
  assert.ok(visit); assert.ok(visit.length < 150);
  assert.match(visit, /draft_ref=memory-ref-1/);
  assert.doesNotMatch(visit, /需要保密|%E9%9C%80|text=|memory_id=/);
  assert.ok(f.calls.every(call => call.path.includes("/draft-reference/")), "navigation cannot publish a project instruction");
  assert.equal(await f.page.evaluate("location.search"), "", "resolved references leave the current history entry");
  for (const version of [6, 7]) {
    if (version === 7) f.overview.items = [];
    const reference = "stale-" + version; pending.set(reference, JSON.stringify(["active", version]));
    const loaded = f.browser.event("Page.domContentEventFired");
    await f.page.command("Page.navigate", { url: f.origin + "/projects/project/settings/guidance?draft_ref=" + reference });
    await loaded;
    await f.page.wait("document.querySelector('[data-guidance-receipt]')?.checkVisibility() && document.querySelector('[data-guidance-receipt]').textContent.includes('这条记忆已变化或不可用')");
    assert.equal(await f.page.evaluate("document.querySelector('[data-guidance-editor]').hidden"), true);
    assert.equal(await f.page.evaluate("document.querySelector('[data-guidance-form]').elements.content.value"), "");
    assert.equal(pending.has(reference), false, "stale references are still consumed once");
    assert.ok(f.calls.every(call => call.path.includes("/draft-reference/")));
  }
});
