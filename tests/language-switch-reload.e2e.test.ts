import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createDesktopWebHost } from "@molis-ai/molis-work-app-desktop";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { addProjectPlugin, createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { issueView } from "./fixtures/issue-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { completeInstallationLogin } from "./fixtures/installation-login.js";
import { v2AccountPeer } from "./fixtures/v2-account-peer.js";
import { pageConfirmAnswerer } from "./fixtures/page-dialog-answers.js";

// 总规范第 93 条 (user 2026-12-04): choosing another language saves drafts, then reloads the whole page at the same address.

/** Clicks the language choice the way the menu does; the marker is gone once the page has been reloaded. */
const choose = (tag: string) => `(() => {
  window.beforeLanguageSwitch = true;
  const link = document.createElement('a'); link.dataset.uiLanguage = ${JSON.stringify(tag)}; link.href = '/locale?lang=${tag}';
  document.body.append(link); link.click(); link.remove();
})()`;
const reloadedIn = (lang: string) => `document.documentElement?.lang === ${JSON.stringify(lang)} && !window.beforeLanguageSwitch && document.readyState === 'complete'`;
/** Counts every moment the "switching accounts" notice shows in that window's document: a language change never shows it. */
const watchAccountNotice = (target = "window") => `(win => {
  win.accountNoticeShown = 0;
  const doc = win.document, shown = () => { if ([...doc.querySelectorAll('[data-account-transition-notice]')].some(notice => !notice.hidden)) win.accountNoticeShown++; };
  new win.MutationObserver(shown).observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
})(${target})`;
const LANGUAGE_ASK = "有还没保存的输入。切换语言会重新加载页面，这些输入可能会丢失。仍要切换吗？";
/** No page confirm dialog is open any more: the answer has been given and the switch has gone on. */
const NO_DIALOG = "!document.querySelector('dialog[data-page-dialog=confirm]')";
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
  await b.waitFor("document.body?.dataset.projectId && document.documentElement?.lang === 'zh-CN'");
  await v.chord(); await v.composerFocused();
  await v.type("问题描述：删除按钮没反应");
  await v.until("$('[data-issue-composer] [name=description]').value === '问题描述：删除按钮没反应'");

  await b.navigate(() => b.evaluate(choose("en")));
  await b.waitFor(reloadedIn("en"), 30_000);
  assert.equal(await b.evaluate<string>("location.pathname + location.search"), address, "the reload keeps the project and page");
  assert.equal(await b.evaluate<string>("document.body.dataset.projectTitle"), "删除");
  await b.waitFor(`${exactly("删除")} > 0`);
  await v.chord(); await v.composerFocused();
  await v.until("d.documentElement?.lang === 'en' && $('[data-issue-composer] [name=description]').value === '问题描述：删除按钮没反应'");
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

test("FSS-35 typed text that would not survive asks once; keeping the page leaves the language, the preference and the text; words in a search box never ask", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=%2Fsettings%2Fappearance" }, sessionId));
  await waitFor("typeof molisWorkRequest === 'function' && document.querySelector('a[data-ui-language=en]') && document.readyState === 'complete'");
  await evaluate(`(() => {
    const draft = window.languageDraft = document.createElement('textarea');
    document.querySelector('.settings-content').append(draft);
    draft.value = '还没保存的正文'; draft.dispatchEvent(new Event('input', { bubbles: true }));
    window.asked = []; window.answer = false;
    window.pageConfirmAnswer = title => { asked.push(title); return answer; };
    ${pageConfirmAnswerer}
    window.saves = 0; const original = window.fetch;
    window.fetch = (input, init) => { if (new URL(String(input?.url || input), location.href).pathname === '/api/ui/locale' && init?.method === 'POST') saves++; return original(input, init); };
  })()`);
  await evaluate(choose("en"));
  await waitFor(`asked.length === 1 && ${NO_DIALOG} && !globalThis.molisWorkAccountTransition?.preparing`);
  assert.deepEqual(await evaluate("[asked[0], document.documentElement.lang, saves, languageDraft.value, window.beforeLanguageSwitch]"),
    ["有还没保存的输入。切换语言会重新加载页面，这些输入可能会丢失。仍要切换吗？", "zh-CN", 0, "还没保存的正文", true]);
  assert.notEqual(await evaluate<string>("molisWorkRequest('/api/ui/locale', { control: true }).then(value => value.preference)"), "en", "the preference is not saved");
  // Asked again, the person goes ahead: the page reloads in English.
  await evaluate("answer = true");
  await b.navigate(() => evaluate(choose("en")));
  await waitFor(reloadedIn("en"), 30_000);
  assert.equal(await evaluate<string>("location.pathname"), "/settings/appearance");
  assert.equal(await evaluate<string>("document.querySelector('a[data-ui-language=en]').getAttribute('aria-current')"), "true");
  // A search box is a passing input: words typed into it never ask. Declining would keep the page, so only a page that did not ask reloads.
  await waitFor("typeof molisWorkRequest === 'function' && document.querySelector('.settings-content')");
  await evaluate(`(() => {
    const find = document.createElement('input'); find.type = 'search';
    document.querySelector('.settings-content').append(find);
    find.value = 'typed words to look for'; find.dispatchEvent(new Event('input', { bubbles: true }));
    sessionStorage.removeItem('languageAsked');
    window.pageConfirmAnswer = title => { sessionStorage.setItem('languageAsked', title); return false; };
    ${pageConfirmAnswerer}
  })()`);
  await b.navigate(() => evaluate(choose("zh")));
  await waitFor(reloadedIn("zh-CN"), 30_000);
  assert.equal(await evaluate<string | null>("sessionStorage.getItem('languageAsked')"), null, "typing in a search box does not count as unsaved input");
});

