// Publishing from the personal space and reading it in a project (batch 111-3a, decision 105), as a person does it.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { enablePersonalPlugin, openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome(), PAGES = builtinPluginUuid("pages"), DATASET = builtinPluginUuid("dataset");
const PANEL = "[data-bar-panel=publish]", CIRCLE = "[data-bar-menu=publish]";

async function workbench(t: TestContext) {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["pages", "dataset"] });
  if (!b) return null;
  await b.setViewport(1440, 900);
  for (const plugin of [PAGES, DATASET]) await enablePersonalPlugin(b.web, plugin);
  const river = b.projectId!, boat = (await createProject(b.web, "Paper Boat")).project_id, personal = "/projects/personal";
  const { document: guide } = await b.web.post<{ document: { id: string; version: number } }>(`${personal}/api/plugins/${PAGES}/pages`, { title: "Checklist", markdown: "Keep sockets dry.\n\nTurn the sound up in wind." });
  const open = async (path: string) => {
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + path }, b.sessionId));
    await b.waitFor("document.querySelector('[data-bar-menu=projects]')?.checkVisibility()");
    if (await b.evaluate("document.querySelector('[data-workspace]').dataset.directory !== 'open'")) await b.click("[data-directory-toggle]");
  };
  const text = (selector: string) => b.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, " ").trim() ?? ""`);
  const circle = () => b.evaluate<{ shown: boolean; badge?: string }>(`(() => { const one = document.querySelector("${CIRCLE}"); return { shown: one.checkVisibility(), badge: one.dataset.badge }; })()`);
  const put = (id: string) => `[data-directory-put*="${id}"]`, project = (id: string) => `[data-publish-project="${id}"]`;
  const original = `${personal}/?openPlugin=${PAGES}&openItem=${guide.id}&openTitle=Checklist`;
  const edit = async (...lines: string[]) => {
    const { document } = await b.web.get<{ document: { version: number } }>(`${personal}/api/plugins/${PAGES}/pages/${guide.id}`);
    await b.web.post(`${personal}/api/plugins/${PAGES}/pages/${guide.id}`, { body: { type: "doc", content: lines.map(line => ({ type: "paragraph", content: [{ type: "text", text: line }] })) }, read_version: document.version });
  };
  return { ...b, river, boat, personal, guide, open, text, circle, put, project, original, edit };
}

test("what is put aside is published from its circle, and the project looks before it takes a new version", { timeout: 300_000 }, async t => {
  const b = await workbench(t);
  if (!b) return;
  const { click, waitFor, evaluate, open, text, circle, put, project, river, boat, original } = b;
  await open(original);
  await waitFor(`document.querySelector('${put(b.guide.id)}')`);
  assert.deepEqual(await circle(), { shown: false }, "nothing put aside, no circle");
  await click(put(b.guide.id));
  assert.deepEqual(await circle(), { shown: true, badge: "1" });
  await click(CIRCLE);
  await waitFor(`document.querySelector('${PANEL} ${project(river)}')`);
  assert.equal(await evaluate(`document.querySelectorAll('${PANEL} input:checked').length`), 0, "the first time no project is chosen for the person");
  assert.match(await text(PANEL), /会一起打开「Pages」/u, "what else it turns on is said before it is sent");
  await click(project(river)); await click(project(boat));
  await click("[data-publish=send]");
  await waitFor("document.querySelector('[data-publish=done]')", 30_000);
  assert.match(await text(PANEL), /^发出去了 Checklist 第 1 版 /u);
  await click("[data-publish=done]");
  await waitFor(`!document.querySelector('${CIRCLE}').checkVisibility()`);
  await waitFor("document.querySelector('[data-directory-list]').innerText.includes('在 2 个项目里')");

  // A later edit goes to who uses it already, and a project the person leaves out stays out when the window is opened again.
  await b.edit("Keep sockets dry.", "Move the speakers closer.", "Bring the canopy.");
  await click(put(b.guide.id)); await click(CIRCLE);
  await waitFor(`document.querySelector('${project(river)}')?.checked && document.querySelector('${project(boat)}')?.checked`);
  await click(project(boat));
  await click(CIRCLE); await click(CIRCLE);
  await waitFor(`document.querySelector('${project(river)}')?.checked`);
  assert.equal(await evaluate(`document.querySelector('${project(boat)}').checked`), false);
  await click("[data-publish=send]");
  await waitFor("document.querySelector('[data-publish=done]')", 30_000);
  assert.match(await text(PANEL), /第 2 版 .*还在用第 1 版/u);

  await open(`/projects/${river}/`);
  await waitFor("document.querySelector('[data-directory-reference]')");
  assert.match(await text("[data-directory-list]"), /来自个人空间 Checklist 有新版/u);
  await click("[data-directory-reference]");
  await waitFor("document.querySelector('[data-reference-text]')");
  assert.match(await text("[data-reference-text]"), /Turn the sound up/u, "it stays on the version it had");
  await click("[data-reference=look]");
  await waitFor("document.querySelector('[data-reference-text] ins')");
  assert.match(await text("[data-reference-text]"), /Bring the canopy/u);
  await click("[data-reference=switch]");
  await waitFor("!document.querySelector('[data-reference=switch]') && !document.querySelector('[data-directory-list]').innerText.includes('有新版')");
  await click("[data-reference=copy]");
  await waitFor(`document.querySelectorAll('[data-directory-plugin="${PAGES}"]').length === 1`, 20_000);

  await open(`/projects/${boat}/`);
  await waitFor("document.querySelector('[data-directory-reference]')");
  assert.ok(!(await text("[data-directory-list]")).includes("有新版"), "the project left out hears nothing of it");

  // Taking it back, from the original on the personal home.
  await open(`${b.personal}/`);
  await click("[data-tab-home] .tab-item-trigger");
  await waitFor("document.querySelector('[data-home-published] [data-placement-part=sent]')?.checkVisibility()");
  await click("[data-home-published] [data-placement-part=sent]");
  await waitFor("document.querySelectorAll('.publish-sent [data-sent=ask]').length === 2", 20_000);
  await click(".publish-sent [data-sent=ask]");
  assert.match(await text(".publish-sent"), /撤回后，.*马上打不开这一版/u);
  await click(".publish-sent [data-sent=withdraw]");
  await waitFor("document.querySelector('.publish-sent')?.innerText.includes('已撤回')", 20_000);
  await open(`/projects/${river}/`);
  await waitFor("document.querySelector('[data-directory-reference]')");
  assert.match(await text("[data-directory-list]"), /Checklist 已撤回/u);
  await click("[data-directory-reference]");
  await waitFor("document.querySelector('.publish-gone')");
  assert.ok(!(await text(".publish-page")).includes("canopy"), "only what it was called is left");
});

test("an answer that never came is looked up, never sent again; two plugins' objects go together", { timeout: 300_000 }, async t => {
  const b = await workbench(t);
  if (!b) return;
  const { click, waitFor, evaluate, open, text, put, project, river, original } = b;
  const { dataset } = await b.web.post<{ dataset: { id: string } }>(`${b.personal}/api/plugins/${DATASET}/datasets`, { title: "Shifts" });
  await open(original);
  await waitFor(`document.querySelector('${put(b.guide.id)}')`);
  await click(put(b.guide.id)); await click(CIRCLE);
  await waitFor(`document.querySelector('${project(river)}')`);
  await click("[data-publish=find]");
  await evaluate("(() => { const box = document.querySelector('[data-publish-find]'); box.value = 'Shifts'; box.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await waitFor(`document.querySelector('[data-publish=put][data-item*="${dataset.id}"]')`, 20_000);
  await click(`[data-publish=put][data-item*="${dataset.id}"]`);
  await waitFor(`document.querySelector('${CIRCLE}').dataset.badge === "2"`);
  // Every request arrives; the first answer is lost on the way back.
  await evaluate(`(() => { const real = window.fetch; window.sent = 0; window.fetch = async (...args) => {
    const reply = await real(...args);
    if (String(args[0]).endsWith("/api/publishing/publish") && ++window.sent === 1) throw new TypeError("lost");
    return reply; }; })()`);
  await click(project(river)); await click("[data-publish=send]");
  await waitFor("document.querySelector('[data-publish=check]')", 30_000);
  assert.match(await text(PANEL), /断线了，不知道到了没有/u);
  await click("[data-publish=check]");
  await waitFor("document.querySelector('[data-publish=done]')", 30_000);
  assert.match(await text(PANEL), /^发出去了 Checklist 第 1 版 .*能看了 Shifts 第 1 版 .*能看了/u);
  assert.equal(await evaluate("window.sent"), 2, "one request for each object, and none again");
  await click("[data-publish=done]");
  const { published } = await b.web.post<{ published: { projects: string[]; unfinished: boolean }[] }>(`${b.personal}/api/publishing/published`, {});
  assert.deepEqual(published.map(one => [one.projects, one.unfinished]), [[[river], false], [[river], false]]);
});
