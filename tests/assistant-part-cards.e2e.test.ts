import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// 117-2: whoever the Assistant hands a part to, what it needs from the person is answered in the conversation they are in.
test("Coding's approval and its question stand in the Assistant's conversation, say whose they are, and are answered there", { timeout: 240_000 }, async t => {
  const names = (request: { tools?: { name: string }[] }) => request.tools?.map(tool => tool.name) ?? [];
  const paint = { name: "run-command", input: { executable: "node", argv: ["-e", 'require("node:fs").writeFileSync("button.css", "blue")'] } };
  const steps = {
    assistant: [{ name: "delegate-work", input: { title: "登录页按钮", brief: "把登录页按钮改成蓝色", acceptance: "按钮是蓝色的", role: `plugin:${CODING_PLUGIN_ID}/builder` } }, "交给 Coding 了。", "它在等你回答颜色。", "按钮改好了，我核对过。"],
    coding: [paint, { ...paint, input: { executable: "node", argv: ["-e", 'require("node:fs").appendFileSync("button.css", "!")'] } }, { name: "ask-user", input: { purpose: "person", why: "悬停时要不要深一点？" } }, "按钮改成蓝色了。"],
  };
  const home = await codingProductHost(t, request => {
    if (!names(request).length) return cogniaModelResponse("{}");
    const next = steps[names(request).includes("check-delegated-work") ? "assistant" : "coding"].shift() ?? "好的。";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true });
  const project = home.project.project_id, css = join(home.directory, "button.css");
  const read = (id: string) => home.web.get<AssistantWorkView>(`/projects/${project}/api/assistant/works/${id}`);
  const { work: { work_id } } = await home.web.post<AssistantSendResult>(`/projects/${project}/api/assistant/send`, { text: "@Coding 把登录页按钮改成蓝色", request_id: randomUUID(), scope: project });

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), card = "[data-assistant-thread] .assistant-card--review[data-review]", approve = `${card} [data-assistant-decision=approve]`;
    const shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `part-card-${name}.png`)); };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${project}/`) });
    await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work_id)} } }))`);
    // The hand-over itself, once.
    await page.wait(`document.querySelector(${JSON.stringify(approve)})?.checkVisibility()`, { timeoutMs: 60_000 });
    await page.click(`${approve}:not([data-assistant-remember])`);

    // Its command: the card is here, under whose it is, and nothing sends the person to another page for it.
    const from = `${card} [data-assistant-asked-from]`;
    await page.wait(`document.querySelector(${JSON.stringify(from)})?.checkVisibility()`, { timeoutMs: 60_000 });
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(from)}).textContent`), "Coding 处理「登录页按钮」时需要你确认");
    assert.deepEqual(await page.evaluate(`[document.querySelectorAll(${JSON.stringify(card)}).length, document.querySelectorAll("[data-ix-step-id^='work:']").length]`), [1, 0]);
    assert.equal(existsSync(css), false);
    await shot("approval-wide");
    await page.viewport(390, 844);
    await shot("approval-narrow");
    await page.viewport(1440, 900);
    const first = await page.evaluate<string>(`document.querySelector(${JSON.stringify(card)}).dataset.review`);
    await page.click(`${approve}:not([data-assistant-remember])`);

    // The next one is decided somewhere else, as on Coding's own page: the card here goes too, without a press on it.
    await page.wait(`(id => id && id !== ${JSON.stringify(first)})(document.querySelector(${JSON.stringify(card)})?.dataset.review)`, { timeoutMs: 60_000 });
    const [{ review_id, version } = assert.fail("no second card")] = (await read(work_id)).delegated_reviews ?? [];
    await home.web.post(`/projects/${project}/api/agent/reviews/decide`, { review_id, version, decision: "approve" });
    await page.wait(`!document.querySelector(${JSON.stringify(card)})`, { timeoutMs: 60_000 });

    // Then its question, in the same place.
    const ask = "[data-assistant-thread] [data-question]";
    await page.wait(`document.querySelector("${ask} textarea")?.checkVisibility()`, { timeoutMs: 60_000 });
    assert.equal(readFileSync(css, "utf8"), "blue!");
    assert.deepEqual(await page.evaluate(`[document.querySelector("${ask} [data-assistant-asked-from]").textContent, document.querySelectorAll(${JSON.stringify(card)}).length]`), ["Coding 处理「登录页按钮」时需要你确认", 0]);
    // What is in front of the person is not told them a second time: it counts as seen, and no banner says it again.
    const part = (await read(work_id)).delegated![0]!.work_id;
    await page.evaluate(`document.addEventListener("molis-work:attention", ({ detail }) => { globalThis.__told = detail.notifications?.items; }); document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"))`);
    await page.wait(`globalThis.__told?.some(one => one.work_id === ${JSON.stringify(part)} && one.waits && !one.unseen)`, { timeoutMs: 30_000 });
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.notice-banner')].map(one => one.textContent).filter(text => text.includes('登录页按钮'))"), []);
    await shot("question-wide");
    // The person is half way through the answer as the conversation goes on with something else: the card and what they typed stay as they are.
    await page.fill(`${ask} textarea`, "深");
    await page.evaluate(`(() => { globalThis.__typing = document.querySelector("${ask} textarea"); __typing.focus(); })()`);
    await home.web.post(`/projects/${project}/api/assistant/send`, { work_id, text: "现在到哪了？", request_id: randomUUID() });
    await page.wait(`document.querySelector("[data-assistant-thread]").innerText.includes("它在等你回答颜色。")`, { timeoutMs: 60_000 });
    assert.deepEqual(await page.evaluate(`[__typing.isConnected, __typing.value, document.activeElement === __typing, document.querySelectorAll("${ask}").length]`), [true, "深", true, 1]);
    await page.fill(`${ask} textarea`, "深一点");
    await page.click(`${ask} [data-ix-action=answer]`);
    await page.wait(`document.querySelector("[data-assistant-thread]").innerText.includes("按钮改好了，我核对过。") && !document.querySelector("${ask} textarea")`, { timeoutMs: 60_000 });
    const over = await read(work_id);
    assert.deepEqual([over.delegated!.map(part => part.state), over.delegated_reviews, over.work.state], [["completed"], undefined, "completed"]);
  } finally { await browser.close(); }
});

