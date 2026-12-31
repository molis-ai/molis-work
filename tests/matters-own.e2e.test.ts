import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { IssueModelBehavior } from "./fixtures/issue-model.js";
import { openWork, putInput, readWork, seedWork, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import { pageText } from "./fixtures/page-text.js";

/**
 * A new conversation goes into the open work item it belongs to (specs/work-mainline §4.2, decision 150), run by the real Host with a scripted
 * model: the conversation says so under what the person said, one press takes it back, and one that belongs to none says nothing.
 */
test("decision 150: a new conversation says which work item it went into, in three languages and on a phone, and one press takes it out again", { timeout: 180_000 }, async t => {
  const name = "办志愿者答谢会", behavior: IssueModelBehavior = { replyText: "邀请函写好了，时间和地点先空着。" };
  const page = await sendBrowser(t, true, ["pages"], behavior);
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, projectId, origin } = page;
  const mainline = <T>(path: string, body: object) => evaluate<T>(`fetch("/projects/${projectId}/api/mainline/${path}", { method: "POST", headers: molisWorkControlHeaders(), body: ${JSON.stringify(JSON.stringify(body))} }).then(answer => answer.json())`);
  const shot = async (called: string) => {
    if (!process.env.MATTERS_SHOTS) return;
    await mkdir(process.env.MATTERS_SHOTS, { recursive: true });
    await writeFile(join(process.env.MATTERS_SHOTS, called + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  const home = (locale: string) => navigate(async () => { await command("Network.setCookie", { url: origin, name: "molis_work_locale", value: locale }, sessionId); await command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId); });
  await home("zh");
  const { item } = await mainline<{ item: { item_id: string } }>("items/create", { name });
  await mainline("items/create", { name: "清点器材" });
  const held = async () => (await mainline<{ held: { kind: string; id: string }[] }>("items/contents", { item_id: item.item_id })).held;

  const other = await seedWork(page, "投影仪的流明和分辨率哪个更要紧？");
  behavior.belongs = name;
  const work = await seedWork(page, "志愿者那场答谢会，邀请函帮我起草一版");
  await waitWork(page, work, view => view.undoable?.[0]?.put_in?.name === name);
  assert.deepEqual(await held(), [{ kind: "assistant_work", id: work }]);
  assert.equal((await readWork(page, other)).undoable, undefined, "one that belongs to none is put nowhere");

  const line = "[data-round] .assistant-put-in", words = (selector: string) => evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).textContent.trim()`);
  for (const [locale, width] of [["zh", 1280], ["en", 1280], ["ja", 390], ["en", 390]] as const) {
    await page.setViewport(width, 860);
    await home(locale);
    await openWork(page, work);
    await waitFor(`document.querySelector(${JSON.stringify(line)})?.checkVisibility()`);
    const say = pageText(locale);
    assert.equal(await words(`${line} .mw-note`), say("workbench.assistant-conversation.put-in", { name }));
    const { label, wide, before, high } = await evaluate<{ label: string; wide: boolean; before: boolean; high: number }>(`(() => { const box = document.querySelector(${JSON.stringify(line)}), button = box.querySelector("button"), round = box.closest("[data-round]");
      return { label: button.getAttribute("aria-label"), wide: box.scrollWidth <= box.clientWidth, high: button.getBoundingClientRect().height,
        before: !!(round.querySelector(".assistant-msg--user").compareDocumentPosition(box) & 4) && !!(box.compareDocumentPosition(round.querySelector(".assistant-msg--assistant")) & 4) }; })()`);
    assert.deepEqual([label, wide, before], [say("workbench.assistant-conversation.put-in-undo", { name }), true, true], locale);
    assert.ok(high >= 28, `${locale} ${width}: ${high}`);
    await shot(`own-${locale}-${width}`);
  }
  await openWork(page, other);
  assert.equal(await evaluate(`!!document.querySelector(${JSON.stringify(line)})`), false);

  await page.setViewport(1280, 860);
  await home("zh");
  await openWork(page, work);
  await waitFor(`document.querySelector(${JSON.stringify(line + " button")})?.checkVisibility()`);
  await click(`${line} button`);
  await waitFor(`!document.querySelector(${JSON.stringify(line + " button")})`);
  assert.equal(await words(`${line} .mw-note`), pageText("zh")("workbench.assistant-conversation.taken-out", { name }));
  await shot("own-undone");
  assert.deepEqual(await held(), [], "out of the item, which stays");

  // Sent from the input, with nothing read again: the line comes by itself, once.
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { new: true } }))");
  await waitFor("!document.querySelector('[data-assistant-thread] [data-round], .assistant-thread [data-round]')");
  await putInput(page, "答谢会的签到表也帮我做一张");
  await waitFor("!document.querySelector('[data-assistant-composer] [data-composer-send]').disabled");
  await click("[data-assistant-composer] [data-composer-send]");
  await waitFor(`document.querySelector(${JSON.stringify(line + " button")})?.checkVisibility()`);
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(line)}).length`), 1);
  assert.equal((await held()).length, 1);
});
