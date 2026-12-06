import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { SKILL_AUTHORED_PLUGIN_UUIDS, type SkillAuthoredSaveResult, type SkillAuthoredSource, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// The Skill editor on the 「能力包」 page keeps what is typed on the page until the person saves (decision 70: saving takes effect, no
// draft is kept on the Host): a cached settings page keeps the open form across categories, a failed save keeps the typed text with a
// way to try again that saves once, and leaving the form leaves what was typed and writes nothing.

const original = { name: "保存恢复", description: "整理记录时使用。", applies_to: "assistant", body: "# 原正文\n\n整理记录。" };

async function editor(t: TestContext, cover = false) {
  const directory = await mkdtemp(join(tmpdir(), "quality-skill-editor-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  const f = await serveHomeRuntime(t), project = await f.project("技能编辑恢复");
  const prefix = `/projects/${project.project_id}`;
  const saved = await f.request(`${prefix}/api/plugin-trust/skills/authored/save`, { method: "POST", body: { scope: "project", fields: original } });
  assert.equal(saved.status, 200, await saved.clone().text());
  const { skill_id } = await saved.json() as SkillAuthoredSaveResult;
  const mine = async () => {
    const listed = await f.request(`${prefix}/api/skills/list`, { method: "POST", body: {} });
    return (await listed.json() as { skills: SkillCatalogEntry[] }).skills.filter(skill => skill.pack.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS.project);
  };
  const body = async () => {
    const [skill] = await mine();
    const read = await f.request(`${prefix}/api/skills/source`, { method: "POST", body: { ref: skill!.ref } });
    const source = await read.json() as SkillAuthoredSource;
    return { version: source.version, body: source.body };
  };
  assert.ok(skill_id);
  // The plain Kit address: a linked item would make the settings shell read the page again on coming back (it is no cached place).
  const address = `${prefix}/settings/kit`;
  browser = await ChromeHarness.start(directory, { executable: requiredHeadlessTestBrowser() });
  const page = await browser.page();
  await page.command("Runtime.enable");
  await page.command("Page.enable");
  await page.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.command("Page.navigate", { url: f.origin + (cover ? `${prefix}/?settingsPath=${encodeURIComponent(address)}` : address) });
  await page.wait("!!document.querySelector('[data-kit-body] .mw-item__pick')");
  await page.fill("[data-kit-search]", original.name);
  await page.wait("document.querySelectorAll('[data-kit-body] .mw-list-detail__list .mw-item__pick').length === 1");
  await page.click("[data-kit-body] .mw-list-detail__list .mw-item__pick");
  const item = `[...document.querySelectorAll('.kit-detail [data-kit-act=item]')].find(node => node.innerText.includes(${JSON.stringify(original.name)}))`;
  await page.wait(`!!${item}`);
  await page.evaluate(`${item}.click()`);
  await page.wait(`!!document.querySelector('[data-kit-act="skill-edit"]')`);
  await page.click('[data-kit-act="skill-edit"]');
  await page.wait("!!document.querySelector('[data-sk-work]')");
  return { page, body };
}

test("QEA-110 a cached Skill editor keeps typed input across settings categories and saves it once", { timeout: 120_000 }, async t => {
  const { page, body } = await editor(t, true);
  await page.evaluate("window.__qeaRetained = document.querySelector('[data-sk-work]')");
  // The category places its scroll position on the next frame; finish that before the next pointer action scrolls to a field.
  await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  const local = "# 切换设置后仍要保留的正文";
  await page.fill('[data-au-field="body"]', local);
  assert.match(await page.evaluate<string>("document.querySelector('[data-sk-bar] [data-save-status]')?.textContent ?? ''"), /还没保存/);
  await page.click('[data-directory-panel="project-settings"] [data-settings-section="general"]');
  await page.wait("!!document.querySelector('[data-settings-panel=general]') && !document.querySelector('[data-sk-work]')");
  await page.click('[data-directory-panel="project-settings"] [data-settings-section="kit"]');
  await page.wait("!!document.querySelector('[data-sk-work]')");
  assert.equal(await page.evaluate("document.querySelector('[data-sk-work]') === window.__qeaRetained"), true, "an ordinary category switch keeps the same editor");
  assert.equal(await page.evaluate("document.querySelector('[data-au-field=body]')?.value"), local);
  assert.deepEqual(await body(), { version: 1, body: original.body }, "nothing is written before the person saves");
  await page.click('[data-sk-bar] [data-kit-act="sk-save"]');
  await page.wait("!document.querySelector('[data-sk-work]') && document.querySelector('[data-kit-notice]')?.innerText.includes('已保存')");
  assert.deepEqual(await body(), { version: 2, body: local }, "saving takes effect at once");
});

test("QEA-101 a failed Skill save keeps the typed input and its retry saves once", { timeout: 120_000 }, async t => {
  const { page, body } = await editor(t);
  await page.evaluate(`(() => {
    const send = window.fetch.bind(window);
    window.__qeaSave = { fail: true, attempts: 0 };
    window.fetch = async (url, options) => {
      if (!String(url).endsWith('/api/plugin-trust/skills/authored/save')) return send(url, options);
      window.__qeaSave.attempts++;
      if (window.__qeaSave.fail) return new Response(JSON.stringify({ error: '保存暂不可用', code: 'fixture.unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } });
      return send(url, options);
    };
  })()`);
  const typed = "# 不能丢失的修改\n\n保存恢复后应仍只有这一份。";
  await page.fill('[data-au-field="body"]', typed);
  await page.click('[data-sk-bar] [data-kit-act="sk-save"]');
  await page.wait("document.querySelector('[data-sk-bar] .au-failure')?.innerText.includes('保存暂不可用')");
  assert.equal(await page.evaluate("document.querySelector('[data-au-field=body]')?.value"), typed, "a failed save keeps the typed text editable");
  assert.deepEqual(await body(), { version: 1, body: original.body });
  await page.evaluate("window.__qeaSave.fail = false");
  await page.click('[data-sk-bar] .au-failure [data-kit-act="sk-save"]');
  await page.wait("!document.querySelector('[data-sk-work]')");
  assert.deepEqual(await body(), { version: 2, body: typed });
  assert.equal(await page.evaluate("window.__qeaSave.attempts"), 2, "the retry is the only other save");
});

test("QEA-101 leaving the editor leaves what was typed and writes nothing", { timeout: 120_000 }, async t => {
  const { page, body } = await editor(t);
  await page.evaluate(`(() => {
    const send = window.fetch.bind(window);
    window.__qeaWrites = 0;
    window.fetch = (url, options) => { if (String(url).includes('/api/plugin-trust/skills/')) window.__qeaWrites++; return send(url, options); };
  })()`);
  await page.fill('[data-au-field="body"]', "# 不要了的修改");
  await page.click('[data-kit-act="sk-close"]');
  await page.wait("!document.querySelector('[data-sk-work]') && !!document.querySelector('[data-kit-act=\"skill-edit\"]')");
  assert.equal(await page.evaluate("window.__qeaWrites"), 0);
  assert.deepEqual(await body(), { version: 1, body: original.body });
  await page.click('[data-kit-act="skill-edit"]');
  await page.wait("!!document.querySelector('[data-sk-work]')");
  assert.equal(await page.evaluate("document.querySelector('[data-au-field=body]')?.value"), original.body, "opening it again starts from the saved Skill");
});
