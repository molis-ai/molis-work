import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { asideReply } from "./fixtures/background-calls.js";
import { CODING_OPEN } from "./fixtures/coding-composer.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { mailDesk } from "./fixtures/mail-desk.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// 115-LT-03a, as the person meets it: the letter's card stands at the end of the conversation, also under a later round, and one press on it settles it.
test("a letter nobody knows was sent is asked about at the end of the conversation, and one press settles it", { timeout: 240_000 }, async t => {
  const mail = mailDesk(), script = [mail.call("desk.send", { text: "The hall opens at nine." }), "Nothing new.", "Going on."];
  const home = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    if (aside) return cogniaModelResponse(aside);
    const next = script.shift() ?? "Not in the script.";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true, pluginFixtures: { project: [mail.definition] } });
  const project = home.project.project_id, sessions = "/api/plugins/" + CODING_PLUGIN_ID + "/sessions";
  const { session: { session_id } } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + sessions, { title: "Letters" });
  const agents = ensureSystemAgentService(home.host, home.home).agentHost;
  const say = async (task: string, meanwhile?: () => Promise<void>) => {
    const { status, body } = await home.call<{ run: { ref: AgentRunRef } }>(project, `${sessions}/${session_id}/runs`, { task, intent: "execute", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(status, 200, JSON.stringify(body));
    await meanwhile?.();
    for (const end = Date.now() + 20_000; !(await agents.adapter("prologue").read(body.run.ref)).ended_at; await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < end, task);
  };
  await say("Send the letter.", async () => {
    let card; while (!(card = agents.reviews.list(project, "pending")[0])) await new Promise(resolve => setTimeout(resolve, 50));
    await agents.reviews.respond({ review_id: card.review_id, version: card.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
  });
  await say("Anything new?");

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `unknown-write-${name}.png`)); };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, CODING_PLUGIN_ID);
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${project}/?openPlugin=${CODING_PLUGIN_ID}`) });
    const link = `[data-coding-session="${session_id}"]`;
    await frame.waitFor(`document.querySelector(${JSON.stringify(link)})?.checkVisibility()`, 90_000);
    await frame.click(link);
    await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
    const answer = `document.querySelector('[data-review-said="not-happened"]')`;
    await page.wait(`${answer}?.checkVisibility()`, { timeoutMs: 30_000 });
    assert.match(await page.evaluate<string>(`${answer}.closest("[data-agent-review-item]").innerText`), /The hall opens at nine/, "which letter it asks about can be read on it");
    await shot("asked");
    await page.click('[data-review-said="not-happened"]');
    const confirmBtn = "[data-page-dialog=confirm][open] [type=submit]";
    await page.wait(`document.querySelector(${JSON.stringify(confirmBtn)})?.checkVisibility() || !${answer}`, { timeoutMs: 30_000 });
    if (await page.evaluate<boolean>(`document.querySelector(${JSON.stringify(confirmBtn)}) !== null`)) await page.click(confirmBtn);
    await page.wait(`!${answer}`, { timeoutMs: 30_000 });
    await frame.waitFor(`!document.querySelector("[data-coding-inline-review]")`, 30_000);
    await frame.waitFor(`/执行失败/.test(document.querySelector('.mw-unsettled[data-state=settled]')?.innerText ?? "")`, 30_000);
    assert.equal(await frame.evaluate("document.querySelectorAll('.mw-unsettled[data-state=open]').length"), 0, "its round does not send them to check it again");
    await shot("said");
    // The AI goes on only by their press, which stands at the end of the conversation.
    assert.equal(await frame.evaluate("document.querySelectorAll('[data-run]').length"), 2);
    await frame.click("[data-coding-answered-go-on]");
    await frame.waitFor("document.querySelectorAll('[data-run]').length === 3 && !document.querySelector('[data-coding-answered-go-on]')", 30_000);
    await frame.waitFor("[...document.querySelectorAll('[data-run]')].at(-1).innerText.includes('Going on.')", 30_000);
    assert.match(await frame.evaluate<string>("[...document.querySelectorAll('[data-run]')].at(-1).innerText"), /已反馈执行结果，请继续。/);
    await shot("went-on");
    assert.deepEqual(mail.sent, ["The hall opens at nine."]);
  } finally { await browser.close(); }
});

// The same letter in the Assistant's own page: a person who uses only that answers there.
for (const said of ["happened", "not-happened"] as const) test(`the Assistant asks about it at the end of its conversation, once, and "${said}" settles it there`, { timeout: 240_000 }, async t => {
  const mail = mailDesk(), script = [mail.call("desk.send", { text: "The hall opens at nine." }), "Nothing new.", "Going on."];
  const home = await codingProductHost(t, request => {
    if (!JSON.stringify(request.tools ?? []).includes('"name":"read-round-text"')) return cogniaModelResponse("{}");
    const next = script.shift() ?? "Not in the script.";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true, pluginFixtures: { project: [mail.definition] } });
  const project = home.project.project_id, agents = ensureSystemAgentService(home.host, home.home).agentHost;
  const until = async <T>(what: string, look: () => T | undefined | Promise<T | undefined>): Promise<T> => {
    for (const end = Date.now() + 20_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) { const value = await look(); if (value !== undefined) return value; }
    throw new Error(`Never came: ${what}`);
  };
  const say = async (text: string, work_id?: string) => (await home.web.post<AssistantSendResult>(`/projects/${project}/api/assistant/send`, { text, request_id: randomUUID(), scope: project, ...(work_id ? { work_id } : {}) })).work.work_id;
  const read = (id: string) => home.web.get<AssistantWorkView>(`/projects/${project}/api/assistant/works/${id}`);
  const id = await say("Send the letter.");
  const card = await until("the card", () => agents.reviews.list(project, "pending")[0]);
  await agents.reviews.respond({ review_id: card.review_id, version: card.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
  await until("the unknown letter", async () => (await read(id)).unsettled_writes ? true : undefined);
  await say("Anything new?", id);
  await until("the round after", async () => { const { rounds } = await read(id); return rounds.length === 2 && rounds[1]!.ended_at ? true : undefined; });

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `unknown-write-assistant-${said}-${name}.png`)); };
    await page.viewport(said === "happened" ? 1440 : 360, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=zh&next=" + encodeURIComponent(`/projects/${project}/`) });
    await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
    await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(id)} } }))`);
    const answer = `document.querySelector('[data-unsettled] [data-write-said="${said}"]')`;
    await page.wait(`${answer}?.checkVisibility()`, { timeoutMs: 30_000 });
    const thread = "[...document.querySelector('[data-unsettled]').parentElement.children]";
    assert.match(await page.evaluate<string>(`${answer}.closest("[data-unsettled]").innerText`), /The hall opens at nine/, "which letter it asks about can be read on it");
    assert.equal(await page.evaluate(`${thread}.findIndex(one => one.dataset.unsettled) > ${thread}.findLastIndex(one => one.dataset.round)`), true, "under the later round too");
    assert.equal(await page.evaluate("document.querySelectorAll('.mw-unsettled[data-state=open]').length"), 0, "its round does not ask the same thing beside it");
    // The way there from above the input.
    await page.click('[data-ix-step-id="check"]');
    await page.wait("document.activeElement?.matches('[data-write-said]')", { timeoutMs: 10_000 });
    await shot("asked");
    await page.click(`[data-unsettled] [data-write-said="${said}"]`);
    await page.wait("!document.querySelector('[data-unsettled]')", { timeoutMs: 30_000 });
    await page.wait(`/${said === "happened" ? "已完成" : "未完成"}/.test(document.querySelector('.mw-unsettled[data-state=settled]')?.innerText ?? "")`, { timeoutMs: 30_000 });
    await shot("said");
    // The AI goes on only by their press, which stands where the card stood, under the later round.
    await page.click("[data-word-said] [data-word-go-on]");
    const went = await until("the round that goes on", async () => { const { rounds } = await read(id); return rounds.length === 3 && rounds[2]!.ended_at ? rounds[2] : undefined; });
    assert.equal(went!.text, "已反馈执行结果，请继续。");
    await page.wait("!document.querySelector('[data-word-go-on]')", { timeoutMs: 30_000 });
    await shot("went-on");
    assert.deepEqual(mail.sent, ["The hall opens at nine."], "nothing is sent by either answer");
  } finally { await browser.close(); }
});

