import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTestHome } from "./fixtures/test-home.js";
import { untilPasses } from "./fixtures/until-passes.js";

test("the delegation budget saved in Assistant settings survives a Host restart", { timeout: 60_000 }, async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const executable = requiredHeadlessTestBrowser();
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-delegation-settings-"));
  t.after(() => rm(homeDirectory, { recursive: true, force: true }));
  for (const initial of [999, 2]) {
    await t.test(initial === 999 ? "save" : "reopen", async step => {
      const { host, origin } = await openTestHome(step, { homeDirectory });
      const browser = await ChromeHarness.start(homeDirectory, { executable });
      try {
        const page = await browser.page();
        const form = "[data-assistant-budgets]", field = form + " [name=activeDelegations]";
        await page.command("Page.navigate", { url: origin + "/settings/assistant" });
        await page.wait(`document.querySelector('${field}')?.valueAsNumber === ${initial}`);
        if (initial === 999) {
          await page.click(form + " summary");
          await page.fill(field, "2");
          await page.evaluate(`document.querySelector('${form}').addEventListener("submit", () => {
            const next = document.querySelector('${field}');
            next.value = "3"; next.dispatchEvent(new Event("input", { bubbles: true }));
          }, { once: true })`);
          await page.click(form + " [type=submit]");
          await page.wait(`document.querySelector('${form} [data-inherit]')?.hidden === false`);
          assert.equal(await page.evaluate(`document.querySelector('${field}').value`), "3", "a second edit stays in the box while 2 is saved");
        }
        const budget = host.assistantStore!().preferences.budgets(LOCAL_PERSON_ACTOR_ID);
        assert.equal(budget.activeDelegations, 2);
        assert.equal(budget.autoRounds, 8);
      } finally { await browser.close(); }
    });
  }
});

import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { openWork, putInput, readWork, seedWork, waitWork } from "./fixtures/assistant-send-journey.js";
import { roundEvent, roundMaterial } from "./fixtures/round-parts.js";

