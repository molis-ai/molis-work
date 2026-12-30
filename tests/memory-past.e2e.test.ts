import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openWork, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { openGlobalSearch } from "./fixtures/workbench-bar.js";

/**
 * 116-4 「以前的对话」: a page of its own beside the memories. The latest are there before anything is typed; what is typed is found in what was said;
 * one is read in place, and opened at that sentence. Real pages of a real Host; only the model's answers are scripted.
 */
const EVIDENCE = process.env.MOLIS_TURN_SHOTS;
const PAGE = "[data-memory-page]", text = (selector: string) => `(document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, " ").trim() ?? null)`;
const rows = `[...document.querySelectorAll('${PAGE} [data-past-row] > button')].map(one => one.innerText.replace(/\\s+/g, " ").trim())`;

test("earlier conversations are listed, found by what was said, read in place and opened at that sentence", { timeout: 180_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], { script: Array.from({ length: 24 }, (_, n) => ({ text: n === 2 ? "东门能用，离地铁 C 口走八分钟。" : `第 ${n} 次回答，说的是别的事。` + "这一段是长一点的说明。\n\n".repeat(12) })) });
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId } = page as SendBrowser;
  const shot = async (name: string) => { if (!EVIDENCE) return; await mkdir(EVIDENCE, { recursive: true }); await writeFile(join(EVIDENCE, name + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64")); };
  const wide = (width: number) => command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  const say = async (words: string, work_id?: string) => {
    const sent = await evaluate<{ work: { work_id: string }; run_id: string }>(`fetch("/projects/${page.projectId}/api/assistant/send", { method: "POST", headers: molisWorkControlHeaders(),
      body: JSON.stringify({ ...${JSON.stringify({ text: words, scope: page.projectId, ...(work_id ? { work_id } : {}) })}, request_id: crypto.randomUUID() }) }).then(answer => answer.json())`);
    await waitWork(page, sent.work.work_id, view => view.work.state === "completed" && view.rounds.at(-1)!.run_id === sent.run_id);
    return { work_id: sent.work.work_id, run_id: sent.run_id };
  };
  const venue = await say("场地说西门在修，观众从哪进？"), said = await say("那东门几点开？", venue.work_id);
  assert.equal(said.work_id, venue.work_id);
  for (let n = 0; n < 4; n++) await say(`再说第 ${n} 件别的`, venue.work_id);
  await say("报名页在手机上看着不对");
  await navigate(() => command("Page.navigate", { url: `${page.origin}/projects/${page.projectId}/?openPlugin=memory` }, sessionId));
  await waitFor(`document.querySelector('${PAGE} [data-memory-act="past"]')?.checkVisibility()`);
  await click(`${PAGE} [data-memory-act="past"]`);
  await waitFor(`${rows}.length === 2`);
  assert.equal(await evaluate(text(`${PAGE} h1`)), "以前的对话");
  assert.match((await evaluate<string[]>(rows))[0]!, /报名页在手机上看着不对.*助理/u, "the latest first");
  await shot("past-recent");

  const type = (words: string) => evaluate(`(() => { const box = document.querySelector('${PAGE} [data-past-find]'); box.focus(); box.value = ${JSON.stringify(words)}; box.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await type("东门");
  await waitFor(`${rows}.length === 1 && document.querySelector('${PAGE} [data-past-row] b')?.textContent === "东门"`);
  assert.match((await evaluate<string[]>(rows))[0]!, /东门.*场地说西门在修.*助理/u);
  await click(`${PAGE} [data-past-row] > button`);
  await waitFor(`document.querySelector('${PAGE} .memory-past__said mark')?.textContent === "东门"`);
  assert.match(await evaluate<string>(text(`${PAGE} .memory-past__said`)), /你 .*东门几点开/u);
  assert.equal(await evaluate(`document.activeElement?.matches('${PAGE} [data-past-row] > button')`), true, "the keyboard is where it was");
  await shot("past-hit"); await wide(390); await shot("past-hit-390"); await wide(1440);

  // Opened, it is at the round that was found, though later ones came.
  const round = `[...document.querySelectorAll("[data-round]")].find(one => one.innerText.includes("东门能用"))`;
  await click(`${PAGE} [data-memory-act="past-go"]`);
  await waitFor(`(() => { const round = ${round}, box = round?.closest("[data-assistant-thread]")?.getBoundingClientRect(), at = round?.getBoundingClientRect(); return at && box && at.top >= box.top - 4 && at.top < box.top + 200; })()`);
  await shot("past-opened");

  await type("投影仪");
  await waitFor(`${text(`${PAGE} .memory-none`)}?.startsWith("没有找到「投影仪」")`);
  assert.equal(await evaluate(`${rows}.length`), 0);
  await shot("past-none");
  await evaluate(`document.querySelector('${PAGE} [data-past-find]').focus()`);
  for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await waitFor(`document.querySelector('${PAGE} [data-memory-act="past"]')?.checkVisibility()`);
});

test("the Assistant's search is one folded line that says what for and how much; opened, each is read in place; the search of everything leads to the page", { timeout: 180_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], { script: [{ text: "东门能用，离地铁 C 口走八分钟。" },
    { name: "read-capability", input: { provider_id: "system.conversations", capability_id: "conversations.search", input: { query: "东门" } } }, { text: "上次说的是走东门。" }] });
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId } = page as SendBrowser;
  const shot = async (name: string) => { if (!EVIDENCE) return; await mkdir(EVIDENCE, { recursive: true }); await writeFile(join(EVIDENCE, name + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64")); };
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  const say = async (words: string) => {
    const sent = await evaluate<{ work: { work_id: string }; run_id: string }>(`fetch("/projects/${page.projectId}/api/assistant/send", { method: "POST", headers: molisWorkControlHeaders(),
      body: JSON.stringify({ ...${JSON.stringify({ text: words, scope: page.projectId })}, request_id: crypto.randomUUID() }) }).then(answer => answer.json())`);
    await waitWork(page, sent.work.work_id, view => view.work.state === "completed" && view.rounds.at(-1)!.run_id === sent.run_id);
    return { work_id: sent.work.work_id, run_id: sent.run_id };
  };
  await say("场地说西门在修，观众从哪进？");
  const asked = await say("上次说的是哪个门？"), round = `[data-round="${asked.run_id}"]`;
  await openWork(page, asked.work_id);
  const line = `[...document.querySelectorAll('${round} summary')].find(one => one.innerText.includes("以前的对话"))`;
  await waitFor(line);
  assert.match(await evaluate<string>(`${line}.innerText.replace(/\\s+/g, " ").trim()`), /已搜索以前的对话「东门」，找到 1 段/u);
  assert.equal(await evaluate(`${line}.closest("details").open`), false, "folded");
  await shot("asked");
  await evaluate(`${line}.click()`);
  await waitFor(`document.querySelector('${round} [data-past-row] b')?.textContent === "东门"`);
  await click(`${round} [data-past-row] > button`);
  await waitFor(`document.querySelector('${round} .memory-past__said mark')?.textContent === "东门"`);
  await shot("asked-open");

  await evaluate(openGlobalSearch);
  await evaluate(`(() => { const box = document.querySelector(".global-search-query"); box.focus(); box.value = "东门"; box.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await waitFor(`document.querySelector("[data-global-search-past]")?.innerText.includes("东门")`);
  await shot("search-everything");
  await evaluate(`document.querySelector("[data-global-search-past]").click()`);
  await waitFor(`document.querySelector('${PAGE} [data-past-find]')?.value === "东门" && document.querySelector('${PAGE} [data-past-row] b')?.textContent === "东门"`);
});

test("a conversation of Coding's opens on its tab at the round found, and a discussion at the message", { timeout: 300_000 }, async t => {
  let n = 0;
  const at = await openConversation(t, () => cogniaModelResponse(`第 ${++n} 次改动。\n\n` + (n === 1 ? "东门的门禁改好了。\n\n" : "") + "这里是改动的说明。\n\n".repeat(30))), { home, page, frame } = at, project = home.project.project_id;
  for (const task of ["改门禁", "再看看", "收尾"]) await home.ended(await at.start(task, "discuss", { original_input: { input_id: randomUUID(), text: task } }));
  const post = async <T>(path: string, body: object, cookie = "") => { const answer = await fetch(home.origin + path, { method: "POST", headers: { origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID(), cookie }, body: JSON.stringify(body) }); assert.equal(answer.status, 200, await answer.clone().text()); return await answer.json() as T; };
  const cookie = (await fetch(home.origin + "/im/api/session")).headers.get("set-cookie")!.split(";")[0]!;
  await post("/im/api/session", { display_name: "我", client_id: randomUUID() }, cookie);
  await post(`/projects/${project}/api/im/connect`, {}, cookie);
  const { room } = await post<{ room: { id: string } }>(`/im/api/projects/${project}/room`, {}, cookie), said: string[] = [];
  for (const body of ["先定路线", ...Array.from({ length: 40 }, (_, n) => `第 ${n} 句闲话`)]) said.push((await post<{ message: { id: string } }>(`/im/api/rooms/${room.id}/messages`, { client_id: randomUUID(), body }, cookie)).message.id);

  await page.command("Page.navigate", { url: `${home.origin}/projects/${project}/?openPlugin=memory` });
  await page.wait(`document.querySelector('${PAGE} [data-memory-act="past"]')?.checkVisibility()`, { timeoutMs: 60_000 });
  await page.click(`${PAGE} [data-memory-act="past"]`);
  const look = async (words: string) => {
    await page.evaluate(`(() => { const box = document.querySelector('${PAGE} [data-past-find]'); box.focus(); box.value = ${JSON.stringify(words)}; box.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await page.wait(`document.querySelector('${PAGE} [data-past-row] b')?.textContent === ${JSON.stringify(words)}`, { timeoutMs: 60_000 });
    await page.click(`${PAGE} [data-past-row] > button`);
    await page.wait(`document.querySelector('${PAGE} .memory-past__said mark')?.textContent === ${JSON.stringify(words)}`, { timeoutMs: 60_000 });
  };
  await look("路线");
  await page.click(`${PAGE} [data-memory-act="past-go"]`);
  await page.wait(`(() => { const one = document.querySelector('[data-discussion-messages] > [data-message="${said[0]}"]'), box = one?.closest("[data-discussion-messages]").getBoundingClientRect(), at = one?.getBoundingClientRect(); return at?.height > 0 && at.top >= box.top - 4 && at.bottom <= box.bottom + 4; })()`, { timeoutMs: 60_000 });
  await look("门禁改好");
  await page.click(`${PAGE} [data-memory-act="past-go"]`);
  await frame.waitFor(`(() => { const turns = document.querySelector("[data-coding-turns]"), one = [...document.querySelectorAll("[data-coding-turns] > [data-run]")].find(run => run.innerText.includes("门禁改好了")), box = turns?.getBoundingClientRect(), at = one?.getBoundingClientRect(); return at?.height > 0 && at.top < box.bottom - 40 && at.top >= box.top - 60; })()`, 60_000);
});
