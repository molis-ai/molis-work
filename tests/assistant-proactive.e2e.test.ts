import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import test from "node:test";
import { OVERVIEW_PROVIDER_ID, overviewReadAction, pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { ASSISTANT_PROACTIVE_SETTING, DEFAULT_ASSISTANT_PROACTIVE } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { passageOf, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { overviewContent, overviewThing, readOverviews, type OverviewThing } from "../horizontal/assistant/dist/assistant-overview-sources.js";
import { type KeptDraft, type LookReads, readThing } from "../horizontal/assistant/dist/assistant-proactive-looks.js";
import { readWork, sendBarrier } from "./fixtures/assistant-send-journey.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { foldConversation } from "./fixtures/workbench-bar.js";
import { openedMatters } from "./fixtures/matters-page.js";

/** What the Assistant says by itself, in a real page (117-5, docs/design/whole-product `helper-117`): it speaks up once above the input, stands under 「建议」 and is answered there. */
const UP = ".suggestion-up", GROUP = "[data-work-pop] [data-work-suggestions]", TEXT = "[data-work-line-slot] textarea";
const write = (words: string) => `(() => { const field = document.querySelector('${TEXT}'); field.value = ${JSON.stringify(words)}; field.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`;

test("117-5 a new suggestion waits for the person to stop writing, says its line once, and is skipped, taken back and started from the circle", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, post, behavior, command, sessionId, projectId, shot } = f;
  const reminder = await f.todo("志愿者提醒"), letter = await f.todo("场地来信"), todo = pluginRouteBase(TODO_PLUGIN_ID).replace(/^\/api\//u, "");
  await post(`${todo}/items/${reminder.id}`, { notes: "17:30 在南门集合。" }); await post(`${todo}/items/${letter.id}`, { notes: "入口改到东门。" });
  behavior.script!.push({ name: "report-round", input: { suggestions: [{ kind: "reconcile-facts", words: "提醒里还写着南门，场地已改到东门", first_step: "把提醒改成东门",
    sources: [{ kind: reminder.kind, id: reminder.id, quote: "在南门集合" }, { kind: letter.kind, id: letter.id, quote: "入口改到东门" }] }] } }, { text: "好的。" });
  const { values } = await evaluate<{ values: { key: string; revision: string }[] }>(`fetch("/projects/${projectId}/api/assistant/preferences").then(answer => answer.json())`);
  await post("assistant/preferences", { key: ASSISTANT_PROACTIVE_SETTING, layer: "personal", expected_revision: values.find(one => one.key === ASSISTANT_PROACTIVE_SETTING)!.revision,
    change: { set: { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true } }, request_id: randomUUID() });
  await command("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
  await f.navigate(() => command("Page.navigate", { url: `${f.origin}/projects/${projectId}/` }, sessionId));
  await waitFor(`!!document.querySelector('${TEXT}')`);
  await evaluate(write("我正在写"));

  await waitFor("document.querySelector('[data-work-state]')?.title.includes('1 条建议')");
  assert.notEqual(await evaluate("document.querySelector('[data-work-state]').dataset.state"), "wait", "nothing waits for the person because of it");
  // The timer itself is exercised with a controllable clock in the workbench test.
  await waitFor("!!document.querySelector('style[data-suggestion-styles]')");
  assert.equal(await evaluate(`document.querySelector('${TEXT}').value`), "我正在写");
  assert.equal(await evaluate(`!!document.querySelector('${UP}')`), false);
  await evaluate(write(""));
  await waitFor(`document.querySelector('${UP}')?.getAnimations().length === 0`);
  assert.equal(await evaluate(`document.querySelector('${UP} [data-suggestion-see]').innerText.replace(/\\s+/gu, ' ').trim()`), "助理建议提醒里还写着南门，场地已改到东门");
  assert.equal(await evaluate(`(() => { const up = document.querySelector('${UP}').getBoundingClientRect(), input = document.querySelector('.work-line-input').getBoundingClientRect(); return up.bottom <= input.top && up.right <= input.right + 1; })()`), true, "above the input, no wider than it");
  await shot("speaks-up");

  await click(`${UP} [data-suggestion-see]`);
  await waitFor(`document.querySelector('${GROUP} .work-stack-card[data-open] .suggestion-source') !== null && !document.querySelector('${UP}')`);
  assert.deepEqual(await evaluate(`[document.querySelector('${GROUP} h3').textContent, document.querySelector('${GROUP} .work-stack-head small').textContent, ...[...document.querySelectorAll('${GROUP} .suggestion-source')].map(one => one.innerText.replace(/\\s+/gu, ' ').trim())]`),
    ["建议", "信息不一致", "志愿者提醒 「在南门集合」", "场地来信 「入口改到东门」"]);
  await shot("suggestion-open");
  await click(`${GROUP} [data-suggestion=skip]`);
  await waitFor(`!!document.querySelector('${GROUP} [data-suggestion-undo]') && !document.querySelector('${GROUP} .work-stack-card')`);
  await shot("suggestion-dismissed");
  // Put off until tomorrow, beside the undo; taken back, it stands again.
  await click(`${GROUP} [data-suggestion-later]`);
  await waitFor(`!document.querySelector('${GROUP} [data-suggestion-later]') && document.querySelector('${GROUP} [data-suggestion-done]')?.innerText.includes('明天重新核对后再提醒')`);
  await shot("suggestion-put-off");
  await click(`${GROUP} [data-suggestion-undo]`);
  await waitFor(`!!document.querySelector('${GROUP} .work-stack-card') && !document.querySelector('${GROUP} [data-suggestion-undo]')`);

  behavior.script!.push({ text: "提醒已改成东门。" });
  if (!await evaluate(`!!document.querySelector('${GROUP} [data-suggestion=start]')`)) await click(`${GROUP} .work-stack-head`);
  await waitFor(`!!document.querySelector('${GROUP} [data-suggestion=start]')`);
  await click(`${GROUP} [data-suggestion=start]`);
  await waitFor("!document.querySelector('[data-assistant-panel]').hidden && document.querySelector('[data-assistant-panel]').innerText.includes('提醒已改成东门。')");
  assert.ok(await evaluate("document.querySelector('[data-assistant-panel]').innerText.includes('从建议开始')"), "the conversation says where it began");
  assert.equal(await evaluate("document.querySelector('[data-work-pop]').hidden"), true);
  await waitFor("!document.querySelector('[data-work-state]').title.includes('条建议')");
});

test("117-5 reopening a bound suggestion before refresh and receiving its late receipt in place both offer only the original conversation", { timeout: 150_000 }, async t => {
  const f = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["pages"] });
  if (!f) return;
  const { databasePath, localHost, command, sessionId, evaluate, waitFor, click } = f, projectId = f.projectId!;
  const ref = molisWorkHostProjectReference({ databasePath, projectId }), client = typedActionClient(localHost!.actionClient(ref)), me = await localHost!.localPersonContext(ref);
  const { document } = await client.invoke(me, pagesActions.create, { title: "提醒", markdown: "在南门集合。" });
  const { skills } = await client.invoke(me, skillCatalogActions.list, { applies_to: "assistant" }), skill = skills.find(s => s.ref.skill_id === "reconcile-facts")!;
  const store = localHost!.assistantStore!(), actor = me.actor_id, gate = store.proactiveGate(actor, () => "Asia/Shanghai");
  const on = { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true, speak_up: false };
  store.preferences.set(actor, "proactive", JSON.stringify(on));
  const answer = await gate.begin({ project_id: projectId, preference: on, opened: true, from: "2026-01-01T00:00:00.000Z", skills: true, held_until: null, changes: async () => null, glance: async () => null });
  assert.ok("look" in answer);
  const quote = "在南门集合。";
  const [one] = gate.keep(answer.look.look_id, [{ kind: { skill: skill.ref, name: skill.name }, words: "核对入口", first_step: "核对集合地点", occasions: [],
    sources: [{ subject: { kind: "pages_document", id: document.id }, title: "提醒", passage: passageOf(quote, { quote, mark: quote }) }] }], on);
  gate.end(answer.look.look_id, "done");
  const { work_id } = store.create({ actor_id: actor, title: "原对话", origin: null, scope: projectId, project_ref: ref });
  await f.navigate(() => command("Page.navigate", { url: f.origin + "/projects/" + projectId + "/" }, sessionId));
  const circle = "[data-work-state]", start = `${GROUP} [data-suggestion=start]`, about = "document.querySelector('[data-assistant-head]')?.dataset.about";
  await waitFor(`document.querySelector('${circle}')?.title.includes('1 条建议')`);
  await click(circle);
  await waitFor(`document.querySelector('${GROUP} .work-stack-head')?.checkVisibility()`);
  await click(`${GROUP} .work-stack-head`);
  await waitFor(`document.querySelector('${GROUP} .suggestion-source')?.checkVisibility()`);
  // Another window bound it after the list was read. Hold the refresh so the immediate reopen must use the answer to Start.
  const request = "suggestion-" + one!.suggestion_id, barrier = await sendBarrier(f, [{ urlPattern: "*/api/assistant/proactive*", requestStage: "Response" }], "GET");
  try {
    store.requests.claimRequest(actor, request);
    store.requests.bindWork(actor, request, work_id);
    await click(start);
    await waitFor(`${about} === '${work_id}' && document.querySelector('[data-assistant-panel]').checkVisibility()`);
    await foldConversation(f);
    await click(circle);
    await waitFor(`document.querySelector('${start}')?.checkVisibility()`);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('${GROUP} [data-suggestion]'), b => b.innerText.trim())`), ["回到原对话"]);
    assert.ok(await evaluate(`!!document.querySelector('${GROUP} .suggestion-note')`));
    await barrier.release(await barrier.next());
  } finally { await barrier.close(); }
  const { work } = await readWork(f, work_id);
  store.requests.finishRequest(actor, request, { work, outcome: "started" });
  await evaluate("document.dispatchEvent(new Event('molis-work:attention'))");
  await waitFor(`document.querySelector('${start}')?.checkVisibility() && !document.querySelector('${GROUP} .suggestion-note')`);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('${GROUP} [data-suggestion]'), b => b.innerText.trim())`), ["回到原对话"]);
  await click(start);
  await waitFor(`${about} === '${work_id}' && document.querySelector('[data-assistant-panel]').checkVisibility()`);
  assert.equal(gate.suggestion(projectId, one!.suggestion_id)!.answer, "started");
  assert.deepEqual(store.list(actor).map(w => w.work_id), [work_id]);
});

