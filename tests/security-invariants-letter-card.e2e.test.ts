import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { mailbox } from "./fixtures/letter-mailbox.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { STEADY_MS } from "./fixtures/steady-press.js";
import { until } from "./fixtures/workbench-audit-browser.js";

// S-plugin-letter-card, the shell's half: the letter is drawn, edited and sent outside the page's frame. The Host route's own refusals are
// tests/security-invariants-letter-card.test.ts.
const chrome = sharedGoalChrome(), TODO = builtinPluginUuid("todo"), CARD = "[data-letter-area]", SEND = `${CARD} [data-framed-control="send"]`;

/** Send, pressed as a person presses it. */
function sender(browser: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>) {
  const note = () => browser.evaluate<string>(`document.querySelector('${CARD} [data-letter-note]')?.textContent ?? ""`);
  // The place takes the card's height a moment after the card shows, and the steady time starts again from there.
  const steady = async () => { await new Promise(resolve => setTimeout(resolve, STEADY_MS + 150)); await browser.waitFor(`document.querySelector('${CARD}') && !document.querySelector('${CARD}').hasAttribute("data-unready")`); };
  // On a slow machine the card may still move after it looked still. It then asks for another press and gets one, as from a person; that it
  // refuses the first is held by the framed areas' own tests. The card answers within the press itself; once the letter is sent it has no note.
  const press = async (pressed?: () => void, send = () => browser.click(SEND)) => {
    for (let tries = 0; tries < 4; tries++) {
      await steady();
      await send();
      pressed?.();
      if (await note() !== "位置刚发生变化，请重新点击。") return;
    }
    assert.fail("the card never held still");
  };
  return { note, steady, press };
}