test("a part that waits for the one before it in the same folder says so on the board and on its own page, with what it was given, and asks for no check of something that never ran", { timeout: 300_000 }, async t => {
  const hand = (title: string, brief: string) => ({ name: "delegate-work", input: { title, brief, acceptance: "做好了", role: `plugin:${CODING_PLUGIN_ID}/builder` } });
  const steps = { assistant: [hand("登录页按钮", "只改 button.css"), hand("首页字号", "只改 home.css"), "两件都交给 Coding 了。"], coding: [{ name: "ask-user", input: { purpose: "person", why: "悬停时要不要深一点？" } }] };
  const home = await codingProductHost(t, request => {
    const names = request.tools?.map(tool => tool.name) ?? [];
    if (!names.length) return cogniaModelResponse("{}");
    const next = steps[names.includes("check-delegated-work") ? "assistant" : "coding"].shift() ?? "好的。";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true });
  const project = home.project.project_id, text = "@Coding 改登录页按钮，再改首页字号";
  const { work: { work_id } } = await home.web.post<AssistantSendResult>(`/projects/${project}/api/assistant/send`, { text, request_id: randomUUID(), scope: project });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), always = "[data-assistant-thread] .assistant-card--review[data-review] [data-assistant-remember=permanent]", island = "document.querySelector('[data-assistant-island]').innerText";
    const shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `in-line-${name}.png`)); };
    await page.viewport(1440, 900);
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${project}/`) });
    await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work_id)} } }))`);
    await page.wait(`document.querySelector(${JSON.stringify(always)})?.checkVisibility()`, { timeoutMs: 60_000 });
    await page.click(always);
    const line = `[...document.querySelectorAll("[data-assistant-island] .mw-task-line")].find(one => one.innerText.includes("首页字号"))`;
    // Coding is opened and asks its question first, which takes a while on a busy machine.
    await page.wait(`${line}?.querySelector(".mw-task-line__note")?.textContent === "排队中"`, { timeoutMs: 180_000 });
    await shot("board");
    await page.evaluate(`${line}.click()`);
    await page.wait(`${island}.includes("排队中。「登录页按钮」正在修改这个文件夹，完成后将自动开始")`, { timeoutMs: 60_000 });
    const said = await page.evaluate<string>(island);
    assert.ok(said.includes(text) && said.includes("只改 home.css") && said.includes("还未开始。如果需要补充要求，请在「对话」中告诉助理"), said);
    assert.ok(!said.includes("请先核对原执行结果"), said);
    await shot("page");
  } finally { await browser.close(); }
});