test("FSS-35 while a language switch saves drafts the page refuses clicks and typing, an owner clearing inert does not unlock it, and declining gives the page back", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=%2Fsettings%2Fappearance" }, sessionId));
  await waitFor("typeof molisWorkRequest === 'function' && globalThis.molisWorkAccountTransition && document.querySelector('a[data-ui-language=en]') && document.readyState === 'complete'");

  // A view of its own, the way a pane or plugin frame joins: its root is inert until its owner is ready, and its draft save is held
  // open here so the page stays in the switch's draft-saving step for as long as the test needs.
  await evaluate(`(() => {
    const owner = window.ownerNode = document.createElement('div');
    owner.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:2147483647;display:flex;gap:8px;padding:8px;background:canvas';
    const button = window.probeButton = document.createElement('button'); button.type = 'button'; button.textContent = 'probe';
    window.clicks = 0; button.onclick = () => { clicks++; };
    const field = window.probeField = document.createElement('textarea');
    owner.append(button, field); owner.inert = true; document.body.append(owner);
    window.flushes = 0; window.asked = 0; window.pageConfirmAnswer = () => { asked++; return false; };
    ${pageConfirmAnswerer}
    molisWorkAccountTransition.page(owner, () => { flushes++; return new Promise(resolve => { window.releaseFlush = resolve; }); }, () => {}, () => {});
  })()`);
  const rects = await evaluate<{ button: { x: number; y: number }; field: { x: number; y: number } }>(`(() => {
    const centre = node => { const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
    return { button: centre(probeButton), field: centre(probeField) };
  })()`);
  const click = async (point: { x: number; y: number }) => {
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point }, sessionId);
  };

  // The page as it stands when the switch begins: the lock covers each of these.
  await evaluate("window.pageParts = [...document.body.children].filter(node => node instanceof HTMLElement && !node.matches('.mw-account-popover, .mw-account-toast, [data-account-transition-notice]'))");
  await evaluate(choose("en"));
  await waitFor("molisWorkAccountTransition.preparing && flushes === 1");
  // The owner becomes ready while the page is locked and clears its root's inert: the lock holds.
  await evaluate("ownerNode.inert = false");
  assert.equal(await evaluate<boolean>("new Promise(resolve => setTimeout(() => resolve(ownerNode.inert), 0))"), true, "the owner clearing inert does not unlock the page");
  assert.equal(await evaluate<boolean>("pageParts.length > 0 && pageParts.every(node => node.inert)"), true, "every part of the page is locked");
  await click(rects.button);
  await click(rects.field);
  await command("Input.insertText", { text: "锁着时打的字" }, sessionId);
  assert.deepEqual(await evaluate("[clicks, probeField.value, document.activeElement === probeField, asked, document.documentElement.lang]"),
    [0, "", false, 0, "zh-CN"], "a locked page takes no click, focus or typing, and nothing is asked yet");

  // The view reports typed text, the person keeps the page: the lock ends with the owner's last value, and the page takes input again.
  await evaluate("releaseFlush(true)");
  await waitFor("asked === 1 && !molisWorkAccountTransition.preparing");
  assert.equal(await evaluate<boolean>("ownerNode.inert"), false, "declined, the owner's own last value comes back, not the value at lock");
  await click(rects.button);
  await click(rects.field);
  await command("Input.insertText", { text: "解锁后打的字" }, sessionId);
  assert.deepEqual(await evaluate("[clicks, probeField.value, document.activeElement === probeField, document.documentElement.lang]"),
    [1, "解锁后打的字", true, "zh-CN"], "the same clicks and typing reach the page once it is given back, in its language");
});

