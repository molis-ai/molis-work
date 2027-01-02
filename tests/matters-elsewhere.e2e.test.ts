import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { addProjectPlugin, createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { sendBrowser } from "./fixtures/assistant-send-journey.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { FRONT, KEPT_IN, LINK, type MatterThing, openedMatters, SCENE as MATTER_SCENE } from "./fixtures/matters-page.js";
import { foldConversation } from "./fixtures/workbench-bar.js";

/**
 * Other projects' matters on the personal space's line (122-3 ⑤, specs/work-mainline/contract-design.md §12), run by the real Host. The person chooses
 * the projects at the front of the page; from then on the one line leads through the matters of all of them, and what is done about one is done there.
 */
const FACE = ".mt-face", NOW = `document.querySelector('${FACE} [data-stop=now] .mt-title')?.textContent`, SCENE = ".mt-scene[data-away]";

test("122-3 the personal space: other projects are chosen at the front of the page, their matters come into the one line, and open where they are", { timeout: 240_000 }, async t => {
  const page = await sendBrowser(t, true, ["todo"]);
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, origin, web, projectId } = page;
  assert.ok(projectId);
  const boat = await createProject(web, "船库改建");
  await addProjectPlugin(web, boat.project_id, builtinPluginUuid("todo"));
  const todo = (project: string, name: string, date: string) => web.post(`/projects/${project}/api/mainline/items/create`, { create_as: { kind: "todo_item", name, date }, request_id: name });
  await todo(projectId, "更新入场指引", "2020-01-02"); await todo(projectId, "发送入场指引", new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)); await todo(boat.project_id, "确认屋顶报价", "2020-02-03");
  await web.post("/projects/personal/api/mainline/items/create", { name: "整理开放日发言稿" });
  const own = (await web.post<{ projects: { project_id: string; display_name: string }[] }>("/api/settings/personal/cross-space", {})).projects.find(one => one.project_id === projectId)!.display_name;
  const said = (selector: string) => evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(one => one.checkVisibility()).map(one => one.textContent.trim())`);
  const key = async (name: string, held = false) => { for (const type of ["rawKeyDown", ...(name === "Enter" ? ["char"] : []), "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: { Enter: 13, Escape: 27 }[name], ...(held && type !== "keyUp" ? { autoRepeat: true } : {}), ...(type === "char" ? { text: "\r" } : {}) }, sessionId); };
  const shot = async (name: string) => {
    if (!process.env.MATTERS_SHOTS) return;
    await mkdir(process.env.MATTERS_SHOTS, { recursive: true });
    await writeFile(join(process.env.MATTERS_SHOTS, name + ".png"), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  const show = (which: "all" | "line") => evaluate(`document.querySelector('[data-mt-face=${which}]').click()`);
  const inColumn = `(() => { const face = document.querySelector('.mt-face'), its = face.getBoundingClientRect(), style = getComputedStyle(face), left = its.left + parseFloat(style.paddingLeft) - 12, right = its.right - parseFloat(style.paddingRight) + 12;
    return [...document.querySelectorAll('.mt-away,.mt-away-note,.mt-scene:not([hidden]) :is(.mt-scene-word,.mt-scene-side),.mt-face [data-mt-key]')].filter(one => one.checkVisibility()).every(one => { const at = one.getBoundingClientRect(); return at.left >= left && at.right <= right; }); })()`;
  await page.setViewport(1280, 860);
  const open = async () => {
    await navigate(() => command("Page.navigate", { url: origin + "/projects/personal/" }, sessionId));
    await waitFor("!!window.molisWorkMatters && !!window.molisWorkAttention?.read()?.line");
    await foldConversation(page); await click("[data-bar-menu=projects]"); await click("[data-mainline-all]");
    await waitFor(`!!document.querySelector('${FACE} .mt-away')`);
  };
  await open();

  const chosen = `!!document.querySelector('${SCENE}:not([hidden]) [aria-pressed=true]')`, calm = `!document.querySelector('${SCENE}[data-calm]')`, shut = `document.querySelector('${SCENE}')?.hidden === true`;

  await t.test("nothing of another project is there at first, only a way to choose one at the end", async () => {
    assert.deepEqual(await said(".mt-away"), ["加入其他项目的事项"]);
    assert.doesNotMatch((await said(FACE)).join(), /入场指引|屋顶报价/);
    await shot("away-1-plain");
  });

  await t.test("pressed twice, the way to choose opens once and stays open", async () => {
    // The second press comes the moment the scene is there, however slow this machine is, and lands on it.
    await evaluate(`new Promise(done => { document.querySelector('[data-mt-away]').click(); const look = () => { const scene = document.querySelector('${SCENE}:not([hidden])'); if (!scene) { setTimeout(look); return; } scene.click(); done(); }; look(); })`);
    assert.equal(await evaluate(chosen), true);
    await key("Escape"); await waitFor(shut);
  });

  await t.test("the projects come to the front, each with what it has now; joined from the keyboard, it stays there to choose on, and Enter held down takes nothing back", async () => {
    await click("[data-mt-away]");
    await waitFor(`!!document.querySelector('${SCENE}:not([hidden]) [aria-pressed=true]')`);
    assert.deepEqual((await said(`${SCENE} .mt-scene-word`)).sort(), [own, "船库改建"].sort());
    await waitFor(`[...document.querySelectorAll('${SCENE} .mt-scene-name small')].every(one => one.textContent === '1 件需要你处理')`);
    assert.equal(await evaluate(inColumn), true, "nothing leaves the column the matters have");
    await evaluate(`[...document.querySelectorAll('${SCENE} .mt-scene-name')].find(one => one.textContent.includes('船库改建')).focus()`);
    assert.match((await said(`${SCENE} .mt-scene-says [data-on]`)).join(), /确认屋顶报价[\s\S]*加入后，我的工作台和助理可以读取「船库改建」的内容，该项目也可以使用我的工作台的技能、角色、记忆和已连接的服务。/);
    await shot("away-2-choose");
    await waitFor(calm);
    await key("Enter"); assert.equal(await evaluate("document.activeElement.textContent.trim()"), "加入「船库改建」");
    await key("Enter");
    await waitFor(`document.querySelector('${SCENE} [data-joined] .mt-scene-word')?.textContent === '船库改建'`);
    await key("Enter", true); await key("Enter", true);
    assert.deepEqual(await said(`${SCENE} [data-joined] small`), ["已加入"]);
    assert.equal(await evaluate("document.querySelectorAll('.mt-threads[data-away] [data-on]').length"), 1, "its threads run into the line");
    await evaluate(`[...document.querySelectorAll('${SCENE} .mt-scene-name')].find(one => one.textContent.includes(${JSON.stringify(own)})).focus()`);
    await click(`${SCENE} [data-mt-scene=join]`);
    await waitFor(`document.querySelectorAll('${SCENE} [data-joined]').length === 2`);
    await shot("away-3-both");
    await key("Escape");
    await waitFor(`document.querySelector('${SCENE}').hidden`);
    assert.equal(await evaluate("document.activeElement.matches('[data-mt-away]')"), true, "the keyboard goes back where it was");
  });

  await t.test("theirs stand on the one line by the same rule, each with its project; the next one does not take the place of what is looked at", async () => {
    await waitFor(`${NOW} === '更新入场指引'`);
    assert.match((await said(`${FACE} [data-stop=now] .mt-lead`)).join(), new RegExp(own));
    assert.deepEqual(await said(`${FACE} [data-stop=now] .mt-acts button`), [`去「${own}」处理`, "下一件"]);
    assert.deepEqual(await said(`${FACE} [data-stop=next] :is([data-mt-text],.mt-of)`), ["确认屋顶报价", "船库改建"]);
    assert.ok((await said(`${FACE} [data-stop=ahead] [data-mt-text]`)).includes("发送入场指引"));
    assert.match((await said(".mt-away")).join(), /已加入 .*更改/);
    assert.equal(await evaluate(inColumn), true);
    await shot("away-4-line");
    await click("[data-bar-menu=projects]");
    await waitFor("document.querySelector('[data-ml-path] [data-stop=now] .mt-title')?.textContent === '更新入场指引'");
    assert.deepEqual(await said("[data-ml-path] [data-stop=next] :is([data-mt-text],.mt-of)"), ["确认屋顶报价", "船库改建"]);
    assert.deepEqual(await said("[data-ml-path] [data-stop=ahead] .mt-of"), [own]);
    assert.equal(await evaluate("document.querySelectorAll('[data-ml-path] [data-stop=now] :is([data-mt-menu],[data-mt-off],[data-mt-done])').length"), 0);
    await shot("away-menu");
    await key("Escape");
    await waitFor("document.querySelector('[data-project-panel]').hidden");
    await click(`${FACE} [data-mt-pass]`);
    await waitFor(`${NOW} === '确认屋顶报价'`);
    assert.deepEqual(await said(`${FACE} [data-stop=next] [data-mt-text]`), ["更新入场指引"], "gone past here, it is behind, and still there");
    const { projects } = await web.post<{ projects: { project_id: string; line: { yours: number } }[] }>("/projects/personal/api/mainline/elsewhere/read", { fresh: true });
    assert.deepEqual(projects.map(({ line }) => line.yours), [1, 1], "and its project knows nothing of it");
  });

  await t.test("on the face that lists every matter each project is a group of its own, with nothing to tick or drag", async () => {
    await show("all");
    await waitFor("document.querySelectorAll('[data-mt-project]').length === 2");
    assert.deepEqual((await said("[data-mt-project] h2")).sort(), [own, "船库改建"].sort());
    assert.equal(await evaluate("document.querySelectorAll('[data-mt-project] :is([data-mt-done],[data-mt-menu],[draggable])').length"), 0);
    await shot("away-5-all");
    await show("line");
  });

  await t.test("in a narrow window the names stand over what is said of them", async () => {
    await page.setViewport(390, 844);
    await click("[data-mt-away]");
    await waitFor(`!!document.querySelector('${SCENE}:not([hidden]) [aria-pressed=true]')`);
    assert.equal(await evaluate(`(() => { const scene = document.querySelector('${SCENE}'), names = scene.querySelector('.mt-scene-names').getBoundingClientRect(), side = scene.querySelector('.mt-scene-side').getBoundingClientRect(); return side.top >= names.bottom && scene.querySelector('.mt-scene-acts .mw-btn, .mt-scene-acts button').getBoundingClientRect().bottom <= innerHeight - 116 && scene.scrollWidth <= scene.clientWidth && document.documentElement.scrollWidth <= innerWidth; })()`), true);
    await shot("away-6-narrow");
    await key("Escape"); await waitFor(`document.querySelector('${SCENE}').hidden`);
    await shot("away-7-narrow-line");
    await page.setViewport(1280, 860);
  });

  await t.test("still so after a reload; taken out it is gone at once", async () => {
    await open();
    await waitFor(`document.querySelector('${FACE} .mt-away')?.textContent.includes('已加入')`);
    await click("[data-mt-away]");
    await waitFor(`document.querySelectorAll('${SCENE} [data-joined]').length === 2`);
    await waitFor(calm);
    await evaluate(`[...document.querySelectorAll('${SCENE} .mt-scene-name')].find(one => one.textContent.includes('船库改建')).focus()`);
    await click(`${SCENE} [data-mt-scene=leave]`);
    await waitFor(`document.querySelectorAll('${SCENE} [data-joined]').length === 1`);
    await key("Escape"); await waitFor(`document.querySelector('${SCENE}').hidden`);
    assert.doesNotMatch((await said(FACE)).join(), /屋顶报价/);
    assert.deepEqual((await web.post<{ project_ids: string[] }>("/api/settings/personal/cross-space", {})).project_ids, [projectId]);
  });

  await t.test("taken back with the settings' own switch over the page, it is gone from the page behind it; given again, it is back", async () => {
    const seen = `document.querySelector('${FACE}').textContent.includes('更新入场指引')`, tick = `[data-cross-space-project="${projectId}"] input`;
    await waitFor(seen);
    await click("[data-mt-away]"); await waitFor(`${chosen} && ${calm}`);
    await click(`${SCENE} [data-mt-scene=settings]`);
    await waitFor(`!!document.querySelector('${tick}')?.checkVisibility() && !document.querySelector('${tick}').disabled`);
    await evaluate(`document.querySelector('${tick}').click()`);
    await waitFor(`!${seen}`);
    await waitFor(`!document.querySelector('${tick}').disabled`);
    await evaluate(`document.querySelector('${tick}').click()`);
    await waitFor(seen);
    await open();
  });

  await t.test("the way to one is its place in its project", async () => {
    await waitFor(`${NOW} === '更新入场指引'`);
    await click(`${FACE} [data-stop=now] .mt-acts [data-mt-go]`);
    await waitFor(`location.pathname === '/projects/${projectId}/'`);
    assert.equal(await evaluate("new URLSearchParams(location.search).get('openPlugin') ?? document.querySelector('[data-work-surface]:not([hidden])')?.dataset.workSurface"), builtinPluginUuid("todo"));
  });
});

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
    await waitFor(`!document.querySelector('${MATTER_SCENE}')?.hidden && !document.querySelector('${MATTER_SCENE}[data-calm]')`);
    const its = (await front())!;
    assert.deepEqual([...its.names].sort(), [`布置放映区${own} · 「放映区布置清单」`, "召开验收会船库改建 · 「召开验收会」"].sort());
    assert.deepEqual([its.about, its.says, its.acts[1]], [[`助理对比两个项目后提出：${WORDS}`], ["在原项目修改其中一处后，这条提示自动撤下。"], "不再提示"]);
    assert.equal(await evaluate(KEPT_IN), true);
    await shot("across-4-open");
    await evaluate(`[...document.querySelectorAll('${MATTER_SCENE} .mt-scene-name')].find(one => one.textContent.includes('召开验收会')).click()`);
    await waitFor(`${FRONT}?.acts[0] === '去「船库改建」处理'`);
    await click(`${MATTER_SCENE} [data-mt-scene=pass]`);
    await waitFor(`document.querySelector('${MATTER_SCENE} .mt-scene-title')?.textContent === '已设为不再提示' && !document.querySelector('${MATTER_SCENE}[data-calm]')`);
    await click(`${MATTER_SCENE} [data-mt-scene=unset]`);
    await waitFor(`!document.querySelector('${LINK} [data-mt-link-undo]') && document.querySelector('${LINK}')?.textContent === '${WORDS}'`);
    assert.equal((await relations()).relations.length, 1);
    await evaluate(`document.querySelector('${MATTER_SCENE}:not([hidden]) [data-mt-scene=close]')?.click()`);
    await waitFor(`document.querySelector('${MATTER_SCENE}').hidden`);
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
    await waitFor(`!document.querySelector('${MATTER_SCENE}')?.hidden && !document.querySelector('${MATTER_SCENE}[data-calm]')`);
    await evaluate(`[...document.querySelectorAll('${MATTER_SCENE} .mt-scene-name')].find(one => one.textContent.includes('召开验收会')).click()`);
    await waitFor(`${FRONT}?.acts[0] === '去「船库改建」处理'`);
    await navigate(() => click(`${MATTER_SCENE} [data-mt-scene=thing]`));
    assert.match(await evaluate<string>("location.pathname + location.search"), new RegExp(`^/projects/${boat.project_id}/`));
    await notes(boat.project_id, meeting.source, NEEDS.replace("15:00–16:00", "19:00–20:00"));
    assert.deepEqual((await relations()).relations, []);
  });
});
