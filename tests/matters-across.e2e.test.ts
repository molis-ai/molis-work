import assert from "node:assert/strict";
import test from "node:test";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { addProjectPlugin, createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { FACE, FRONT, KEPT_IN, LINK, type MatterThing, openedMatters, SCENE } from "./fixtures/matters-page.js";
import { foldConversation } from "./fixtures/workbench-bar.js";

/**
 * Matters of two projects that need the same thing at the same time (122-3 ⑥, specs/work-mainline/contract-design.md §14), on the personal space's page:
 * run by the real Host with a scripted model. They are read when the person presses for it, drawn between their two rows, and dealt with in their projects.
 */
const BUSY = "布置期间使用投影仪，周六 14:00–18:00。", NEEDS = "周六 15:00–16:00 在船库二楼开会，需要投影仪。", WORDS = "投影仪的使用时间重叠";
const CHECK = `document.querySelector('${FACE} .mt-check')?.textContent.replace(/\\d{2}:\\d{2}/u, 'HH:MM')`;

test("122-3 matters of two joined projects: checked when the person presses, drawn between them in the personal space, looked at side by side and dealt with in the project", { timeout: 240_000 }, async t => {
  const f = await openedMatters(t);
  if (!f) return;
  const { evaluate, waitFor, click, said, shot, web, origin, navigate, command, sessionId, behavior, projectId } = f, todo = builtinPluginUuid("todo");
  assert.ok(projectId);
  const boat = await createProject(web, "船库改建"), print = await createProject(web, "印刷厂对接"), day = projectId;
  await addProjectPlugin(web, boat.project_id, todo);
  const at = <T>(project: string, path: string, body: object = {}) => web.post<T>(`/projects/${project}/api/${path}`, body), notes = (project: string, thing: MatterThing, text: string) => at(project, `${pluginRouteBase(TODO_PLUGIN_ID).replace(/^\/api\//u, "")}/items/${thing.id}`, { notes: text });
  const made = async (project: string, name: string) => (await at<{ item: { item_id: string; source: MatterThing } }>(project, "mainline/items/create", { create_as: { kind: "todo_item", name }, request_id: name })).item;
  // One is a matter with a thing in it that nobody is on; the other is a to-do with a day.
  const screen = await f.matter("布置放映区"), list = await f.todo("放映区布置清单"); await notes(day, list, BUSY); await at(day, "mainline/holds/bind", { subject: list, target: { kind: "work_item", id: screen } });
  const meeting = await made(boat.project_id, "召开验收会"); await notes(boat.project_id, meeting.source, NEEDS);
  await at("personal", "mainline/items/create", { name: "整理开放日发言稿" });
  const { projects } = await web.post<{ projects: { project_id: string; display_name: string }[] }>("/api/settings/personal/cross-space", {}), own = projects.find(one => one.project_id === day)!.display_name;
  for (const project of [day, boat.project_id, print.project_id]) await web.post("/api/settings/personal/cross-space", { join: project });
  const relations = async () => (await at<RelationsFindResult>("personal", "mainline/relations/find", { across: true })).across!, front = () => evaluate<{ names: string[]; on: string; about: string[]; says: string[]; acts: string[] } | null>(FRONT);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/personal/" }, sessionId));
  await waitFor("!!window.molisWorkMatters && !!window.molisWorkAttention?.read()?.line");
  await foldConversation(f); await click("[data-bar-menu=projects]"); await click("[data-mainline-all]");
  await waitFor(`${CHECK}?.includes('船库改建')`);

  await t.test("the page says what will be read and what is left, and nothing is read before the press", async () => {
    assert.match(await evaluate<string>(CHECK), new RegExp(`^检查事项关联助理将阅读我的工作台和「(${own}|船库改建)」、「(${own}|船库改建)」中未完成事项的资料「印刷厂对接」未打开，不会读取。$`, "u"));
    assert.equal(f.model!.requests.length, 0);
    await shot("across-1-before");
  });

  await t.test("what it finds is said at the end of the later row, in the personal space only", async () => {
    behavior.script!.push(body => { const text = JSON.stringify(body.messages), ref = (title: string) => new RegExp(`\\\\*"thing\\\\*":\\\\*"([\\d.]+)\\\\*",\\\\*"title\\\\*":\\\\*"${title}`, "u").exec(text)?.[1] ?? "none";
      return { text: JSON.stringify({ relations: [{ kind: "contention", words: WORDS, a: { thing: ref("放映区布置清单"), quote: BUSY, mark: "周六 14:00–18:00" }, b: { thing: ref("召开验收会"), quote: NEEDS, mark: "周六 15:00–16:00" } }] }) }; });
    await click(`${FACE} [data-mt-check][data-do=check]`);
    await waitFor(`${CHECK} === '今天 HH:MM 检查了 3 件事项，发现 1 条关联重新检查「印刷厂对接」未打开，没有读取。打开后可以重新检查。'`);
    assert.deepEqual(await said(LINK), [WORDS]);
    assert.deepEqual((await at<RelationsFindResult>(day, "mainline/relations/find")).relations, []);
    assert.deepEqual([await said(`${FACE} [data-mt-pair] [data-mt-text]`), await said(`${FACE} [data-mt-pair] .mt-of`)].map(one => one.sort()), [["召开验收会", "布置放映区"].sort(), ["船库改建", own].sort()]);
    await waitFor(KEPT_IN);
    await shot("across-2-line");
    await click("[data-work-state]");
    await waitFor("!document.querySelector('[data-work-pop]').hidden");
    assert.equal(await evaluate("!!document.querySelector('[data-work-pop] [data-work-suggestions]')"), false, "the circle is of this space's own");
    await click("[data-work-state]");
  });

  await t.test("the face that lists every matter draws it too", async () => {
    await f.show("all");
    await waitFor(`[...document.querySelectorAll('[data-mt-project] [data-mt-pair]')].length === 2 && document.querySelector('${LINK}')?.textContent === '${WORDS}'`);
    await waitFor(KEPT_IN);
    await shot("across-3-all");
    await f.show("line");
    await waitFor(`document.querySelector('${LINK}')?.textContent === '${WORDS}'`);
  });

  await t.test("pressed, the two stand side by side with their projects: there is only to go there, or to have seen it", async () => {
    await click(LINK);
    await waitFor(`!document.querySelector('${SCENE}')?.hidden && !document.querySelector('${SCENE}[data-calm]')`);
    const its = (await front())!;
    assert.deepEqual([...its.names].sort(), [`布置放映区${own} · 「放映区布置清单」`, "召开验收会船库改建 · 「召开验收会」"].sort());
    assert.deepEqual([its.about, its.says, its.acts[1]], [[`助理对比两个项目后提出：${WORDS}`], ["在原项目修改其中一处后，这条提示自动撤下。"], "不再提示"]);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("across-4-open");
    await evaluate(`[...document.querySelectorAll('${SCENE} .mt-scene-name')].find(one => one.textContent.includes('召开验收会')).click()`);
    await waitFor(`${FRONT}?.acts[0] === '去「船库改建」处理'`);
    await click(`${SCENE} [data-mt-scene=pass]`);
    await waitFor(`document.querySelector('${SCENE} .mt-scene-title')?.textContent === '已设为不再提示' && !document.querySelector('${SCENE}[data-calm]')`);
    await click(`${SCENE} [data-mt-scene=unset]`);
    await waitFor(`!document.querySelector('${LINK} [data-mt-link-undo]') && document.querySelector('${LINK}')?.textContent === '${WORDS}'`);
    assert.equal((await relations()).relations.length, 1);
    await evaluate(`document.querySelector('${SCENE}:not([hidden]) [data-mt-scene=close]')?.click()`);
    await waitFor(`document.querySelector('${SCENE}').hidden`);
  });

  await t.test("in a narrow window it is under the first of the two, and everything stays in the column", async () => {
    await f.setViewport(390, 860);
    await waitFor(`[...document.querySelectorAll('${FACE} .mt-link')].some(one => one.checkVisibility())`);
    assert.equal(await evaluate("document.querySelector('.mt-scroll').scrollWidth <= document.querySelector('.mt-scroll').clientWidth + 1"), true);
    await shot("across-5-narrow");
    await f.setViewport(1280, 860);
  });

  await t.test("once one of them says something else it is gone, and the way there opens the project", async () => {
    await waitFor(`!!document.querySelector('${LINK}')?.checkVisibility()`);
    await click(LINK);
    await waitFor(`!document.querySelector('${SCENE}')?.hidden && !document.querySelector('${SCENE}[data-calm]')`);
    await evaluate(`[...document.querySelectorAll('${SCENE} .mt-scene-name')].find(one => one.textContent.includes('召开验收会')).click()`);
    await waitFor(`${FRONT}?.acts[0] === '去「船库改建」处理'`);
    await navigate(() => click(`${SCENE} [data-mt-scene=thing]`));
    assert.match(await evaluate<string>("location.pathname + location.search"), new RegExp(`^/projects/${boat.project_id}/`));
    await notes(boat.project_id, meeting.source, NEEDS.replace("15:00–16:00", "19:00–20:00"));
    assert.deepEqual((await relations()).relations, []);
  });
});
