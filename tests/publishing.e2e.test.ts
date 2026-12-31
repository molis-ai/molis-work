// Publishing from the personal space and reading it in a project (batch 111-3a, decision 105), as a person does it.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { pageText } from "./fixtures/page-text.js";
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
  assert.match(await text(PANEL), /还将启用 文档/u, "what else it turns on is said before it is sent");
  await click("[data-publish=name]");
  const projectName = "  Project  two　草稿  ";
  await evaluate(`(() => { const input = document.querySelector('[data-publish-name] input'); input.value = ${JSON.stringify(projectName)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click(CIRCLE); await click(CIRCLE);
  await waitFor("document.querySelector('[data-publish-name] input')?.checkVisibility()");
  await click(project(river)); await click(project(boat));
  await waitFor("document.querySelector('[data-publish=send]:enabled')");
  assert.equal(await evaluate("document.querySelector('[data-publish-name] input').value"), projectName);
  await click("[data-publish=send]");
  await waitFor("document.querySelector('[data-publish=done]')", 30_000);
  assert.match(await text(PANEL), /^已发布 Checklist 第 1 版 /u);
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
  await waitFor("document.querySelector('[data-publish=send]:enabled')");
  await click("[data-publish=send]");
  await waitFor("document.querySelector('[data-publish=done]')", 30_000);
  const zh = pageText("zh");
  assert.equal(await text(`${PANEL} h3`), `Checklist ${zh("workbench.publishing.version-heading", { n: 2 })}`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${PANEL} .publish-row[data-state]')].map(row => [row.dataset.state, row.innerText.replace(/\\s+/g, " ").trim()])`),
    [["there", `目录交互验证 ${zh("workbench.publishing.there-still-uses", { version: zh("workbench.publishing.version", { n: 1 }) })}`]], "only the selected project received v2 and it still uses v1");

  await open(`/projects/${river}/`);
  await waitFor("document.querySelector('[data-directory-reference]')");
  const newer = zh("workbench.publishing.newer-short");
  assert.deepEqual([await text("[data-directory-references]"), await text("[data-directory-reference]")],
    [zh("workbench.publishing.from-personal"), `Checklist ${newer}`]);
  await click("[data-directory-reference]");
  await waitFor("document.querySelector('[data-reference-text]')");
  assert.match(await text("[data-reference-text]"), /Turn the sound up/u, "it stays on the version it had");
  await evaluate(`(() => { const real = window.fetch; window.restoreReference = () => { window.fetch = real; };
    window.fetch = (url, ...rest) => String(url).endsWith("/api/publishing/open")
      ? Promise.resolve(new Response("offline", { status: 503 })) : real(url, ...rest);
  })()`);
  await click("[data-reference=look]");
  await waitFor("document.querySelector('[data-reference-problem]')");
  assert.equal(await evaluate("document.querySelector('[data-reference=switch]').disabled"), true);
  await evaluate("window.restoreReference()");
  await click("[data-reference=again]");
  await waitFor("document.querySelector('[data-reference-text] ins')");
  assert.match(await text("[data-reference-text]"), /Bring the canopy/u);
  await click("[data-reference=switch]");
  await waitFor(`!document.querySelector('[data-reference=switch]') && !document.querySelector('[data-directory-list]').innerText.includes(${JSON.stringify(newer)})`);
  await click("[data-reference=copy]");
  await waitFor(`document.querySelectorAll('[data-directory-plugin="${PAGES}"]').length === 1`, 20_000);

  await open(`/projects/${boat}/`);
  await waitFor("document.querySelector('[data-directory-reference]')");
  assert.ok(!(await text("[data-directory-list]")).includes(newer), "the project left out hears nothing of it");

  // Taking it back, from the original on the personal home.
  await open(`${b.personal}/`);
  await click("[data-tab-home] .tab-item-trigger");
  await waitFor("document.querySelector('[data-home-published] [data-placement-part=sent]')?.checkVisibility()");
  await click("[data-home-published] [data-placement-part=sent]");
  await waitFor("document.querySelectorAll('.publish-sent [data-sent=ask]').length === 2", 20_000);
  await click(".publish-sent [data-sent=ask]");
  assert.match(await text(".publish-sent"), /撤回成功后，.*将无法打开这一版/u);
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
  await click(project(river));
  await waitFor("document.querySelector('[data-publish=send]:enabled')");
  await click("[data-publish=send]");
  await waitFor("document.querySelector('[data-publish=check]')", 30_000);
  assert.match(await text(PANEL), /连接中断，发布结果还未确认/u);
  await click("[data-publish=check]");
  await waitFor("document.querySelector('[data-publish=done]')", 30_000);
  assert.match(await text(PANEL), /^已发布 Checklist 第 1 版 .*项目已可查看 Shifts 第 1 版 .*项目已可查看/u);
  assert.equal(await evaluate("window.sent"), 2, "one request for each object, and none again");
  await click("[data-publish=done]");
  const { published } = await b.web.post<{ published: { projects: string[]; unfinished: boolean }[] }>(`${b.personal}/api/publishing/published`, {});
  assert.deepEqual(published.map(one => [one.projects, one.unfinished]), [[[river], false], [[river], false]]);
});

