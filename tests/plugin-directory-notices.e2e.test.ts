import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { directoryForHome } from "@molis-ai/molis-work-app-local-host";
import type { AssistantNotice } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PluginDirectoryReadRequest, PluginDirectoryReadResult } from "@molis-ai/molis-work-contracts/platform/plugin-directory";
import { homeProbe, partitionInstallation, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { partitionStop } from "./fixtures/partition-stop.js";
import { NOTICES_KEY, NOTICES_OPEN, PRESS_NOTICES } from "./fixtures/attention-ways.js";

test("FSS-35 FSS-70 PG049-N01 PG049-N02 PG049-N03 saved directory outcomes switch in place as text", { timeout: 120_000 }, async t => {
  const probe = homeProbe("directorynotice");
  const plugin = "Notice <b>{origin}</b> $&", folder = "Vault <img> {plugin} $&";
  probe.permissions.push("directory:read");
  probe.definition.manifest = { ...probe.definition.manifest, name: plugin, permissions: [
    ...probe.definition.manifest.permissions, { permission: "directory:read", required: false, reason: "Read a selected folder" },
  ] };
  let request: PluginDirectoryReadRequest = { grant_id: "missing" }, vault = "";
  probe.behavior.ask = async context => JSON.stringify(await context.services!.directory!.read(request));
  // It runs in a partition (batch 109-3): its stop hook expects the partition executor's refusal.
  partitionStop(probe, probe.behavior.stop);
  // The probe runs in a project's partition (batch 109-3), granted everything it declares; the folder is granted to it there.
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } }, { chooseDirectory: async () => ({ status: "picked", path: vault }) });
  const project = await f.project("Saved notices"), path = `/projects/${project.project_id}/`;
  await f.host.inspectActions(person(probe.permissions, project.project_id), project.reference);
  await (await partitionInstallation(f.host, project, probe.id)).regrant(probe.permissions);
  vault = join(f.home, folder); await mkdir(vault); await writeFile(join(vault, "inside.md"), "private file content");
  const selected = await f.request(path + "api/host/directory-grants", { method: "POST", body: { plugin_id: probe.id } });
  assert.equal(selected.status, 200);
  const grant = await selected.json();
  const saved = async () => {
    const response = await f.request("/api/assistant/notices");
    assert.equal(response.status, 200);
    return ((await response.json()).notices as AssistantNotice[]).filter(notice => notice.kind === "directory-read");
  };
  const expected = new Map<string, { zh: string; en: string }>();
  const scenarios = [
    { path: ["inside.md"], outcome: "text", zh: `你在页面上经「${plugin}」读取了你授权的本机目录「${folder}」。你可以随时在「设置 › 本机目录」查看记录或调整授权。`,
      en: `Read your authorized folder “${folder}” via “${plugin}” from this page. You can review history or update access in Settings › Local folders.` },
    { path: [".."], outcome: "denied", zh: `已拦下你在页面上经「${plugin}」读取目录「${folder}」的请求。你可以随时在「设置 › 本机目录」查看记录或调整授权。`,
      en: `Blocked a request from this page to read “${folder}” via “${plugin}”. You can review history or update access in Settings › Local folders.` },
    { path: ["absent.md"], outcome: "missing", zh: `你在页面上经「${plugin}」读取本机目录「${folder}」没能完成。你可以随时在「设置 › 本机目录」查看记录或调整授权。`,
      en: `Reading “${folder}” via “${plugin}” from this page didn’t finish. You can review history or update access in Settings › Local folders.` },
  ];
  for (const scenario of scenarios) {
    request = { grant_id: grant.grant_id, path: scenario.path, kind: "text" };
    const result = JSON.parse(await f.host.actionClient(project.reference).invoke<string>(person(probe.permissions, project.project_id), probe.ask, {})) as PluginDirectoryReadResult;
    assert.equal(result.outcome, scenario.outcome);
    const notices = await saved(), fresh = notices.filter(notice => !expected.has(notice.notice_id));
    assert.equal(fresh.length, 1, "each real call produces exactly one new notice");
    assert.equal(fresh[0]!.directory_origin, "person");
    const text = fresh[0]!.text; assert.ok("key" in text);
    assert.deepEqual(text.args, [{ name: "plugin", kind: "text", text: plugin }, { name: "folder", kind: "text", text: folder }]);
    expected.set(fresh[0]!.notice_id, scenario);
  }
  const persisted = await saved();
  assert.equal((await directoryForHome(f.home).list())[0]!.read_count, 3);
  assert.doesNotMatch(JSON.stringify(persisted), /inside\.md|absent\.md|private file content/, "no file names or contents enter notices");
  const projectNotices = await (await f.request(path.slice(0, -1) + "/api/assistant/notices")).json();
  assert.deepEqual(projectNotices.notices, persisted, "the actual project API carries the same saved Home notices");
  const directory = await mkdtemp(join(tmpdir(), "pg049-notice-browser-"));
  let browser: Awaited<ReturnType<typeof ChromeHarness.start>> = null;
  try {
    browser = await ChromeHarness.start(directory, { describe: "JSON.stringify({url:location.href,ready:document.readyState,width:innerWidth,hidden:document.hidden,lang:document.documentElement.lang,shown:document.querySelector('[data-bar-notices]')?.getClientRects().length,attention:document.querySelector('[data-bar-notices]')?.outerHTML,pop:document.querySelector('[data-assistant-notices]')?.outerHTML})" });
    if (!browser) { t.skip("Chrome is required for directory notice UI"); return; }
    const page = await browser.page();
    await page.command("Page.enable");
    for (const [index, locale] of (["zh", "en", "en"] as const).entries()) {
      if (index === 1) {
        const { targetId } = await browser.command<{ targetId: string }>("Target.createTarget", { url: "about:blank", background: true });
        try {
          const settings = await browser.page(targetId);
          await settings.command("Page.navigate", { url: f.origin + "/settings/appearance" });
          await settings.wait("typeof t === 'function' && typeof molisWorkRequest === 'function' && document.querySelector('a[data-ui-language=en]')");
          await settings.evaluate("document.querySelector('a[data-ui-language=en]').click()");
          await page.wait("document.documentElement.lang === 'en'");
        } finally { await browser.command("Target.closeTarget", { targetId }); }
      } else await Promise.all([browser.event("Page.loadEventFired"), index === 2 ? page.command("Page.reload")
        : page.command("Page.navigate", { url: f.origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(path) })]);
      // The bell reads only on a visible page, including after a reload.
      await page.command("Page.bringToFront");
      await page.wait(`!document.hidden && document.documentElement?.lang === '${locale === "zh" ? "zh-CN" : "en"}' && Boolean(${NOTICES_KEY})`);
      await page.wait(`${NOTICES_KEY}?.hasAttribute('aria-label')`);
      // These notices keep their existing non-urgent grouping. Exercise its initialized open handler without changing reachability.
      if (index !== 1) await page.evaluate(PRESS_NOTICES);
      await page.wait(NOTICES_OPEN);
      await page.wait("document.querySelectorAll('[data-assistant-notices] [data-notice-action=dismiss]').length === 3");
      const rows = await page.evaluate<Array<{ id: string; text: string; open: string; dismiss: string; html: number }>>(`[...document.querySelectorAll('[data-assistant-notices] .assistant-notice')].map(item => ({
        id: item.querySelector('[data-notice-id]').dataset.noticeId,
        text: item.querySelector('.assistant-notice-text').textContent,
        open: item.querySelector('[data-notice-action=open]').getAttribute('aria-label'),
        dismiss: item.querySelector('[data-notice-action=dismiss]').getAttribute('aria-label'),
        html: item.querySelectorAll('b,img').length
      }))`);
      assert.equal(rows.length, 3);
      if (index === 0) await page.evaluate(`(() => {
        window.beforeLanguageRow = document.querySelector('[data-assistant-notices] .assistant-notice');
        beforeLanguageRow.closest('details').open = true;
      })()`);
      if (index === 1) assert.equal(await page.evaluate("beforeLanguageRow === document.querySelector('[data-assistant-notices] .assistant-notice') && beforeLanguageRow.closest('details').open"), true,
        "the open notices are updated in the same elements");
      for (const row of rows) {
        const text = expected.get(row.id)![locale];
        assert.equal(row.text, text);
        assert.equal(row.open, locale === "en" ? `Open “${plugin}”` : `打开「${plugin}」`);
        assert.equal(row.dismiss, locale === "en" ? `Got it: “${plugin}”` : `知道了：「${plugin}」`);
        assert.equal(row.html, 0, "plugin and folder names stay literal text");
      }
      assert.deepEqual(await saved(), persisted, "locale changes and page reload keep exactly the same saved notices");
    }
    // PG049-N03: an invalid current-shape payload is explicit; no old Chinese parsing or fallback.
    const bad = { ...persisted[0]!, notice_id: "invalid-current-notice", directory_origin: undefined };
    const other = { ...persisted[0]!, kind: "reminder", notice_id: "unchanged-notice", text: { original: "Unchanged <b>{plugin}</b> $&" }, directory_origin: undefined };
    const invalidRows = await page.evaluate<string[]>(`(() => {
      document.dispatchEvent(new CustomEvent('molis-work:attention', { detail: { notices: ${JSON.stringify([bad, other])} } }));
      return [...document.querySelectorAll('[data-assistant-notices] .assistant-notice-text')].map(node => node.textContent);
    })()`);
    assert.deepEqual(invalidRows.sort(), ["The directory-read notice has incomplete data.", other.text.original].sort());
    assert.deepEqual(await saved(), persisted, "the malformed UI payload writes no records");
    assert.equal((await directoryForHome(f.home).list())[0]!.read_count, 3, "rendering does not perform another read");
  } finally {
    try { await browser?.close(); } finally { await rm(directory, { recursive: true, force: true }); }
  }
});