test("a queued survey leaves the conversation usable and returns one question and the final report to that page", { timeout: 120_000 }, async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  requiredHeadlessTestBrowser();
  let first = true, childCalls = 0, returns = 0;
  const begin = "我会核对两家供应商的公开报价和配送范围。";
  const result = "两家均能配送到华东，甲报价三十元，乙三十五元。";
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { prepareHome: async home => {
    await recordingTextModel(t, home, async body => {
      const raw = JSON.stringify(body), event = roundEvent(raw);
      if (event?.source === "delegation") {
        if (++childCalls === 1) return reply({ name: "ask-user", input: { purpose: "information", why: "配送到哪个地区？" } });
        return reply(undefined, raw.includes("华东") ? result : "没有收到地区。");
      }
      if (event?.source === "handback") {
        returns++;
        const back = roundMaterial(raw, "handed-back")?.results[0];
        return reply(undefined, back?.information ? "还缺配送地区，填好下方的问题就能继续。" : back?.delegate_reply ?? "等待结果");
      }
      if (!raw.includes("调研两家供应商")) return reply(undefined, "报价比较");
      if (first) {
        first = false;
        return reply([undefined, { name: "delegate-work", input: { title: "比较两家报价", brief: "核实两家供应商报价和配送", acceptance: "报价和配送地区" } }], begin);
      }
      return reply(undefined, raw.includes("五加七") ? "五加七等于十二。" : "任务正在排队，空出名额后自动开始。");
    });
  } });
  if (!browser) return;
  const settings = await browser.openPage();
  const budget = async (value: number) => {
    const field = "[data-assistant-budgets] [name=activeDelegations]";
    // The click helpers wait for layout frames, which Chrome suspends in a hidden tab.
    await settings.command("Page.bringToFront");
    await settings.command("Page.navigate", { url: browser.origin + "/settings/assistant" });
    await settings.wait(`document.querySelector('${field}')?.valueAsNumber === ${value === 0 ? 999 : 0}`);
    await settings.click("[data-assistant-budgets] summary");
    await settings.fill(field, String(value));
    await settings.click("[data-assistant-budgets] [type=submit]");
    await settings.wait(`document.querySelector('[data-assistant-budgets] [data-inherit]')?.hidden === false && !document.querySelector('[data-assistant-budgets] [type=submit]').disabled`);
    await browser.command("Page.bringToFront", {}, browser.sessionId);
  };
  await budget(0);
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/" }, browser.sessionId));
  await browser.waitFor(`document.querySelector('.chooser')?.dataset.selected === ${JSON.stringify(browser.projectId)}`);
  const id = await seedWork(browser, "调研两家供应商的报价和配送范围");
  await openWork(browser, id);
  const queued = await waitWork(browser, id, view => view.delegated?.[0]?.state === "queued");
  const thread = "document.querySelector('[data-assistant-thread]')";
  await browser.waitFor(`${thread}.innerText.includes('${begin}') && ${thread}.innerText.includes('排队')`);
  assert.equal(childCalls, 0);
  await putInput(browser, "五加七是多少");
  await browser.click("[data-assistant-composer] [data-composer-send]");
  await browser.waitFor(`${thread}.innerText.includes('五加七等于十二')`);
  assert.equal(childCalls, 0);
  await budget(1);
  const card = "[data-assistant-thread] [data-question]";
  await browser.waitFor(`document.querySelector('${card} textarea')?.checkVisibility()`, 25_000);
  assert.equal(await browser.evaluate(`document.querySelectorAll('${card}').length`), 1);
  const prompt = await waitWork(browser, id, view => !!view.delegated_questions?.length);
  assert.equal(prompt.delegated_questions![0]!.delegated_from.work_id, queued.delegated![0]!.work_id);
  await browser.evaluate(`(() => { const n=document.querySelector('${card} textarea'); n.value='华东'; n.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await browser.click(card + " [data-ix-action=answer]");
  await browser.waitFor(`${thread}.innerText.includes('${result}') && !document.querySelector('${card} textarea')`, 25_000);
  assert.equal(childCalls, 2);
  assert.equal(returns, 2);
});

test("an SDK information request shares its draft with the original thread in both directions", { timeout: 90_000 }, async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  requiredHeadlessTestBrowser();
  let sent = false, child = 0;
  const ask = Promise.withResolvers<void>();
  t.after(() => ask.resolve());
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { prepareHome: async home => {
    await recordingTextModel(t, home, async body => {
      const first = JSON.stringify(body.messages.find(message => message.role === "user")?.content);
      if (first?.includes("CHECK_DESTINATION")) {
        if (++child === 1) { await ask.promise; return reply({ name: "ask-user", input: { purpose: "information", why: "要查哪一座城市？" } }); }
        return reply(undefined, JSON.stringify(body.messages).includes("上海市") ? "上海市可配送" : "缺城市");
      }
      if (!sent && first?.includes("查一下可配送范围")) {
        sent = true;
        return reply({ name: "delegate-work", input: { subagent: { instruction: "CHECK_DESTINATION", tools: ["ask-user"], background: true, idempotencyKey: "city" } } });
      }
      return reply(undefined, "我会查配送范围。");
    });
  } });
  if (!browser) return;
  const { evaluate, waitFor, command, click, sessionId } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  const reload = async () => {
    await browser.navigate(() => command("Page.navigate", { url: browser.origin + "/" }, sessionId));
    await waitFor(`document.querySelector('.chooser')?.dataset.selected === ${JSON.stringify(browser.projectId)}`);
  };
  await reload();
  const id = await evaluate<string>(`fetch('/projects/${browser.projectId}/api/assistant/send', {
    method: 'POST', headers: molisWorkControlHeaders(), body: JSON.stringify({ text: "查一下可配送范围", request_id: crypto.randomUUID(), scope: '${browser.projectId}' })
  }).then(r => r.json()).then(r => r.work.work_id)`);
  await waitWork(browser, id, view => view.rounds[0]?.phase === "completed");
  await openWork(browser, id);
  ask.resolve();
  const chat = "[data-assistant-thread] [data-question] textarea";
  const row = ".assistant-board button.mw-task-line:not([data-board-group])";
  const detail = ".assistant-task-record [data-subtask-owner-mounted] textarea";
  await waitFor(`document.querySelector('${chat}')?.checkVisibility()`, 20_000);
  const edit = (where: string, value: string) => evaluate(`(() => { const n=document.querySelector('${where}'); n.value='${value}'; n.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  const saved = (text: string) => untilPasses(async () => {
    const view = await evaluate<string>(`fetch('/api/assistant/works/${id}').then(r=>r.text())`);
    assert.ok(view.includes(text));
  }, { timeout: 5_000 });
  await edit(chat, "上海");
  await saved("上海");
  await waitFor(`document.querySelector('${row}')?.offsetWidth`);
  await click(row);
  await waitFor(`document.querySelector('${detail}')?.value === '上海'`);
  await edit(detail, "上海市");
  await saved("上海市");
  await reload();
  await openWork(browser, id);
  await waitFor(`document.querySelector('${chat}')?.value === '上海市'`);
  assert.equal(child, 1);
  const { rounds } = await readWork(browser, id);
  await click("[data-assistant-thread] [data-question] [data-ix-action=answer]");
  // The answered card goes at once, not only when the conversation goes on with what the sub-task brings back.
  await waitFor(`!document.querySelector('${chat}')`);
  assert.equal((await readWork(browser, id)).rounds.length, rounds.length);
  await waitWork(browser, id, view => view.sdk_subtasks && "children" in view.sdk_subtasks
    ? view.sdk_subtasks.children.some(item => item.state === "completed") : false);
  assert.equal(child, 2);
});

test("the Character the project works as by default supplies a known fact while the person keeps chatting", { timeout: 120_000 }, async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  requiredHeadlessTestBrowser();
  const ask = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const opening = "我会比对两家供应商的报价，核实配送范围后一起汇报。";
  const conclusion = "华东地区两家均可配送，甲的报价低五元。";
  let assigned = false, supplied = false, calls = 0;
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { prepareHome: async home => {
    await recordingTextModel(t, home, async body => {
      const raw = JSON.stringify(body), event = roundEvent(raw);
      if (event?.source === "delegation") {
        if (++calls === 1) {
          await ask.promise;
          return reply({ name: "ask-user", input: { purpose: "information", why: "配送到哪个地区？" } });
        }
        await finish.promise;
        return reply(undefined, raw.includes("华东") && raw.includes("answeredBy") ? conclusion : "需要补充配送范围。");
      }
      if (event?.source === "handback") {
        const item = roundMaterial(raw, "handed-back")?.results[0];
        if (item?.information && !supplied) {
          supplied = true;
          return reply({ name: "follow-up-delegated-work", input: { work_id: item.work_id, pending_id: item.information.pending_id, facts: ["华东"] } });
        }
        return reply(undefined, item?.delegate_reply ?? "已把配送范围告诉调研任务。");
      }
      if (!raw.includes("请核对华东")) return reply(undefined, "采购对比");
      if (!assigned) {
        assigned = true;
        return reply([undefined, { name: "delegate-work", input: { title: "询价", brief: "核对两家报价和配送范围", acceptance: "比较报价" } }], opening);
      }
      return reply(undefined, raw.includes("六加七") ? "六加七等于十三。" : "正在核对两地资料。");
    });
  } });
  if (!browser) return;
  try {
    const records = openCharacters(browser.homeDirectory, "web-user");
    const member = (() => {
      try {
        const role = records.service.create({ title: "采购研究员", instructions: "核实报价和交货条件。", host_tools: null });
        const { current } = records.service.roles.addMember(browser.projectId!, role.character_id);
        records.service.roles.setDefault(browser.projectId!, { layer: "project", selection: { kind: "project", member_id: current.member_id } });
        return current;
      } finally { records.close(); }
    })();
    await browser.setViewport(1440, 960);
    await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/" + browser.projectId + "/" }, browser.sessionId));
    await browser.waitFor("document.querySelector('[data-assistant-composer] [data-composer-add]')?.checkVisibility()", 20_000);
    await putInput(browser, "请核对华东两家供应商的报价和配送范围");
    const send = "[data-assistant-composer] [data-composer-send]", thread = "document.querySelector('[data-assistant-thread]')";
    await browser.click(send);
    await browser.waitFor(`${thread}.innerText.includes('${opening}')`);
    const id = await browser.evaluate<string>(CURRENT_WORK);
    assert.ok(id);
    const started = await waitWork(browser, id, view => view.work.state === "completed" && view.delegated?.[0]?.state === "running");
    assert.deepEqual(started.rounds.at(-1)!.character?.ref, { kind: "project", member_id: member.member_id });
    await putInput(browser, "六加七是多少");
    await browser.click(send);
    await browser.waitFor(`${thread}.innerText.includes('六加七等于十三')`);
    ask.resolve();
    await browser.waitFor(`${thread}.innerText.includes('已把配送范围告诉调研任务')`, 25_000);
    assert.equal(await browser.evaluate("document.querySelectorAll('[data-assistant-thread] [data-question] textarea').length"), 0);
    finish.resolve();
    await browser.waitFor(`${thread}.innerText.includes('${conclusion}')`, 25_000);
    const done = await waitWork(browser, id, view => view.work.state === "completed" && view.delegated?.[0]?.state === "completed");
    assert.equal(calls, 2);
    assert.equal(done.rounds.length, 4);
    assert.deepEqual(done.rounds.at(-1)!.character?.ref, started.rounds.at(-1)!.character?.ref);
  } finally { ask.resolve(); finish.resolve(); }
});
