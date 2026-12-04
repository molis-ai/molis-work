import assert from "node:assert/strict";
import test from "node:test";
import type { Issue } from "@molis-ai/molis-work-plugin-issues";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { ISSUE_FRAME, ISSUES_PAGE, issueView } from "./fixtures/issue-browser.js";

const composer = "[data-issue-composer] [name=description]";
const editor = "[data-issue-editor]";
const sideOpen = "document.body.dataset.sideOpen === 'true'";
// Issue opens from its glyph on the right side of the titlebar (its titlebar button left in 07-1 S4b).
const issueGlyph = '[data-side-tab="plugin:issues/capture"]';

test("W2-18-HOME-LOCALE-01: Home and project Issue controls follow locale while Chinese drafts and records stay verbatim", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null); if (!b) return;
  const v = await issueView(t, b, "issue-home-locale");
  await v.viewport(1440); await v.go("/locale?lang=en&next=%2F");
  await b.click(issueGlyph); await b.waitFor(sideOpen); await v.composerFocused();
  const controls = () => v.ask(`({ lang: d.documentElement.lang, heading: $('.issues-head').textContent,
    label: $('${composer}').getAttribute('aria-label'), placeholder: $('${composer}').placeholder,
    screenshot: $('[data-issue-pick]').title, list: $('[data-issue-list]').getAttribute('aria-label') })`);
  const english = { lang: "en", heading: "My issues", label: "Issue description",
    placeholder: "What went wrong? Write it here, or paste a screenshot", screenshot: "Add screenshot", list: "My issues" };
  assert.deepEqual(await controls(), english);
  // These are also UI dictionary keys: a broad text-node translation would corrupt them.
  await v.type("问题描述");
  const record = await v.api<Issue>("/projects/personal/api/plugins/1af96624-4c5a-46a1-a53e-e5e5c6fdb973/create", { title: "删除", description: "我的 Issue", type: "experience" });
  await v.go(`/projects/${b.projectId}/?desktop=1`); await b.click(issueGlyph); await b.waitFor(sideOpen); await v.composerFocused();
  assert.deepEqual(await controls(), english);
  assert.equal(await v.ask(`$('${composer}').value`), "问题描述");
  await v.press(`[data-issue-id="${record.id}"]`);
  // The detail reads the record fresh by id: wait for that read, then compare every word.
  await v.until("!$('[data-issue-detail]').hidden && $('[data-issue-title]').textContent !== ''");
  assert.deepEqual(await v.ask("({ title: $('[data-issue-title]').textContent, text: $('[data-issue-text]').textContent, type: $('[data-issue-type]').textContent })"),
    { title: "删除", text: "我的 Issue", type: "Usability issue" });
  await v.press("[data-issue-edit]");
  assert.deepEqual(await v.ask(`({ title: $('${editor} [name=title]').value, text: $('${editor} [name=description]').value,
    placeholder: $('${editor} [name=title]').placeholder, type: $('[data-issue-types]').getAttribute('aria-label'), save: $('[data-issue-save]').textContent })`),
    { title: "删除", text: "我的 Issue", placeholder: "Title", type: "Type", save: "Save" });
  await v.press("[data-issue-cancel]"); await v.press("[data-issue-back]");
  await v.go("/locale?lang=zh&next=%2F"); await b.click(issueGlyph); await b.waitFor(sideOpen); await v.composerFocused();
  assert.deepEqual(await controls(), { lang: "zh-CN", heading: "我的 Issue", label: "问题描述",
    placeholder: "遇到什么问题？写下来，截图可以直接粘贴", screenshot: "添加截图", list: "我的 Issue" });
  assert.equal(await v.ask(`$('${composer}').value`), "问题描述");
  assert.deepEqual(await v.read(record.id), record, "locale switches and opening editors do not write the stored record");
});

