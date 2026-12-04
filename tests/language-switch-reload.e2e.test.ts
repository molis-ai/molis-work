import assert from "node:assert/strict";
import test from "node:test";
import { addProjectPlugin, createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { issueView } from "./fixtures/issue-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// 总规范第 93 条 (user 2026-12-04): choosing another language saves drafts, then reloads the whole page at the same address.

/** Clicks the language choice the way the menu does; the marker is gone once the page has been reloaded. */
const choose = (tag: string) => `(() => {
  window.beforeLanguageSwitch = true;
  const link = document.createElement('a'); link.dataset.uiLanguage = ${JSON.stringify(tag)}; link.href = '/locale?lang=${tag}';
  document.body.append(link); link.click(); link.remove();
})()`;
const reloadedIn = (lang: string) => `document.documentElement.lang === ${JSON.stringify(lang)} && !window.beforeLanguageSwitch && document.readyState === 'complete'`;
/** Visible elements whose whole text is exactly this, outside the hidden page data. */
const exactly = (words: string) => `[...document.querySelectorAll('body *:not(script):not(template):not(style)')]
  .filter(node => node.childElementCount === 0 && node.textContent.trim() === ${JSON.stringify(words)} && node.getClientRects().length).length`;

test("FSS-35 FSS-38 switching language reloads the project at the same address, keeps the Issue draft and leaves user words identical to UI words as written", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null); if (!b) return;
  // A project named exactly like a UI word: the reload draws every UI word in English and this name as written.
  const project = await createProject(b.web, "删除");
  const v = await issueView(t, b, "language-switch-reload");
  const address = `/projects/${project.project_id}/?desktop=1`;
  await v.go(address);
  await b.waitFor("document.body.dataset.projectId && document.documentElement.lang === 'zh-CN'");
  await v.chord(); await v.composerFocused();
  await v.type("问题描述：删除按钮没反应");
  await v.until("$('[data-issue-composer] [name=description]').value === '问题描述：删除按钮没反应'");

  await b.navigate(() => b.evaluate(choose("en")));
  await b.waitFor(reloadedIn("en"), 30_000);
  assert.equal(await b.evaluate<string>("location.pathname + location.search"), address, "the reload keeps the project and page");
  assert.equal(await b.evaluate<string>("document.body.dataset.projectTitle"), "删除");
  await b.waitFor(`${exactly("删除")} > 0`);
  await v.chord(); await v.composerFocused();
  await v.until("d.documentElement.lang === 'en' && $('[data-issue-composer] [name=description]').value === '问题描述：删除按钮没反应'");
  assert.equal(await v.ask<boolean>("/[\\u4e00-\\u9fff]/u.test($('[data-issue-submit]').textContent + ($('[data-issue-submit]').getAttribute('aria-label') ?? ''))"), false,
    "the Issue view is drawn in English");

  // Back to Chinese: the same project, the same draft, the name unchanged.
  await v.escape();
  await b.navigate(() => b.evaluate(choose("zh")));
  await b.waitFor(reloadedIn("zh-CN"), 30_000);
  assert.equal(await b.evaluate<string>("location.pathname + location.search"), address);
  await b.waitFor(`${exactly("删除")} > 0`);
  await v.chord(); await v.composerFocused();
  await v.until("$('[data-issue-composer] [name=description]').value === '问题描述：删除按钮没反应'");
});