// What can be done with a part stands in a row of its own above what is read, also once the answer brings two buttons more; and while nobody knows, the part's own conversation asks, or leads to where it is asked.
test("a part's buttons stand clear of what its record says, wide and narrow, and its question is answered in its own conversation or where Coding did it", { timeout: 240_000 }, async t => {
  const mail = mailDesk(), names = (request: { tools?: { name: string }[] }) => request.tools?.map(tool => tool.name) ?? [];
  const steps = { assistant: [{ name: "delegate-work", input: { title: "The letter", brief: "Send the letter to everyone.", acceptance: "It is sent.", role: `plugin:${CODING_PLUGIN_ID}/builder` } }], coding: [mail.call("desk.send", { text: "The hall opens at nine." })] };
  const home = await codingProductHost(t, request => {
    if (!names(request).includes("read-round-text")) return cogniaModelResponse("{}");
    const next = steps[names(request).some(name => name.startsWith("coding_")) ? "coding" : "assistant"].shift();
    return next ? cogniaScriptedResponse(next) : cogniaModelResponse("I handed it over.");
  }, { memoryExtractAside: true, pluginFixtures: { project: [mail.definition] } });
  const project = home.project.project_id, reviews = ensureSystemAgentService(home.host, home.home).agentHost.reviews;
  const read = (id: string) => home.web.get<AssistantWorkView>(`/projects/${project}/api/assistant/works/${id}`);
  const { work: { work_id } } = await home.web.post<AssistantSendResult>(`/projects/${project}/api/assistant/send`, { text: "Have the letter sent.", request_id: randomUUID(), scope: project });
  // Handing it to Coding, then the letter itself.
  for (let given = 0; given < 2; given++) {
    const card = await t.waitFor(() => { const [one] = reviews.list(project, "pending"); assert.ok(one); return one; }, { timeout: 30_000 });
    await reviews.respond({ review_id: card.review_id, version: card.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
  }
  const part = await t.waitFor(async () => { const one = (await read(work_id)).delegated?.[0]; assert.equal(one?.state, "needs-check"); return one!.work_id; }, { timeout: 30_000 });

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page(), open = (id: string) => page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(id)} } }))`);
    const shot = async (name: string) => { if (shouldSaveReviewScreenshots()) await page.screenshot(join(process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review", `part-record-${name}.png`)); };
    /** The row and the first words read under it, as the record stands and once its beginning is in view. */
    const clear = async (buttons: number, whole: boolean) => {
      await page.wait(`document.querySelectorAll(".assistant-task-record [data-subtask-action]").length === ${buttons}`, { timeoutMs: 30_000 });
      const seen = await page.evaluate<Record<"row" | "read" | "words", { top: number; bottom: number }> & { began: boolean; room: boolean; out: string[] }>(`(async () => {
        const record = document.querySelector(".assistant-task-record"), row = record.querySelector(".mw-subtask__context"), read = record.querySelector("[data-subtask-thread]");
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const began = read.scrollTop === 0, room = read.scrollHeight <= read.clientHeight, box = node => { const { top, bottom } = node.getBoundingClientRect(); return { top, bottom }; }, line = row.getBoundingClientRect();
        read.scrollTop = 0;
        return { began, room, row: box(row), read: box(read), words: box([...read.querySelectorAll("p")].find(one => one.checkVisibility() && one.textContent.trim())),
          out: [...row.querySelectorAll("[data-subtask-action]")].filter(one => { const at = one.getBoundingClientRect(); return at.left < line.left - 1 || at.right > line.right + 1 || at.top < line.top || at.bottom > line.bottom; }).map(one => one.textContent.trim()) };
      })()`), said = JSON.stringify(seen);
      assert.ok(seen.row.bottom > seen.row.top && seen.row.bottom <= seen.read.top + 1 && seen.row.bottom <= seen.words.top, said);
      assert.deepEqual(seen.out, [], "every button stands in the row");
      if (whole && seen.room) assert.equal(seen.began, true, "with room for it, what the record says stands whole: " + said);
    };
    await page.viewport(1440, 900);
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Page.navigate", { url: home.origin + "/locale?lang=en&next=" + encodeURIComponent(`/projects/${project}/`) });
    await page.wait("document.readyState === 'complete' && !!document.querySelector('[data-assistant-island]')", { timeoutMs: 60_000 });
    await open(work_id);
    await page.wait("document.querySelector('.assistant-board button.mw-task-line')?.checkVisibility()", { timeoutMs: 30_000 });
    await page.click(".assistant-board button.mw-task-line");
    await clear(1, true);
    await shot("asked-wide");
    // The part's own conversation has the card itself: nothing beside it asks the same, and what waits above the input leads to it.
    const card = "document.querySelector('[data-unsettled] [data-write-said=happened]')?.checkVisibility()";
    await open(part);
    await page.wait(card, { timeoutMs: 30_000 });
    assert.deepEqual(await page.evaluate(`["[data-check-step]", ".work-reply-waiting[data-waiting=open]", "[data-unsettled]"].map(one => document.querySelectorAll(one).length)`), [0, 0, 1]);
    // A step no card asks about, as one that was cut off: its check leads to Coding's own conversation, where it can be answered.
    await page.evaluate(`(async () => {
      const path = ${JSON.stringify(`/projects/${project}/api/assistant/works/${part}`)}, { unsettled_writes, ...view } = await fetch(path).then(answer => answer.json()), before = window.asItWas = window.molisWorkUiTransport;
      window.molisWorkUiTransport = (input, init) => new URL(input, location.href).pathname === path ? Promise.resolve(new Response(JSON.stringify(view), { headers: { "content-type": "application/json" } })) : before?.(input, init);
      return unsettled_writes.length;
    })()`);
    await open(work_id);
    await page.wait("document.querySelector('.assistant-board button.mw-task-line')?.checkVisibility()", { timeoutMs: 30_000 });
    await open(part);
    await page.wait("document.querySelector('[data-check-step]')?.checkVisibility() && !document.querySelector('[data-unsettled]')", { timeoutMs: 30_000 });
    await page.click("[data-check-step]");
    await page.wait("document.querySelector('[data-review-said=happened]')?.checkVisibility()", { timeoutMs: 60_000 });
    await shot("checked-there");
    // Back in the part's own conversation one press settles it, and nothing waits for them any more.
    await page.evaluate("window.molisWorkUiTransport = window.asItWas; true");
    await open(work_id);
    await page.wait("document.querySelector('.assistant-board button.mw-task-line')?.checkVisibility()", { timeoutMs: 30_000 });
    await open(part);
    await page.wait(card, { timeoutMs: 30_000 });
    await page.click('[data-ix-step-id="check"]');
    await page.wait("document.activeElement?.matches('[data-unsettled] [data-write-said]')", { timeoutMs: 10_000 });
    await page.click("[data-unsettled] [data-write-said=happened]");
    await page.wait("!document.querySelector('[data-unsettled]')", { timeoutMs: 30_000 });
    assert.deepEqual((await home.web.get<{ tasks: { tasks: { waiting: boolean; title: string }[] } }>(`/projects/${project}/api/attention`)).tasks.tasks.filter(task => task.waiting), []);
    await shot("answered");
    await open(work_id);
    await page.wait("document.querySelector('.assistant-board button.mw-task-line')?.checkVisibility()", { timeoutMs: 30_000 });
    await page.click(".assistant-board button.mw-task-line");
    await clear(3, true);
    await shot("answered-wide");
    await page.viewport(360, 844);
    await clear(3, false);
    const thread = 'document.querySelector(".assistant-task-record [data-subtask-thread][role=region]")';
    const mask = `getComputedStyle(${thread}).maskImage`;
    await page.wait(`${thread}.scrollTop === 0 && !${thread}.dataset.more && ${mask} === "none"`);
    // With two rows of buttons over it, and the line above that the step was not finished (115-7), the text still has most of a narrow record, all of it in view. What went up ends softly under them,
    // by the one shared fade; with the keyboard on it the ring is whole.
    const text = await page.evaluate<{ height: number; below: number; more: string; soft: string; ringed: boolean; focused: string }>(`(async () => {
      const read = document.querySelector(".assistant-task-record [data-subtask-thread]"), frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      read.scrollTop = 40; await frame();
      const more = read.dataset.more, soft = getComputedStyle(read).maskImage;
      read.focus({ focusVisible: true });
      return { height: read.clientHeight, below: read.getBoundingClientRect().bottom - document.querySelector(".assistant-panel").getBoundingClientRect().bottom,
        more, soft, ringed: read.matches(":focus-visible"), focused: getComputedStyle(read).maskImage };
    })()`);
    assert.ok(text.height >= 134 && text.below <= 0, JSON.stringify(text));
    assert.equal(text.more, "start");
    assert.match(text.soft, /^linear-gradient\(rgba\(0, 0, 0, 0\)/);
    assert.deepEqual([text.ringed, text.focused], [true, "none"]);
    await shot("answered-narrow");

    const ring = `(() => {
      const read = ${thread}, style = getComputedStyle(read);
      return read.matches(":focus-visible") && style.maskImage === "none" && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
    })()`;
    assert.equal(await page.evaluate(ring), true, "the reading area has an unmasked keyboard focus ring");
    await page.evaluate(`${thread}.blur()`);
    assert.equal(await page.evaluate(mask), text.soft, "leaving keyboard focus restores the fade");
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
    await page.wait(`${thread}.scrollTop > 1 && ${mask} === "none"`);
    await page.evaluate(`${thread}.focus({ focusVisible: true })`);
    assert.equal(await page.evaluate(ring), true, "forced colours keep the focus ring");
    await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Home", code: "Home", windowsVirtualKeyCode: 36 });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Home", code: "Home", windowsVirtualKeyCode: 36 });
    await page.wait(`${thread}.scrollTop === 0 && !${thread}.dataset.more`);
    await page.evaluate(`${thread}.blur()`);
    assert.equal(await page.evaluate(mask), "none", "the first line stays fully visible after Home");
  } finally { await browser.close(); }
});