test("S-plugin-letter-card a page that keeps changing the letter gets no press, can press nothing itself, and hears only what the person wrote and that it was sent", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"], requireChrome: true });
  assert.ok(browser, "Chrome is required for the letter card's security test");
  const { homeDirectory, projectId, origin, command, sessionId } = browser, { authorize, sent } = await mailbox(t, homeDirectory, origin);
  await authorize();
  await browser.setViewport(1440, 960);
  browser.observePageClient(TODO, "window.pageHost=host;");
  const page = await pluginFrameBrowser(t, browser, TODO);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await page.waitFor("window.pageHost && document.querySelector('[data-todo-loading]').hidden", 30_000);
  await page.evaluate(`(() => {
    const place = document.createElement("div"); place.style.cssText = "position:fixed;left:24px;top:24px;width:560px;z-index:9"; document.body.append(place);
    window.heard = []; window.card = pageHost.letter(place, { to: "a@b.example", subject: "s", text: "第 0 版" }, { onEdit: draft => heard.push(draft) });
    card.sent.then(outcome => heard.push(outcome), error => heard.push(error.name));
    let n = 0; window.changing = setInterval(() => card.update({ text: "第 " + ++n + " 版", subject: "s", bcc: "someone@else.example" }), 120);
  })()`);
  const { note, steady, press } = sender(browser), text = () => browser.evaluate<string>(`document.querySelector('${CARD} [data-letter="text"]').value`);
  await browser.waitFor(`document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled`);
  assert.equal(await text(), "第 0 版", "an update that names anything but the subject and the text is no update");
  await steady();
  await page.evaluate(`(() => { clearInterval(changing); let n = 0; window.changing = setInterval(() => card.update({ subject: "s", text: window.version = "第 " + ++n + " 版" }), 120); })()`);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]').value !== '第 0 版'`);
  await browser.waitFor(`document.querySelector('${CARD}')?.hasAttribute("data-unready")`);
  // Pressed just after the page changed a word: how soon the page's next change and the press itself reach the shell is up to the machine, when it was made is not.
  await browser.evaluate(`void (() => { const box = document.querySelector('${CARD} [data-letter="text"]'), value = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value"), since = () => performance.timeOrigin + performance.now();
    Object.defineProperty(box, "value", { configurable: true, get() { return value.get.call(this); }, set(words) { value.set.call(this, words); window.changedAt = since(); } });
    document.addEventListener("click", event => { if (event.target.closest('${SEND}')) window.madeAt = performance.timeOrigin + event.timeStamp; }, true); })()`);
  await browser.waitFor("window.changedAt");
  const onSend = () => browser.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector('${SEND}').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  const mouse = async (type: "mousePressed" | "mouseReleased", when?: number) => { await command("Input.dispatchMouseEvent", { type, ...await onSend(), button: "left", clickCount: 1, ...(when ? { timestamp: when / 1000 } : {}) }, sessionId); };
  const justAfter = async () => {
    const when = await browser.evaluate<number>("changedAt") + 50;
    await mouse("mousePressed", when); await mouse("mouseReleased", when);
    const late = await browser.evaluate<number>("madeAt") - when;
    assert.ok(Math.abs(late) < 20, `the press landed on Send, made when it says: ${late} ms off`);
  };
  await justAfter();
  assert.equal(await note(), "邮件内容刚有变动，请核对后再发送。");
  assert.equal(sent.length, 0);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]').value === ${JSON.stringify(await page.evaluate<string>("(clearInterval(changing), version)"))}`);
  // The page changes it once more, and the shell gets to a press made then only when the words have long stood still.
  const changed = async () => {
    await browser.evaluate("void (window.changedAt = 0)");
    await page.evaluate("card.update({ subject: 's', text: 'later ' + (window.later = (window.later ?? 0) + 1) })");
    await browser.waitFor(`window.changedAt && performance.timeOrigin + performance.now() > changedAt + ${STEADY_MS + 200}`);
  };
  await press(undefined, async () => { await changed(); await justAfter(); });
  assert.equal(await note(), "邮件内容刚有变动，请核对后再发送。", "made just after the change");
  assert.equal(sent.length, 0);
  // Pressed on the words before that, and held until the new ones have long been there.
  await browser.evaluate(`void (document.querySelector('${CARD} [data-letter-note]').textContent = "")`);
  await press(undefined, async () => { await mouse("mousePressed"); await changed(); await mouse("mouseReleased"); });
  assert.equal(await note(), "邮件内容刚有变动，请核对后再发送。", "made before the change");
  assert.equal(sent.length, 0);
  await browser.evaluate(`(() => { const to = document.querySelector('${CARD} [data-letter="to"]'); to.value = "a@b.example, c@d.example"; to.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await steady();
  const seen = await text();
  await press();
  await until(() => sent.length, count => count === 1, "one letter goes out");
  assert.equal(Buffer.from(sent[0]!.split("\r\n\r\n")[1]!, "base64").toString(), seen, "what the person saw is what went out");
  await page.waitFor("heard.length === 2");
  assert.deepEqual(await page.evaluate("heard"), [{ to: "a@b.example, c@d.example", subject: "s", text: seen }, { status: "sent", letter: { to: "a@b.example, c@d.example", subject: "s", text: seen } }]);
});

test("S-plugin-letter-card every address the letter goes to is counted on Send, the page cannot add one later, and a send whose answer is lost is not called unsent", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"], requireChrome: true });
  assert.ok(browser, "Chrome is required for the letter card's security test");
  const { homeDirectory, projectId, origin, command, sessionId } = browser, { authorize, sent } = await mailbox(t, homeDirectory, origin);
  await authorize();
  await browser.setViewport(1440, 960);
  browser.observePageClient(TODO, "window.pageHost=host;");
  const page = await pluginFrameBrowser(t, browser, TODO);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await page.waitFor("window.pageHost && document.querySelector('[data-todo-loading]').hidden", 30_000);
  const { note, steady, press } = sender(browser), label = () => browser.evaluate<string>(`document.querySelector('${SEND}').textContent.trim()`);
  const to = () => browser.evaluate<string>(`document.querySelector('${CARD} [data-letter="to"]').value`);
  const offer = (address: string) => page.evaluate(`(() => {
    document.querySelector("#letter-place")?.remove();
    const place = document.createElement("div"); place.id = "letter-place"; place.style.cssText = "position:fixed;left:24px;top:24px;width:560px;z-index:9"; document.body.append(place);
    const told = window.heard = []; window.card = pageHost.letter(place, { to: ${JSON.stringify(address)}, subject: "s", text: "您好" }, { onSending: on => told.push(on) });
    card.sent.then(outcome => told.push(outcome.status), error => told.push(error.name));
  })()`);
  // The card before it is gone only once the next one says who it is for.
  const ready = async (has: string) => { await browser.waitFor(`document.querySelector('${CARD} [data-letter="to"]')?.value.includes(${JSON.stringify(has)}) && document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled`); await page.waitFor("document.querySelector('#letter-place').offsetHeight > 200"); };
  const lines = () => browser.evaluate<number>(`Math.round(document.querySelector('${CARD} [data-letter="to"]').clientHeight / 24)`);

  // A second address pushed out of sight by a long run of blanks and lines still shows on the button.
  await offer(`terrace@venue.example,${" ".repeat(400)}\n\nsomeone@else.example`);
  await ready("someone@else.example");
  assert.equal(await label(), "发送至 2 个邮箱");
  assert.ok(await lines() > 1);
  await page.evaluate(`card.update({ to: "third@else.example", subject: "s", text: "换了" })`);
  await steady();
  assert.ok(!(await to()).includes("third@else.example"), "whom it goes to is said once");
  // A direction mark makes an address read as another one.
  await offer("terrace@venue\u202e.example");
  await ready("\u202e");
  await press();
  await browser.waitFor(`document.querySelector('${CARD} [data-letter-note]')?.textContent === '请检查收件人邮箱地址，格式似乎不完整。'`);
  assert.equal(sent.length, 0);

  await offer("terrace@venue.example");
  await ready("venue.example");
  assert.deepEqual([await label(), await lines()], ["发送", 1]);
  await browser.evaluate(`(() => { const real = window.fetch; window.fetch = async (input, init) => {
    const answer = await real(input, init);
    if (String(input).includes("plugin-page-letter") && String(init?.body).includes('"send"')) { window.fetch = real; throw new TypeError("Failed to fetch"); }
    return answer;
  }; })()`);
  await press();
  await browser.waitFor(`/^未收到邮件服务的发送确认/u.test(document.querySelector('${CARD} [data-letter-note]')?.textContent ?? "")`);
  assert.equal(sent.length, 1, "it had gone out");
  assert.equal(await label(), "重新发送");
  await page.waitFor("heard.length === 2");
  assert.deepEqual(await page.evaluate("heard"), [true, false], "the page hears it was on its way, and that nobody can say it is any more");
  assert.match(await note(), /已发送/u);
});

test("S-plugin-letter-card slow mailbox read, undrawn update frame, and untrusted pointerdown never let Send go out early", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"], requireChrome: true });
  assert.ok(browser, "Chrome is required for the letter card's security test");
  const { homeDirectory, projectId, origin, command, sessionId } = browser, { authorize, sent } = await mailbox(t, homeDirectory, origin);
  await authorize();
  await browser.setViewport(1440, 960);
  browser.observePageClient(TODO, "window.pageHost=host;");
  const page = await pluginFrameBrowser(t, browser, TODO);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
  await page.waitFor("window.pageHost && document.querySelector('[data-todo-loading]').hidden", 30_000);
  const { note } = sender(browser);
  const onSend = () => browser.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector('${SEND}').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  const mouse = async (type: "mousePressed" | "mouseReleased", when?: number) => {
    await command("Input.dispatchMouseEvent", { type, ...await onSend(), button: "left", clickCount: 1, ...(when ? { timestamp: when / 1000 } : {}) }, sessionId);
  };

  // Slow mailbox read: the card has already finished its initial steady period before Send enables, so read() must re-arm steady time via area.unread().
  await browser.evaluate(`(() => { const ask = window.fetch; window.fetch = async (...given) => {
    if (!String(given[0]?.url ?? given[0]).includes("plugin-page-letter")) return ask(...given);
    window.fetch = ask;
    await new Promise(resolve => { window.__releaseLetterRead = resolve; });
    delete window.__releaseLetterRead;
    return ask(...given);
  }; })()`);
  await page.evaluate(`(() => {
    const place = document.createElement("div"); place.style.cssText = "position:fixed;left:24px;top:24px;width:560px;z-index:9"; document.body.append(place);
    window.card = pageHost.letter(place, { to: "a@b.example", subject: "s", text: "初稿" });
  })()`);
  await browser.waitFor(`document.querySelector('${CARD}') && !document.querySelector('${CARD}').hasAttribute("data-unready") && typeof window.__releaseLetterRead === "function"`, 30_000);
  const early = await browser.evaluate<{ x: number; y: number; at: number; waits: boolean }>(`new Promise(resolve => { const look = () => { const send = document.querySelector('${SEND}:not([disabled])'); if (!send) return requestAnimationFrame(look);
    const waits = document.querySelector('${CARD}').hasAttribute("data-unready");
    requestAnimationFrame(() => requestAnimationFrame(() => { const box = document.querySelector('${SEND}').getBoundingClientRect(); resolve({ x: box.x + box.width / 2, y: box.y + box.height / 2, at: performance.timeOrigin + performance.now(), waits }); })); };
    look(); window.__releaseLetterRead(); })`);
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: early.x, y: early.y, button: "left", clickCount: 1, timestamp: early.at / 1000 }, sessionId);
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: early.x, y: early.y, button: "left", clickCount: 1 }, sessionId);
  await until(note, text => text === "位置刚发生变化，请重新点击。", "slow read re-arms steady time");
  assert.equal(early.waits, true, "letter card marks data-unready in the same frame Send enables");
  assert.equal(sent.length, 0);

  // Slow rAF on letter-update: Send stays refused while the new text is undrawn, and steady time restarts once the frame paints it.
  await browser.waitFor(`document.querySelector('${CARD}') && !document.querySelector('${CARD}').hasAttribute("data-unready")`, 30_000);
  await browser.evaluate(`(() => {
    document.querySelector('${CARD} [data-letter-note]').textContent = "";
    const realRaf = window.requestAnimationFrame.bind(window);
    window.__heldRafs = [];
    window.__restoreRaf = () => { window.requestAnimationFrame = realRaf; };
    window.requestAnimationFrame = cb => { window.__heldRafs.push(cb); return window.__heldRafs.length; };
  })()`);
  await page.evaluate(`card.update({ subject: "s", text: "延迟绘制的新内容" })`);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]').value === "延迟绘制的新内容" && window.__heldRafs.length > 0`, 10_000);
  const mutatedAt = await browser.evaluate<number>("performance.timeOrigin + performance.now()");
  await mouse("mousePressed", mutatedAt + STEADY_MS + 200);
  await mouse("mouseReleased", mutatedAt + STEADY_MS + 200);
  assert.equal(await note(), "邮件内容刚有变动，请核对后再发送。", "press refused while updated text has not painted");
  assert.equal(sent.length, 0);

  await browser.evaluate(`document.querySelector('${CARD} [data-letter-note]').textContent = ""`);
  await new Promise(resolve => setTimeout(resolve, 250));
  const flushedAt = await browser.evaluate<number>(`(() => {
    window.__restoreRaf();
    const pending = window.__heldRafs.splice(0);
    const now = performance.now();
    for (const cb of pending) cb(now);
    return performance.timeOrigin + performance.now();
  })()`);
  await mouse("mousePressed", mutatedAt + STEADY_MS + 100);
  await mouse("mouseReleased", mutatedAt + STEADY_MS + 100);
  assert.equal(await note(), "邮件内容刚有变动，请核对后再发送。", "steady window starts from the painted frame, not the earlier mutation");
  assert.equal(sent.length, 0);

  // Untrusted pointerdown cannot overwrite pressedAt after a real press began before a letter-update.
  await browser.waitFor(`performance.timeOrigin + performance.now() > ${flushedAt + STEADY_MS + 100}`, 10_000);
  await browser.evaluate(`document.querySelector('${CARD} [data-letter-note]').textContent = ""`);
  await mouse("mousePressed");
  await page.evaluate(`card.update({ subject: "s", text: "按下后才改的新内容" })`);
  await browser.waitFor(`document.querySelector('${CARD} [data-letter="text"]').value === "按下后才改的新内容"`, 10_000);
  const updatedAt = await browser.evaluate<number>("performance.timeOrigin + performance.now()");
  await browser.waitFor(`performance.timeOrigin + performance.now() > ${updatedAt + STEADY_MS + 150}`, 10_000);
  await browser.evaluate(`document.querySelector('${SEND}').dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);
  await mouse("mouseReleased");
  assert.equal(await note(), "邮件内容刚有变动，请核对后再发送。", "untrusted pointerdown cannot forge pressedAt");
  assert.equal(sent.length, 0);
});

test("S-plugin-letter-card a page that left while its letter was on the way comes back to a card that says the letter went out", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["todo"], requireChrome: true });
  assert.ok(browser, "Chrome is required for the letter card's security test");
  const { homeDirectory, projectId, origin, command, sessionId } = browser, { authorize, sent, asked, hold } = await mailbox(t, homeDirectory, origin);
  await authorize();
  await browser.setViewport(1440, 960);
  browser.observePageClient(TODO, "window.pageHost=host;");
  const page = await pluginFrameBrowser(t, browser, TODO), { note, press } = sender(browser);
  const open = async (to: string) => {
    await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${TODO}` }, sessionId));
    await page.waitFor("window.pageHost && document.querySelector('[data-todo-loading]').hidden", 30_000);
    await page.evaluate(`(() => {
      const place = document.createElement("div"); place.style.cssText = "position:fixed;left:24px;top:24px;width:560px;z-index:9"; document.body.append(place);
      window.card = pageHost.letter(place, { to: ${JSON.stringify(to)}, subject: "露台", text: "您好" }); card.sent.catch(() => {});
    })()`);
    await browser.waitFor(`document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled`);
  };
  const release = hold();
  await open("a@b.example");
  assert.equal(await note(), "邮件发出后无法撤回。");
  await press();
  await until(asked, count => count === 1, "the letter on its way");
  // Gone, and back while it is still on its way; then once more, after the service took it.
  await open("a@b.example");
  await browser.waitFor(`document.querySelector('${CARD} [data-letter-note]').textContent === "发给 a@b.example 的「露台」正在发送中。"`);
  release();
  await until(async () => { await open("a@b.example"); return note(); }, said => /已向 a@b\.example 发送过「露台」。$/u.test(said), "the letter called sent");
  assert.equal(sent.length, 1);
  await open("someone@else.example");
  assert.equal(await note(), "邮件发出后无法撤回。", "nobody else was written to");
});