test("FSS-35 text whose owner's save never settles is asked about once at the page's deadline, then the switch goes ahead", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=%2Fsettings%2Fappearance" }, sessionId));
  await waitFor("typeof molisWorkRequest === 'function' && document.querySelector('a[data-ui-language=en]') && document.readyState === 'complete'");
  // The text is kept by its own owner, whose save never settles (113 U draft-flush): the switch does not wait past the page's one
  // deadline (account-transition.ts, shortened here), asks the same way as for unsaved text, and going ahead reloads in English.
  await evaluate(`(() => {
    const draft = document.createElement('textarea');
    document.querySelector('.settings-content').append(draft);
    draft.value = '自己存的正文'; draft.dispatchEvent(new Event('input', { bubbles: true })); draft.setAttribute('data-draft-kept', '');
    document.addEventListener('molis-work:draft-flush', event => event.detail.waitUntil(new Promise(() => {})));
    const later = window.setTimeout; window.setTimeout = (job, wait, ...rest) => later(job, wait === 10000 ? 0 : wait, ...rest);
    window.pageConfirmAnswer = title => { sessionStorage.setItem('asks', String(Number(sessionStorage.getItem('asks') || 0) + 1));
      sessionStorage.setItem('askedBeforeReload', title); return true; };
    ${pageConfirmAnswerer}
  })()`);
  await b.navigate(() => evaluate(choose("en")));
  await waitFor(reloadedIn("en"), 30_000);
  assert.deepEqual(await evaluate("[sessionStorage.getItem('asks'), sessionStorage.getItem('askedBeforeReload')]"), ["1", LANGUAGE_ASK],
    "the save that never settled was asked about once, then the switch went ahead");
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
    window.pageConfirmAnswer = () => true;
    ${pageConfirmAnswerer}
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
    window.pageConfirmAnswer = title => { asked.push(title); return answer; };
    ${pageConfirmAnswerer}
  })()`);
  await b.navigate(() => evaluate(choose("en")));
  await waitFor(reloadedIn("en"), 30_000);
  await inOtherUntil(`asked.length === 1 && ${NO_DIALOG} && !globalThis.molisWorkAccountTransition?.preparing`, "the other window did not ask");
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
  await b.setViewport(1440, 960);
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${b.projectId}/?desktop=1&openPlugin=issues`) }, sessionId));
  await waitFor("document.documentElement?.lang === 'zh-CN' && document.querySelector('[data-tab-pane]') && document.querySelector('[data-side-tabs]') && document.readyState === 'complete'", 25_000);
  await b.click("[data-layout-open]");
  await b.click("[data-layout-split=right]");
  const twoPanes = "document.querySelectorAll('[data-tab-pane]').length === 2 && document.querySelectorAll('[data-tab-pane] iframe[data-plugin-frame=issues]').length === 2";
  await waitFor(twoPanes, 20_000);
  await pane.waitFor("document.querySelector('[data-issues=workbench]')?.dataset.ready === 'true'", 25_000);
  // The description is kept as a draft by Issues itself, and a pasted picture is written through host.drafts first: a view that has
  // written a draft still reports the field no draft keeps, and that field is what makes the switch ask.
  await pane.evaluate(`(async () => {
    const desc = document.querySelector('[data-issue-composer] [name=description]');
    desc.value = '分屏里的草稿'; desc.dispatchEvent(new Event('input', { bubbles: true }));
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png')), data = new DataTransfer();
    data.items.add(new File([blob], '分屏截图.png', { type: 'image/png' }));
    desc.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  })()`, undefined, "person");
  await pane.waitFor("document.querySelectorAll('[data-issue-thumbs] img').length === 1", 15_000);
  await pane.evaluate(`(() => {
    const loose = window.looseField = document.createElement('textarea');
    document.querySelector('[data-issues=workbench]').append(loose);
    loose.value = '没进草稿的字'; loose.dispatchEvent(new Event('input', { bubbles: true }));
  })()`, undefined, "person");
  const address = await evaluate<string>("location.pathname + location.search");
  await evaluate(`(() => { window.asked = []; window.answer = false; window.pageConfirmAnswer = title => { asked.push(title); return answer; }; ${pageConfirmAnswerer} })()`);
  assert.ok(await evaluate<number>("document.querySelectorAll('[data-account-transition-notice]').length"), "the page has the account notice a language change must not show");
  await evaluate(watchAccountNotice());

  await evaluate(choose("ja"));
  await waitFor(`asked.length === 1 && ${NO_DIALOG} && !globalThis.molisWorkAccountTransition?.preparing`, 20_000);
  assert.deepEqual(await evaluate("[asked[0], document.documentElement.lang, window.beforeLanguageSwitch, accountNoticeShown]"),
    [LANGUAGE_ASK, "zh-CN", true, 0], "the split pane's typed text is asked about once, in the page's language, with no account notice");
  assert.deepEqual(await pane.evaluate("[document.querySelector('[data-issue-composer] [name=description]').value, looseField.value, looseField.isConnected]"),
    ["分屏里的草稿", "没进草稿的字", true], "declined, the pane keeps what was typed");

  await evaluate("answer = true");
  await b.navigate(() => evaluate(choose("ja")));
  await waitFor(reloadedIn("ja"), 30_000);
  assert.equal(await evaluate<string>("location.pathname + location.search"), address, "QEA-168: the deep link reloads at the same address");
  await waitFor(twoPanes, 25_000);
  await pane.waitFor("document.documentElement?.lang.startsWith('ja') && document.querySelector('[data-issue-composer] [name=description]')?.value === '分屏里的草稿'", 25_000);

  // Discussion and Shelf, opened after the reload, are drawn in Japanese.
  await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion' }, cancelable: true }))");
  const im = "document.querySelector('[data-side-body=\"discussion\"] iframe')?.contentDocument";
  await waitFor(`${im}?.readyState === 'complete' && Boolean(${im}.documentElement?.lang.startsWith('ja'))`, 25_000);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'plugin', view: 'shelf/side' }, cancelable: true }))");
  await waitFor(`document.querySelector('[data-side-body="plugin:shelf/side"] iframe') && !document.querySelector('[data-side-body="plugin:shelf/side"] [data-ui-client-state=failed]')`, 25_000);
  await shelf.waitFor("document.documentElement?.lang.startsWith('ja') && document.readyState === 'complete'", 25_000);
});