test("FSS-35 typed text that would not survive asks once; keeping the page leaves the language, the preference and the text", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=%2Fsettings%2Fappearance" }, sessionId));
  await waitFor("typeof molisWorkRequest === 'function' && document.querySelector('a[data-ui-language=en]') && document.readyState === 'complete'");
  await evaluate(`(() => {
    const draft = window.languageDraft = document.createElement('textarea');
    document.querySelector('.settings-content').append(draft);
    draft.value = '还没保存的正文'; draft.dispatchEvent(new Event('input', { bubbles: true }));
    window.asked = []; window.answer = false;
    window.confirm = message => { asked.push(message); return answer; };
    window.saves = 0; const original = window.fetch;
    window.fetch = (input, init) => { if (new URL(String(input?.url || input), location.href).pathname === '/api/ui/locale' && init?.method === 'POST') saves++; return original(input, init); };
  })()`);
  await evaluate(choose("en"));
  await waitFor("asked.length === 1");
  assert.deepEqual(await evaluate("[asked[0], document.documentElement.lang, saves, languageDraft.value, window.beforeLanguageSwitch]"),
    ["有还没保存的输入。切换语言会重新加载页面，这些输入可能会丢失。仍要切换吗？", "zh-CN", 0, "还没保存的正文", true]);
  assert.notEqual(await evaluate<string>("molisWorkRequest('/api/ui/locale', { control: true }).then(value => value.preference)"), "en", "the preference is not saved");
  // Asked again, the person goes ahead: the page reloads in English.
  await evaluate("answer = true");
  await b.navigate(() => evaluate(choose("en")));
  await waitFor(reloadedIn("en"), 30_000);
  assert.equal(await evaluate<string>("location.pathname"), "/settings/appearance");
  assert.equal(await evaluate<string>("document.querySelector('a[data-ui-language=en]').getAttribute('aria-current')"), "true");
});

test("FSS-35 a preference the Host does not save leaves the page unlocked in its language with the text, says so plainly and can be tried again", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=%2Fsettings%2Fappearance" }, sessionId));
  await waitFor("typeof molisWorkRequest === 'function' && document.querySelector('a[data-ui-language=en]') && document.readyState === 'complete'");
  await evaluate(`(() => {
    const draft = window.languageDraft = document.createElement('textarea');
    document.querySelector('.settings-content').append(draft);
    draft.value = '还没保存的正文'; draft.dispatchEvent(new Event('input', { bubbles: true }));
    window.confirm = () => true;
    const original = window.restoreFetch = window.fetch;
    window.fetch = (input, init) => new URL(String(input?.url || input), location.href).pathname === '/api/ui/locale' && init?.method === 'POST'
      ? Promise.resolve(Response.json({ message: 'unavailable' }, { status: 503 })) : original(input, init);
  })()`);
  await evaluate(choose("en"));
  await waitFor("document.querySelector('[data-ui-language-status]')?.checkVisibility()");
  assert.deepEqual(await evaluate(`[window.beforeLanguageSwitch, document.documentElement.lang, Boolean(globalThis.molisWorkAccountTransition?.preparing),
    document.querySelector('.settings-content').inert, languageDraft.value, document.querySelector('[data-ui-language-status]').firstChild.textContent,
    document.querySelector('[data-ui-language-status] button').textContent]`),
  [true, "zh-CN", false, false, "还没保存的正文", "界面语言没切换成，页面照旧可用。", "再试一次"], "nothing reloads; the page stays unlocked with the text");
  assert.notEqual(await evaluate<string>("molisWorkRequest('/api/ui/locale', { control: true }).then(value => value.preference)"), "en", "the preference is not saved");
  assert.equal(await evaluate<string>("(languageDraft.value += '，接着写', languageDraft.value)"), "还没保存的正文，接着写", "the field can still be typed in");
  // The Host answers again; the person presses 再试一次 and the page reloads in English.
  await evaluate("window.fetch = window.restoreFetch");
  await b.navigate(() => evaluate("setTimeout(() => document.querySelector('[data-ui-language-status] button').click())"));
  await waitFor(reloadedIn("en"), 30_000);
  assert.equal(await evaluate<string>("location.pathname"), "/settings/appearance");
});

