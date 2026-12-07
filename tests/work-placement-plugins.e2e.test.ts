import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import type { PlacedObject, PlacementDescription } from "@molis-ai/molis-work-contracts/services/placement";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { openDatasetStore } from "./fixtures/plugin-home-stores.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { shouldSaveReviewScreenshots, specEvidenceDirectory } from "./fixtures/review-evidence.js";

function createAnswers(home: string, project: string): { formId: string; answerTimes: Record<string, string> } {
  const forms = openFormStore(home, project);
  try {
    const form = forms.receive("placement-e2e", "活动报名", [{ id: "name", title: "姓名" }, { id: "team", title: '团队, "方向"' }]);
    forms.submit(form.id, { name: "林一", team: '设计\n"体验"' }, { source: "preview", requestId: "a1" });
    forms.submit(form.id, { name: "周二", team: "工程" }, { source: "preview", requestId: "a2" });
    return { formId: form.id, answerTimes: Object.fromEntries(forms.listSubmissions(form.id).map(answer => [answer.answers.name!, answer.submitted_at])) };
  } finally { forms.close(); }
}
function assertAnswerDataset(home: string, project: string, formId: string, tableId: string, answerTimes: Record<string, string>) {
  const datasets = openDatasetStore(home, project), forms = openFormStore(home, project);
  try {
    const saved = datasets.get(tableId);
    assert.deepEqual(saved.columns.map(column => column.name), ["request_id", "提交时间", "来源", "姓名", '团队, "方向"']);
    const rows = saved.rows.map(row => saved.columns.map(column => row.cells[column.id]));
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.find(row => row[3] === "林一"), ["a1", answerTimes["林一"], "试填", "林一", '设计; "体验"']);
    assert.deepEqual(rows.find(row => row[3] === "周二"), ["a2", answerTimes["周二"], "试填", "周二", "工程"]);
    // The CSV uses an ASCII semicolon followed by a space for each answer line break. The source retains the literal LF.
    assert.equal(forms.listSubmissions(formId).find(answer => answer.answers.name === "林一")!.answers.team, '设计\n"体验"');
  } finally { datasets.close(); forms.close(); }
}

