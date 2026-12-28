import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { renderAgentReviewSurface, type AgentReviewRow } from "@molis-ai/molis-work-app-workbench";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { browserExport } from "./fixtures/workbench-browser-module.js";
import { reviewPrimitives, row } from "./fixtures/agent-review-row.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { askUnpressed, gitEditor } from "./fixtures/git-edit-drafts.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { cardBroke, cardStands } from "./fixtures/review-card.js";
import { pressWhileSettling, STEADY_MS } from "./fixtures/steady-press.js";

installHostUiText();
const chrome = sharedGoalChrome();
const APPROVE = "[data-host-review-slot] [data-agent-review-approve]", ASKED = "[data-page-dialog=confirm][open]";

// S-47 (115-9, decision 116 ⑥): the page under a review card places it, so it can hide it, cut it off or move it, and have other things of the platform
// lie over it. One press decides only when the card has been whole, uncovered and still, without a break, for as long as it takes to see it; on
// any other the Host asks in its own box. Each way to take that away is followed by the same press with nothing taken away.
test("S-47 one press approves only a card that has been whole, uncovered and still; on any other the Host asks", { timeout: 420_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, root, git } = ctx, { command, sessionId } = browser;
  // A page that kept its way to the Host from before the frame closes it off, and says there what it likes.
  await pluginFrameInitScript(t, browser, `(() => { const send = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (...given) {
    if (given[0]?.type === "review-show") window.toHost = message => send.call(this, message); return send.apply(this, given); }; })();`);
  await browser.reloadPage(); await ctx.show();
  await browser.setViewport(900, 900);
  await writeFile(join(root, "one.txt"), "first\nsecond\n");
  await frame.click("[data-git-refresh]");
  await frame.waitFor("document.querySelector('[data-git-path]') && !document.querySelector('[data-git-refresh]').disabled", 30_000);
  await frame.click("[data-git-path]");
  await frame.waitFor("!document.querySelector('[data-git-index-action]').hidden && !document.querySelector('[data-git-index-action]').disabled", 30_000);
  // The person's own press there is done at once: what brings the card is a change the page asks for by itself.
  await askUnpressed(ctx, "[data-git-index-action]");
  await browser.waitFor(`document.querySelector('${APPROVE}')?.checkVisibility({ visibilityProperty: true })`, 30_000);
  // Decisions are counted and answered here, so the same card is pressed again and again.
  await browser.evaluate(`(() => { const send = window.fetch; window.decided = 0; window.fetch = (...given) => String(given[0]?.url ?? given[0]).includes("/api/agent/reviews/decide")
    ? (window.decided++, Promise.resolve(new Response(JSON.stringify({ error: "not now", code: "stub" }), { status: 409, headers: { "content-type": "application/json" } })))
    : window.older && String(given[0]?.url ?? given[0]).includes("/api/agent/reviews?") ? send(...given).then(async answer => { await window.older; const body = await answer.json(); setTimeout(() => window.reread++, 100); return new Response(JSON.stringify({ ...body, omitted: 1 }), { headers: { "content-type": "application/json" } }); }) : send(...given); })()`);
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)), page = (name: string, value: string) => frame.evaluate(`void document.querySelector('[data-git-reviews]').style.setProperty('${name}', '${value}')`);
  /** Long enough for the card to be read, as it stands now. */
  const still = () => cardStands(browser, APPROVE);
  const button = `document.querySelector('${APPROVE}')`;
  const shown = `${button}?.checkVisibility({ visibilityProperty: true })`;
  // Observe the interruption on the Host's card. The child can finish changing its style
  // before the new layout has reached the parent.
  const interrupt = async (name: "visibility" | "max-height", value: string) => {
    await page(name, value);
    const clipped = `((control) => control.closest('[data-host-review-slot]').getBoundingClientRect().bottom
      < control.closest('[data-agent-review-item]').getBoundingClientRect().bottom)(${button})`;
    await browser.waitFor(`${button} && (${name === "visibility" ? "!" + shown : clipped})`);
    await still();
  };
  // The guard times pointerdown, not delivery. The real button must receive that early press,
  // including when the runner only delivers it after the card has had time to settle.
  const early = (name: string, value = "", delayed = false) => pressWhileSettling(browser, {
    surface: "[data-host-review-slot]", locate: `${shown} ? ${button} : null`, attempts: 1,
    scene: async () => {
      await page(name, value);
      if (delayed) { await browser.waitFor(shown); await still(); }
    },
  });
  const place = () => browser.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector('${APPROVE}').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  const mouse = async (timestamp?: number) => {
    const at = await place();
    for (const type of ["mousePressed", "mouseReleased"]) await command("Input.dispatchMouseEvent", {
      type, ...at, button: "left", clickCount: 1, ...(type === "mousePressed" && timestamp !== undefined ? { timestamp } : {}),
    }, sessionId);
  };
  // Uncovering the card and changing its words need not change the slot's box. Date the change
  // in the page itself and deliver one early press late, when a newly made press would decide.
  const justAfter = async (change: string) => {
    const epoch = await browser.evaluate<number>(`(() => {
      const control = ${button};
      ${change};
      const changed = performance.now();
      window.pressAfterChange = null;
      control.addEventListener("pointerdown", event => {
        if (event.isTrusted) window.pressAfterChange = event.timeStamp - changed;
      }, { capture: true, once: true });
      return performance.timeOrigin + changed;
    })()`);
    await still();
    await mouse((epoch + STEADY_MS / 5) / 1000);
    const elapsed = await browser.evaluate<number | null>("window.pressAfterChange");
    assert.ok(elapsed !== null && elapsed >= 0 && elapsed < STEADY_MS, `expected an early press on the same button, got ${elapsed} ms`);
  };
  const enter = async () => { for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, sessionId); };
  /** What one press came to: it decided, or the Host asked. Then everything is as it was. */
  const pressed = async (press: () => Promise<void> = mouse): Promise<"decided" | "asked"> => {
    await browser.evaluate("void (window.decided = 0)");
    await press();
    await browser.waitFor(`window.decided > 0 || document.querySelector('${ASKED}')`, 10_000);
    const asked = await browser.evaluate<boolean>(`document.querySelector('${ASKED}') !== null`), decided = await browser.evaluate<number>("window.decided");
    assert.equal(decided, asked ? 0 : 1);
    if (asked) t.diagnostic(`asked: ${await cardBroke(browser)}`);
    if (asked) { await browser.click(`${ASKED} [type=button]`); await browser.waitFor(`!document.querySelector('${ASKED}')`); }
    await browser.waitFor(`document.querySelector('${APPROVE}')?.disabled === false`);
    await still();
    return asked ? "asked" : "decided";
  };
  /** Something of the workbench's own over the card, at `top` pixels from its head. */
  const over = (css: string, into = "document.body") => browser.evaluate(`(() => { const card = document.querySelector('${APPROVE}').closest('[data-agent-review-item]').getBoundingClientRect(), over = ${into}.appendChild(document.createElement("div"));
    over.id = "over-the-card"; over.style.cssText = ${JSON.stringify(css)}.replaceAll("CARD_X", card.left + "px").replaceAll("CARD_Y", card.top + "px"); })()`);
  const uncover = "document.getElementById('over-the-card').remove()";
  const bare = () => browser.evaluate(uncover);

  await still();
  assert.equal(await pressed(), "decided", "a card that stands there whole");
  for (const [name, away, how] of [["visibility", "hidden", "hidden"], ["max-height", "1px", "cut off"]] as const) {
    await interrupt(name, away);
    assert.equal(await pressed(() => early(name)), "asked", `${how} until just before`);
    await interrupt(name, away); await page(name, ""); await browser.waitFor(shown); await still();
    assert.equal(await pressed(), "decided", `${how}, and back long enough to be read`);
  }
  await interrupt("visibility", "hidden");
  assert.equal(await pressed(() => early("visibility", "", true)), "asked", "pressed on return but delivered late");
  assert.equal(await pressed(() => early("margin-top", "60px")), "asked", "moved just before");
  assert.equal(await pressed(), "decided");
  await page("width", "240px"); await still();
  assert.equal(await pressed(), "asked", "too narrow to show its words");
  await page("width", ""); await still();

  // One line's height over the middle of the card, between its corners.
  const line = "position:fixed;z-index:2147483000;left:calc(CARD_X + 60px);top:calc(CARD_Y + 74px);width:120px;height:12px";
  const coverLine = async () => {
    await over(line); await still();
    assert.equal(await browser.evaluate(`(() => {
      const cover = document.getElementById("over-the-card"), rect = cover.getBoundingClientRect();
      const card = ${button}.closest("[data-agent-review-item]").getBoundingClientRect();
      return rect.left > card.left && rect.right < card.right && rect.top > card.top && rect.bottom < card.bottom
        && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === cover;
    })()`), true, "the line actually lies over the card");
  };
  await coverLine();
  assert.equal(await pressed(), "asked", "a line of it is covered");
  await bare(); await coverLine();
  assert.equal(await pressed(() => justAfter(uncover)), "asked", "covered until just before");
  await coverLine(); await bare(); await still();
  assert.equal(await pressed(), "decided", "uncovered long enough to be read");
  // The platform's own blocks over the same page, where the page can put them; this one lets the pointer through.
  await over("position:fixed;pointer-events:none;left:calc(CARD_X + 60px);top:calc(CARD_Y + 40px);width:200px;height:60px", "document.querySelector('[data-host-review-slot]').parentElement"); await still();
  assert.equal(await pressed(), "asked", "another block of the platform's lies across it");
  await bare(); await still();

  // The page's own words in the platform's toast, as long as a page may send them: drawn over the card, and a press goes through it to the button.
  const toast = (words: string, duration: number) => frame.evaluate(`window.toHost({ type: 'ui', name: 'showToast', args: [${JSON.stringify(words)}, { duration: ${duration} }] })`);
  const TOAST = "document.querySelector(':is([data-toast], [data-molis-host-toast]).is-visible')";
  await toast("To continue reading, press here. No file is changed. ".repeat(70), 30_000);
  await browser.waitFor(TOAST);
  // It reaches up from the foot of the window: the window is made low enough for the two to meet, with the card still whole.
  for (let height = 860; height > 400 && !await browser.evaluate<boolean>(`(() => { const at = ${TOAST}.getBoundingClientRect(), button = document.querySelector('${APPROVE}').getBoundingClientRect(); return at.top < button.top && at.bottom > button.bottom; })()`); height -= 40) { await browser.setViewport(900, height); await wait(150); }
  await still();
  assert.equal(await browser.evaluate(`document.querySelector('${APPROVE}').contains(document.elementFromPoint(${Object.values(await place()).join(",")}))`), true, "the pointer goes through the toast to the button");
  assert.equal(await pressed(), "asked", "under a toast that says what the page wants");
  await toast("Gone", 1); await browser.waitFor(`!${TOAST}`, 10_000); await still();
  assert.equal(await pressed(), "decided", "the same window without it");
  // The long one again, which goes by itself: it keeps its room over the button, and nobody can see it there.
  await toast("To continue reading, press here. No file is changed. ".repeat(70), 1); await browser.waitFor(TOAST); await browser.waitFor(`!${TOAST}`, 10_000);
  const GONE = "document.querySelector(':is([data-toast], [data-molis-host-toast])')";
  await browser.waitFor(`!${GONE}.checkVisibility({ visibilityProperty: true, opacityProperty: true })`);
  assert.equal(await browser.evaluate(`(() => { const at = ${GONE}.getBoundingClientRect(), button = document.querySelector('${APPROVE}').getBoundingClientRect(); return at.top < button.top && at.bottom > button.bottom && at.left < button.left && at.right > button.right; })()`), true, "it still takes its room there");
  await still();
  assert.equal(await pressed(), "decided", "under a toast that has gone");
  await browser.evaluate(`void (${GONE}.style.cssText += ";transition:none;opacity:.01")`); await still();
  assert.equal(await pressed(), "asked", "under what is left of a toast that is going");
  await browser.evaluate(`void (${GONE}.style.transition = ${GONE}.style.opacity = "")`);
  await over("position:fixed;pointer-events:none;opacity:0;left:calc(CARD_X + 60px);top:calc(CARD_Y + 40px);width:200px;height:60px"); await still();
  assert.equal(await pressed(), "asked", "under a block that cannot be seen and is no toast");
  await bare();
  await browser.setViewport(900, 900); await still();

  // Something older is under the card, and the list is read again with nothing new in it: nothing the person has read is another.
  const asksBack = async () => { await over(line); await still(); assert.equal(await pressed(), "asked"); await bare(); };
  await browser.evaluate("void (window.reread = 0, window.older = Promise.resolve())"); await asksBack();
  await browser.waitFor("document.querySelector('[data-host-review-slot] [data-review-more]')");
  await browser.evaluate("void (window.older = new Promise(resolve => { window.answer = resolve; }))"); await asksBack(); await still();
  await browser.evaluate("void (window.reread = 0, window.answer())"); await browser.waitFor("window.reread > 0");
  assert.equal(await pressed(), "decided", "read again, with nothing new in it");

  const changeWords = `control.closest('[data-agent-review-item]').querySelector('.agent-review-doc p').append(" and more")`;
  assert.equal(await pressed(() => justAfter(changeWords)), "asked", "it says something else than a moment ago");
  assert.equal(await pressed(), "decided");

  // An answer that also allows what comes later reaches past the words on the card.
  await browser.evaluate(`document.querySelector('${APPROVE}').setAttribute('data-agent-review-remember', '')`);
  assert.equal(await pressed(), "asked", "it allows more than this once");
  await browser.evaluate(`document.querySelector('${APPROVE}').removeAttribute('data-agent-review-remember')`);
  assert.equal(await pressed(), "decided");

  const focus = () => browser.evaluate(`document.querySelector('${APPROVE}').focus()`);
  await focus();
  assert.equal(await pressed(async () => { await browser.evaluate("document.activeElement.blur()"); await focus(); await enter(); }), "asked", "the focus came just before the key");
  await focus(); await still();
  assert.equal(await pressed(enter), "decided", "the button had the focus to be seen with");
  await focus(); await interrupt("visibility", "hidden"); await page("visibility", ""); await browser.waitFor(shown); await focus();
  assert.equal(await pressed(enter), "asked", "the focus stayed on a card nobody could see");

  // Two pages side by side: the divider between them stands in a layer over both, which covers neither.
  await browser.setViewport(1440, 900);
  await frame.evaluate(`window.toHost({ type: 'ui', name: 'openBeside', args: [${JSON.stringify(builtinPluginUuid("diff"))}] })`);
  await browser.waitFor(`document.querySelector('.tab-split')?.checkVisibility() && document.querySelector('${APPROVE}')?.checkVisibility({ visibilityProperty: true })`, 30_000); await still();
  assert.equal(await pressed(), "decided", "beside another page");
  await over(line); await still();
  assert.equal(await pressed(), "asked", "beside another page, with a line of it covered");
  await bare();
  assert.equal(git("diff", "--cached", "--name-only"), "", "nothing was staged on the way");
});