test("what did not arrive is finished from the same window, and what is put aside meanwhile stays for the next time", { timeout: 300_000 }, async t => {
  const b = await workbench(t);
  if (!b) return;
  const { click, waitFor, evaluate, open, text, put, project, river, boat, original, personal } = b;
  const paragraphs = (...lines: string[]) => ({ type: "doc", content: lines.map(line => ({ type: "paragraph", content: [{ type: "text", text: line }] })) });
  const { document: notes } = await b.web.post<{ document: { id: string; version: number } }>(`${personal}/api/plugins/${PAGES}/pages`, { title: "Notes", markdown: "First.\n\nSecond.\n\nThird.\n\nFourth." });
  await open(original);
  await waitFor(`document.querySelector('${put(notes.id)}')`);
  await click(put(b.guide.id)); await click(CIRCLE);
  await waitFor(`document.querySelector('${project(boat)}')`);
  // Recorded for both projects; the answer says one of them has not got it yet.
  await evaluate(`(() => { const real = window.fetch; window.fetch = async (...args) => {
    const reply = await real(...args);
    if (!String(args[0]).endsWith("/api/publishing/publish")) return reply;
    const body = await reply.json();
    for (const target of body.targets) if (target.partition_id === "${boat}") target.error_code = "placement.project_missing";
    return new Response(JSON.stringify(body), { status: reply.status, headers: { "content-type": "application/json" } }); }; })()`);
  await click(project(river)); await click(project(boat)); await click("[data-publish=send]");
  await waitFor("document.querySelector('[data-publish=deliver]')", 30_000);
  assert.match(await text(PANEL), /^有 1 项发布未成功/u);
  await click(put(notes.id));
  await click("[data-publish=deliver]");
  await waitFor("!document.querySelector('[data-publish=deliver]') && document.querySelector('[data-publish=done]')", 30_000);
  await click("[data-publish=done]");
  await waitFor(`document.querySelector('${CIRCLE}').dataset.badge === "1"`);
  await click(CIRCLE);
  await waitFor(`document.querySelector('${project(river)}')`);
  assert.match(await text(PANEL), /^待发布 Notes /u, "only what went is gone from it");
  assert.equal(await evaluate("document.querySelector('[data-publish=take]').getBoundingClientRect().height"), 28, "removing the last item uses the compact action");
  await click("[data-publish=take]");
  await waitFor(`!document.querySelector('${CIRCLE}').checkVisibility()`);

  // With nothing waiting, what changes about publishing leaves the other circles' panels alone.
  await b.web.post(`${personal}/api/publishing/publish`, { subject: { kind: "pages_document", id: notes.id }, to_partition_ids: [river] });
  await waitFor("document.querySelector('[data-directory-list]').innerText.match(/个项目里/gu)?.length === 2", 20_000);
  await click("[data-bar-menu=projects]");
  const { targets } = await b.web.post<{ targets: { publication: { version: { asset_uuid: string } } }[] }>(`${personal}/api/publishing/targets`, { subject: { kind: "pages_document", id: b.guide.id } });
  await b.web.post(`${personal}/api/publishing/withdraw`, { version_uuid: targets[0]!.publication.version.asset_uuid });
  await waitFor("document.querySelector('[data-directory-list]').innerText.match(/个项目里/gu)?.length === 1", 20_000);
  assert.equal(await evaluate("document.querySelector('[data-bar-panel=projects]').checkVisibility()"), true);

  // What a newer version left out stands where it stood, in its order.
  await b.web.post(`${personal}/api/plugins/${PAGES}/pages/${notes.id}`, { body: paragraphs("First."), read_version: notes.version });
  await b.web.post(`${personal}/api/publishing/publish`, { subject: { kind: "pages_document", id: notes.id }, to_partition_ids: [river] });
  await open(`/projects/${river}/`);
  await waitFor("[...document.querySelectorAll('[data-directory-reference]')].some(one => one.innerText.includes('Notes'))");
  await evaluate("[...document.querySelectorAll('[data-directory-reference]')].find(one => one.innerText.includes('Notes')).click()");
  await waitFor("document.querySelector('[data-reference=look]')");
  await click("[data-reference=look]");
  await waitFor("document.querySelector('.publish-went')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.publish-went')].map(one => one.textContent.trim())"), ["Second.", "Third.", "Fourth."]);
});
