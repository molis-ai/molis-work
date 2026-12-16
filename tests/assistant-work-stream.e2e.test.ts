import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { openWork, putInput } from "./fixtures/assistant-send-journey.js";

const answer = "document.querySelector('[data-assistant-thread] .assistant-msg--assistant')";
const input = "document.querySelector('[data-assistant-composer] .mw-composer__input')";

test("CUI-01: one live Assistant stream appends to the same reply; a reread never sends the message again", { timeout: 90_000 }, async t => {
  const text = new PassThrough({ objectMode: true });
  t.after(() => { text.end(); });
  let calls = 0;
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    prepareHome: async home => { await recordingTextModel(t, home, () => { calls++; return text; }); },
  });
  if (!browser) return;
  const { on, command, sessionId, waitFor, evaluate } = browser;
  const paths: string[] = [];
  await command("Network.enable", {}, sessionId);
  t.after(on("Network.requestWillBeSent", (message, session) => {
    if (session !== sessionId) return;
    const url = new URL((message.request as { url: string }).url);
    paths.push(url.pathname);
  }));
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `window.errors = []; addEventListener('error', e => errors.push(e.message)); addEventListener('unhandledrejection', e => errors.push(String(e.reason)));` }, sessionId);
  await browser.setViewport(1440, 960);
  await browser.navigate(() => command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, sessionId));
  await waitFor(input);
  // Feed two packets within one animation and close an inline delimiter. This
  // deliberately runs synchronously, independent of network and CI speed.
  const motion = await evaluate(`(() => {
    const el = document.createElement("div");
    document.body.append(el);
    const show = html => molisStreamText(el, '<p>' + html + '</p>', { reveal: true });
    show('已经');
    const wave = el.querySelector('.mw-fresh');
    show('已经完成');
    const kept = !!wave && wave.isConnected && el.querySelectorAll('.mw-fresh').length === 2;
    show('已经完成 **审核');
    show('已经完成 <strong>审核</strong>');
    const marked = el.querySelector('strong')?.textContent;
    const flashed = !!el.querySelector('strong .mw-fresh');
    el.remove();
    return { kept, marked, flashed };
  })()`);
  assert.deepEqual(motion, { kept: true, marked: "审核", flashed: false });
  const original = "回答本周的上线情况\n" + "请检查统计口径。\n".repeat(45) + "原始记录的末句";
  const user = "document.querySelector('[data-assistant-thread] .assistant-msg--user')";
  const thread = "document.querySelector('[data-assistant-thread]')";
  await putInput(browser, original);
  await browser.click("[data-assistant-composer] [data-composer-send]");
  await waitFor(`${CURRENT_WORK} && document.querySelector('[data-assistant-thread] [data-round]')`, 20_000);
  const id = await evaluate<string>(CURRENT_WORK), path = "/api/assistant/works/" + id;
  const count = (end: string) => paths.filter(p => p.endsWith(end)).length;
  assert.equal(count(path + "/stream"), 1);
  const prelude = "**周五已上线。**\n\n" + "周五 14 时，已核验。\n\n".repeat(500);
  assert.equal(await evaluate(`${user}?.textContent`), original);
  assert.equal(await evaluate(`${user}.offsetHeight > 300 && !${user}.hasAttribute("data-folded")`), true);
  text.write(prelude);
  await waitFor(`${answer}?.querySelector('strong')?.textContent === '周五已上线。'`);
  await evaluate(`(() => {
    window.bubble = ${answer};
    window.firstBlock = bubble.firstElementChild.firstElementChild;
    const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    window.parsed = [];
    Object.defineProperty(HTMLTemplateElement.prototype, 'innerHTML', { ...html, set(value) {
      if (String(value).includes("assistant-rich")) parsed.push(value.length);
      html.set.call(this, value);
    } });
  })()`);
  const at = paths.length;
  let appended = "";
  for (const chunk of ["最新的", "核验", "记录", "来自", "值班表。"]) {
    text.write(chunk); appended += chunk;
    await waitFor(`${answer}?.textContent.endsWith(${JSON.stringify(appended)})`);
    assert.equal(await evaluate(`${answer} === bubble && bubble.firstElementChild.firstElementChild === firstBlock`), true);
  }
  assert.equal(count(path + "/stream"), 1);
  const parsed = await evaluate<number[]>("window.parsed");
  assert.ok(parsed.length >= 5 && Math.max(...parsed) < prelude.length / 10, JSON.stringify(parsed));
  assert.deepEqual(paths.slice(at).filter(p => p.endsWith(path) || p.endsWith(path + "/surfaces")), []);
  assert.equal(await evaluate("document.querySelectorAll('[data-assistant-thread] [data-mw-step]').length"), 0);
  assert.deepEqual(await evaluate("window.errors"), []);
  await browser.reloadPage();
  await waitFor(`${answer}?.textContent.includes("最新的核验记录来自值班表。")`);
  assert.equal(count(path + "/stream"), 2);
  await openWork(browser, id);
  await waitFor(`${user}?.matches('[data-folded][data-more]')`);
  assert.equal(await evaluate(`getComputedStyle(${user}).getPropertyValue('--mw-fd').trim()`), "to bottom");
  assert.equal(await evaluate(`${user}.querySelector('[hidden=until-found]').textContent.includes('原始记录的末句')`), true);
  await evaluate(`${user}.querySelector('[hidden=until-found]').dispatchEvent(new Event('beforematch', { bubbles: true }))`);
  assert.equal(await evaluate(`${user}.innerText`), original);
  assert.equal(await evaluate(`${user}.matches('[data-user-toggled]:not([data-folded])')`), true);
  await evaluate(`${user}.nextElementSibling.click(); ${thread}.scrollTop = 580`);
  await waitFor(`${thread}.scrollTop === 580 && ${thread}.dataset.follow === 'detached'`);
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await waitFor(`!${CURRENT_WORK} && !${answer}`);
  await openWork(browser, id);
  await waitFor(`${thread}.scrollTop === 580 && ${thread}.dataset.follow === 'detached'`);
  assert.equal(count(path + "/stream"), 3);
  text.write("\n\n~~~\n{\n" + '  "n": 1,\n'.repeat(19));
  await waitFor(`${answer}?.querySelector('.assistant-code[data-bound]')`);
  await evaluate(`window.figure = ${answer}.querySelector('.assistant-code')`);
  assert.equal(await evaluate("figure.hasAttribute('data-folded') || !!figure.querySelector('.assistant-code-more')"), false);
  text.write('  "last": true\n}\n~~~\n\n');
  await waitFor(`${answer}?.querySelector('.assistant-code-lang')?.textContent === 'JSON'`);
  assert.equal(await evaluate(`${answer}.querySelector('.assistant-code') === figure && !figure.hasAttribute('data-folded') && !!figure.querySelector('.assistant-code-more')`), true);
  await putInput(browser, "第一行\n第二行\n第三行");
  await evaluate(`${input}.focus(); ${input}.setSelectionRange(4, 7)`);
  text.end("共有 3 项。");
  await waitFor(`${answer}?.textContent.includes("共有 3 项。")`);
  assert.equal(await evaluate(`document.querySelectorAll('.assistant-msg--assistant').length`), 1);
  assert.deepEqual(await evaluate("window.errors"), []);
  assert.deepEqual(await evaluate(`[${thread}.scrollTop, ${thread}.dataset.follow, document.activeElement === ${input}, ${input}.value, ${input}.selectionStart, ${input}.selectionEnd]`),
    [580, "detached", true, "第一行\n第二行\n第三行", 4, 7]);
  assert.equal(calls, 1);
  assert.equal(count("/api/assistant/send"), 1);
});