// Printed only when a focus check here fails: each document's focus and blur, focusin, when the Issue frame came and went or got
// ready, and the side frame's loads, on one clock. Linux CI fails where no local run does; this is what tells the two apart. The top and the
// side document get it from DevTools; the Issue frame, which CI runs in its own process, gets it served before its bridge.
const FOCUS_TRACE = `(() => {
  if (globalThis.__focusTraced) return;
  globalThis.__focusTraced = true;
  const name = location.href === 'about:srcdoc' ? 'child' : window === top ? 'top' : location.pathname.includes('/side/') ? 'side' : 'other:' + location.pathname;
  let log; try { log = (top.__focusTrace ??= []); } catch { log = (globalThis.__focusTrace ??= []); }
  const tag = el => !el ? null : el.tagName.toLowerCase() + (el.hasAttribute('data-side-frame') ? '[side]' : el.hasAttribute('data-plugin-frame') ? '[plugin]' : el.dataset.sideTab ? '[tab]' : el.name ? '[' + el.name + ']' : '');
  const note = (...what) => { const entry = [Date.now() % 100000, name, ...what]; try { log.push(entry); } catch {} if (name === 'child') try { parent.postMessage({ __focusTrace: entry }, '*'); } catch {} };
  addEventListener('message', event => { if (event.data?.__focusTrace) try { log.push(event.data.__focusTrace); } catch {} });
  const realFocus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (...args) { note('focus()', tag(this), (new Error().stack || '').split(String.fromCharCode(10)).slice(2, 5).map(line => line.trim().replace(/^at /, '').replace(/https?:[^ )]*[/]/g, '')).join(' < ')); return realFocus.apply(this, args); };
  const where = () => { let up = null; try { up = parent !== window ? tag(parent.document.activeElement) : null; } catch {} return { has: document.hasFocus(), active: tag(document.activeElement), parentActive: up }; };
  note('start');
  addEventListener('focus', event => note(event.isTrusted ? 'window focus' : 'synthetic focus', where()));
  addEventListener('blur', () => note('window blur', where()));
  addEventListener('message', event => { if (event.data?.type === 'focus') note('focus message'); });
  document.addEventListener('focusin', event => note('focusin', tag(event.target)), true);
  document.addEventListener('load', event => { if (event.target.matches?.('iframe')) note('frame load', tag(event.target), where()); }, true);
  new MutationObserver(records => { for (const record of records) {
    if (record.type === 'attributes') { const node = record.target; if (record.attributeName === 'data-ui-client-state') note('state ' + node.dataset.uiClientState, where());
      else if (node.querySelector?.('iframe[data-plugin-frame]') || node.matches?.('iframe[data-plugin-frame]')) note(record.attributeName + ' ' + node.hasAttribute(record.attributeName), tag(node)); continue; }
    for (const node of record.addedNodes) if (node.matches?.('iframe[data-plugin-frame]') || node.querySelector?.('iframe[data-plugin-frame]')) note('plugin frame added', where());
    for (const node of record.removedNodes) if (node.matches?.('iframe[data-plugin-frame]') || node.querySelector?.('iframe[data-plugin-frame]')) note('plugin frame removed', where());
  } }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-ui-client-state', 'hidden', 'inert'] });
})()`;

// CI once left the top's focus on the side frame while the side document had none, so the Issue frame mounted after it never got the
// focus (issue-home-locale, #2486 shard 15). A side document loaded again stands for any remount there: the new Issue frame takes the focus
// back while its side frame is still the top's focus target, and never takes it from anywhere else.
test("issue-home-locale side focus: a remounted Issue frame takes the focus back only while its side frame still holds the top's focus", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null); if (!b) return;
  const v = await issueView(t, b, "issue-home-locale");
  const side = `document.querySelector(${JSON.stringify(ISSUE_FRAME)})`;
  // The new side document's Issue frame has reported ready: its owner hands the focus over (or not) in that same task.
  const remounted = `(()=>{const w=${side}?.contentWindow;return Boolean(w&&!w.__before&&w.document.querySelector('iframe[data-plugin-frame=issues]')?.closest('[data-ui-client-state]')?.dataset.uiClientState==='ready');})()`;
  const reloadSide = async () => { await b.evaluate(`(${side}.contentWindow.__before = true, ${side}.contentWindow.location.reload(), true)`); await b.waitFor(remounted, 20_000); };
  const issueFocused = () => v.ask<boolean>("d.hasFocus() && d.activeElement === $('[data-issue-composer] [name=description]')");
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: FOCUS_TRACE }, b.sessionId);
  b.setFrameInitScript(FOCUS_TRACE);
  const trace = async () => JSON.stringify({ trace: await b.evaluate("window.__focusTrace ?? []"), child: await v.ask("globalThis.__focusTrace ?? []").catch(String) });
  const composerFocused = async (step: string) => {
    try { await v.composerFocused(); }
    catch (error) { throw new Error(`${step}: ${await trace()}`, { cause: error }); }
  };
  await v.viewport(1440); await v.go(`/projects/${b.projectId}/?desktop=1`);
  await b.click(issueGlyph); await b.waitFor(sideOpen); await composerFocused("first open");
  await reloadSide();
  await composerFocused("remounted");
  // The person moved on to the titlebar: the remounted frame leaves the focus there.
  const moved = "(window.__moved ??= [...document.querySelectorAll('button')].find(button => !button.closest('[data-side-panel]') && !button.disabled && button.checkVisibility()), window.__moved.focus(), document.activeElement === window.__moved)";
  assert.equal(await b.evaluate(moved), true);
  await reloadSide();
  assert.equal(await issueFocused(), false);
  const stays = await b.evaluate<boolean>("document.activeElement === window.__moved");
  assert.equal(stays, true, stays ? undefined : `the focus stays where the person put it: ${await trace()}`);
  // A closed side view hands nothing over either.
  await b.click(issueGlyph); await b.waitFor(sideOpen); await composerFocused("reopened");
  await b.evaluate("dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', metaKey: true, ctrlKey: true })), true");
  await b.waitFor("document.body.dataset.sideOpen === 'false'");
  await reloadSide();
  const taken = await b.evaluate<boolean>(`${side}.contentDocument.hasFocus() || document.activeElement === ${side}`);
  assert.equal(taken, false, taken ? `a closed side view does not take the focus: ${await trace()}` : undefined);
});

