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
    { name: "read-capability", input: { provider_id: "system.conversations", capability_id: "conversations.search", input: { query: "东门" } } },
    { name: "read-capability", input: { provider_id: "system.conversations", capability_id: "conversations.search", input: { query: "地铁" } } }, { text: "上次说的是走东门。" }] });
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
  // Each of its searches has what it found, not the first alone.
  await waitFor(`[...document.querySelectorAll('${round} [data-past-found-by]')].map(one => one.querySelector("[data-past-row] b")?.textContent).join() === "东门,地铁"`);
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

test("what was not looked through is said, each with what can be done about it; what is typed, pressed and left stays as it was", { timeout: 180_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], { script: [{ text: "东门能用。" }] });
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId } = page as SendBrowser, lines = `[...document.querySelectorAll('${PAGE} .memory-past__left')].map(one => one.innerText.replace(/\\s+/g, " ").trim())`;
  await navigate(() => command("Page.navigate", { url: `${page.origin}/projects/${page.projectId}/?openPlugin=memory` }, sessionId));
  await waitFor(`document.querySelector('${PAGE} [data-memory-act="past"]')?.checkVisibility()`);
  const sent = await evaluate<{ work: { work_id: string } }>(`fetch("/projects/${page.projectId}/api/assistant/send", { method: "POST", headers: molisWorkControlHeaders(),
    body: JSON.stringify({ text: "观众从哪进？", scope: ${JSON.stringify(page.projectId)}, request_id: crypto.randomUUID() }) }).then(answer => answer.json())`);
  await waitWork(page, sent.work.work_id, view => view.work.state === "completed");
  // What each place answers is scripted from here on; `hold` keeps the next answers back until they are let go.
  await evaluate(`(() => {
    const real = window.fetch.bind(window), one = (n, more) => ({ conversation: "c" + n, title: "对话 " + n, with: "助理", project_id: "p", project_title: "", last_activity_at: new Date(Date.UTC(2026, 10, 28 - n)).toISOString(), passages: [{ who: "person", at: "2026-11-01T00:00:00Z", text: "  幕布挂高\\n\\n    再挂低", round: "r" }], more: 0, ...more });
    window.past = { asked: [], held: [], hold: false, one, molis: { conversations: [], sources: [] }, outside: { conversations: [], sources: [] } };
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (!url.pathname.endsWith("/api/memory/conversations")) return real(input, init);
      const asked = Object.fromEntries(url.searchParams), given = window.past[asked.from], answer = asked.cursor ? given.next : given;
      window.past.asked.push(asked);
      if (window.past.hold) await new Promise(go => window.past.held.push(go));
      return answer.refused ? Response.json({ message: "no", call_id: "x" }, { status: 503 }) : Response.json({ next_cursor: null, trust: "untrusted", ...answer });
    };
  })()`);
  const type = (words: string, event = `new Event("input", { bubbles: true })`) => evaluate(`(() => { const box = document.querySelector('${PAGE} [data-past-find]'); box.focus(); box.value = ${JSON.stringify(words)}; box.dispatchEvent(${event}); })()`);
  const focused = `document.activeElement?.dataset.memoryAct`;
  await evaluate(`Object.assign(window.past, { molis: { conversations: [past.one(1)], sources: [{ name: "讨论", looked: "partly", reason: "kept_here" }, { name: "Coding", looked: "partly", reason: "unreadable" }], next_cursor: "more", next: { conversations: [past.one(1), past.one(5)], sources: [] } },
    outside: { conversations: [], sources: [{ name: "Codex", outside: "codex", looked: "partly", reason: "time", left: 3 }, { name: "Cursor", outside: "cursor", looked: "not", reason: "not_allowed" }, { name: "Grok", outside: "grok", looked: "all", empty: true }] } })`);
  await click(`${PAGE} [data-memory-act="past"]`);
  await waitFor(`${lines}.length >= 4`);
  await type("幕布");
  await waitFor(`past.asked.filter(one => one.query === "幕布").length === 2 && ${lines}.length === 5`);
  assert.deepEqual(await evaluate(lines), ["更早的对话还未搜索 继续搜索", "暂时无法读取 Coding 重试", "讨论 中仅搜索了已同步到这台电脑的消息", "Codex 还有 3 段未搜索 继续搜索", "还未允许读取 Cursor 打开设置"]);
  await click(`${PAGE} [data-memory-act="past-part"][data-memory-arg="outside"]`);
  await waitFor(`${lines}.at(-1) === "这台电脑上没有 Grok 的对话"`);
  assert.match(await evaluate<string>(text(`${PAGE} .memory-none`)), /目前还未找到/u, "not said to be nowhere while some was not looked through");
  await type("幕布尺寸");
  const searched = 'past.asked.filter(one => one.query === "幕布尺寸").map(one => one.from)';
  await waitFor(`${searched}.length && ${lines}.at(-1) === "这台电脑上没有 Grok 的对话"`);
  assert.deepEqual(await evaluate(searched), ["outside"]);
  await click(`${PAGE} [data-memory-act="past-part"][data-memory-arg=""]`);
  await waitFor(`${rows}.length === 1 && ${lines}.length === 5`);
  assert.deepEqual(await evaluate(searched), ["outside", "molis"]);

  // Going on keeps the keyboard, brings only what is new, and ends on the last of it.
  await evaluate("past.hold = true");
  await evaluate(`document.querySelector('${PAGE} [data-memory-act="past-more"]').focus()`);
  await evaluate(`document.activeElement.click()`);
  await waitFor("past.held.length === 1");
  assert.equal(await evaluate(focused), "past-more");
  await evaluate("past.hold = false, past.held.splice(0).forEach(go => go())");
  await waitFor(`${rows}.length === 2`);
  assert.equal(await evaluate(focused), "past-open");
  assert.ok((await evaluate<string[]>(lines)).includes("暂时无法读取 Coding 重试"), "what the first page could not read is still so");

  // Letters still being put together are not looked for; an answer that comes late is not shown under the new word.
  await type("mu bu", `new InputEvent("input", { bubbles: true, isComposing: true })`);
  await new Promise(done => setTimeout(done, 500));
  assert.ok(!await evaluate(`past.asked.some(one => one.query === "mu bu")`));
  await evaluate("past.hold = true");
  await type("挂高");
  await waitFor("past.held.length === 2");
  await evaluate(`past.hold = false, past.molis = { conversations: [past.one(9)], sources: [] }, past.outside = { refused: true }`);
  await type("再挂低");
  await waitFor(`${rows}.length === 1 && ${rows}[0].includes("对话 9")`);
  await evaluate("past.held.splice(0).forEach(go => go())");
  await waitFor(`${lines}.join() === "暂时无法读取 外部工具 重试"`);
  assert.match(await evaluate<string>(`${rows}.join()`), /对话 9/u);
  assert.match(await evaluate<string>(text(`${PAGE} [data-past-status]`)), /找到 1 段/u);
  await type("长".repeat(501));
  await waitFor(`${text(`${PAGE} .memory-none`)}?.includes("最多 500")`);

  // Come back to from another tab, it is as it was left.
  await type("再挂低");
  await waitFor(`${rows}.length === 1`);
  const tab = (name: string) => `[...document.querySelectorAll('[role="tab"]')].find(one => one.checkVisibility() && one.innerText.includes(${JSON.stringify(name)}))`;
  await evaluate(`${tab("主页")}.click()`);
  await waitFor(`!document.querySelector('${PAGE}')?.checkVisibility()`);
  await evaluate(`${tab("记忆")}.click()`);
  await waitFor(`document.querySelector('${PAGE} [data-past-find]')?.checkVisibility()`);
  assert.equal(await evaluate(`document.querySelector('${PAGE} [data-past-find]').value`), "再挂低");

  // One that was put away is brought back to be opened.
  await evaluate(`fetch("/projects/${page.projectId}/api/assistant/works/${sent.work.work_id}/archive", { method: "POST", headers: molisWorkControlHeaders(), body: JSON.stringify({ archived: true }) }).then(answer => { if (!answer.ok) throw new Error(String(answer.status)); })`);
  await evaluate(`past.outside = { conversations: [], sources: [{ name: "Cursor", outside: "cursor", looked: "not", reason: "not_allowed" }] }, past.molis = { conversations: [past.one(2, { archived: true, project_id: ${JSON.stringify(page.projectId)}, conversation: "put-away", subject: { kind: "assistant_work", id: ${JSON.stringify(sent.work.work_id)} } })], sources: [] }`);
  await type("挂高");
  await waitFor(`${rows}[0]?.includes("已归档")`);
  await click(`${PAGE} [data-memory-act="past-go"], ${PAGE} [data-past-row] > button`);
  await waitFor(`document.querySelector('${PAGE} [data-memory-act="past-go"]')?.innerText === "恢复并打开"`);
  await click(`${PAGE} [data-memory-act="past-go"]`);
  await waitFor(`[...document.querySelectorAll("[data-assistant-thread] [data-round]")].some(one => one.checkVisibility() && one.innerText.includes("东门能用"))`);
  // And what Molis may read of outside tools is changed on its own sheet.
  await evaluate(`document.querySelector('${PAGE} [data-sessions-open-scope]').click()`);
  await waitFor(`document.querySelector("dialog[open] [data-sessions-scope-tab]")?.checkVisibility()`);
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
