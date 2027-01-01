import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ASSISTANT_PROACTIVE_SETTING, DEFAULT_ASSISTANT_PROACTIVE } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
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
  // Longer than the two looks it takes before it speaks: it holds back for as long as there are words in the input.
  await waitFor("!!document.querySelector('style[data-suggestion-styles]')");
  await evaluate("new Promise(done => setTimeout(done, 2200))");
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

test("117-5 turned on in the settings over an open project, it looks as they are closed, and its conversation opens from what names it, in no list", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, post, behavior } = f, todo = pluginRouteBase(TODO_PLUGIN_ID).replace(/^\/api\//u, "");
  const reminder = await f.todo("志愿者提醒");
  await post(`${todo}/items/${reminder.id}`, { notes: "17:30 在南门集合。" });
  behavior.script!.push({ name: "report-round", input: { suggestions: [{ kind: "reconcile-facts", words: "提醒里还写着南门", first_step: "核对提醒", sources: [{ kind: reminder.kind, id: reminder.id, quote: "在南门集合" }] }] } }, { text: "有一处要核对。" });
  await waitFor(`!!document.querySelector('${TEXT}')`);
  // The page has asked by itself once already, and was told that it is off.
  await evaluate("new Promise(done => setTimeout(done, 2000))");
  await evaluate("document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', { detail: { href: location.origin + '/settings/proactive' } }))");
  await waitFor("document.querySelector('[data-proactive-body] [data-proactive=on]')?.checkVisibility()");
  await click("[data-proactive-body] [data-proactive=on]");
  await waitFor("document.querySelectorAll('[data-proactive-body] [data-proactive^=\"kind:\"]').length === 9");
  // No page is told its id but the one that lists what runs by itself: it is read where it is kept.
  const look = () => { const db = new DatabaseSync(join(f.homeDirectory, "home", "home.db"), { readOnly: true }); try { return (db.prepare("SELECT work_id FROM assistant_looks").get() as { work_id: string } | undefined)?.work_id; } finally { db.close(); } };
  assert.equal(look(), undefined, "while the settings are in front, the person has not come back to the project");
  await click("[data-cover-close]");
  await waitFor("document.querySelector('[data-work-state]')?.title.includes('1 条建议')");
  const id = look()!, open = (work: string) => evaluate(`document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { work_id: '${work}' } }))`);
  const about = "document.querySelector('[data-assistant-head]')?.dataset.about", panel = "document.querySelector('[data-assistant-panel]')";
  await open(id);
  await waitFor(`${about} === '${id}' && ${panel}.checkVisibility() && ${panel}.innerText.includes('有一处要核对。')`);
  await f.shot("look-opened");
  // The list is read again, and it neither closes the conversation nor shows it.
  await open("made-up");
  await waitFor("document.querySelector('[data-toast]').textContent.includes('对话已关闭')");
  assert.deepEqual(await evaluate(`[${about}, document.querySelectorAll('[data-conversation="${id}"], [data-work-id="${id}"]').length]`), [id, 0]);
});

test("117-5 the settings page turns it on, keeps each choice and stops it for the day", { timeout: 180_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, command, sessionId } = f, body = "[data-proactive-body]";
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