test("117-5 turned on in the settings over an open project, it looks as they are closed, and its conversation opens from what names it, in no list", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t, ["schedule"]);
  if (!f) return;
  const { evaluate, waitFor, click, post, behavior, command, sessionId, projectId } = f, todo = pluginRouteBase(TODO_PLUGIN_ID).replace(/^\/api\//u, "");
  const reminder = await f.todo("志愿者提醒");
  await post(`${todo}/items/${reminder.id}`, { notes: "17:30 在南门集合。" });
  behavior.script!.push({ name: "report-round", input: { suggestions: [{ kind: "reconcile-facts", words: "提醒里还写着南门", first_step: "核对提醒", sources: [{ kind: reminder.kind, id: reminder.id, quote: "在南门集合" }] }] } }, { text: "有一处要核对。" });
  await waitFor(`!!document.querySelector('${TEXT}')`);
  // The page has asked by itself once already, and was told that it is off.
  await waitFor("performance.getEntriesByType('resource').some(e => new URL(e.name).pathname.endsWith('/api/assistant/proactive/arrive') && e.responseStatus === 200)");
  await evaluate("document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', { detail: { href: location.origin + '/settings/proactive' } }))");
  await waitFor("document.querySelector('[data-proactive-body] [data-proactive=on]')?.checkVisibility()");
  await click("[data-proactive-body] [data-proactive=on]");
  await waitFor("document.querySelectorAll('[data-proactive-body] [data-proactive^=\"kind:\"]').length === 9");
  assert.equal(await evaluate("fetch('/api/assistant/proactive/status').then(r => r.json()).then(s => s.today.projects)"), 0,
    "while the settings are in front, the person has not come back to the project");
  await click("[data-cover-close]");
  await waitFor("document.querySelector('[data-work-state]')?.title.includes('1 条建议')");
  const schedule = builtinPluginUuid("schedule"), frame = await pluginFrameBrowser(t, f, schedule);
  await f.navigate(() => command("Page.navigate", { url: `${f.origin}/projects/${projectId}/?openPlugin=${schedule}` }, sessionId));
  await f.surfaceReady(schedule);
  const row = '[data-schedule-row$=":proactive"]';
  await frame.waitFor(`document.querySelector('${row}')?.checkVisibility()`, 20_000);
  await frame.click(row);
  await frame.waitFor("document.querySelector('[data-schedule-act=there]')?.checkVisibility()");
  await frame.click("[data-schedule-act=there]");
  const about = "document.querySelector('[data-assistant-head]')?.dataset.about", panel = "document.querySelector('[data-assistant-panel]')";
  await waitFor(`${about} && ${panel}.checkVisibility() && ${panel}.innerText.includes('有一处要核对。')`);
  const id = await evaluate<string>(about);
  assert.equal(await evaluate(`fetch('/projects/${projectId}/api/assistant/works/${id}').then(r => r.json()).then(s => s.work.unlisted)`), true);
  await f.shot("look-opened");
  // The list is read again, and it neither closes the conversation nor shows it.
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: 'made-up' } }))");
  await waitFor("document.querySelector('[data-toast]').textContent.includes('对话已关闭')");
  assert.deepEqual(await evaluate(`[${about}, document.querySelectorAll('[data-conversation="${id}"], [data-work-id="${id}"]').length]`), [id, 0]);
});