test("FSS-35 another window of the same Home reloads in the language chosen in the first", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=%2Fsettings%2Fappearance" }, sessionId));
  await waitFor("typeof molisWorkRequest === 'function' && document.querySelector('a[data-ui-language=en]') && document.readyState === 'complete'");
  const { targetId } = await command<{ targetId: string }>("Target.createTarget", { url: origin + "/settings/appearance" }, undefined, 20_000);
  const other = await command<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, 20_000);
  t.after(() => command("Target.closeTarget", { targetId }).catch(() => undefined));
  const inOther = async <T>(expression: string) => (await command<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true }, other.sessionId)).result.value;
  const otherReady = async (lang: string) => {
    const deadline = Date.now() + 30_000;
    while (!await inOther<boolean>(`(() => { try { return ${reloadedIn(lang)} && typeof molisWorkRequest === 'function'; } catch { return false; } })()`).catch(() => false)) {
      assert.ok(Date.now() < deadline, `the other window did not reach ${lang}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  await otherReady("zh-CN");
  await inOther("window.beforeLanguageSwitch = true");
  await b.navigate(() => evaluate(choose("en")));
  await waitFor(reloadedIn("en"), 30_000);
  await otherReady("en");
  assert.equal(await inOther<string>("location.pathname"), "/settings/appearance");
});

test("FSS-35 another window holding typed text asks in that window and keeps its language until the person agrees", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=%2Fsettings%2Fappearance" }, sessionId));
  await waitFor("typeof molisWorkRequest === 'function' && document.querySelector('a[data-ui-language=en]') && document.readyState === 'complete'");
  const { targetId } = await command<{ targetId: string }>("Target.createTarget", { url: origin + "/settings/appearance" }, undefined, 20_000);
  const other = await command<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }, undefined, 20_000);
  t.after(() => command("Target.closeTarget", { targetId }).catch(() => undefined));
  const inOther = async <T>(expression: string) => (await command<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true }, other.sessionId)).result.value;
  const inOtherUntil = async (expression: string, what: string) => {
    const deadline = Date.now() + 30_000;
    while (!await inOther<boolean>(`(() => { try { return Boolean(${expression}); } catch { return false; } })()`).catch(() => false)) {
      assert.ok(Date.now() < deadline, what);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  await inOtherUntil(`${reloadedIn("zh-CN")} && typeof molisWorkRequest === 'function' && document.querySelector('.settings-content')`, "the other window did not open");
  // The person is looking at the other window, which holds text no draft keeps.
  await command("Page.bringToFront", {}, other.sessionId);
  await inOtherUntil("document.visibilityState === 'visible'", "the other window is not shown");
  await inOther(`(() => {
    window.beforeLanguageSwitch = true;
    const draft = window.languageDraft = document.createElement('textarea');
    document.querySelector('.settings-content').append(draft);
    draft.value = '另一个窗口里还没保存的正文'; draft.dispatchEvent(new Event('input', { bubbles: true }));
    window.asked = []; window.answer = false;
    window.confirm = message => { asked.push(message); return answer; };
  })()`);
  await b.navigate(() => evaluate(choose("en")));
  await waitFor(reloadedIn("en"), 30_000);
  await inOtherUntil("asked.length === 1", "the other window did not ask");
  assert.deepEqual(await inOther("[asked[0], document.documentElement.lang, languageDraft.value, window.beforeLanguageSwitch, languageDraft.isConnected]"),
    ["有还没保存的输入。切换语言会重新加载页面，这些输入可能会丢失。仍要切换吗？", "zh-CN", "另一个窗口里还没保存的正文", true, true],
    "declined, the other window stays in its language with the text as typed and goes on working");
  assert.equal(await inOther<string>("(languageDraft.value += '，接着写', languageDraft.value)"), "另一个窗口里还没保存的正文，接着写");
  // The person chooses English again from the first window; this time the other window is let go.
  await inOther("answer = true");
  await evaluate(choose("en"));
  await inOtherUntil(`window.asked?.length === 2 || ${reloadedIn("en")}`, "the other window was not asked again");
  await inOtherUntil(reloadedIn("en"), "the other window did not reload in English");
  assert.equal(await inOther<string>("location.pathname"), "/settings/appearance");
});

test("FSS-35 QEA-168 typed text in a split pane asks once; going ahead reloads the deep link in Japanese with both panes, the pane's draft, Discussion and Shelf", { timeout: 180_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null); if (!b) return;
  assert.ok(b.projectId);
  const { command, sessionId, origin, waitFor, evaluate } = b;
  const pane = await pluginFrameBrowser(t, b, "issues", undefined, '[data-tab-pane].is-focused iframe[data-plugin-frame="issues"]');
  const shelf = await pluginFrameBrowser(t, b, "shelf", '[data-side-body="plugin:shelf/side"] iframe');
  await addProjectPlugin(b.web, b.projectId, "issues");
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${b.projectId}/?desktop=1&openPlugin=issues`) }, sessionId));
  await waitFor("document.documentElement?.lang === 'zh-CN' && document.querySelector('[data-tab-pane]') && document.querySelector('[data-side-tabs]') && document.readyState === 'complete'", 25_000);
  await b.click("[data-layout-open]");
  await b.click("[data-layout-split=right]");
  const twoPanes = "document.querySelectorAll('[data-tab-pane]').length === 2 && document.querySelectorAll('[data-tab-pane] iframe[data-plugin-frame=issues]').length === 2";
  await waitFor(twoPanes, 20_000);
  await pane.waitFor("document.querySelector('[data-issues=workbench]')?.dataset.ready === 'true'", 25_000);
  // The description is kept as a draft by Issues itself; a field no draft keeps is what makes the switch ask.
  await pane.evaluate(`(() => {
    const desc = document.querySelector('[data-issue-composer] [name=description]');
    desc.value = '分屏里的草稿'; desc.dispatchEvent(new Event('input', { bubbles: true }));
    const loose = window.looseField = document.createElement('textarea');
    document.querySelector('[data-issues=workbench]').append(loose);
    loose.value = '没进草稿的字'; loose.dispatchEvent(new Event('input', { bubbles: true }));
  })()`, undefined, "person");
  const address = await evaluate<string>("location.pathname + location.search");
  await evaluate(`(() => { window.asked = []; window.answer = false; window.confirm = message => { asked.push(message); return answer; }; })()`);

  await evaluate(choose("ja"));
  await waitFor("asked.length === 1", 20_000);
  assert.deepEqual(await evaluate("[asked[0], document.documentElement.lang, window.beforeLanguageSwitch]"),
    ["有还没保存的输入。切换语言会重新加载页面，这些输入可能会丢失。仍要切换吗？", "zh-CN", true], "the split pane's typed text is asked about once, in the page's language");
  assert.deepEqual(await pane.evaluate("[document.querySelector('[data-issue-composer] [name=description]').value, looseField.value, looseField.isConnected]"),
    ["分屏里的草稿", "没进草稿的字", true], "declined, the pane keeps what was typed");

  await evaluate("answer = true");
  await b.navigate(() => evaluate(choose("ja")));
  await waitFor(reloadedIn("ja"), 30_000);
  assert.equal(await evaluate<string>("location.pathname + location.search"), address, "QEA-168: the deep link reloads at the same address");
  await waitFor(twoPanes, 25_000);
  await pane.waitFor("document.documentElement.lang.startsWith('ja') && document.querySelector('[data-issue-composer] [name=description]')?.value === '分屏里的草稿'", 25_000);

  // Discussion and Shelf, opened after the reload, are drawn in Japanese.
  await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion' }, cancelable: true }))");
  const im = "document.querySelector('[data-side-body=\"discussion\"] iframe')?.contentDocument";
  await waitFor(`${im}?.readyState === 'complete' && Boolean(${im}.documentElement?.lang.startsWith('ja'))`, 25_000);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'plugin', view: 'shelf/side' }, cancelable: true }))");
  await waitFor(`document.querySelector('[data-side-body="plugin:shelf/side"] iframe') && !document.querySelector('[data-side-body="plugin:shelf/side"] [data-ui-client-state=failed]')`, 25_000);
  await shelf.waitFor("document.documentElement.lang.startsWith('ja') && document.readyState === 'complete'", 25_000);
});