// The child hands the focus to its page one frame after the handoff arrives. In the Issue frame, count each handoff as it arrives and, while
// armed, hold that frame's callbacks until the test lets them run, so the order is fixed: handoff received, then (or not) the person moves on,
// then the frame. It is served before the Issue frame's bridge, so it is in place in that frame whichever process runs it.
const HANDOFF_HOLD = `(() => {
  if (location.href !== 'about:srcdoc') return;
  globalThis.__handoffs = 0;
  const listen = MessagePort.prototype.addEventListener;
  MessagePort.prototype.addEventListener = function (type, callback, ...rest) {
    if (type !== 'message' || typeof callback !== 'function') return listen.call(this, type, callback, ...rest);
    return listen.call(this, type, function (event) { if (event.data?.type === 'focus') globalThis.__handoffs++; return callback.call(this, event); }, ...rest);
  };
  const frame = requestAnimationFrame;
  globalThis.__held = null;
  globalThis.__hold = () => { globalThis.__held = []; globalThis.requestAnimationFrame = callback => (globalThis.__held.push(callback), 0); };
  globalThis.__release = () => { const held = globalThis.__held; globalThis.__held = null; globalThis.requestAnimationFrame = frame;
    return new Promise(resolve => frame(time => { for (const callback of held) callback(time); resolve(held.length); })); };
})()`;

test("issue-home-locale side focus: a handoff the person moved away from before its frame is not taken back, and lands when they did not", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null); if (!b) return;
  const v = await issueView(t, b, "issue-home-locale");
  const side = `document.querySelector(${JSON.stringify(ISSUE_FRAME)})`;
  b.setFrameInitScript(HANDOFF_HOLD);
  await v.viewport(1440); await v.go(`/projects/${b.projectId}/?desktop=1`);
  await b.click(issueGlyph); await b.waitFor(sideOpen); await v.composerFocused();
  // The side document hands the focus over; the Issue frame counts it on arrival and its frame is held.
  const handOver = async () => {
    const before = await v.ask<number>("(globalThis.__hold(), globalThis.__handoffs)");
    assert.equal(await b.evaluate(`(${side}.contentWindow.dispatchEvent(new Event('focus')), true)`), true);
    await v.until(`globalThis.__handoffs > ${before}`);
  };
  // Nothing is focused inside the Issue page when its frame runs (as in a frame mounted again); then the held frame runs.
  const release = () => v.ask<[boolean, number]>("(async () => { d.activeElement.blur(); const empty = d.activeElement === d.body; return [empty, await globalThis.__release()]; })()");
  // Not moved: the frame hands the focus to the composer.
  await handOver();
  assert.equal((await release())[0], true);
  await v.composerFocused();
  // Moved: the person puts the focus on the titlebar after the handoff arrived and before its frame ran; the frame leaves it there.
  await handOver();
  const moved = "(window.__moved ??= [...document.querySelectorAll('button')].find(button => !button.closest('[data-side-panel]') && !button.disabled && button.checkVisibility()), window.__moved.focus(), document.activeElement === window.__moved)";
  assert.equal(await b.evaluate(moved), true);
  await v.until("!d.hasFocus()");
  const [empty, ran] = await release();
  assert.equal(empty, true); assert.ok(ran > 0);
  await v.ask("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
  assert.equal(await v.ask("d.hasFocus() || d.activeElement !== d.body"), false, "the Issue page does not take the focus back");
  assert.equal(await b.evaluate("document.activeElement === window.__moved"), true, "the focus stays where the person put it");
});