test("FSS-35 typed text in a signed-in side view asks once in the language's words, shows no account notice, and declining keeps the text", { timeout: 120_000 }, async t => {
  // A same-origin side page (a carrier document) joins the top window's preparation (account-frame-cohort.ts), and a signed-in
  // page also has the account notice and confirm a language change must never show: sign in, open one, type in it, then choose another language.
  const home = mkdtempSync(join(tmpdir(), "molis-language-carrier-"));
  const previous = process.env.MOLIS_WORK_ACCOUNT_CONFIG, auth = v2AccountPeer();
  await new Promise<void>(resolve => auth.server.listen(0, "127.0.0.1", resolve));
  const server = createDesktopWebHost({ ptyClientFilePath: () => join(process.cwd(), "dist/web/pty-client.js") })({ homeDirectory: home, controlToken: "synthetic-language-carrier-control" });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = auth.configure(origin);
  let cookie = "", browser: ChromeHarness | null = null;
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(origin + path, { ...init, headers: { Cookie: cookie, Origin: origin, "x-molis-work-control-token": "synthetic-language-carrier-control",
      "x-molis-work-idempotency-key": crypto.randomUUID(), "content-type": "application/json", ...init.headers } });
    const set = response.headers.get("set-cookie"); if (set?.startsWith("molis-work-session=")) cookie = set.split(";")[0]!;
    return response;
  };
  try {
    const login = await request("/api/personal/login?returnTo=%2F", { method: "POST", body: "{}" }); assert.equal(login.status, 200);
    const { loginUrl, loginAttempt } = await login.json(); assert.equal((await completeInstallationLogin(request, loginUrl)).status, 200);
    assert.ok((await (await request("/api/personal/status?attempt=" + loginAttempt)).json()).identity);
    browser = await ChromeHarness.start(home); if (!browser) { t.skip("Chrome is required for the side view"); return; }
    const page = await browser.page(); await page.command("Page.enable"); await page.viewport(1440, 900);
    const equals = cookie.indexOf("=");
    await page.command("Network.setCookie", { name: cookie.slice(0, equals), value: cookie.slice(equals + 1), url: origin, httpOnly: true, sameSite: "Lax" });
    await page.command("Page.navigate", { url: origin + "/locale?lang=zh&next=" + encodeURIComponent("/projects/personal/") });
    await page.wait("document.documentElement?.lang === 'zh-CN' && Boolean(document.querySelector('#mw-account-menu')) && document.readyState === 'complete' && Boolean(globalThis.molisWorkAccountTransition)", { timeoutMs: 25_000 });
    // Count the same-origin pages that join the top window's preparation; plugin frames are opaque and never do.
    await page.evaluate(`(() => { const transition = globalThis.molisWorkAccountTransition, join = transition.page; window.carrierJoined = 0;
      transition.page = (root, ...rest) => { try { if (root.tagName === 'IFRAME' && root.contentDocument) carrierJoined++; } catch {} return join(root, ...rest); }; })()`);
    await page.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'plugin', view: 'issues/capture' }, cancelable: true }))");
    await page.wait("carrierJoined > 0", { timeoutMs: 25_000 });
    const carrier = "[...document.querySelectorAll('iframe')].find(frame => { try { return Boolean(frame.contentWindow?.molisWorkAccountTransition); } catch { return false; } })";
    await page.evaluate(`(() => { const win = (${carrier}).contentWindow, doc = win.document;
      const loose = win.looseField = doc.createElement('textarea'); doc.body.append(loose);
      loose.value = '右侧栏里没保存的字'; loose.dispatchEvent(new win.Event('input', { bubbles: true }));
      win.asked = [];
      ${watchAccountNotice("win")};
      // Answers dialogs in this page and its same-origin side page, each recorded in the window that asked.
      window.asked = []; window.pageConfirmAnswer = (title, body, label, dialog) => { dialog.ownerDocument.defaultView.asked.push(title); return false; };
      ${pageConfirmAnswerer}
    })()`);
    assert.ok(await page.evaluate<number>("document.querySelectorAll('[data-account-transition-notice]').length"), "the page has the account notice a language change must not show");
    await page.evaluate(watchAccountNotice());

    await page.evaluate(choose("en"));
    await page.wait("asked.length === 1 && !globalThis.molisWorkAccountTransition.preparing", { timeoutMs: 20_000 });
    assert.deepEqual(await page.evaluate(`(() => { const win = (${carrier}).contentWindow;
      return [asked, document.documentElement.lang, window.beforeLanguageSwitch, accountNoticeShown, win.asked, win.accountNoticeShown, win.looseField.value, win.looseField.isConnected]; })()`),
    [[LANGUAGE_ASK], "zh-CN", true, 0, [], 0, "右侧栏里没保存的字", true],
    "the top window asks once in the language's words; the side page asks nothing, shows no account notice and keeps the text");
    assert.equal(await page.evaluate<string>(`(() => { const field = (${carrier}).contentWindow.looseField; field.value += '，接着写'; return field.value; })()`), "右侧栏里没保存的字，接着写",
      "the side page can still be typed in");
  } finally {
    await browser?.close(); server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await new Promise<void>((resolve, reject) => auth.server.close(error => error ? reject(error) : resolve()));
    if (previous === undefined) delete process.env.MOLIS_WORK_ACCOUNT_CONFIG; else process.env.MOLIS_WORK_ACCOUNT_CONFIG = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test("FSS-35 typed text in a signed-out side view, in the side page or in its plugin view, asks once in the language's words and declining keeps the text", { timeout: 150_000 }, async t => {
  // Without an account the side page (a carrier document) still joins the top window's preparation as soon as it loads
  // (account-frame-cohort.ts): its own typed text, and what its plugin view reports when its drafts are flushed, make the switch ask.
  const b = await openGoalBrowser(t, "user", undefined, null); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  const side = '[data-side-panel]:not([hidden]) [data-side-body="plugin:issues/capture"]:not([hidden]) iframe', carrier = `document.querySelector(${JSON.stringify(side)})`;
  const view = await pluginFrameBrowser(t, b, "issues", side);
  await addProjectPlugin(b.web, "personal", "issues");
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=%2F" }, sessionId));
  await waitFor("document.documentElement?.lang === 'zh-CN' && document.querySelector('[data-side-tabs]') && document.readyState === 'complete' && Boolean(globalThis.molisWorkAccountTransition)", 25_000);
  assert.equal(await evaluate("molisWorkRequest('/api/personal/status').then(state => state.identity ?? null)"), null, "no account is signed in");
  await evaluate(`(() => { const transition = globalThis.molisWorkAccountTransition, join = transition.page; window.carrierJoined = 0;
    transition.page = (root, ...rest) => { try { if (root.tagName === 'IFRAME' && root.contentDocument) carrierJoined++; } catch {} return join(root, ...rest); }; })()`);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'plugin', view: 'issues/capture' }, cancelable: true }))");
  await waitFor("carrierJoined > 0", 25_000);
  await waitFor(`'loaded' in (document.querySelector(${JSON.stringify(side)})?.dataset ?? {})`, 25_000);
  await view.waitFor("document.querySelector('[data-issue-composer] [name=description]') && document.readyState === 'complete'", 25_000);
  await evaluate(`(() => { const win = (${carrier}).contentWindow, doc = win.document;
    const loose = win.looseField = doc.createElement('textarea'); doc.body.append(loose);
    loose.value = '右侧栏里没保存的字'; loose.dispatchEvent(new win.Event('input', { bubbles: true }));
    win.asked = [];
    ${watchAccountNotice("win")};
    // Answers dialogs in this page and its same-origin side page, each recorded in the window that asked.
    window.asked = []; window.pageConfirmAnswer = (title, body, label, dialog) => { dialog.ownerDocument.defaultView.asked.push(title); return false; };
    ${pageConfirmAnswerer}
  })()`);
  await evaluate(watchAccountNotice());
  const outcome = `(() => { const win = (${carrier}).contentWindow;
    return [asked, document.documentElement.lang, window.beforeLanguageSwitch, accountNoticeShown, win.asked, win.accountNoticeShown]; })()`;

  await evaluate(choose("en"));
  await waitFor("asked.length === 1 && !globalThis.molisWorkAccountTransition.preparing", 20_000);
  assert.deepEqual(await evaluate(outcome), [[LANGUAGE_ASK], "zh-CN", true, 0, [], 0], "the side page's typed text is asked about once, by the top window, in the language's words");
  assert.deepEqual(await evaluate(`[(${carrier}).contentWindow.looseField.value, (${carrier}).contentWindow.looseField.isConnected]`), ["右侧栏里没保存的字", true], "declined, the side page keeps its text");

  // Only the plugin view inside the side page holds typed text now: the switch asks because flushing that view's drafts reports it.
  await evaluate(`(${carrier}).contentWindow.looseField.remove()`);
  await view.evaluate(`(() => { const loose = window.looseField = document.createElement('textarea'); document.body.append(loose);
    loose.value = '插件视图里没保存的字'; loose.dispatchEvent(new Event('input', { bubbles: true })); })()`, undefined, "person");
  await evaluate("asked.length = 0");
  await evaluate(choose("en"));
  await waitFor("asked.length === 1 && !globalThis.molisWorkAccountTransition.preparing", 20_000);
  assert.deepEqual(await evaluate(outcome), [[LANGUAGE_ASK], "zh-CN", true, 0, [], 0], "the plugin view's flushed drafts report its typed text, and the top window asks once");
  assert.deepEqual(await view.evaluate("[looseField.value, looseField.isConnected, document.body.inert]"), ["插件视图里没保存的字", true, false],
    "declined, the plugin view is released with its text");

  // Having joined while signed out, the side page is also prepared when this page starts signing in: signing in runs the top window's
  // prepare('account') (personal-account.ts), so the side page's flush('account') locks it, shows its notice and saves its drafts.
  // Cancelling the sign-in resumes the top window, which releases the side page with its notice hidden and its text. This Host has no
  // account service to sign in to, so the two calls signing in and cancelling make are made here directly.
  await evaluate(`(() => { const win = (${carrier}).contentWindow, doc = win.document;
    const loose = win.looseField = doc.createElement('textarea'); doc.body.append(loose);
    loose.value = '登录前没保存的字'; loose.dispatchEvent(new win.Event('input', { bubbles: true }));
    doc.querySelector('[data-side-view-root]').inert = true;
    win.accountNoticeShown = 0; window.signingIn = globalThis.molisWorkAccountTransition.prepare('account'); })()`);
  await waitFor(`(${carrier}).contentWindow.molisWorkAccountTransition.preparing && (${carrier}).contentWindow.accountNoticeShown > 0`, 20_000);
  // The side view's root is inert until its plugin is ready (side-view-document.ts); on a slow machine that lands while the page is
  // prepared. Locked meanwhile, it is given back as the plugin left it, not as it was when the lock began.
  await evaluate(`(${carrier}).contentDocument.querySelector('[data-side-view-root]').inert = false`);
  assert.equal(await evaluate(`(${carrier}).contentDocument.querySelector('[data-side-view-root]').inert`), true, "still locked while prepared");
  await evaluate("window.signingIn.then(() => globalThis.molisWorkAccountTransition.resume())");
  await waitFor(`!globalThis.molisWorkAccountTransition.preparing && !(${carrier}).contentWindow.molisWorkAccountTransition.preparing`, 20_000);
  assert.deepEqual(await evaluate(`(() => { const win = (${carrier}).contentWindow, doc = win.document;
    return [[...doc.querySelectorAll('[data-account-transition-notice]')].every(notice => notice.hidden), [...doc.body.children].some(node => node.inert),
      win.looseField.value, win.looseField.isConnected]; })()`),
  [true, false, "登录前没保存的字", true], "cancelled, the side page is unlocked with its notice hidden and keeps its text");
});