test("117-5 the settings page turns it on, keeps each choice and stops it for the day", { timeout: 180_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, command, sessionId } = f, body = "[data-proactive-body]";
  for (const language of ["en", "ja", "zh"]) {
    await f.setViewport(390, 844);
    await f.navigate(() => command("Page.navigate", { url: `${f.origin}/locale?lang=${language}&next=%2Fsettings%2Fproactive` }, sessionId));
    await waitFor(`document.querySelector('${body} [data-proactive=on]')?.checkVisibility()`);
    const readable = await evaluate(`(() => {
      const button = document.querySelector('${body} [data-proactive=on]'), promises = document.querySelector('${body} .proactive-promises');
      const a = promises.getBoundingClientRect(), b = button.getBoundingClientRect();
      return document.documentElement.lang.startsWith('${language}') && promises.checkVisibility() && a.bottom <= b.top &&
        a.left >= 0 && a.right <= innerWidth && promises.scrollWidth <= promises.clientWidth + 1 && b.left >= 0 && b.right <= innerWidth;
    })()`);
    assert.equal(readable, true, language);
    await f.shot(`settings-off-${language}-narrow`);
  }
  await f.setViewport(1280, 860);
  await f.navigate(() => command("Page.navigate", { url: `${f.origin}/settings/proactive` }, sessionId));
  await waitFor(`!!document.querySelector('${body} [data-proactive=on]')`);
  await f.shot("settings-off");
  await click(`${body} [data-proactive=on]`);
  await waitFor(`document.querySelectorAll('${body} [data-proactive^="kind:"]').length === 9`);
  await f.shot("settings-on");
  await evaluate(`document.querySelector('${body} [data-proactive="kind:0"]').click()`);
  await waitFor(`document.querySelector('${body} [data-proactive="kind:0"]')?.checked === false`);
  await evaluate(`document.querySelector('${body} [data-proactive=pause]').click()`);
  await waitFor(`!!document.querySelector('${body} [data-proactive=resume]')`);
  const said = `document.querySelector('${body} [data-proactive=off]').closest('.mw-settings-section').innerText`, stopped = await evaluate(said);
  const kept = await evaluate<{ paused_until: string; kinds: { on: boolean }[] }>("fetch('/api/assistant/proactive/status').then(answer => answer.json())");
  assert.deepEqual([kept.kinds.filter(one => !one.on).length, Date.parse(kept.paused_until) > Date.now()], [1, true]);
  await evaluate(`document.querySelector('${body} [data-proactive=resume]').click()`);
  await waitFor(`!!document.querySelector('${body} [data-proactive=pause]')`);
  assert.notEqual(await evaluate(said), stopped, "stopped for the day, it does not say that opening a project begins it");
});