// Issues runs in the personal space since batch 108: its settings link opens the workbench's settings in place, as every partition plugin's does
// (S-47, tests/security-invariants-plugin-pages.e2e.test.ts). The standalone Home page's own settings dialog is tested on Work Brief's page below.
test("W2-18-HOME-LOCALE-01 B27-FF06: no-model capture in the personal space offers English model settings in place and keeps the manual draft", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const v = await issueView(t, b, "issue-home-locale");
  await v.viewport(1440); await v.go(`/locale?lang=en&next=${encodeURIComponent(ISSUES_PAGE)}`);
  await v.until("$('[data-issues=workbench]')?.dataset.ready === 'true'");
  await v.press(composer); await v.type("问题描述"); await v.until("!$('[data-issue-submit]').disabled"); await v.send();
  await v.until("$('[data-state=attention]')", 30_000); await v.press("[data-state=attention]");
  await v.until(`!$('${editor}').hidden`);
  assert.equal(await v.ask(`$('${editor} [name=description]').value`), "问题描述");
  assert.equal(await v.ask("$('[data-issue-flag] a[href=\"/settings/models\"]')?.textContent"), "Models");
  assert.doesNotMatch(await v.ask<string>("$('[data-issue-flag]').textContent"), /[\u3400-\u9fff]/u);
  const opened = "Boolean(document.querySelector('[data-work-surface=settings] [data-model-settings]') || document.querySelector('[data-directory-panel=settings] [data-settings-section=models][aria-current]'))";
  const owner = "({ marker: window.__ownerMarker, frame: Boolean(window.__issueFrame?.isConnected && window.__issueFrame === document.querySelector('iframe[data-plugin-frame=issues]')) })";
  await b.evaluate("window.__ownerMarker = 'issue-settings-owner'; window.__issueFrame = document.querySelector('iframe[data-plugin-frame=issues]'); true");
  await v.ask("globalThis.__settingsDraftMarker = 'original-issue-frame'");
  await v.press('[data-issue-flag] a[href="/settings/models"]');
  await b.waitFor(opened, 15_000);
  assert.deepEqual(await b.evaluate(owner), { marker: "issue-settings-owner", frame: true }, "the settings link keeps the owner document and the original plugin frame");
  assert.equal(await v.ask("globalThis.__settingsDraftMarker"), "original-issue-frame", "the Issue execution context was not reloaded");
  assert.equal(await v.ask(`$('${editor} [name=description]').value`), "问题描述");
  assert.equal((await v.list()).items.length, 0, "opening settings does not save the Issue");
  await v.go(`/locale?lang=en&next=${encodeURIComponent(ISSUES_PAGE)}`);
  await v.until("$('[data-issues=workbench]')?.dataset.ready === 'true'");
  await v.until("$('[data-state=attention]')", 30_000); await v.press("[data-state=attention]");
  await v.until(`!$('${editor}').hidden`);
  assert.equal(await v.ask(`$('${editor} [name=description]').value`), "问题描述", "the manual draft is still there");
  await v.press(`${editor} [name=title]`); await v.type("删除");
  await v.press(`${editor} [data-type=bug]`); await v.press("[data-issue-save]");
  await v.until("$('[data-issue-detail]').hidden && !$('[data-state]')");
  const { items } = await v.list(); assert.equal(items.length, 1);
  const stored = await v.read(items[0]!.id);
  assert.equal(stored.title, "删除"); assert.equal(stored.description, "问题描述"); assert.equal(stored.entered_via, "manual");
});

test("RAC-138 English Home translates the server refusal for a missing Issue", { timeout: 60_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null); if (!b) return;
  const v = await issueView(t, b, "issue-home-locale");
  await v.viewport(1440); await v.go(`/locale?lang=en&next=${encodeURIComponent(ISSUES_PAGE)}`);
  await v.until("$('[data-issues=workbench]')?.dataset.ready === 'true'");
  await b.evaluate("document.querySelector('[data-work-surface=issues]').dispatchEvent(new CustomEvent('molis-work:select-item', { detail: { itemId: 'missing-issue-locale' } }))");
  await v.until("$('[data-issue-gone]')?.textContent === 'This issue doesn’t exist or was deleted'", 20_000);
  assert.equal(await v.ask("d.documentElement.lang"), "en");
  assert.equal(await v.ask("$('[data-issue-gone]').checkVisibility()"), true);
  assert.equal((await v.list()).items.length, 0, "a missing-item read does not write a record");
});