// specs/archive/work-placement per plugin, through the real workbench: a Goal's materials create straight into its project and
// stay bound (AC2); a form's answers become a dataset that says where it came from; a spark turns into a document and
// a Goal; one Shelf item is used in two projects without copies, and deleting it leaves a clear, cleanable row (AC4).
test("QEA-184: placement per plugin, Goal materials, Form to Dataset, Lingguang conversions, Shelf used in two projects then deleted", { timeout: 240_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded");
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId, reloadPage, homeDirectory } = browser;
  const views = Object.fromEntries(await Promise.all(["form", "dataset", "lingguang", "pages"].map(async id => [id, await pluginFrameBrowser(t, browser, id)])));
  const shelf = await pluginFrameBrowser(t, browser, "shelf", '[data-side-body="plugin:shelf/side"] iframe');
  const shelfStandalone = await pluginFrameBrowser(t, browser, "shelf");
  const viewFor = (selector: string) => {
    if (/data-goal-|data-placement-goal-materials|data-placement-material/.test(selector)) return browser.goals;
    return views[selector.match(/data-(form|dataset|lingguang|pages)-/)?.[1] ?? ""] ?? browser;
  };
  const other = await createProject(browser.web, "市场活动");

  const text = JSON.stringify;
  const output = new URL(`../${specEvidenceDirectory("specs/archive/work-placement/verification")}/`, import.meta.url);
  if (shouldSaveReviewScreenshots()) await mkdir(output, { recursive: true });
  const screenshot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await writeFile(new URL(`placement-plugins-${name}.png`, output), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  const go = (path: string) => navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
  // The URL asks for a plugin; a tab restored from before may still be in front, so fall back to its strip entry.
  const openPlugin = async (plugin: string, project: string) => {
    await go(`/projects/${project}/?openPlugin=${plugin}`);
    await waitFor(`document.querySelector('[data-plugin-strip] [data-plugin-id=${plugin}]')`, 15_000);
    if (await evaluate("document.body.dataset.desktopSurface") !== plugin) await click(`[data-plugin-strip] [data-plugin-id=${plugin}]`);
    await waitFor(`document.body.dataset.desktopSurface === '${plugin}'`, 15_000);
  };
  const visible = (selector: string, label?: string) => `[...document.querySelectorAll(${text(selector)})].find(node => node.getClientRects().length${label ? ` && node.textContent.trim() === ${text(label)}` : ""})`;
  // A list may repaint after marking its visible target. Only retry a target lost before any pointer event was sent.
  const press = async (selector: string, label?: string) => {
    const view = viewFor(selector);
    // A plugin frame can reopen a collapsed list and find this same record again after a repaint.
    if (view !== browser && label === undefined) return view.click(selector);
    const { evaluate, waitFor, click } = view;
    for (let attempt = 0; ; attempt++) {
      await waitFor(`Boolean(${visible(selector, label)})`, 15_000);
      await evaluate(`(() => { document.querySelectorAll('[data-e2e-target]').forEach(node => node.removeAttribute('data-e2e-target')); ${visible(selector, label)}.setAttribute('data-e2e-target', ''); })()`);
      try { await click("[data-e2e-target]"); return; }
      catch (error) { if (attempt >= 2 || !/Click target disappeared|Missing click target/u.test(String((error as Error).message))) throw error; }
    }
  };
  const card = (words: string) => waitFor(`[...document.querySelectorAll('.placement-toast')].some(node => node.innerText.includes(${text(words)}))`, 15_000);
  const cardButton = async (words: string, label: string) => {
    await card(words);
    await evaluate(`(() => { document.querySelectorAll('[data-e2e-target]').forEach(node => node.removeAttribute('data-e2e-target'));
      const toast = [...document.querySelectorAll('.placement-toast')].find(node => node.innerText.includes(${text(words)}));
      [...toast.querySelectorAll('button')].find(button => button.textContent.trim() === ${text(label)}).setAttribute('data-e2e-target', ''); })()`);
    await click("[data-e2e-target]");
  };
  const activeObject = `(() => {
    const node = [...document.querySelectorAll('[data-assistant-context]')].find(element => element.getClientRects().length && JSON.parse(element.getAttribute('data-assistant-context') || '{}').object);
    return node ? JSON.parse(node.getAttribute('data-assistant-context')).object : null; })()`;
  const current = async (kind: PlacedObject["kind"]) => {
    await waitFor(`(${activeObject})?.kind === ${text(kind)}`, 15_000);
    return evaluate<{ kind: string; id: string; title: string } | null>(activeObject);
  };
  const describe = (object: PlacedObject) => evaluate<PlacementDescription>(`globalThis.molisPlacement.describe(${text(object)}, true)`);
  const post = (path: string, body: unknown = {}) => evaluate<Record<string, unknown>>(`fetch(${text(path)}, { method: 'POST', headers: molisWorkControlHeaders(), body: ${text(JSON.stringify(body))} })
    .then(async response => { const value = await response.json(); if (!response.ok) throw new Error(value.error || response.status); return value; })`);
  const projectHome = async (project: string) => {
    // The workbench consumes this destination while restoring the project's tabs.
    await go(`/projects/${project}/?openPlugin=home`);
    await waitFor(`!new URL(location.href).searchParams.has('openPlugin')
      && document.body.dataset.desktopSurface === 'home'
      && !document.querySelector(':is([data-titlebar-tabs], [data-tab-strip]) .tab-item[aria-current]')`, 15_000);
  };
  const typeInto = (selector: string, value: string) => viewFor(selector).evaluate(`(() => { const input = ${visible(selector)}; input.focus(); input.value = ${text(value)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await go(`/projects/${projectId}/`);
  const spaces = await evaluate<{ project_id: string; title: string }[]>("fetch('/api/placement/spaces').then(r => r.json()).then(v => v.spaces)");
  const projectTitle = spaces.find(space => space.project_id === projectId)!.title;
  assert.ok(spaces.some(space => space.project_id === other.project_id), "the second project is a place to put things");

  // 1. AC2 — launched from a Goal: the new deck goes into the Goal's project, is bound to the Goal and opens from there.
  await go(`/projects/${projectId}/?openPlugin=goals&openItem=CORE&openView=work`);
  await browser.goals.clientReady(15_000);
  await press('[data-goal-view="CORE"] [data-goal-materials-entry]');
  await press('[data-placement-goal-materials][data-goal-id="CORE"] [data-placement-create="ppt"]');
  await card("已新建演示稿《");
  assert.match(await evaluate<string>("[...document.querySelectorAll('.placement-toast')].map(node => node.innerText).join('\\n')"), new RegExp(`存到 项目「${projectTitle}」 · 已关联到这个目标`, "u"));
  await browser.goals.waitFor(`Boolean(${visible('[data-placement-material][data-placement-kind="presentation"]')}) && ${visible('[data-placement-material][data-placement-kind="presentation"]')}.innerText.includes(${text(`放在 项目「${projectTitle}」`)})`, 15_000);
  await screenshot("goal-material");
  const deckId = await browser.goals.evaluate<string>(`${visible('[data-placement-material][data-placement-kind="presentation"]')}.dataset.placementId`);
  await reloadPage();
  await browser.goals.clientReady(15_000);
  await press('[data-goal-view="CORE"] [data-goal-materials-entry]');
  await browser.goals.waitFor(`Boolean(${visible(`[data-placement-material][data-placement-id="${deckId}"]`)})`, 15_000);
  await press(`[data-placement-material][data-placement-id="${deckId}"] button`, "打开");
  await waitFor(`document.body.dataset.desktopSurface === 'ppt'`, 15_000);
  await waitFor(`[...document.querySelectorAll('[data-assistant-context]')].some(node => node.getClientRects().length && (JSON.parse(node.getAttribute('data-assistant-context') || '{}').object || {}).id === ${text(deckId)})`, 15_000);
  const deck = await describe({ kind: "presentation", id: deckId, project_id: projectId });
  assert.equal(deck.location?.title, `项目「${projectTitle}」`);
  assert.ok(deck.associations.some(link => link.type === "goal_in" || link.label.startsWith("Goal「")), "the deck knows the Goal it serves");

  // W2-18-DATASET-SCHEMA-02 / S4: inspect the real persisted answers, not just the placement caption.
  const { formId, answerTimes } = createAnswers(homeDirectory, projectId!);
  const openFormResults = async () => {
    await openPlugin("form", projectId!);
    const row = `[data-form-id="${formId}"]`;
    const back = "[data-form-back]";
    await views.form.waitFor(`${visible(row)} || ${visible(back)}`, 15_000);
    if (!await views.form.evaluate(`Boolean(${visible(row)})`)) await press(back);
    await press(row);
    await press('[data-form-tab="results"]');
  };
  await openFormResults();
  await press("[data-form-to-dataset]");
  await cardButton("已转成《活动报名 · 答卷》", "打开");
  await waitFor("document.body.dataset.desktopSurface === 'dataset'", 15_000);
  await views.dataset.waitFor(`${visible("[data-dataset-title]")}?.value === '活动报名 · 答卷'`, 15_000);
  const table = await current("dataset");
  assert.equal(table?.kind, "dataset");
  assertAnswerDataset(homeDirectory, projectId!, formId, table!.id, answerTimes);
  const derived = await describe({ kind: "dataset", id: table!.id, project_id: projectId });
  assert.equal(derived.location?.title, `项目「${projectTitle}」`);
  assert.ok(derived.associations.some(link => link.label.includes("来自《活动报名》")), `dataset says where it came from: ${text(derived.associations)}`);
  await screenshot("form-to-dataset");
  const source = await describe({ kind: "form", id: formId, project_id: projectId });
  assert.equal(source.title, "活动报名", "the form itself is unchanged");
  assert.ok(source.associations.some(link => link.label.includes("已转成《活动报名 · 答卷》")));

  // AC-T2-03: a later click on the Form's actual command still opens the original table.
  const formStore = openFormStore(homeDirectory, projectId!);
  try {
    formStore.submit(formId, { name: "宋三", team: "运营" }, { source: "preview", requestId: "a3" });
  } finally { formStore.close(); }
  await openFormResults();
  await press("[data-form-to-dataset]");
  await cardButton("已转成《活动报名 · 答卷》", "打开");
  await waitFor("document.body.dataset.desktopSurface === 'dataset'", 15_000);
  await waitFor(`${activeObject}?.id === ${text(table!.id)}`, 15_000);
  const datasetStore = openDatasetStore(homeDirectory, projectId!);
  try {
    const appended = datasetStore.get(table!.id);
    assert.equal(appended.rows.length, 3);
    assert.ok(appended.rows.some(row => row.cells[appended.columns[0]!.id] === "a3"));
  } finally { datasetStore.close(); }

  // 3. Lingguang: a spark turns into a document and into a Goal; the spark stays and remembers both.
  await openPlugin("lingguang", projectId!);
  await press("[data-lingguang-capture]");
  await card("已新建");
  await typeInto("[data-lingguang-title]", "展台改成开放式");
  await views.lingguang.waitFor(`${visible("[data-lingguang-save-status]")}?.textContent === '已保存'`, 15_000);
  const spark = await current("lingguang_spark");
  assert.equal(spark?.kind, "lingguang_spark");
  await press("[data-lingguang-to-doc]");
  await cardButton("已转成《展台改成开放式》", "打开");
  await waitFor("document.body.dataset.desktopSurface === 'pages'", 15_000);
  await views.pages.waitFor(`${visible("[data-pages-title]")}?.value === '展台改成开放式'`, 15_000);
  const page = await current("pages_document");
  const fromSpark = await describe({ kind: "pages_document", id: page!.id, project_id: projectId });
  assert.ok(fromSpark.associations.some(link => link.label.includes("来自《展台改成开放式》")), `document says where it came from: ${text(fromSpark.associations)}`);
  await openPlugin("lingguang", projectId!);
  // The spark was open on Lingguang's page when the person went to the document, so after this reload the workbench reopens it
  // there (tab-workspace's `reopenRecord`): Lingguang's frame is asked for the spark (`open-record`) once its page is ready, and a row
  // pressed while it opens is covered by its editor mid-click. The step starts from the reopened spark, the state the reopen ends in.
  await views.lingguang.waitFor(`Boolean(${visible("[data-lingguang-back]")}) && ${visible("[data-lingguang-title]")}?.value === ${text("展台改成开放式")}`, 15_000);
  await press("[data-lingguang-to-goal]");
  await card("已建成 Goal《展台改成开放式》");
  const kept = await describe({ kind: "lingguang_spark", id: spark!.id, project_id: projectId });
  assert.equal(kept.state, "ok", "the spark stays");
  const labels = kept.associations.map(link => link.label).join(" | ");
  assert.match(labels, /已转成《展台改成开放式》/u);
  assert.match(labels, /已建成 Goal《展台改成开放式》/u, "the linked object's type comes from its registered placement relation");
  const targets = kept.associations.filter(link => link.type === "derived_into").map(link => link.target);
  assert.equal(targets.length, 2);
  const linkedPage = targets.find(target => target.kind === "object" && target.object.kind === "pages_document");
  const linkedGoal = targets.find(target => target.kind === "object" && target.object.kind === "goal");
  assert.ok(linkedPage?.kind === "object" && linkedGoal?.kind === "object");
  assert.deepEqual(linkedPage.object, { kind: "pages_document", id: page!.id, project_id: projectId });
  assert.equal(linkedGoal.object.project_id, projectId);
  const goal = await describe(linkedGoal.object);
  assert.deepEqual([goal.state, goal.title, goal.object], ["ok", "展台改成开放式", linkedGoal.object]);
  await screenshot("lingguang-converted");

  // 4. AC4 — one Shelf item used in two projects: no copies; deleted, both projects say so and can clean the row up.
  const admitted = await post("/api/platform/shelf/items", { text: "A 厂 12 元，B 厂 15 元，C 厂 11 元。", title: "竞品价格表" });
  const item = admitted.item as { item_id: string; name: string };
  assert.ok(item?.item_id, "admitted into the Shelf");
  // Shelf is a platform part living in the side panel (W2'-2): its tab is its own document, so the steps inside it run there, and
  // what it asks of the page (the shared dialog, the cards) reaches the page through the side panel.
  const shelfShows = async (id: string) => {
    await waitFor("document.querySelector('[data-side-tabs] [role=tab][aria-selected=true]')?.dataset.sideTab === 'plugin:shelf/side'", 15_000);
    await shelf.waitFor(`document.querySelector('[data-shelf-list=materials] [data-shelf-item="${id}"]')?.getAttribute('aria-selected') === 'true'`, 15_000);
  };
  // A row's actions show on hover; the first visible match, or else the first one.
  const inShelf = (selector: string) => shelf.evaluate(`(() => { const all = [...(document.querySelectorAll(${text(selector)}) || [])], node = all.find(node => node.getClientRects().length) || all[0]; node?.click(); return Boolean(node); })()`);
  const useHere = async (project: string, title: string) => {
    // The plugin is named, never placed: `openPlugin=shelf` opens Shelf's side tab on the item.
    await go(`/projects/${project}/?openPlugin=shelf&openItem=${encodeURIComponent(item.item_id)}`);
    await shelfShows(item.item_id);
    await shelf.waitFor("document.querySelector('[data-placement-slot] .placement-bar-where')?.textContent === '个人空间'");
    await shelf.click("[data-placement-slot] .placement-bar");
    await waitFor("document.querySelector('.placement-panel')?.textContent.includes('个人空间')");
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await waitFor("!document.querySelector('.placement-panel')");
    await shelf.waitFor(`Boolean([...(document.querySelectorAll('[data-shelf-use-in-project]') || [])].find(node => node.getClientRects().length))`, 15_000);
    await shelf.click("[data-shelf-use-in-project]");
    await waitFor("document.querySelector('dialog.placement-dialog')?.open", 12_000);
    assert.equal(await evaluate(`document.querySelector('dialog.placement-dialog input[name="project"]:checked')?.value`), project, "the project you are in is the default");
    await click("dialog.placement-dialog [data-placement-confirm]");
    await card(`已用于项目「${title}」`);
  };
  await useHere(projectId!, projectTitle);
  await useHere(other.project_id, "市场活动");
  const shelfItem = { kind: "shelf_item", id: item.item_id, project_id: null };
  const used = await describe(shelfItem);
  assert.equal(used.location?.title, "个人空间", "using it in projects does not move or copy it");
  assert.equal(used.associations.filter(link => link.type === "used_in").length, 2);
  // SYS-15-U14: the same personal object and trusted location panel also work without a surrounding workbench.
  await go("/plugins/shelf?side=side");
  await shelfStandalone.click(`[data-shelf-list=materials] [data-shelf-item="${item.item_id}"]`);
  await shelfStandalone.waitFor("document.querySelector('[data-placement-slot] .placement-bar-where')?.textContent === '个人空间'");
  await shelfStandalone.click("[data-placement-slot] .placement-bar");
  await waitFor("document.querySelector('.placement-panel')?.textContent.includes('个人空间')");
  // From the project, “打开” lands on that very item in the Shelf (a link load, not a list to search through).
  await projectHome(projectId!);
  await press(`[data-placement-related] [data-placement-open="${item.item_id}"]`);
  await shelfShows(item.item_id);
  assert.equal(await shelf.evaluate(`JSON.parse([...(document.querySelectorAll('[data-assistant-context]') || [])].find(node => JSON.parse(node.getAttribute('data-assistant-context') || '{}').object)?.getAttribute('data-assistant-context') || '{}').object?.id`), item.item_id, "the Shelf names the opened item");
  assert.equal(await inShelf(`[data-shelf-list=materials] [data-shelf-item="${item.item_id}"] [data-shelf-row-action="delete"]`), true);
  await shelf.waitFor(`!document.querySelector('[data-shelf-list=materials] [data-shelf-item="${item.item_id}"]')`, 15_000);
  for (const [project, name] of [[other.project_id, "other"], [projectId!, "first"]] as const) {
    await projectHome(project);
    await waitFor(`[...document.querySelectorAll('[data-placement-related] .placement-related-row.is-gone')].some(row => row.innerText.includes('竞品价格表') && row.innerText.includes('原对象已删除'))`, 15_000);
    await screenshot(`shelf-deleted-${name}`);
    await press("[data-placement-related] .placement-related-row.is-gone button", "清理");
    await card("已清理这条关联");
    await waitFor(`![...document.querySelectorAll('[data-placement-related] .placement-related-row')].some(row => row.innerText.includes('竞品价格表'))`, 12_000);
    await reloadPage();
    await waitFor("document.readyState === 'complete'", 12_000);
    await evaluate("new Promise(resolve => setTimeout(resolve, 800))");
    assert.equal(await evaluate<boolean>(`[...document.querySelectorAll('[data-placement-related] .placement-related-row')].some(row => row.innerText.includes('竞品价格表'))`), false, "cleaned up for good");
  }
});