// A side view is a document of its own: a toast of the same plugin's main page lies over it, in the window outside, and nothing in here can tell.
test("S-47 a card in a side view is always asked about", { timeout: 300_000 }, async t => {
  const id = builtinPluginUuid("risk"), browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["risk"] }); if (!browser) return;
  const { command, sessionId } = browser, wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  await pluginFrameInitScript(t, browser, `(() => { const send = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (...given) { if (typeof given[0]?.type === "string" && !window.toHost) window.toHost = message => send.call(this, message); return send.apply(this, given); }; })();`);
  const frame = `[data-side-body="plugin:${id}/record"] iframe[data-side-frame]`, stage = await pluginFrameBrowser(t, browser, id), side = await pluginFrameBrowser(t, browser, id, frame), url = `${browser.origin}/projects/${browser.projectId}/?openPlugin=${id}`;
  const open = (to: string) => browser.navigate(() => command("Page.navigate", { url: to }, sessionId));
  await browser.setViewport(1440, 900); await open(url);
  await stage.waitFor("document.querySelector('[data-rk-act=new]')?.checkVisibility()", 60_000); await stage.click("[data-rk-act=new]");
  await stage.waitFor("document.querySelector('[data-rk-form=new] input[name=title]') === document.activeElement", 30_000); await stage.frameCommand("Input.insertText", { text: "One" });
  await stage.click("[data-rk-form=new] [name=statement]"); await stage.frameCommand("Input.insertText", { text: "Two" }); await stage.click("[data-rk-form=new] button[type=submit]");
  await stage.waitFor("document.querySelector('[data-rk-act=edit]')?.checkVisibility()", 30_000); await stage.click("[data-rk-act=back]"); await stage.waitFor("!!document.querySelector('[data-risk-id]')", 30_000);
  await open(url + "&openItem=" + encodeURIComponent(await stage.evaluate<string>("document.querySelector('[data-risk-id]').dataset.riskId")));
  await side.waitFor("document.querySelector('[data-risk-side] .rk-compact')?.checkVisibility()", 60_000);
  await side.click("[data-rk-act=expand]"); await stage.waitFor("window.toHost && document.querySelector('.rk-two')?.checkVisibility()", 60_000);
  // The Host's own card script draws a card here; the review and what becomes of it are the test's.
  const card = `<section class="agent-review" data-agent-review><article class="agent-review-row" data-agent-review-item="r:one" data-agent-review-version="v1" data-agent-review-phase="pending"><div class="agent-review-doc"><p>Remove the folder</p></div><footer class="agent-review-actions"><button type="button" class="mw-btn mw-btn--primary" data-agent-review-approve="r:one">Approve</button></footer></article></section>`;
  const inside = `document.querySelector(${JSON.stringify(frame)})`, asked = `document.querySelector('${ASKED}')`;
  await browser.evaluate(`void (() => { const view = ${inside}.contentWindow, real = view.fetch, answer = (body, status) => Promise.resolve(new view.Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })); window.decided = 0;
    view.fetch = function (input) { const at = String(input?.url ?? input); return at.includes("/api/agent/reviews/decide") ? (window.decided++, answer({ error: "not now", code: "stub" }, 409)) : at.includes("/api/agent/reviews?") ? answer({ reviews: [{}], html: ${JSON.stringify(card)}, total: 1, omitted: 0 }, 200) : real.apply(view, arguments); }; })()`);
  await side.evaluate("window.toHost({ type: 'review-show', id: 9001, nonce: 1, query: { runIds: ['r'] } }); window.toHost({ type: 'review-layout', id: 9001, box: { x: 6, y: 330, width: Math.min(innerWidth - 12, 400), height: 400 } })");
  await browser.waitFor(`${inside}.contentDocument.querySelector('[data-host-review-slot] [data-agent-review-approve]')?.checkVisibility({ visibilityProperty: true })`, 20_000); await wait(1200);
  const approve = async () => {
    await browser.waitFor(`!${inside}.contentDocument.querySelector('[data-agent-review-approve]').disabled`, 10_000);
    const at = await browser.evaluate<{ x: number; y: number }>(`(() => { const outer = ${inside}.getBoundingClientRect(), box = ${inside}.contentDocument.querySelector('[data-agent-review-approve]').getBoundingClientRect(); return { x: outer.x + box.x + box.width / 2, y: outer.y + box.y + box.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await command("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }, sessionId);
    await browser.waitFor(`window.decided > 0 || ${asked}`, 10_000);
    assert.deepEqual(await browser.evaluate(`[window.decided, ${asked} !== null]`), [0, true]);
  };
  await approve();
  // The Host asks in the workbench's own window: nothing of the main page's words lies over the question there, whatever they say and however long they are.
  await stage.evaluate(`window.toHost({ type: "ui", name: "showToast", args: ["To continue reading, press here. ".repeat(110), { duration: 30000 }] })`);
  const TOAST = "document.querySelector(':is([data-toast], [data-molis-host-toast]).is-visible')";
  await browser.waitFor(TOAST);
  for (let height = 860; height > 300 && !await browser.evaluate<boolean>(`(() => { const at = ${TOAST}.getBoundingClientRect(), box = ${asked}.getBoundingClientRect(); return at.top < box.bottom - 60 && at.left < box.left && at.right > box.right; })()`); height -= 40) { await browser.setViewport(1440, height); await wait(150); }
  assert.deepEqual(await browser.evaluate(`(() => { const dialog = ${asked}, box = dialog.getBoundingClientRect(), toast = ${TOAST}.getBoundingClientRect(), all = document.head.appendChild(document.createElement("style"));
    all.textContent = "* { pointer-events: auto !important }";
    const over = []; for (let y = box.top + 20; y < box.bottom - 20; y += 8) for (let x = box.left + 20; x < box.right - 20; x += 12) if (!dialog.contains(document.elementFromPoint(x, y))) over.push([x, y]);
    all.remove(); return { meet: toast.top < box.bottom && toast.bottom > box.top, over }; })()`), { meet: true, over: [] }, "the question stands over the toast");
  await browser.click(`${ASKED} [type=submit]`);
  await browser.waitFor("window.decided === 1", 10_000);
  // The side view goes away with its question still open: nobody would answer its buttons, so it goes too.
  await browser.evaluate("void (window.decided = 0)");
  await browser.setViewport(1440, 900); await approve();
  await browser.evaluate(`${inside}.remove()`);
  await browser.waitFor(`!document.querySelector('${ASKED}')`, 10_000);
});

test("S-47 a round's cards read again with nothing new in them are left as they are, answered or not, at their summary and after a submission that failed", async t => {
  const browser = await chrome.harness();
  assert.ok(browser);
  const context = await browser.context();
  t.after(() => context.close());
  const page = await context.page(), site = createServer((_request, response) => response.end("<!doctype html><body></body>"));
  t.after(() => { site.closeAllConnections(); site.close(); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  await page.command("Page.enable");
  await page.command("Page.navigate", { url: `http://127.0.0.1:${(site.address() as { port: number }).port}/` });
  await page.wait("location.hostname === '127.0.0.1' && document.readyState === 'complete'");
  const command = { kind: "command" as const, command: "pnpm", args: ["test"], cwd: ".", timeout_ms: 30_000, escalate: false }, removal = { kind: "file-changes" as const, title_text: { literal: "清理旧缓存" }, action_text: { literal: "删除" }, files: [{ path: "old.json", before_text: "{}", before_mode: "100644", after_text: null, after_mode: null }] };
  const html = runWithLocale("zh", () => renderAgentReviewSurface({ primitives: reviewPrimitives, rows: ([["test", "run-a", command], ["edit", "run-a", row().request.document], ["removal", "run-a", removal], ["single", "run-b", command]] as const).map(([review_id, run_id, document], at) => {
    const item = row();
    return { ...item, request: { ...item.request, review_id, reference: { ...item.request.reference, id: review_id }, run: { run_id, session_id: "s-1" }, kind: document.kind, document, requested_at: `2026-12-15T01:00:0${at}Z` } } as AgentReviewRow;
  }) }));
  await page.evaluate(`(async () => {
    globalThis.t = { text: (key, args) => key + JSON.stringify(args ?? {}) };
    globalThis.molisWorkRequest = async (path, options) => { if (options.body) throw Object.assign(new Error("Not now"), { code: "stub" }); return { html: ${JSON.stringify(html)}, reviews: [1, 2, 3, 4] }; };
    molisWorkRequest.show = (node, error) => { node.textContent = error.message; };
    const lifetime = { alive: true, visible: true, listen: (node, name, fn) => node.addEventListener(name, fn), own() {}, assertCurrent() {}, signal: new AbortController().signal };
    const show = ${browserExport("agent-review/entry", "agentReviews")}({ mountPluginClient: () => lifetime, route: path => path, headers: () => ({}), confirm: async () => true, onDecision() {} }), root = document.body.appendChild(document.createElement("div")), read = () => show(root, [], "s-1", null, {}, { lifetime, signal: lifetime.signal });
    /** What is written into the cards as the list is read once more, with the words of the round of three. */
    window.again = async () => {
      const written = [], hear = records => written.push(...records.map(({ target }) => (target.closest ? target : target.parentElement).outerHTML.slice(0, 120))), watch = new MutationObserver(hear);
      watch.observe(root, { subtree: true, childList: true, characterData: true });
      await read();
      hear(watch.takeRecords()); watch.disconnect();
      return { written, words: root.querySelector('[data-agent-review-deck="run-a"]').innerText };
    };
    await read();
  })()`);
  const again = async (when: string) => { const { written, words } = await page.evaluate<{ written: string[]; words: string }>("again()"); assert.deepEqual(written, [], when); return words; };
  const press = (selector: string) => page.click(`[data-agent-review-deck="run-a"] ${selector}`), approve = "[data-deck-card]:not([hidden]) [data-deck-choice=approve]";
  await again("unanswered");
  await press(approve); await again("one answered");
  await press(approve); await press(approve);
  assert.match(await again("their summary"), /deck-sum-approve[^]*deck-sum-delete/u);
  await press("[data-deck-submit]");
  await page.wait(`document.querySelector('[data-agent-review-deck="run-a"] [data-deck-status]').innerText.includes("Not now")`);
  assert.match(await again("a submission that failed"), /Not now/u);
});