test("FSS-35 a standalone discussion window stays put for its own language, asks once before reloading over typed text, and declining keeps the text", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null); if (!b) return;
  assert.ok(b.projectId);
  const { command, sessionId, origin, waitFor, evaluate } = b;
  await b.navigate(() => command("Page.navigate", { url: origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${b.projectId}/?desktop=1`) }, sessionId));
  await waitFor("document.documentElement?.lang === 'zh-CN' && document.querySelector('[data-side-tabs]') && document.readyState === 'complete'", 25_000);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion' }, cancelable: true }))");
  await waitFor("document.querySelector('[data-side-body=\"discussion\"] iframe')?.src", 25_000);
  const im = await evaluate<string>("document.querySelector('[data-side-body=\"discussion\"] iframe').src");
  // The discussion page opened on its own is a window of its own: it follows a language chosen elsewhere by itself.
  await b.navigate(() => command("Page.navigate", { url: im }, sessionId));
  await waitFor("window.parent === window && document.documentElement?.lang === 'zh-CN' && document.readyState === 'complete' && document.body.childElementCount > 0", 25_000);
  await evaluate(`(() => {
    window.beforeLanguageSwitch = true; window.asked = []; window.confirm = message => { asked.push(message); return false; };
    // Another window's notice, and a probe after it: one sender's messages arrive in order, so once the probe is here the notice was handled.
    window.languageNotice = new BroadcastChannel('molis-work-ui-language'); window.probes = 0;
    const heard = new BroadcastChannel('molis-work-ui-language'); heard.onmessage = event => { if (event.data?.probe) probes++; };
  })()`);
  await evaluate("languageNotice.postMessage({ tag: 'zh' }); languageNotice.postMessage({ probe: 1 })");
  await waitFor("probes === 1");
  assert.deepEqual(await evaluate("[window.beforeLanguageSwitch, asked.length, document.documentElement.lang]"), [true, 0, "zh-CN"], "its own language changes nothing");
  await evaluate(`(() => {
    const draft = window.languageDraft = document.createElement('textarea'); document.body.append(draft);
    draft.value = '讨论窗口里没保存的字'; draft.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await evaluate("languageNotice.postMessage({ tag: 'en' }); languageNotice.postMessage({ probe: 1 })");
  await waitFor("probes === 2 && asked.length === 1");
  assert.deepEqual(await evaluate("[asked, window.beforeLanguageSwitch, document.documentElement.lang, languageDraft.value, languageDraft.isConnected]"),
    [["语言已在别的窗口切换。这里有还没保存的输入，重新加载页面后可能会丢失。现在重新加载吗？"], true, "zh-CN", "讨论窗口里没保存的字", true],
    "another language asks once; declined, the window stays with the text as typed");
});