test("117-7 one back from yesterday and one that reminds of what was started say so, lead where they belong, and fit in every language and width", { timeout: 240_000 }, async t => {
  let home = "";
  const f = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["pages", "todo"], prepareHome: directory => { home = directory; } });
  if (!f) return;
  const { databasePath, localHost, command, sessionId, evaluate, waitFor, click } = f, projectId = f.projectId!;
  const ref = molisWorkHostProjectReference({ databasePath, projectId }), client = typedActionClient(localHost!.actionClient(ref)), me = await localHost!.localPersonContext(ref), actor = me.actor_id;
  const { document } = await client.invoke(me, pagesActions.create, { title: "志愿者提醒", markdown: "17:30 在南门集合。" });
  const { skills } = await client.invoke(me, skillCatalogActions.list, { applies_to: "assistant" }), of = (id: string) => { const { ref: skill, name } = skills.find(s => s.ref.skill_id === id)!; return { skill, name }; };
  const store = localHost!.assistantStore!(), gate = store.proactiveGate(actor, () => Intl.DateTimeFormat().resolvedOptions().timeZone), on = { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true, speak_up: false, daily_suggestions: 10 };
  store.preferences.set(actor, "proactive", JSON.stringify(on));
  const answer = await gate.begin({ project_id: projectId, preference: on, opened: true, from: "2026-01-01T00:00:00.000Z", skills: true, held_until: null, changes: async () => null, glance: async () => null });
  assert.ok("look" in answer);
  const quote = "在南门集合", source = { subject: { kind: "pages_document", id: document.id }, title: "志愿者提醒", passage: passageOf("17:30 在南门集合。", { quote, mark: quote })! };
  const [begun, put_off] = gate.keep(answer.look.look_id, [{ kind: of("follow-up-waiting"), words: "场地还没确认桌椅数量", first_step: "写信去问", occasions: [], sources: [source] },
    { kind: of("reconcile-facts"), words: "提醒里还写着南门，场地已改到东门", first_step: "把提醒改成东门", occasions: [], sources: [source] }], on);
  const { work_id } = store.create({ actor_id: actor, title: "确认桌椅数量", origin: null, scope: projectId, project_ref: ref });
  store.requests.claimRequest(actor, "suggestion-" + begun!.suggestion_id); store.requests.bindWork(actor, "suggestion-" + begun!.suggestion_id, work_id); gate.answer(begun!.suggestion_id, "started");
  const [reminder] = gate.keep(answer.look.look_id, [{ kind: of("follow-up-waiting"), words: "桌椅数量问了场地两天还没回，印刷厂明天定稿", first_step: "-", occasions: [], sources: [], unfinished: { suggestion_id: begun!.suggestion_id, work_id, state: "open" } }], on);
  gate.end(answer.look.look_id, "done"); gate.putOff(put_off!.suggestion_id);
  const db = new DatabaseSync(join(home, "home", "home.db")); db.exec("PRAGMA busy_timeout=5000");
  // Its day came yesterday, by any clock the Host may go by.
  db.prepare("UPDATE assistant_suggestions SET back_on=? WHERE suggestion_id=?").run(new Date(Date.now() - 36 * 3_600_000).toISOString().slice(0, 10), put_off!.suggestion_id); db.close();
  const shot = async (name: string) => { if (!process.env.MATTERS_SHOTS) return; await mkdir(process.env.MATTERS_SHOTS, { recursive: true }); await writeFile(join(process.env.MATTERS_SHOTS, name + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64")); };
  const circle = "[data-work-state]";
  for (const [language, width, theme] of [["en", 390, "dark"], ["ja", 390, "light"], ["en", 1280, "light"], ["ja", 1280, "dark"], ["zh", 390, "light"], ["zh", 1280, "light"]] as const) {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await f.setViewport(width, 860);
    await f.navigate(() => command("Page.navigate", { url: `${f.origin}/locale?lang=${language}&next=%2Fprojects%2F${projectId}%2F` }, sessionId));
    await waitFor(`!!document.querySelector('${circle}')`);
    await waitFor("document.querySelector('style[data-suggestion-styles]') !== null || performance.getEntriesByType('resource').some(e => new URL(e.name).pathname.endsWith('/api/assistant/proactive') && e.responseStatus === 200)");
    await click(circle);
    await waitFor(`document.querySelectorAll('${GROUP} .work-stack-head').length === 2`);
    for (const at of [0, 1]) {
      await evaluate(`(() => { const heads = document.querySelectorAll('${GROUP} .work-stack-head'), one = heads[${at}]; if (!one.closest('.work-stack-card')?.hasAttribute('data-open')) one.click(); })()`);
      await waitFor(`document.querySelectorAll('${GROUP} .work-stack-card')[${at}]?.hasAttribute('data-open') && !!document.querySelectorAll('${GROUP} .work-stack-card')[${at}].querySelector('footer button')`);
      assert.equal(await evaluate(`(() => { const pop = document.querySelector('[data-work-pop]').getBoundingClientRect(); return [...document.querySelectorAll('${GROUP} footer button, ${GROUP} .suggestion-note')].every(one => { const box = one.getBoundingClientRect(); return !box.width || box.left >= pop.left && box.right <= pop.right + 1; }); })()`), true, `${language} ${width}`);
      await shot(`117-7-${at ? "reminder" : "back"}-${language}-${width}-${theme}`);
    }
  }
  // By keyboard the person stays at the one they answered, and what came of it is read with the button.
  const press = async (selector: string) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, sessionId);
  };
  const here = (what: string, said: string) => waitFor(`document.activeElement.matches('${GROUP} ${what}') && document.getElementById(document.activeElement.getAttribute('aria-describedby'))?.innerText === ${JSON.stringify(said)}`);
  const first = "document.querySelectorAll('" + GROUP + " .work-stack-head')[0]";
  await evaluate(`(() => { const one = ${first}; if (!one.closest('.work-stack-card').hasAttribute('data-open')) one.click(); })()`);
  await waitFor(`${first}.closest('.work-stack-card').hasAttribute('data-open') && !!document.querySelector('${GROUP} [data-suggestion="skip"]')`);
  await press(`${GROUP} [data-suggestion="skip"]`); await here("[data-suggestion-later]", "已忽略，有变化时再提醒");
  await evaluate("(() => { const own = window.fetch; window.fetch = (...of) => { if (!String(of[0]?.url ?? of[0]).includes('/proactive/change')) return own(...of); window.fetch = own; window.changeCut = true; return Promise.reject(new TypeError('offline')); }; })()");
  await press(`${GROUP} [data-suggestion-later]`); await waitFor(`window.changeCut && document.activeElement.matches('${GROUP} [data-suggestion-later]:not([aria-disabled])')`); // It did not go through, and may be pressed again.
  await press(`${GROUP} [data-suggestion-later]`); await here("[data-suggestion-undo]", "明天重新核对后再提醒");
  await press(`${GROUP} [data-suggestion-undo]`); await waitFor(`document.activeElement === ${first} && document.activeElement.innerText.includes('提醒里还写着南门')`);
  await evaluate(`document.querySelectorAll('${GROUP} .work-stack-head')[1].click()`); await waitFor(`!!document.querySelector('${GROUP} .work-stack-card[data-open] .suggestion-note')`);
  const notes = await evaluate<string[]>(`[...document.querySelectorAll('${GROUP} .suggestion-note')].map(one => one.innerText.trim())`);
  assert.ok(notes.some(words => words.startsWith("你之前选择了明天再说")) || notes.some(words => words.includes("还没有完成")), notes.join(" / "));
  await evaluate(`[...document.querySelectorAll('${GROUP} footer button')].find(one => one.innerText.trim() === '回到原对话').click()`);
  await waitFor(`document.querySelector('[data-assistant-head]')?.dataset.about === '${work_id}' && document.querySelector('[data-assistant-panel]').checkVisibility()`);
  assert.deepEqual([gate.suggestion(projectId, reminder!.suggestion_id)!.answer, store.list(actor).map(one => one.work_id)], ["started", [work_id]], "no second conversation is opened");
  assert.deepEqual(await evaluate(`molisWorkRequest('/projects/${projectId}/api/assistant/proactive/start', { method: 'POST', body: { suggestion_id: '${reminder!.suggestion_id}' } })`), { state: "started", work_id }, "pressed in another window as well, it leads to the same one");
  store.discard(actor, work_id);
  assert.deepEqual(await evaluate(`molisWorkRequest('/projects/${projectId}/api/assistant/proactive/start', { method: 'POST', body: { suggestion_id: '${reminder!.suggestion_id}' } })`), { state: "gone" }, "deleted since, there is none to lead to");
  // The settings say what came of the look, project by project.
  for (const [language, width] of [["en", 390], ["zh", 1280]] as const) {
    await f.setViewport(width, 860);
    await f.navigate(() => command("Page.navigate", { url: `${f.origin}/locale?lang=${language}&next=%2Fsettings%2Fproactive` }, sessionId));
    await waitFor("document.querySelectorAll('.proactive-places>span').length === 1");
    assert.equal(await evaluate("(() => { const row = document.querySelector('.proactive-places'), box = row.getBoundingClientRect(); return row.scrollWidth <= row.clientWidth + 1 && box.right <= innerWidth; })()"), true, language);
    await shot(`117-7-settings-${language}-${width}`);
  }
  // In the personal space it rests on what stands in this project's overview, and leads there.
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const { item } = await client.invoke(me, { capability_id: "todo.items.create" } as never, { title: "布置放映场地", due_date: day, due_time: "17:00", request_id: randomUUID() } as never) as { item: { id: string } };
  const home_reads = { discover: async () => [], invoke: async (_reference: unknown, input: unknown) => await localHost!.homeActionClient().invoke({ ...me, project_id: null } as never, { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID } as never, input as never) } as unknown as LookReads;
  let row: OverviewThing | undefined;
  for (const until = Date.now() + 15_000; !row && Date.now() < until;) row = overviewThing((await readOverviews(home_reads)).things, { kind: "task", id: item.id });
  assert.ok(row, "the overview has it");
  const again = await gate.begin({ project_id: PERSONAL_SPACE_PROJECT_ID, preference: on, opened: true, from: "2026-01-01T00:00:00.000Z", skills: true, held_until: null, changes: async () => null, glance: async () => null });
  assert.ok("look" in again);
  const said = overviewContent(row);
  gate.keep(again.look.look_id, [{ kind: of("look-ahead"), words: "布置场地和校庆彩排撞在同一个时间", first_step: "核对能不能改期", occasions: [], sources: [{ subject: { kind: "task", id: item.id }, title: row.title, space: projectId, passage: passageOf(said, { quote: said, mark: said })! }] }], on);
  gate.end(again.look.look_id, "done");
  for (const [language, width] of [["en", 390], ["zh", 1280]] as const) {
    await f.setViewport(width, 860);
    await f.navigate(() => command("Page.navigate", { url: `${f.origin}/locale?lang=${language}&next=%2Fprojects%2F${PERSONAL_SPACE_PROJECT_ID}%2F` }, sessionId));
    await waitFor(`!!document.querySelector('${circle}')`);
    await waitFor("performance.getEntriesByType('resource').some(e => new URL(e.name).pathname.endsWith('/api/assistant/proactive') && e.responseStatus === 200)");
    await click(circle);
    await waitFor(`document.querySelectorAll('${GROUP} .work-stack-head').length === 1`);
    await evaluate(`(() => { const one = document.querySelector('${GROUP} .work-stack-head'); if (!one.closest('.work-stack-card')?.hasAttribute('data-open')) one.click(); })()`);
    await waitFor(`!!document.querySelector('${GROUP} .suggestion-source')`);
    await shot(`117-7-elsewhere-${language}-${width}`);
  }
  assert.match(await evaluate<string>(`document.querySelector('${GROUP} .suggestion-source').innerText`), /布置放映场地[\s\S]*17:00/);
  await click(`${GROUP} .suggestion-source`);
  await waitFor(`location.pathname.startsWith('/projects/${projectId}')`);
});