// Naming says whom the person means and lets nothing go there: the card still comes the first time.
test("@ lists whom the Assistant can hand to, the name stands in the person's words, and the board and the step say whose it is", { timeout: 240_000 }, async t => {
  const WORDS = "把登录页按钮改成蓝色，别的都别动";
  const steps = { assistant: [{ name: "delegate-work", input: { title: "登录页按钮", brief: "只改 button.css", acceptance: "按钮是蓝色的", role: `plugin:${CODING_PLUGIN_ID}/builder` } }, "交给 Coding 了。", "改好了，我核对过。", "这件我来说就行。"], coding: ["按钮改成蓝色了。"] };
  // It is done only after the round that handed it out: what it brings back begins one of its own.
  const handed = Promise.withResolvers<void>(), told: string[] = []; t.after(() => handed.resolve());
  const home = await codingProductHost(t, async request => {
    const tools = request.tools?.map(tool => tool.name) ?? [];
    if (!tools.length) return cogniaModelResponse("{}");
    const who = tools.includes("check-delegated-work") ? "assistant" : "coding", next = steps[who].shift() ?? "好的。";
    if (who === "assistant") told.push(JSON.stringify(request.messages));
    if (who === "coding") await handed.promise;
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true });
  const project = home.project.project_id, browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), box = "[data-assistant-island] .mw-composer__input", row = "[data-assistant-island] [data-composer-mention]";
    const shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `name-${name}.png`)); };
    const type = (text: string) => page.command("Input.insertText", { text }), words = () => page.evaluate<string>(`document.querySelector(${JSON.stringify(box)}).value`);
    const listed = async () => { await page.wait(`document.querySelector(${JSON.stringify(row)})?.checkVisibility()`, { timeoutMs: 60_000 }); return page.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(row)})].map(one => one.innerText.replace(/\\s+/gu, " ").trim())`); };
    const open = async () => { await page.wait(`document.readyState === "complete" && !!document.querySelector(${JSON.stringify(box)})`, { timeoutMs: 60_000 }); await page.click(box); };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${project}/`) });
    await open();
    // Right after a Chinese character, as one writes; in an address it opens nothing.
    await type("me@"); await type("x"); await page.command("Runtime.evaluate", { expression: "0" });
    assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(row)})`), false);
    await page.fill(box, ""); await page.click(box);
    await type("让"); await type("@");
    const rows = await listed();
    assert.deepEqual(rows.filter(one => one.includes("Coding")), ["Coding 插件"]);
    await shot("list-wide");
    await page.viewport(390, 844); await shot("list-narrow"); await page.viewport(1440, 900);
    await page.click(row);
    assert.equal(await words(), "让@Coding ");
    await type(WORDS);
    // The draft comes back with whom it names.
    await page.wait(`fetch("/projects/${project}/api/assistant/works").then(() => true)`);
    await page.command("Page.reload", {});
    await page.wait(`document.querySelector(${JSON.stringify(box)})?.value.includes("@Coding")`, { timeoutMs: 60_000 });
    await page.click("[data-assistant-island] [data-composer-send]");
    const card = "[data-assistant-thread] .assistant-card--review[data-review]";
    await page.wait(`document.querySelector(${JSON.stringify(card)})?.checkVisibility()`, { timeoutMs: 60_000 });
    await shot("card-wide");
    const [{ work_id } = assert.fail("no work")] = (await home.web.get<{ items: { work_id: string }[] }>(`/projects/${project}/api/assistant/works`)).items;
    const read = () => home.web.get<AssistantWorkView>(`/projects/${project}/api/assistant/works/${work_id}`);
    assert.match(told[0]!.replaceAll("\\", ""), /"source":"named","named":\[\{"title":"Coding","roles":\[\{"id":"plugin:/u, "the Assistant is told whom by id");
    // The first of its answers, by its number.
    await page.evaluate(`document.querySelector(${JSON.stringify(card)}).focus()`);
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "1", code: "Digit1", text: "1" });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "1", code: "Digit1" });
    await page.wait(`document.querySelector("[data-assistant-thread]").innerText.includes("交给 Coding 了。")`, { timeoutMs: 60_000 });
    await shot("running-wide");
    handed.resolve();
    await page.wait(`document.querySelector("[data-assistant-thread]").innerText.includes("改好了，我核对过。")`, { timeoutMs: 60_000 });
    const line = "[data-assistant-island] .mw-task-line:has(.mw-task-line__by)";
    await page.wait(`document.querySelector(${JSON.stringify(line)})?.checkVisibility()`, { timeoutMs: 60_000 });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(${JSON.stringify(line)})].map(one => [one.querySelector(".mw-task-line__name").textContent, one.querySelector(".mw-task-line__by").textContent])`), [["登录页按钮", "Coding"]]);
    assert.equal((await read()).not_handed, undefined);
    await shot("board-wide");
    await page.click(line);
    await page.wait(`document.querySelector("[data-assistant-island]").innerText.includes("你的原话")`, { timeoutMs: 60_000 });
    const said = await page.evaluate<string>(`document.querySelector("[data-assistant-island]").innerText`);
    assert.ok(said.includes(`让@Coding ${WORDS}`) && said.indexOf("你的原话") < said.indexOf("只改 button.css"), said);
    await shot("step-wide");
    // Named and given to nobody, once all is over.
    await page.click("[data-assistant-island] .mw-record-tab [role=tab]");
    await home.web.post(`/projects/${project}/api/assistant/send`, { work_id, text: "@Coding 现在什么颜色？", hand_to: [{ id: `plugin:${CODING_PLUGIN_ID}`, title: "Coding" }], request_id: randomUUID() });
    await page.wait(`[...document.querySelectorAll("[data-assistant-thread] [data-entry=not-handed]")].some(one => one.checkVisibility() && one.textContent === "这条消息未交给 Coding")`, { timeoutMs: 60_000 });
    await page.evaluate(`[...document.querySelectorAll("[data-assistant-thread] [data-entry=not-handed]")].at(-1).scrollIntoView({ block: "center" })`);
    await shot("not-handed-wide");
  } finally { await browser.close(); }
});

// The card names the session by its title; what goes along is read from Sessions as the person asks for it, and is not on the card.
test("the card for a session of another tool names it, and the person can open what it says before they answer", { timeout: 300_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-handed-session-"))), user = join(root, "user"), id = randomUUID(), SAID = "按钮先改成蓝色，圆角 8px";
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await mkdir(join(user, ".claude/projects/p"), { recursive: true });
  const line = (role: "user" | "assistant", content: string, minute: number) => JSON.stringify({ type: role, uuid: randomUUID(), sessionId: id, cwd: root, timestamp: `2026-12-21T06:0${minute}:00Z`, message: { role, content } });
  await writeFile(join(user, ".claude/projects/p", `${id}.jsonl`), [line("user", "改登录页按钮", 0), line("assistant", "想改成什么样？", 1), line("user", SAID, 2), ""].join("\n"));
  const home = await codingProductHost(t, request => {
    const names = request.tools?.map(tool => tool.name) ?? [];
    if (!names.length) return cogniaModelResponse("{}");
    return names.includes("check-delegated-work") ? cogniaScriptedResponse({ name: "delegate-work", input: { title: "登录页按钮", brief: "接着把登录页按钮改完", acceptance: "按钮是蓝色的", role: `plugin:${CODING_PLUGIN_ID}/builder` } }) : cogniaModelResponse("好的。");
  }, { memoryExtractAside: true, sessions: { homeRoot: user, env: { HOME: user } } });
  const project = home.project.project_id, { service } = home.host.sessions!, handoff_id = randomUUID();
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  await service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, person);
  await service.waitForDiscoveryIdle();
  const { session_key } = (await service.list({ view: "all" }, person)).sessions[0]!;
  const { request_id } = await service.handoffs.begin({ handoff_id, session_key, project_id: project, to: { kind: "plugin", plugin_id: CODING_PLUGIN_ID }, original: "stopped", task: "接着做", carried: [], whole: true }, person);
  const { work: { work_id } } = await home.web.post<AssistantSendResult>(`/projects/${project}/api/assistant/send`, { text: "@Coding 接着做", request_id, scope: project, hand_to: [{ id: `plugin:${CODING_PLUGIN_ID}`, title: "Coding" }], session_handoff: { handoff_id, title: "登录页改版" } });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), card = "[data-assistant-thread] .assistant-card--review[data-review]", box = `${card} [data-review-reads]`, whole = `${box} .agent-review-text__body`;
    const text = (at: string) => page.evaluate<string>(`document.querySelector(${JSON.stringify(at)}).textContent`);
    const shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `whole-text-${name}.png`)); };
    const open = async (lang: string) => {
      await page.command("Page.navigate", { url: home.origin + `/locale?lang=${lang}&next=` + encodeURIComponent(`/projects/${project}/`) });
      await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
      await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work_id)} } }))`);
      await page.wait(`document.querySelector(${JSON.stringify(box)})?.checkVisibility()`, { timeoutMs: 90_000 });
      await page.evaluate(`document.querySelector(${JSON.stringify(box)}).scrollIntoView({ block: "center" })`);
    };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await open("zh");
    assert.match(await text(`${box} summary`), /看全文$/u);
    assert.equal((await text(card)).includes(SAID), false, "nothing of it is on the card before it is asked for");
    await shot("closed-zh");
    // It cannot be read just now: the card says so where the text would stand, and asks again as it is opened again.
    await page.evaluate(`(() => { const reach = window.molisWorkUiTransport ?? fetch; window.down = true;
      window.molisWorkUiTransport = (input, init) => window.down && /\\/reviews\\/[^/]+\\/text$/u.test(new URL(input, location.href).pathname) ? Promise.reject(new TypeError("offline")) : reach(input, init); })()`);
    await page.click(`${box} summary`);
    await page.wait(`document.querySelector(${JSON.stringify(whole)}).textContent && !document.querySelector(${JSON.stringify(box)}).dataset.read`, { timeoutMs: 30_000 });
    assert.equal((await text(whole)).includes(SAID), false);
    await shot("refused-zh");
    await page.click(`${box} summary`);
    await page.evaluate("window.down = false");
    await page.click(`${box} summary`);
    await page.wait(`document.querySelector(${JSON.stringify(whole)}).textContent.includes(${JSON.stringify(SAID)})`, { timeoutMs: 30_000 });
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(`${card} [data-assistant-decision=approve]`)}).ariaDisabled`), null, "looking answers nothing");
    await shot("open-zh");
    await page.viewport(390, 844);
    assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await shot("open-narrow-zh");
    await page.viewport(1440, 900);
    for (const lang of ["en", "ja"]) { await open(lang); await page.click(`${box} summary`); await page.wait(`document.querySelector(${JSON.stringify(whole)}).textContent.includes(${JSON.stringify(SAID)})`, { timeoutMs: 30_000 }); await shot(`open-${lang}`); }
  } finally { await browser.close(); }
});