test("117-8 a draft arrives under the open suggestion without moving its buttons, is read, copied and carried on from there, and fits in every language and width", { timeout: 300_000 }, async t => {
  const f = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["pages", "todo"] });
  if (!f) return;
  const { databasePath, localHost, command, sessionId, evaluate, waitFor, click } = f, projectId = f.projectId!;
  const ref = molisWorkHostProjectReference({ databasePath, projectId }), client = typedActionClient(localHost!.actionClient(ref)), me = await localHost!.localPersonContext(ref), actor = me.actor_id;
  const page = async (title: string, markdown: string) => (await client.invoke(me, pagesActions.create, { title, markdown })).document;
  const notes = await page("上周例会记录", "下次先定入口和候补。"), people = await page("志愿者名单", "一共 18 人。");
  const { skills } = await client.invoke(me, skillCatalogActions.list, { applies_to: "assistant" }), of = (id: string) => { const { ref: skill, name } = skills.find(s => s.ref.skill_id === id)!; return { skill, name }; };
  const store = localHost!.assistantStore!(), gate = store.proactiveGate(actor, () => Intl.DateTimeFormat().resolvedOptions().timeZone), on = { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true, speak_up: false, daily_suggestions: 10 };
  store.preferences.set(actor, "proactive", JSON.stringify(on));
  const answer = await gate.begin({ project_id: projectId, preference: on, opened: true, from: "2026-01-01T00:00:00.000Z", skills: true, held_until: null, changes: async () => null, glance: async () => null });
  assert.ok("look" in answer);
  // It never comes to a round, so the page does not find it over while it writes.
  const { look_id } = answer.look;
  store.create({ actor_id: actor, title: "看一遍", origin: null, scope: projectId, project_ref: ref, look: { look_id } });
  const raw = localHost!.actionClient(ref), reads = { discover: () => raw.discover(me), invoke: (reference: never, input: unknown) => raw.invoke(me, reference, input) } as unknown as LookReads, views = await reads.discover();
  const from = async ({ id, title }: { id: string; title: string }): Promise<KeptDraft["sources"][number]> => { const subject = { kind: "pages_document", id }, now = await readThing(reads, views, projectId, subject); assert.ok(now && now !== "gone"); return { subject, title, digest: sha256Json(now.content) }; };
  const quote = "下次先定入口和候补", source = { subject: { kind: "pages_document", id: notes.id }, title: notes.title, passage: passageOf(quote + "。", { quote, mark: quote })! };
  const [agenda, sheet] = gate.keep(look_id, [{ kind: of("prepare-ahead"), words: "周三 10:00 例会，议程还没写", first_step: "起草议程", occasions: [], sources: [source] },
    { kind: of("prepare-ahead"), words: "明天 14:00 走位，签到表还没有", first_step: "起草签到表", occasions: [], sources: [source] }], on);
  const write = async (one: { suggestion_id: string }, title: string, text: string, missing: string[], of: { id: string; title: string }[]) => { const sources = await Promise.all(of.map(from)); assert.ok(gate.keepDraft(look_id, one.suggestion_id, { title, text, missing, next_step: "放进周三的例会", sources } satisfies KeptDraft, on)); attentionChanged(projectId); };
  await write(sheet!, "走位签到表", "| 姓名 | 签名 |\n| --- | --- |\n" + Array.from({ length: 24 }, (_, n) => `| 志愿者 ${n + 1} | |`).join("\n"), [], [people]);
  const shot = async (name: string) => { if (!process.env.MATTERS_SHOTS) return; await mkdir(process.env.MATTERS_SHOTS, { recursive: true }); await writeFile(join(process.env.MATTERS_SHOTS, name + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64")); };
  const circle = "[data-work-state]", card = (at: number) => `document.querySelectorAll('${GROUP} .work-stack-card')[${at}]`, openCard = async (at: number) => {
    await evaluate(`(() => { const one = ${card(at)}; if (!one.hasAttribute('data-open')) one.querySelector('.work-stack-head').click(); })()`);
    await waitFor(`${card(at)}?.hasAttribute('data-open') && !!${card(at)}.querySelector('footer button')`);
  };
  const visit = async (language: string, width: number, theme: string) => {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "no-preference" }] }, sessionId);
    await f.setViewport(width, 860);
    await f.navigate(() => command("Page.navigate", { url: `${f.origin}/locale?lang=${language}&next=%2Fprojects%2F${projectId}%2F` }, sessionId));
    await waitFor(`!!document.querySelector('${circle}')`);
    await waitFor("document.querySelector('style[data-suggestion-styles]') !== null || performance.getEntriesByType('resource').some(e => new URL(e.name).pathname.endsWith('/api/assistant/proactive') && e.responseStatus === 200)");
    await click(circle);
    await waitFor(`document.querySelectorAll('${GROUP} .work-stack-head').length === 2`);
  };
  await visit("zh", 1280, "light");
  await openCard(0);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${GROUP} .work-stack-head small')].map(one => one.textContent)`), ["提前准备", "有草稿"]);
  await waitFor("document.querySelector('[data-work-pop]').getAnimations().length === 0");
  // Each frame is watched from before the draft is written until well after it stands.
  await evaluate(`(() => { const tops = window.tops = []; const look = () => { const at = document.querySelector('${GROUP} .work-stack-card[data-open] [data-suggestion=start]'); if (at) tops.push(Math.round(at.getBoundingClientRect().top)); requestAnimationFrame(look); }; look(); })()`);
  await write(agenda!, "周三例会议程", "1. 入口改到东门\n2. 夜场快报满", ["11 月预算，项目里没找到"], [people]);
  await waitFor(`!!${card(0)}.querySelector('[data-suggestion-draft]')`);
  await new Promise(resolve => setTimeout(resolve, 700));
  const tops = await evaluate<number[]>("window.tops");
  assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `the button under the pointer stays: ${Math.min(...tops)} to ${Math.max(...tops)}`);
  await shot("117-8-closed-zh-1280-light");
  await waitFor(`${card(0)}.innerText.includes('还缺 1 项')`);
  assert.equal(await evaluate(`${card(0)}.querySelector('.suggestion-draft-fold').inert`), true);
  await evaluate(`${card(0)}.querySelector('[data-suggestion=draft]').focus()`);
  for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, sessionId);
  await waitFor(`${card(0)}.querySelectorAll('[data-suggestion-draft-text] li').length === 2`);
  assert.deepEqual(await evaluate(`[document.activeElement.dataset.suggestion, document.activeElement.ariaExpanded]`), ["draft", "true"]);
  await waitFor(`${card(0)}.innerText.includes('11 月预算，项目里没找到')`);
  await command("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: f.origin });
  await click(`${GROUP} .work-stack-card[data-open] [data-suggestion=copy]`);
  await waitFor(`${card(0)}.querySelector('[data-suggestion=copy]').dataset.copy === 'done'`);
  await shot("117-8-open-zh-1280-light");
  // What it was written from says something else: the card says so in its place, and what the person opened stays open.
  await client.invoke(me, pagesActions.update, { id: people.id, markdown: "一共 19 人。" });
  attentionChanged(projectId);
  await evaluate(`document.querySelector('${circle}').click()`); await waitFor("document.querySelector('[data-work-pop]').hidden"); await click(circle);
  await waitFor(`document.querySelectorAll('${GROUP} .work-stack-head').length === 2`); await openCard(0);
  await waitFor(`${card(0)}.innerText.includes('写好以后，「志愿者名单」又改过')`);
  for (const until = Date.now() + 10_000; !gate.suggestions(projectId).every(one => one.seen_at);) { assert.ok(Date.now() < until, "both stood in the open list"); await new Promise(resolve => setTimeout(resolve, 50)); }
  // A correction shows the old wording struck through above the new, and only the new one is copied.
  await write(agenda!, "提醒要改的一处", "~~17:30 在南门集合。~~\n\n17:30 在东门集合。", [], [people]);
  await waitFor(`${card(0)}.innerText.includes('提醒要改的一处')`);
  await evaluate(`(() => { const head = ${card(0)}.querySelector('[data-suggestion=draft]'); if (head.ariaExpanded !== 'true') head.click(); })()`);
  await waitFor(`${card(0)}.querySelector('[data-suggestion-draft-text] del')?.textContent.includes('南门')`);
  await evaluate(`(() => { window.reallyCopy = window.molisCopy; window.molisCopy = (button, text) => { window.copied = text; return Promise.resolve(true); }; })()`);
  await click(`${GROUP} .work-stack-card[data-open] [data-suggestion=copy]`);
  assert.equal(await evaluate("window.copied"), "17:30 在东门集合。");
  await evaluate("window.molisCopy = window.reallyCopy");
  await write(agenda!, "周三例会议程", "1. 入口改到东门\n2. 夜场快报满", ["11 月预算，项目里没找到"], [people]);
  await client.invoke(me, pagesActions.update, { id: people.id, markdown: "一共 20 人。" });

  for (const [language, width, theme] of [["en", 390, "dark"], ["ja", 390, "light"], ["en", 1280, "light"], ["ja", 1280, "dark"], ["zh", 390, "light"]] as const) {
    await visit(language, width, theme);
    for (const at of [0, 1]) {
      await openCard(at);
      await evaluate(`(() => { const head = ${card(at)}.querySelector('[data-suggestion=draft]'); if (head.ariaExpanded !== 'true') head.click(); })()`);
      await waitFor(`!!${card(at)}.querySelector('[data-suggestion-draft-text] :is(li, td)')`);
      await new Promise(resolve => setTimeout(resolve, 450));
      assert.equal(await evaluate(`(() => { const pop = document.querySelector('[data-work-pop]').getBoundingClientRect(); return [...${card(at)}.querySelectorAll('footer button, .suggestion-draft, .suggestion-draft-head, [data-suggestion-draft-text], .suggestion-note')].every(one => { const box = one.getBoundingClientRect(); return !box.width || box.left >= pop.left && box.right <= pop.right + 1; }); })()`), true, `${language} ${width} ${at}`);
      // A long one is read by scrolling the list, with the way on always in sight.
      assert.equal(await evaluate(`(() => { const pop = document.querySelector('[data-work-pop]'); ${card(at)}.querySelector('.suggestion-draft-head').scrollIntoView({ block: 'start' }); const view = pop.getBoundingClientRect(), box = ${card(at)}.querySelector('[data-suggestion=start]').getBoundingClientRect(); return box.top >= view.top && box.bottom <= view.bottom + 1; })()`), true, `${language} ${width} ${at}: Start stays in sight`);
      await shot(`117-8-${at ? "long" : "changed"}-${language}-${width}-${theme}`);
    }
  }
});
