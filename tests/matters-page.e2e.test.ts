import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { Mainline } from "@molis-ai/molis-work-contracts/services/mainline";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { BACKGROUND_PLUGIN_ID, backgroundPlugin } from "./fixtures/home-background-plugin.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { foldConversation, openSideTool, selectMatter } from "./fixtures/workbench-bar.js";

// The page of matters (specs/work-mainline §4.1, batch 122): one thing at a time from the top of the line to its flag, the same line beside
// the page a step leads to, and everything arranged on the other face. What it says is done is what the thing's own plugin says.

const day = (days: number) => { const at = new Date(Date.now() + days * 86_400_000); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`; };
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const asks = (job: string, title: string, ask: string, who: string, hours: number) => ({ subject: { kind: "homebg_task", id: job }, title, state: "approval", waiting: true, details: [], updated_at: ago(hours), executor: { kind: "character", label: who },
  serves: [{ kind: "homebg_task", id: job }], scope: "project", commands: [], open: null, decisions: [{ id: "d-" + job, ask, changes: [{ label: "Gate", value: "South → East" }],
    answers: [{ role: "approve", action: { capability_id: "homebg.answer" }, input: { job, verdict: "yes" }, summary: `Agree to ${title}` }, { role: "revise", action: { capability_id: "homebg.answer" }, input: { job, verdict: "change" }, summary: `Revise ${title}` }, { role: "reject", action: { capability_id: "homebg.answer" }, input: { job, verdict: "no" }, summary: `Refuse ${title}` }] }] });

const takeShot = ({ command, sessionId }: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>) => async (file: string) => {
  if (!process.env.MATTERS_SHOTS) return;
  const { data } = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
  writeFileSync(join(process.env.MATTERS_SHOTS, file + ".png"), Buffer.from(data, "base64"));
};

test("the bottom menu switches workbenches, searches projects and creates only in the chosen project", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["todo"], requireChrome: true });
  assert.ok(b);
  const { origin, projectId, web, navigate, command, sessionId, click, waitFor, evaluate } = b;
  await startProjectPlugins(b.localHost!, molisWorkHostProjectReference({ projectId: projectId!, databasePath: b.databasePath }));
  const add = async (display_name: string) => (await web.post<{ project: { project_id: string } }>("/api/settings/projects", { display_name, user_confirmed: true })).project.project_id;
  const others = [await add("城市放映计划"), await add("冬季影展")];
  await web.post(`/api/settings/projects/${projectId}/rename`, { display_name: "露天电影周" });
  const items = async (id: string) => (await web.post<{ mainline: Mainline }>(`/projects/${id}/api/mainline/items/view`, {})).mainline.items;
  for (const [i, name] of ["确认周六放映的场地", "发出嘉宾邀请函", "交付第二版海报", "整理观众来信"].entries()) {
    await web.post(`/projects/${projectId}/api/mainline/items/create`, { create_as: { kind: "todo_item", name, date: day(i - 1) }, request_id: "screening-" + i });
  }
  const shot = takeShot(b);
  const panel = "document.querySelector('[data-project-panel]')";
  await b.setViewport(1280, 860);
  await command("Network.enable", {}, sessionId);
  await command("Network.setBlockedURLs", { urls: ["*/api/attention*"] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent(`/projects/${projectId}/`)}` }, sessionId));
  await foldConversation(b);
  await click("[data-bar-menu=projects]");
  await waitFor(`${panel}.querySelector('[data-ml-path] [data-mt-retry]')?.checkVisibility()`);
  assert.equal(await evaluate(`${panel}.querySelector('[data-stop=clear]')`), null, "a missing timeline is not an empty one");
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await click("[data-ml-path] [data-mt-retry]");
  await waitFor(`${panel}.querySelectorAll('[data-project-step]').length === 2 && ${panel}.querySelector('.mt-line')?.textContent.includes('整理观众来信')`);
  await waitFor(`!${panel}.getAnimations({subtree:true}).some(a => a.playState === 'running')`);
  const inSight = `(() => {
    const line = document.querySelector('[data-ml-path]'), bounds = line.getBoundingClientRect();
    const next = [...line.querySelectorAll('.mt-row')].slice(0, 2);
    return next.length === 2 && next.every(row => {
      const rect = row.getBoundingClientRect();
      return row.checkVisibility() && rect.height > 0 && rect.width > 0 && rect.top >= bounds.top &&
        rect.bottom <= Math.min(bounds.bottom, document.querySelector('.ml-foot').getBoundingClientRect().top);
    });
  })()`;
  assert.ok(await evaluate(inSight), "the expanded item leaves space for the next two titles");
  await shot("projects-desktop");
  await b.setViewport(390, 844, true);
  await waitFor(`${panel}.getBoundingClientRect().right <= innerWidth && ${panel}.scrollWidth <= ${panel}.clientWidth`);
  assert.ok(await evaluate(inSight), "the next steps are readable before scrolling on a phone");
  await shot("projects-phone");
  await click("[data-ml-path] [data-mt-details]");
  await waitFor("document.querySelector('[data-ml-path] .mt-inside')?.checkVisibility()");
  await click("[data-ml-path] [data-mt-details]");
  await click("[data-project-choose]");
  await waitFor("document.activeElement.matches('[data-project-find]')");
  await shot("projects-picker");
  await command("Input.insertText", { text: "没有这个项目" }, sessionId);
  await waitFor("document.querySelector('[data-project-empty]').checkVisibility()");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await waitFor("document.activeElement.matches('[data-project-choose]')");
  const next = '[data-project-step="1"]';
  const target = await evaluate<string>(`document.querySelector('${next}').pathname.split('/')[2]`);
  assert.ok(others.includes(target));
  await navigate(() => click(next));
  await waitFor(`location.pathname === '/projects/${target}/' && !location.search && ${panel}?.checkVisibility() && ${panel}.querySelector('.mt-line')?.checkVisibility()`);
  await shot("projects-empty");
  await click("[data-ml-create-open]");
  await waitFor("document.activeElement.matches('[data-mainline-create-input]')");
  await command("Input.insertText", { text: "试映清单" }, sessionId);
  await click("[data-ml-create-submit]");
  await waitFor(`${panel}.querySelector('.mt-line').textContent.includes('试映清单')`);
  assert.deepEqual((await items(target)).map(item => item.name), ["试映清单"]);
  const original = await items(projectId!);
  assert.equal(original.some(item => item.name === "试映清单"), false);
  // The other project now has a current to-do whose source tab this window has never opened.
  await web.post(`/projects/${projectId}/api/mainline/switch`, { item_id: original[0]!.item_id });
  await click("[data-project-choose]");
  await command("Input.insertText", { text: "露天电影" }, sessionId);
  assert.equal(await evaluate("document.querySelectorAll('[data-project-choice]:not([hidden])').length"), 1);
  await navigate(() => click("[data-project-choice]:not([hidden])"));
  await waitFor(`location.pathname === '/projects/${projectId}/' && ${panel}?.checkVisibility() && ${panel}.querySelector('.mt-line')?.textContent.includes('整理观众来信')`);
  await b.surfaceReady(builtinPluginUuid("todo"));
  await waitFor(`[...document.querySelectorAll('[data-work-surface="${builtinPluginUuid("todo")}"]')].some(node => node.checkVisibility())`);
  assert.equal(await evaluate(`${panel}.checkVisibility()`), true, "opening the restored source keeps the project menu available");
  await click("[data-project-more]");
  await waitFor("document.querySelector('[data-project-home]').checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-project-home]').textContent.trim()"), "露天电影周");
  await shot("projects-actions");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await waitFor("document.activeElement.matches('[data-project-more]') && document.querySelector('[data-project-actions]').hidden");
  await click("[data-project-choose]");
  await click("button[data-project-choice]");
  await waitFor("document.activeElement.matches('[data-project-choose]')");
  await navigate(() => command("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }, sessionId));
  await waitFor(`location.pathname === '/projects/${target}/' && ${panel}?.checkVisibility() && ${panel}.querySelector('.mt-line')?.textContent.includes('试映清单')`);
});

test("MLN-08: the project menu keeps the name and the current matter through creation, switching only when asked", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["todo"], requireChrome: true });
  assert.ok(b);
  const { projectId, sessionId, command, web, click, waitFor, evaluate } = b;
  const read = () => web.post<{ mainline: Mainline; resolved: Record<string, { title: string }> }>(`/projects/${projectId}/api/mainline/items/view`, {});
  const focused = "document.activeElement.matches('[data-mainline-create-input]')";
  const chosen = () => evaluate<string[]>(`[...document.querySelectorAll('[data-ml-create-kind][aria-pressed=true]')].map(el => el.dataset.mlCreateKind)`);
  const closed = "document.querySelector('[data-project-panel]').hidden";
  await b.setViewport(1060, 790);
  await b.navigate(() => command("Page.navigate", { url: `${b.origin}/locale?lang=zh&next=${encodeURIComponent(`/projects/${projectId}/`)}` }, sessionId));
  await foldConversation(b);
  await click("[data-bar-menu=projects]");
  await click("[data-ml-create-open]");
  await waitFor(`${focused} && document.querySelector('[data-ml-create-kind=todo_item]')?.checkVisibility()`);
  assert.deepEqual(await chosen(), [""]);
  assert.equal(await evaluate("document.querySelector('[data-ml-create-submit]').disabled"), true);
  const title = "Plan  the open day";
  await command("Input.insertText", { text: title }, sessionId);
  await click("[data-ml-create-kind=todo_item]");
  assert.deepEqual(await chosen(), ["todo_item"]);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await waitFor("document.activeElement.matches('[data-ml-create-open]')");
  await click("[data-ml-create-open]");
  assert.equal(await evaluate("document.activeElement.value"), title);
  assert.deepEqual(await chosen(), ["todo_item"]);
  assert.equal((await read()).mainline.items.length, 0, "choosing a type and folding the editor never create anything");
  await click("[data-ml-create-submit]");
  await waitFor(`document.querySelector('[data-ml-path] .mt-line')?.textContent.includes(${JSON.stringify(title)})`);
  assert.equal(await evaluate(closed), false);
  const { mainline, resolved } = await read(), first = mainline.items[0]!;
  assert.equal(mainline.items.length, 1);
  assert.equal(mainline.current, null);
  assert.equal(first.source?.kind, "todo_item");
  assert.equal(resolved[first.item_id]!.title, title);
  await click("[data-ml-index-open]");
  await waitFor(`document.querySelector('[data-ml-pick="${first.item_id}"]')?.checkVisibility()`);
  await click("[data-ml-back]");
  await waitFor("document.querySelector('[data-ml-path] .mt-line')?.checkVisibility()");
  await click("[data-ml-index-open]");
  await click(`[data-ml-pick="${first.item_id}"]`);
  await waitFor(closed);
  assert.equal((await read()).mainline.current, first.item_id);

  // At the same width, a mouse still gets a compact close button. Exercise it before moving to touch.
  await b.setViewport(320, 740);
  await foldConversation(b);
  await click("[data-bar-menu=projects]");
  await click("[data-ml-create-open]");
  await waitFor(focused);
  assert.deepEqual(await evaluate(`(() => {
    const box = document.querySelector('[data-ml-create-close]').getBoundingClientRect();
    return [matchMedia('(pointer: fine)').matches, box.width, box.height];
  })()`), [true, 28, 28]);
  await click("[data-ml-create-close]");
  await waitFor("document.activeElement.matches('[data-ml-create-open]')");
  await click("[data-bar-menu=projects]");
  await waitFor(closed);

  // Mobile viewport metrics alone do not enable touch input.
  await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
  await b.setViewport(320, 740, true);
  await waitFor("matchMedia('(pointer: coarse)').matches");
  await foldConversation(b);
  await click("[data-bar-menu=projects]");
  await click("[data-ml-create-open]");
  await waitFor(focused);
  assert.equal(await evaluate("document.activeElement.value"), "");
  assert.deepEqual(await chosen(), [""]);
  await command("Input.insertText", { text: "核对  场地安排" }, sessionId);
  assert.ok(await evaluate(`[...document.querySelectorAll('[data-ml-create-form] :is(input,button)')].every(control => {
    const box = control.getBoundingClientRect(), panel = document.querySelector('[data-project-panel]').getBoundingClientRect();
    return box.width >= 44 && box.height >= 44 && box.top >= panel.top && box.bottom <= panel.bottom &&
      box.left >= panel.left && box.right <= panel.right && control.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  })`), "all of the editor is reachable on a narrow screen");
  for (const type of ["rawKeyDown", "char", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "char" ? { text: "\r" } : {}) }, sessionId);
  }
  await waitFor("document.querySelector('[data-ml-path] .mt-line')?.textContent.includes('核对  场地安排')");
  assert.equal(await evaluate(closed), false);
  const { mainline: after } = await read();
  assert.equal(after.items.length, 2);
  assert.equal(after.current, first.item_id);
  const light = after.items.find(item => item.item_id !== first.item_id);
  assert.equal(light?.name, "核对  场地安排");
  assert.equal(light.source, undefined);
  await t.test("the narrow project menu opens a matter in place and carries its unsent request into the single matters tab", async () => {
    const field = `[data-mt-name="ask:${light.item_id}"] input`;
    await click(`[data-ml-path] [data-mt-start="${light.item_id}"]`);
    await waitFor(`document.querySelector('[data-ml-path] [data-mt-ask="${light.item_id}"]')?.checkVisibility()`);
    await click(`[data-ml-path] [data-mt-menu="${light.item_id}"]`);
    const rename = pageText("zh")("workbench.mainline.rename-item");
    const choice = await evaluate<string>(`[...document.querySelectorAll('[data-choice]')].find(el => el.textContent.startsWith(${JSON.stringify(rename)}))?.dataset.choice`);
    await click(`[data-choice="${choice}"]`);
    await waitFor(`document.activeElement.matches('[data-ml-path] [data-mt-name="rename:${light.item_id}"] input')`);
    await click(`[data-ml-path] [data-mt-cancel-edit="${light.item_id}"]`);
    await click(`[data-ml-path] [data-mt-ask="${light.item_id}"]`);
    await waitFor(`document.activeElement.matches('[data-ml-path] ${field}')`);
    assert.equal(await evaluate("document.activeElement.value"), light.name);
    const words = "先核对  场地人数";
    await command("Input.insertText", { text: words }, sessionId);
    assert.equal(await evaluate("document.querySelectorAll('[data-system-owner=matters],[data-system-owner=work-item]').length"), 0);
    assert.ok(await evaluate(`(() => {
      const panel = document.querySelector('[data-project-panel]').getBoundingClientRect();
      const title = document.querySelector('[data-ml-path] [data-stop=now] .mt-title').getBoundingClientRect();
      return [...document.activeElement.form.elements].every(el => {
        const box = el.getBoundingClientRect();
        return box.top >= title.bottom && box.left >= panel.left && box.right <= panel.right && box.width >= 44;
      });
    })()`));
    await takeShot(b)("0-menu-request");
    await click("[data-mainline-all]");
    await waitFor(closed);
    await waitFor(`document.querySelector('.mt-face ${field}')?.checkVisibility()`);
    assert.equal(await evaluate(`document.querySelector('.mt-face ${field}').value`), words);
    assert.equal(await evaluate("document.querySelectorAll('[data-system-owner=matters]').length"), 1);
    assert.equal(await evaluate("document.querySelectorAll('[data-system-owner=work-item]').length"), 0);
    assert.equal((await read()).mainline.current, first.item_id);
    await click(`.mt-face [data-mt-cancel-edit="${light.item_id}"]`);
  });

  await t.test("a request written without a tab follows its matter on the first explicit switch through the index", async () => {
    const tab = await evaluate<string>("document.querySelector('[data-system-owner=matters]').dataset.systemTab");
    await click(`[data-tab-id="${tab}"] [data-tab-close]`);
    await waitFor("!document.querySelector('[data-system-owner=matters]')");
    await b.reloadPage();
    await foldConversation(b);
    await click("[data-bar-menu=projects]");
    const start = `[data-ml-path] [data-mt-start="${light.item_id}"]`;
    await waitFor(`document.querySelector('${start}')?.checkVisibility()`);
    assert.equal(await evaluate("document.querySelectorAll('[data-system-owner=matters]').length"), 0);
    await click(start);
    await waitFor(`document.querySelector('[data-ml-path] [data-mt-ask="${light.item_id}"]')?.checkVisibility()`);
    await click(`[data-ml-path] [data-mt-ask="${light.item_id}"]`);
    const field = `[data-mt-name="ask:${light.item_id}"] input`, words = "先确认  进场时间";
    await waitFor(`document.activeElement.matches('[data-ml-path] ${field}')`);
    await command("Input.insertText", { text: words }, sessionId);
    await click("[data-ml-index-open]");
    assert.equal(await evaluate(`document.querySelectorAll('[data-ml-pick="${first.item_id}"]').length`), 1, "recent items appear just once");
    await click(`[data-ml-pick="${light.item_id}"]`);
    await waitFor(closed);
    assert.equal((await read()).mainline.current, light.item_id);
    await waitFor(`document.querySelector('.mt-face [data-mt-menu="${light.item_id}"]')?.checkVisibility()`);
    assert.equal(await evaluate(`document.querySelector('.mt-face ${field}')?.value`), words);
    assert.equal(await evaluate("document.querySelectorAll('[data-system-owner=matters]').length"), 1);
    assert.equal(await evaluate("document.querySelectorAll('[data-system-owner=work-item]').length"), 0);
    await click(`.mt-face [data-mt-cancel-edit="${light.item_id}"]`);
  });

  await command("Emulation.setTouchEmulationEnabled", { enabled: false }, sessionId);
  await waitFor("matchMedia('(pointer: fine)').matches");
  await t.test("a late save leaves the search in progress and the newly matching matter in its results", async () => {
    await b.setViewport(1060, 790);
    await foldConversation(b);
    for (let i = 1; i <= 7; i++) await web.post(`/projects/${projectId}/api/mainline/items/create`, { name: `Booth ${i}` });
    await click("[data-bar-menu=projects]");
    await waitFor("!document.querySelector('[data-ml-search]').hidden");
    await click("[data-ml-create-open]");
    await waitFor(focused);
    await command("Input.insertText", { text: "West entrance" }, sessionId);
    const receipt = Promise.withResolvers<string>();
    const off = b.on("Fetch.requestPaused", (event, session) => {
      if (session === sessionId) receipt.resolve(String(event.requestId));
    });
    await command("Fetch.enable", { patterns: [{ urlPattern: "*/api/mainline/items/create", requestStage: "Response" }] }, sessionId);
    try {
      await click("[data-ml-create-submit]");
      const requestId = await receipt.promise;
      await click("[data-ml-create-close]");
      await click("[data-ml-index-open]");
      await waitFor("document.activeElement.matches('[data-mainline-search]')");
      await command("Input.insertText", { text: "West" }, sessionId);
      await command("Fetch.continueRequest", { requestId }, sessionId);
    } finally { off(); await command("Fetch.disable", {}, sessionId); }
    await waitFor("document.querySelector('[data-mainline-create-input]').value === ''");
    assert.deepEqual(await evaluate("[document.activeElement.matches('[data-mainline-search]'), document.querySelector('[data-mainline-search]').value]"), [true, "West"]);
    const { mainline: saved } = await read();
    assert.equal(saved.current, light.item_id);
    const matches = saved.items.filter(item => item.name === "West entrance");
    assert.equal(matches.length, 1);
    await waitFor(`document.querySelector('[data-ml-pick="${matches[0]!.item_id}"]')?.checkVisibility()`);
    assert.equal(await evaluate("document.querySelectorAll('[data-ml-pick]').length"), 1);
    await click("[data-mainline-all]");
    await waitFor("document.querySelector('[data-mt-face=all][aria-pressed=true]')?.checkVisibility() && document.querySelector('[data-project-panel]').hidden");
  });
});

test("the line of matters is worked one thing at a time, comes along to a plugin's page and back, and everything is arranged on its other face", { timeout: 240_000 }, async t => {
  const later: ReturnType<typeof asks>[] = [];
  const plugin = backgroundPlugin(() => ({ source: { surface: BACKGROUND_PLUGIN_ID, title: "Editors", icon: "code" }, tasks: [asks("gate", "Saturday guide", "Open at the east gate?", "Editor", 5), asks("deps", "Sign-up page", "Download two packages?", "Developer", 1), ...later]
    .filter(task => !plugin.state.answers.some(answer => answer.job === task.subject.id)) }), { reader: true });
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["todo", "jelly", "pages"], requireChrome: true }, { project: [plugin.definition] });
  assert.ok(browser);
  const { origin, projectId, web, command, sessionId, navigate, click, waitFor, evaluate } = browser, api = (path: string) => `/projects/${projectId}/api/mainline/${path}`;
  await startProjectPlugins(browser.localHost!, molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath }));
  type Item = { item: { item_id: string; source?: { kind: string; id: string } } };
  const item = async (body: object) => (await web.post<Item>(api("items/create"), body)).item;
  const guide = await item({ name: "Update the guide" });
  await web.post(api("holds/bind"), { subject: { kind: "homebg_task", id: "gate" }, target: { kind: "work_item", id: guide.item_id } });
  const reminder = await item({ create_as: { kind: "todo_item", name: "Finish the reminder", date: day(0) }, request_id: "t1" });
  const venue = "Follow up with the venue about the delivery entrance, the side gate and weekend opening hours";
  await item({ create_as: { kind: "todo_item", name: venue, date: day(3) }, request_id: "t2" });
  await item({ name: "Book the celebration dinner venue" });
  await browser.setViewport(1280, 860);
  const shot = takeShot(browser);
  const title = (stop: string) => `document.querySelector('.mt-face [data-stop="${stop}"] .mt-title')?.textContent`, rail = (stop: string) => `document.querySelector('[data-matters-rail] [data-stop="${stop}"] .mt-title')?.textContent`;
  const priority = async () => (await web.post<{ mainline: Mainline }>(api("items/view"), {})).mainline.first;
  const menuTitle = "document.querySelector('[data-ml-path] [data-stop=now] .mt-title')?.textContent";
  const said = (selector: string) => evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(one => one.textContent)`);
  const type = (selector: string, words: string) => evaluate(`{ const input = document.querySelector(${JSON.stringify(selector)}); input.value = ${JSON.stringify(words)}; input.dispatchEvent(new Event('input', { bubbles: true })); input.form.requestSubmit(); }`);
  const en = pageText("en");
  const choose = async (from: string, words: string) => { await click(from); await waitFor("!!document.querySelector('[data-choice]')");
    await evaluate(`[...document.querySelectorAll('[data-choice]')].find(one => one.textContent.startsWith(${JSON.stringify(words)})).click()`); };
  const key = async (name: string) => { for (const step of ["rawKeyDown", "char", "keyUp"]) await command("Input.dispatchKeyEvent", { type: step, key: name, code: name, windowsVirtualKeyCode: 13, ...(step === "char" ? { text: "\r" } : {}) }, sessionId); };
  /** What has just come up takes no press for a moment, so a second Return never answers it; and nothing is still on its way. */
  const atRest = () => waitFor("!document.querySelector('[data-calm]') && !document.getAnimations().some(one => one.effect?.target?.closest?.('.mt-line'))");
  await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${projectId}/`)}` }, sessionId));

  await t.test("it opens from the project's menu, with the one that waited longest before the person", async () => {
    await foldConversation(browser);
    await click("[data-bar-menu=projects]");
    await waitFor(`${menuTitle} === 'Open at the east gate?'`);
    assert.ok(await evaluate(`(() => {
      const menu = document.querySelector('[data-project-panel]');
      const row = menu.querySelector('[data-ml-path] [data-stop=ahead] [data-mt-ahead]');
      const label = row?.querySelector('[data-mt-text]'), time = row?.querySelector('time');
      if (!label || !time?.textContent.trim()) return false;
      const title = label.getBoundingClientRect(), date = time.getBoundingClientRect(), style = getComputedStyle(label);
      const panel = menu.getBoundingClientRect();
      return panel.left >= 0 && panel.right <= innerWidth && menu.scrollWidth <= menu.clientWidth &&
        title.height > parseFloat(style.lineHeight) && label.scrollWidth <= label.clientWidth &&
        style.paddingBlockStart === "0px" && style.paddingBlockEnd === "0px" &&
        title.width > 0 && date.width > 0 && panel.left <= title.left && title.right <= date.left && date.right <= panel.right &&
        title.top < date.bottom && date.top < title.bottom;
    })()`), "a dated matter keeps the title and date side by side inside the open project menu");
    const line = await said("[data-ml-path] .mt-title, [data-ml-path] .mt-row [data-mt-text]");
    assert.deepEqual(line, ["Open at the east gate?", "Download two packages?", "Finish the reminder", venue, "Book the celebration dinner venue"]);
    await atRest();
    await shot("0-project-line");
    assert.ok(await evaluate("document.querySelector('[data-ml-path] [data-stop=far] [data-mt-text]').getBoundingClientRect().bottom <= document.querySelector('.ml-foot').getBoundingClientRect().top"), "a decision with a change preview still leaves both following questions in view");
    assert.deepEqual(await said("[data-ml-index-open] span"), [en("workbench.project-menu.pending", { n: 3 })]);
    const before = await priority();
    assert.ok(await evaluate("document.querySelector('[data-ml-path] [data-mt-preview] time')?.textContent.trim()"));
    await click("[data-ml-path] [data-stop=next] [data-mt-preview]");
    await waitFor(`${menuTitle} === 'Download two packages?'`);
    await atRest();
    assert.deepEqual(await said("[data-ml-path] .mt-title, [data-ml-path] .mt-row [data-mt-text]"), line);
    assert.equal(await evaluate("document.querySelectorAll('[data-ml-path] [data-stop=now]').length"), 1);
    assert.deepEqual(await priority(), before, "reading a decision must not prioritize it");
    const arrow = async (key: "ArrowUp" | "ArrowDown") => {
      for (const type of ["rawKeyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key, code: key }, sessionId);
      assert.equal(await evaluate("document.activeElement.matches('[data-ml-path] [data-stop=now] button')"), true, `${key} moves from the heading to a control of this decision`);
    };
    assert.ok(await evaluate("document.activeElement.matches('[data-ml-path] .mt-title')"));
    await arrow("ArrowDown");
    await evaluate("document.querySelector('[data-ml-path] .mt-title').focus()");
    await arrow("ArrowUp");
    await shot("0-project-second");
    await click("[data-mainline-all]");
    await waitFor(`${title("now")} === 'Download two packages?'`);
    await waitFor("document.querySelector('[data-project-panel]').hidden");
    await click("[data-bar-menu=projects]");
    await waitFor(`${menuTitle} === 'Download two packages?'`);
    await click("[data-ml-path] [data-stop=next] [data-mt-preview]");
    await waitFor(`${menuTitle} === 'Open at the east gate?'`);
    await atRest();
    await click("[data-mainline-all]");
    await waitFor(`${title("now")} === 'Open at the east gate?'`);
    assert.equal(await evaluate("document.querySelectorAll('[data-system-owner=matters]').length"), 1, "reuse the same tab");
    assert.deepEqual(await said(".mt-face .mt-title, .mt-face .mt-row [data-mt-text]"), line);
    await waitFor("!document.querySelector('[data-ml-path] [data-task-decision]')");
    assert.match(await evaluate("document.querySelector('.mt-face [data-stop=now] .mt-lead').textContent"), /Update the guide.*Editor/s, "why it is first: whose it is and who stands still");
    assert.deepEqual(await said('.mt-face [data-stop="next"] [data-mt-text], .mt-face [data-stop="far"] [data-mt-text]'), ["Download two packages?", "Finish the reminder"]);
    assert.deepEqual(await said('.mt-face [data-stop="ahead"] [data-mt-text]'), [venue]);
    assert.deepEqual(await said('.mt-face [data-stop="idle"] [data-mt-text]'), ["Book the celebration dinner venue"]);
    await shot("1-line");
    const details = `[data-mt-details="${guide.item_id}"]`;
    await click(details);
    await waitFor(`!!document.querySelector('.mt-face [data-stop=now] [data-mt-thing][data-mt-of="${guide.item_id}"]')`);
    await shot("1-expanded");
    await click(details);
    assert.equal(await evaluate("!!document.querySelector('.mt-face [data-stop=now] .mt-inside')"), false);
    assert.equal(await evaluate(title("now")), "Open at the east gate?", "looking at materials does not answer the decision");
  });

  await t.test("hover reads only the matter under the pointer, clicking holds it without doing it first, leaving or Escape restores the line", async () => {
    const guideTitle = '.mt-face [data-stop=now] [data-mt-refs]', todo = `.mt-face [data-mt-refs="${reminder.item_id}"]`;
    const open = "document.querySelector('#mt-contents')?.open", who = "document.querySelector('#mt-owner')?.textContent";
    const rect = (selector: string) => evaluate<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const move = async (selector: string) => command("Input.dispatchMouseEvent", { type: "mouseMoved", ...await rect(selector) }, sessionId);
    const other = ".mt-head h1";
    await atRest();
    assert.equal(await evaluate("!!document.querySelector('[data-side-tool=item-contents]')"), false);
    const initial = await rect(guideTitle);
    await move(guideTitle);
    await waitFor(`${open} && ${who} === "Update the guide" && !!document.querySelector("#mt-contents [data-ref-open]")`);
    assert.equal(await evaluate("document.querySelector('#mt-contents').hasAttribute('data-pinned')"), false);
    assert.deepEqual(await rect(guideTitle), initial);
    await move("#mt-contents");
    await shot("1a-hover");
    await move(other);
    await waitFor(`!${open}`);

    await move(todo);
    await waitFor(`${open} && ${who} === "Finish the reminder"`);
    await click(todo);
    await move(guideTitle);
    await waitFor(`!!document.querySelector("#mt-contents[data-pinned] [data-ref-open]")`);
    assert.deepEqual(await said("#mt-contents [data-ref-open] span"), ["Finish the reminder"]);
    assert.equal(await evaluate(title("now")), "Open at the east gate?");
    await shot("1b-pin");
    await click(guideTitle);
    await waitFor(`${who} === "Update the guide" && !!document.querySelector("#mt-contents[data-pinned]")`);
    await click("#mt-contents [data-ref-close]");
    await waitFor(`!${open}`);
    await click(todo);
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await waitFor(`!${open}`);
    assert.equal(await evaluate(`document.activeElement === document.querySelector('${todo}')`), true);
    assert.equal(await evaluate("document.querySelector('[data-bar-menu=projects]').hasAttribute('data-matter')"), false);
    assert.equal(await evaluate(title("now")), "Open at the east gate?");
    await move(other);
  });

  await t.test("a failed read can be retried, and a narrow pane uses a dismissible sheet for just this matter", async () => {
    const trigger = `.mt-face [data-mt-refs="${reminder.item_id}"]`;
    await command("Network.enable", {}, sessionId);
    try {
      await command("Network.setBlockedURLs", { urls: ["*/api/mainline/items/contents/view*"] }, sessionId);
      await click(trigger);
      await waitFor("!!document.querySelector('#mt-contents [data-ref-retry]')");
      assert.deepEqual(await said("#mt-contents [data-ref-open] span"), []);
    } finally { await command("Network.setBlockedURLs", { urls: [] }, sessionId); }
    await click("[data-ref-retry]");
    await waitFor("!!document.querySelector('#mt-contents [data-ref-open]')");
    await click(trigger);
    for (const width of [600, 390]) {
      await browser.setViewport(width, 844);
      await waitFor("document.querySelector('.mt-face').clientWidth <= 600");
      await click(trigger);
      await waitFor("!!document.querySelector('#mt-contents:modal [data-ref-open]')");
      assert.equal(await evaluate("document.querySelector('#mt-contents').getBoundingClientRect().right <= innerWidth"), true);
      await shot("1c-sheet-" + width);
      await click("#mt-contents [data-ref-close]");
      await waitFor("!document.querySelector('#mt-contents')?.open");
    }
    await browser.setViewport(1280, 860);
    await atRest();
  });

  await t.test("what was put off waits nowhere until its day: not first on the line, not in the numbers of the menu; taken back, it is there again", async () => {
    const waits = `document.querySelector('[data-ml-pick="${guide.item_id}"]')?.closest('[data-ml-scroll]') && !!document.querySelector('[data-ml-pick="${guide.item_id}"]').parentElement.querySelector('.ml-badge-wait')`;
    await waitFor(`${waits} === true`);
    await atRest();
    await click("[data-bar-menu=projects]");
    await waitFor(`${menuTitle} === 'Open at the east gate?'`);
    await click("[data-ml-path] [data-stop=now] [data-mt-off]");
    await waitFor("!!document.querySelector('[data-choice]')");
    await click("[data-choice]");
    await waitFor(`${title("now")} === 'Download two packages?' && ${menuTitle} === ${title("now")} && ${waits} === false`);
    assert.equal(await evaluate("document.querySelector('[data-project-panel]').hidden"), false);
    await atRest();
    await evaluate("[...document.querySelectorAll('[data-ml-path] [data-mt-ahead]')].find(one => one.textContent.includes('Update the guide')).click()");
    await waitFor("document.querySelector('[data-ml-path] [data-mt-resume]')?.checkVisibility()");
    assert.equal(await evaluate(waits), false, "opening a deferred step does not resume it");
    await click("[data-ml-path] [data-stop=next] [data-mt-preview]");
    await waitFor(`${menuTitle} === 'Download two packages?'`);
    await click("[data-bar-menu=projects]");
    await evaluate("[...document.querySelectorAll('.mt-face [data-mt-ahead]')].find(one => one.closest('[data-stop]').textContent.includes('Update the guide')).click()");
    await waitFor(`${title("now")} === 'Open at the east gate?' && ${waits} === true`);
    await atRest();
  });

  await t.test("a decision draft follows its question from the menu to the page and back; cancelling never sends it", async () => {
    await click("[data-bar-menu=projects]");
    await waitFor(`${menuTitle} === 'Open at the east gate?'`);
    await click("[data-ml-path] [data-decision-answer=revise]");
    await waitFor("document.activeElement.matches('[data-ml-path] [data-decision-note]')");
    await command("Input.insertText", { text: "Leave  room" }, sessionId);
    await click("[data-mainline-all]");
    await waitFor("document.querySelector('.mt-face [data-decision-note]')?.value === 'Leave  room'");
    await evaluate("const field = document.querySelector('.mt-face [data-decision-note]'); field.focus(); field.setSelectionRange(field.value.length, field.value.length)");
    await command("Input.insertText", { text: " for vans" }, sessionId);
    await click("[data-bar-menu=projects]");
    await waitFor("document.querySelector('[data-ml-path] [data-decision-note]')?.value === 'Leave  room for vans'");
    await click("[data-ml-path] [data-decision-cancel]");
    await waitFor("!document.querySelector('.mt-face [data-decision-note], [data-ml-path] [data-decision-note]')");
    assert.deepEqual(plugin.state.answers, []);
    await click("[data-bar-menu=projects]");
  });

  await t.test("Return answers it, the next one comes up under the same keys, and what a plugin does not call done is not called done", async () => {
    await click("[data-bar-menu=projects]");
    await waitFor(`${menuTitle} === 'Open at the east gate?'`);
    await evaluate("document.querySelector('[data-ml-path] [data-stop=now] .mw-btn--primary').focus()");
    await key("Enter");
    await waitFor(`${title("now")} === 'Download two packages?' && ${menuTitle} === ${title("now")}`);
    assert.deepEqual(plugin.state.answers.map(answer => [answer.job, answer.verdict]), [["gate", "yes"]]);
    assert.deepEqual(await said('.mt-face [data-stop="done"] [data-mt-text]'), ["Open at the east gate?"]);
    assert.deepEqual(await said('[data-ml-path] [data-stop="done"] [data-mt-text]'), ["Open at the east gate?"]);
    await waitFor("document.activeElement?.closest('[data-ml-path] [data-stop=now]')?.querySelector('.mt-title')?.textContent === 'Download two packages?'");
    await atRest();
    await click("[data-mainline-all]");
    await waitFor("document.querySelector('[data-project-panel]').hidden");
    await evaluate("document.querySelector('.mt-face [data-stop=now] .mw-btn--primary').focus()");
    await key("Enter");
    await waitFor(`${title("now")} === 'Finish the reminder'`);
    await waitFor("document.activeElement?.closest('.mt-face [data-stop=now]')?.querySelector('.mt-title')?.textContent === 'Finish the reminder'");
    assert.deepEqual(await said('.mt-face [data-stop="idle"] [data-mt-text]'), ["Update the guide", "Book the celebration dinner venue"], "nobody is on the guide any more, and it is not done either");
  });

  await t.test("going to the to-do takes the line along to the directory's place; it is marked done from there, by the to-do itself, and taken back", async () => {
    await atRest();
    const details = `[data-mt-details="${reminder.item_id}"]`;
    await click(details);
    await waitFor(`document.querySelector('.mt-face [data-stop=now] .mt-thing')?.textContent.includes('Finish the reminder')`);
    const updates = await said(".mt-face [data-stop=now] .mt-progress span");
    assert.ok(updates.includes("Finish the reminder"), "the owner's update is visible");
    assert.ok(!updates.includes("Follow up with the venue"), "unrelated work in the same plugin is kept out");
    await shot("1-progress");
    await click(details);
    await click(".mt-face [data-stop=now] .mt-acts [data-mt-go]");
    await browser.surfaceReady(builtinPluginUuid("todo"));
    await waitFor(`${rail("now")} === 'Finish the reminder' && !document.querySelector('[data-directory-list]').checkVisibility()`);
    await waitFor("!!document.querySelector('[data-matters-rail] [data-stop=\"now\"] [data-mt-finish]')");
    await atRest();
    // Redrawing the rail while its title holds keyboard focus keeps focus on the title button (not dropped to body or a non-focusable data-mt-text).
    await evaluate("document.querySelector('[data-matters-rail] .mt-title').focus()");
    later.push(asks("rail-focus", "Focus check", "Keep rail focus?", "Editor", 2));
    await evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
    await waitFor("[...document.querySelectorAll('[data-matters-rail] [data-stop=\"next\"] [data-mt-text]')].some(one => one.textContent === 'Keep rail focus?')");
    assert.equal(await evaluate("document.activeElement?.matches('[data-matters-rail] .mt-title')"), true, "rail redraw preserves focus on its title button");
    await click("[data-bar-menu=projects]");
    await waitFor(`${menuTitle} === 'Finish the reminder'`);
    await click("[data-ml-path] [data-mt-preview]");
    await waitFor(`${menuTitle} === 'Keep rail focus?'`);
    assert.equal(await evaluate(rail("now")), "Finish the reminder", "reading another pending step does not take the rail away from the open to-do");
    await atRest();
    later[0] = asks("rail-focus", "Focus check", "Publish the schedule?", "Editor", 1);
    later[0].decisions[0]!.id = "schedule";
    // Press in the first frame of the replacement, independently of the time it takes to read the new question.
    const reached = await evaluate(`new Promise(resolve => {
      const line = document.querySelector('[data-ml-path]');
      const changed = new MutationObserver(() => {
        if (${menuTitle} !== 'Publish the schedule?') return;
        const approve = line.querySelector('[data-stop=now] [data-decision-answer=approve]:enabled');
        if (!approve) return;
        changed.disconnect();
        let pressed = false;
        approve.addEventListener('click', () => { pressed = true; }, { once: true });
        approve.click();
        resolve(pressed);
      });
      changed.observe(line, { childList: true, subtree: true });
      document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'));
    })`);
    assert.equal(reached, false, "an immediate second press cannot approve a different question");
    await atRest();
    await click("[data-ml-path] [data-decision-answer=revise]");
    await waitFor("document.activeElement.matches('[data-ml-path] [data-decision-note]')");
    await click("[data-ml-path] [data-decision-send]");
    await waitFor("document.querySelector('[data-ml-path] [data-decision-note]')?.getAttribute('aria-invalid') === 'true'");
    await click("[data-ml-path] [data-decision-cancel]");
    await waitFor("!document.querySelector('[data-ml-path] [data-decision-note]')");
    assert.equal(plugin.state.answers.some(answer => answer.job === "rail-focus"), false);
    assert.equal(await evaluate(rail("now")), "Finish the reminder", "an empty revision is not an answer");
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    await waitFor("document.querySelector('[data-project-panel]').hidden");
    assert.equal(await evaluate(rail("now")), "Finish the reminder");
    later.length = 0;
    await evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
    await waitFor("!document.querySelector('[data-matters-rail] [data-stop=\"next\"]')");
    await atRest();
    await shot("2-rail");
    await click("[data-bar-menu=projects]");
    await waitFor(`${menuTitle} === 'Finish the reminder'`);
    await click("[data-ml-path] [data-mt-ahead]");
    await waitFor(`${menuTitle} === ${JSON.stringify(venue)}`);
    await click("[data-bar-menu=projects]");
    assert.equal(await evaluate(rail("now")), "Finish the reminder", "previewing a later matter must leave the rail attached to the open page");
    const done = '[data-matters-rail] [data-stop="now"] [data-mt-finish]';
    assert.equal(await evaluate(`document.querySelectorAll('[data-matters-rail] [data-stop="now"] [data-mt-go]:not(.mt-title)').length`), 0, "its page is in front: nothing to go to");
    await click(done);
    await waitFor(`${rail("clear")} !== undefined`);
    await shot("3-rail-clear");
    await click("[data-matters-rail] [data-mt-wide]");
    await waitFor(`${title("clear")} !== undefined && !document.querySelector('[data-matters-rail]')`);
    assert.equal(await evaluate("document.querySelector('[data-workspace]').dataset.directory"), "closed", "the place was only lent: the directory is closed, as the person has it");
    await click('.mt-face [data-stop="done"]:last-of-type [data-mt-undo], .mt-face [data-mt-undo]');
    await waitFor(`${title("now")} === 'Finish the reminder'`);
  });

  await t.test("the line beside a page is still there after a reload, gives way to the directory when asked, and goes when it is put away", async () => {
    await atRest();
    await click(".mt-face [data-stop=now] .mt-acts [data-mt-go]");
    await waitFor(`${rail("now")} === 'Finish the reminder'`);
    await browser.reloadPage();
    await waitFor(`${rail("now")} === 'Finish the reminder'`);
    await click('[data-mt-side="directory"]');
    await waitFor("document.querySelector('[data-directory-list]').checkVisibility() && !document.querySelector('[data-matters-rail] .mt-line')");
    await click('[data-mt-side="line"]');
    await waitFor(`${rail("now")} === 'Finish the reminder'`);
    await browser.setViewport(700, 860);
    await waitFor("document.querySelector('[data-matters-strip] .mt-title')?.textContent === 'Finish the reminder'");
    await shot("4-strip");
    await browser.setViewport(1280, 860);
    await click("[data-mt-wide]");
    await waitFor(`${title("now")} === 'Finish the reminder'`);
  });

  await t.test("what newly asks stands behind what is before the person; putting off a to-do of today and taking it back works like for a question", async () => {
    const again = () => evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))"), next = `[...document.querySelectorAll('.mt-face [data-stop="next"] [data-mt-text]')].map(one => one.textContent).join()`;
    later.push(asks("poster", "Poster", "Print forty posters?", "Editor", 9));
    await again();
    await waitFor(`${next} === 'Print forty posters?'`);
    assert.equal(await evaluate(title("now")), "Finish the reminder", "it has waited longer, and still does not take the place under their hand");
    await click("[data-bar-menu=projects]");
    await waitFor(`${menuTitle} === 'Finish the reminder'`);
    assert.deepEqual(await said('[data-ml-path] [data-stop=next] [data-mt-text]'), ["Print forty posters?"]);
    await click("[data-mainline-all]");
    await waitFor(`document.querySelector('[data-project-panel]').hidden && ${title("now")} === 'Finish the reminder'`);
    await atRest();
    await click(".mt-face [data-stop=now] [data-mt-off]");
    await waitFor("!!document.querySelector('[data-choice]')");
    await evaluate("document.querySelector('[data-choice]').click()");
    await waitFor(`${title("now")} === 'Print forty posters?'`);
    await atRest();
    await evaluate("[...document.querySelectorAll('.mt-face [data-mt-ahead]')].find(one => one.closest('[data-stop]').textContent.includes('Finish the reminder')).click()");
    await waitFor(`${title("now")} === 'Finish the reminder' && ${next} === 'Print forty posters?'`);
    await atRest();
    await click(".mt-face [data-stop=next] [data-mt-first]");
    await waitFor(`${title("now")} === 'Print forty posters?'`);
    const poster = { kind: "homebg_task", id: "poster" };
    assert.deepEqual(await priority(), poster);
    await atRest();
    await click("[data-mt-face=all]");
    await click(`[data-mt-open="${reminder.item_id}"]`);
    const content = `[data-mt-item="${reminder.item_id}"] [data-mt-thing]`;
    await waitFor(`document.querySelector('${content}')?.checkVisibility()`);
    await click(content);
    await waitFor(`${rail("now")} === 'Finish the reminder'`);
    await click("[data-matters-rail] [data-mt-wide]");
    await waitFor(`${title("now")} === 'Finish the reminder' && ${next} === 'Print forty posters?'`);
    assert.deepEqual(await priority(), poster, "opening another item only changes what I see here");
    later.length = 0;
    await again();
    await waitFor(`${title("now")} === 'Finish the reminder' && ${next} === ''`);
    await atRest();
    assert.deepEqual(await priority(), poster, "the source no longer lists the question, but I didn't withdraw my choice");
  });

  await t.test("with a matter in hand the page still shows all of them, after a reload too; a matter that is a to-do opens that to-do", async () => {
    const inHand = (on: boolean) => `document.querySelector('[data-bar-menu="projects"]')?.hasAttribute('data-matter') === ${on}`;
    await web.post(api("switch"), { item_id: guide.item_id });
    for (const from of ["another desk", "the page itself"]) {
      await browser.reloadPage();
      await waitFor(inHand(true));
      assert.equal(await evaluate("!!document.querySelector('[data-side-tool=item-contents]')"), false, "switching items must not recreate a bar tool");
      if (from === "another desk") { await foldConversation(browser); await click("[data-bar-menu=projects]"); await click("[data-mainline-all]"); }
      await waitFor(`${title("now")} === 'Finish the reminder'`);
    }
    await click('.mt-face [data-stop="ahead"] [data-mt-ahead]');
    await browser.surfaceReady(builtinPluginUuid("todo"));
    await web.post(api("switch"), { item_id: null });
    // The page can restore its layout after the person has already opened the menu.
    // Switching out can leave a response from the old page in flight. Its interception id expires on reload.
    let reloaded = false;
    const navigated = browser.on("Page.frameNavigated", ({ frame }, session) => {
      if (session === sessionId && !(frame as { parentId?: string }).parentId) reloaded = true;
    });
    const firstRead = Promise.withResolvers<string>();
    const off = browser.on("Fetch.requestPaused", (event, session) => {
      if (session === sessionId && reloaded && event.responseStatusCode === 200) firstRead.resolve(String(event.requestId));
    });
    await command("Fetch.enable", { patterns: [{ urlPattern: "*" + api("items/view"), requestStage: "Response" }] }, sessionId);
    try {
      await browser.reloadPage();
      const requestId = await firstRead.promise;
      await foldConversation(browser);
      await click("[data-bar-menu=projects]");
      await waitFor("document.querySelector('[data-mainline-all]')?.checkVisibility()");
      await command("Fetch.continueRequest", { requestId }, sessionId);
    } finally { navigated(); off(); await command("Fetch.disable", {}, sessionId); }
    await waitFor(`document.querySelector('[data-ml-pick="${guide.item_id}"]') && ${inHand(false)}`);
    assert.equal(await evaluate("document.querySelector('[data-mainline-all]').checkVisibility()"), true, "restoring the workspace keeps the open menu");
    await click("[data-mainline-all]");
    await waitFor(`${title("now")} === 'Finish the reminder'`);
  });

  await t.test("noting a matter shows it in place, keeps the queue and asks for a day before turning it into a calendar entry", async () => {
    await click("[data-mt-jot]");
    await waitFor("!!document.querySelector('[data-mt-name=jot] input')");
    await evaluate(`{ const input = document.querySelector("[data-mt-name=jot] input"); input.value = "A & B"; input.dispatchEvent(new Event("input", { bubbles: true })); }`);
    await click("[data-mt-face=all]");
    assert.equal(await evaluate("document.querySelector('[data-mt-name=jot] input').value"), "A & B");
    await click("[data-mt-face=line]");
    await click("[data-mt-cancel-jot]");
    assert.equal(await evaluate(title("now")), "Finish the reminder");
    assert.equal(await evaluate("!!document.querySelector('[data-mt-name=jot]')"), false);
    await click("[data-mt-jot]");
    await type("[data-mt-name=jot] input", "Open day");
    await waitFor(`${title("now")} === 'Open day'`);
    assert.ok((await said('.mt-face [data-stop]:has([data-mt-first]) [data-mt-text]')).includes("Finish the reminder"), "the former step is still available");
    const id = (await web.post<{ mainline: { items: { item_id: string; name?: string }[] } }>(api("items/view"), {})).mainline.items.find(one => one.name === "Open day")!.item_id;
    await waitFor(`!!document.querySelector('[data-mt-ask="${id}"]')`);
    assert.equal(await evaluate("document.querySelectorAll('.mt-face [data-stop=now] [data-mt-put]').length"), 1);
    await shot("5-start");
    // The action library names this operation in the project. Its title can differ from the plugin's page dictionary.
    const sources = await evaluate<Array<{ kind: string; label: string; create: boolean; create_title?: string }>>(`fetch("${api("items/view")}", { method: "POST", headers: molisWorkControlHeaders(), body: "{}" }).then(response => response.json()).then(view => view.sources)`);
    const calendar = sources.find(source => source.kind === "jelly_item" && source.create);
    assert.ok(calendar, "the calendar offers creation from a matter");
    await choose(`[data-mt-menu="${id}"]`, calendar.create_title ?? en("workbench.mainline.convert-to", { kind: calendar.label }));
    await waitFor(`!!document.querySelector('.mt-face [data-mt-day][data-mt-of="${id}"][data-mt-kind="jelly_item"]')`);
    await shot("5-day");
    const kind = async () => (await web.post<{ mainline: { items: { item_id: string; source?: { kind: string } }[] } }>(api("items/view"), {})).mainline.items.find(one => one.item_id === id)?.source?.kind;
    assert.equal(await kind(), undefined, "asked for the day first; none is made up");
    await click(`.mt-face [data-mt-of="${id}"][data-mt-kind="jelly_item"][data-mt-day="${day(1)}"]`);
    await waitFor(`[...document.querySelectorAll('.mt-face [data-stop="ahead"] [data-mt-text]')].some(one => one.textContent === 'Open day')`);
    assert.equal(await kind(), "jelly_item");
  });

  await t.test("the other face arranges everything: a group is added, named again and taken apart, and a matter turns back into a lightweight one", async () => {
    await click('[data-mt-face="all"]');
    await waitFor("document.querySelectorAll('.mt-group').length >= 3");
    await shot("6-all");
    const groups = () => said(".mt-group > h2 > span"), rows = (group: string) => evaluate<string[]>(`[...[...document.querySelectorAll('.mt-group')].find(one => one.querySelector('h2 > span')?.textContent === ${JSON.stringify(group)}).querySelectorAll('.mt-item-name > span:first-child')].map(one => one.textContent)`);
    const has = (group: string, names: string[]) => waitFor(`JSON.stringify([...[...document.querySelectorAll('.mt-group')].find(one => one.querySelector('h2 > span')?.textContent === ${JSON.stringify(group)})?.querySelectorAll('.mt-item-name > span:first-child') ?? []].map(one => one.textContent)) === ${JSON.stringify(JSON.stringify(names))}`);
    const waiting = en("workbench.mainline.group-waiting");
    assert.deepEqual(await groups(), ["Now", "Next", waiting]);
    await choose("[data-mt-arrange]", en("workbench.mainline.add-group"));
    const groupName = '[data-mt-name="group"] input';
    await click(groupName);
    await command("Input.insertText", { text: "Outreach" }, sessionId);
    await click("[data-bar-menu=projects]");
    await waitFor("document.querySelector('[data-ml-path] [data-mt-off]')?.checkVisibility()");
    await evaluate("document.querySelector('[data-ml-path] [data-mt-off]').focus()");
    assert.equal(await evaluate("document.activeElement.matches('[data-ml-path] [data-mt-off]')"), true);
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
    assert.deepEqual(await evaluate(`[document.querySelector('[data-project-panel]').hidden, document.querySelector('${groupName}')?.value]`),
      [true, "Outreach"], "Escape on the menu line closes the menu and leaves the group draft on the page");
    await click(groupName);
    await key("Enter");
    await waitFor("[...document.querySelectorAll('.mt-group > h2 > span')].some(one => one.textContent === 'Outreach')");
    await choose("[data-mt-arrange]", en("workbench.matters.select-some"));
    for (const name of ["Update the guide", "Book the celebration dinner venue"]) await evaluate(`[...document.querySelectorAll('.mt-item')].find(one => one.textContent.includes(${JSON.stringify(name)})).querySelector('input[type=checkbox]').click()`);
    await evaluate("[...document.querySelectorAll('[data-mt-send]')].find(one => one.textContent.trim() === 'Outreach').click()");
    await has("Outreach", ["Update the guide", "Book the celebration dinner venue"]);
    const outreach = await evaluate<string>("[...document.querySelectorAll('.mt-group')].find(one => one.querySelector('h2 > span')?.textContent === 'Outreach').dataset.mtGroup");
    await choose(`[data-mt-group-menu="${outreach}"]`, en("workbench.mainline.rename-group"));
    await type(`[data-mt-name="group:${outreach}"] input`, "People");
    await has("People", ["Update the guide", "Book the celebration dinner venue"]);
    await choose(`[data-mt-group-menu="${outreach}"]`, en("workbench.mainline.delete-group"));
    await waitFor("![...document.querySelectorAll('.mt-group > h2 > span')].some(one => one.textContent === 'People')");
    assert.deepEqual(await rows(waiting), ["Update the guide", "Book the celebration dinner venue"], "its matters went to the group beside it");
    // A pinned one stays ahead; the first of the rest leaves by the group's top edge.
    await choose(`[data-mt-menu="${guide.item_id}"]`, en("workbench.mainline.pin"));
    await waitFor(`!!document.querySelector('[data-mt-item="${guide.item_id}"] .mt-item-name > svg')`);
    await evaluate("[...document.querySelectorAll('.mt-item')].find(one => one.textContent.includes('Book the celebration dinner venue')).querySelector('.mt-item-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }))");
    await has("Next", ["Book the celebration dinner venue"]); await has(waiting, ["Update the guide"]);
    // Back to a lightweight one: the to-do stays, in it.
    await choose(`[data-mt-menu="${reminder.item_id}"]`, en("workbench.matters.back-to-light"));
    await waitFor(`!!document.querySelector('[data-mt-item="${reminder.item_id}"]')`);
    await choose(`[data-mt-menu="${reminder.item_id}"]`, en("workbench.matters.look-inside"));
    await waitFor(`document.querySelector('[data-mt-item="${reminder.item_id}"] .mt-thing')?.textContent.includes('Finish the reminder')`);
    assert.equal((await web.post<{ mainline: { items: { item_id: string; source?: unknown }[] } }>(api("items/view"), {})).mainline.items.find(one => one.item_id === reminder.item_id)!.source, undefined);
    await shot("7-light");
  });

  await t.test("what the Assistant, an outside tool or another window changes shows here by itself, and nobody else's switch takes this window to another matter", async () => {
    const shown = (name: string) => `[...document.querySelectorAll('.mt-group .mt-item-name > span:first-child')].some(one => one.textContent === ${JSON.stringify(name)})`;
    const elsewhere = await item({ name: "Print the badges" });
    await waitFor(shown("Print the badges"));
    await web.post(api("switch"), { item_id: elsewhere.item_id });
    await item({ name: "Order the chairs" });
    await waitFor(shown("Order the chairs"));
    assert.equal(await evaluate("document.querySelector('[data-bar-menu=\"projects\"]').hasAttribute('data-matter')"), false, "this window stays where the person is");
    await click("[data-bar-menu=projects]");
    await click("[data-ml-index-open]");
    await waitFor(`document.querySelector('[data-ml-pick="${elsewhere.item_id}"]')?.checkVisibility()`);
    assert.equal(await evaluate("document.querySelector('[data-bar-menu=projects]').hasAttribute('data-matter')"), false, "browsing the updated list is not a switch");
    await click("[data-bar-menu=projects]");
    await waitFor("document.querySelector('[data-project-panel]').hidden");
    await web.post(api("switch"), { item_id: null });
  });

  await t.test("a press lands though something new is read between pressing and letting go", async () => {
    const button = await evaluate<{ x: number; y: number }>("(({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))(document.querySelector('[data-mt-arrange]').getBoundingClientRect())");
    const mouse = (type: string) => browser.command("Input.dispatchMouseEvent", { type, ...button, button: "left", clickCount: 1 }, browser.sessionId);
    const reads = "performance.getEntriesByType('resource').filter(one => one.name.includes('/api/mainline/')).length", before = await evaluate<number>(reads);
    const shown = "[...document.querySelectorAll('.mt-group .mt-item-name > span:first-child')].some(one => one.textContent === 'Hang the signs')";
    await mouse("mousePressed");
    await item({ name: "Hang the signs" });
    await waitFor(`${reads} > ${before}`);
    await evaluate("new Promise(resolve => setTimeout(resolve, 200))");
    await mouse("mouseReleased");
    await waitFor("!!document.querySelector('[data-choice]')");
    await waitFor(shown);
    await evaluate("document.querySelector('[data-choice]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor("!document.querySelector('[data-choice]')");
  });

  await t.test("a message of the discussion goes into a matter, leads there, and is found again from it; taking it out leaves the message", async () => {
    await openSideTool(browser, "discussion");
    // Nobody spoke here yet, so it asks for a name once it has been read; before that the box is only drawn, and what is sent from it waits for the name.
    await waitFor("document.querySelector('[data-discussion-name-form]')?.checkVisibility()");
    await evaluate("{ const form = document.querySelector('[data-discussion-name-form]'), input = form.querySelector('input'); input.value = 'Ada'; input.dispatchEvent(new Event('input', { bubbles: true })); form.requestSubmit(); }");
    await waitFor("document.querySelector('[data-discussion-name-gate]').hidden && document.querySelector('[data-discussion-input]')?.checkVisibility()");
    await evaluate("{ const input = document.querySelector('[data-discussion-input]'); input.focus(); input.value = 'The venue costs at most 3000.'; input.dispatchEvent(new Event('input', { bubbles: true })); }");
    await click("[data-discussion-send]");
    const message = "[...document.querySelectorAll('[data-discussion-messages] [data-message]')].find(one => one.textContent.includes('at most 3000'))";
    await waitFor(`!!${message}`);
    const putInGuide = async (capture = false) => {
      await evaluate(`${message}.querySelector('[data-discussion-act="more"]').click()`);
      const putIn = "[...document.querySelectorAll('[data-choice]')].find(one => one.textContent.startsWith(t.text('workbench.discussion.put-in-matter')))";
      await waitFor(`!!${putIn}`);
      await evaluate(`${putIn}.click()`);
      await waitFor("[...document.querySelectorAll('[data-choice]')].some(one => one.textContent.startsWith('Update the guide'))");
      if (capture) await shot("8-choose");
      await evaluate("[...document.querySelectorAll('[data-choice]')].find(one => one.textContent.startsWith('Update the guide')).click()");
    };
    await putInGuide(true);
    await waitFor(`${message}?.querySelector('[data-discussion-matter]')?.textContent.includes('Update the guide')`);
    const name = "Update the guide";
    const receipt = `[...document.querySelectorAll('.placement-toast')].find(card => card.querySelector('strong')?.textContent === ${JSON.stringify(en("workbench.discussion.put-in-named", { name }))})`;
    await waitFor(`!!${receipt} && [...${receipt}.querySelectorAll('button')].some(b => b.textContent === t.text('workbench.mainline.undo'))`);
    await shot("9-in-matter");
    await evaluate(`${receipt}?.querySelector('.placement-toast-close').click()`);
    await putInGuide();
    await waitFor(`document.querySelector('[data-toast]')?.textContent.includes(${JSON.stringify(en("workbench.discussion.in-matter", { name }))})`);
    assert.equal(await evaluate(`!!${receipt} || !!document.querySelector('[data-toast] [data-toast-action]')`), false, "adding it again cannot undo the first link");
    await evaluate(`${message}.querySelector('[data-discussion-matter]').click()`);
    const thing = `[...document.querySelectorAll('[data-mt-item="${guide.item_id}"] .mt-thing')].find(one => one.textContent.includes('Ada: The venue costs'))`;
    await waitFor(`!!${thing}`);
    await evaluate(`${thing}.querySelector('[data-mt-thing]').click()`);
    await waitFor(`${message}?.checkVisibility()`);
    await shot("10-found");
    await click(`[data-mt-item="${guide.item_id}"] [data-mt-refs]`);
    const link = '#mt-contents:modal [data-ref-open][title*="The venue costs"]';
    await waitFor(`document.querySelector('${link}')?.checkVisibility()`);
    await click(link);
    await waitFor(`${message}?.checkVisibility() && !document.querySelector('#mt-contents[open]')`);
    await click("[data-discussion-input]");
    assert.ok(await evaluate("document.activeElement.matches('[data-discussion-input]')"));
    await evaluate(`${thing}.querySelector('[data-mt-out]').click()`);
    await waitFor(`!${thing} && !!${message} && !${message}.querySelector('[data-discussion-matter]')`);
  });
  await t.test("a lightweight matter shares one tab with the list across renaming, browsing, reopening and reload", async () => {
    const focus = await item({ name: "A quieter first screen" });
    await evaluate("document.dispatchEvent(new Event('molis-work:plugins-changed'))");
    await waitFor(`!!document.querySelector('[data-mt-item="${focus.item_id}"]')`);
    await selectMatter(browser, focus.item_id, "A quieter first screen");
    const shell = '[data-system-tab][data-system-owner="matters"]';
    const current = async () => (await web.post<{ mainline: { current: string | null } }>(api("items/view"), {})).mainline.current;
    await waitFor(`${title("now")} === 'A quieter first screen' && !!document.querySelector('[data-mt-ask="${focus.item_id}"]')`);
    const tab = await evaluate<string>(`document.querySelector('${shell}').dataset.systemTab`);
    const oneTab = async () => {
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('${shell}'), el => el.dataset.systemTab)`), [tab]);
      assert.equal(await evaluate("document.querySelectorAll('[data-system-owner=work-item]').length"), 0);
    };
    await oneTab();
    await choose(`[data-mt-menu="${focus.item_id}"]`, en("workbench.mainline.rename-item"));
    await type(`[data-mt-name="rename:${focus.item_id}"] input`, "A clearer first screen");
    await waitFor(`${title("now")} === 'A clearer first screen'`);
    await oneTab();
    await click("[data-bar-menu=projects]"); await click("[data-mainline-all]");
    await click("[data-mt-face=all]");
    await click(`[data-mt-open="${reminder.item_id}"]`);
    const material = `[data-mt-item="${reminder.item_id}"] [data-mt-thing]`;
    await waitFor(`document.querySelector('${material}')?.checkVisibility()`);
    assert.equal(await evaluate(`document.querySelectorAll('${material}').length`), 1, "a single material stays here until it is opened explicitly");
    assert.equal(await current(), focus.item_id, "browsing a different matter leaves the Assistant in the current one");
    await click("[data-mt-face=line]");
    await waitFor(`${title("now")} === 'A clearer first screen'`);
    await oneTab();
    await browser.reloadPage();
    await waitFor(`${title("now")} === 'A clearer first screen' && !!document.querySelector('[data-mt-put="${focus.item_id}"]')`);
    await oneTab();
    const other = await item({ name: "A different subject" });
    await waitFor(`!!document.querySelector('[data-mt-start="${other.item_id}"]')`);
    const ask = `[data-mt-name="ask:${focus.item_id}"] input`, request = "Compare both versions & keep my text";
    const fill = (field: string, words: string) => evaluate(`{ const input = document.querySelector(${JSON.stringify(field)}); input.value = ${JSON.stringify(words)}; input.dispatchEvent(new Event('input', { bubbles: true })); }`);
    await click(`[data-mt-ask="${focus.item_id}"]`);
    await fill(ask, request);
    await selectMatter(browser, other.item_id, "A different subject");
    await waitFor(`${title("now")} === 'A different subject'`);
    assert.equal(await evaluate(`!!document.querySelector('${ask}')`), false);
    await selectMatter(browser, focus.item_id, "A clearer first screen");
    await waitFor(`${title("now")} === 'A clearer first screen'`);
    assert.equal(await evaluate(`document.querySelector('${ask}')?.value`), request, "an unsent request belongs to its matter across layout switches");
    await oneTab();

    const jot = "[data-mt-name=jot] input", next = "Another idea";
    const saving = await sendBarrier(browser, [{ urlPattern: "*" + api("items/create"), requestStage: "Request" }]);
    try {
      await click("[data-mt-jot]");
      await type(jot, "Parallel note");
      const paused = await saving.next();
      await click("[data-mt-face=all]");
      assert.equal(await evaluate("document.querySelector('[data-mt-name=jot] [type=submit]')?.disabled"), true);
      await evaluate("document.querySelector('[data-mt-name=jot]').requestSubmit()");
      await fill(jot, next);
      await saving.release(paused);
      await waitFor("document.querySelector('.mt-face')?.innerText.includes('Parallel note')");
      assert.equal(await evaluate(`document.querySelector('${jot}')?.value`), next, "an earlier save leaves later words alone");
    } finally { await saving.close(); }
    const { mainline } = await web.post<{ mainline: { items: { name: string }[] } }>(api("items/view"), {});
    assert.equal(mainline.items.filter(row => row.name === "Parallel note").length, 1);
    await click("[data-mt-cancel-jot]");
    await click("[data-mt-face=line]");
    assert.equal(await evaluate(`document.querySelector('${ask}')?.value`), request, "saving another item leaves the request in place");
    await click(`[data-mt-cancel-edit="${focus.item_id}"]`);
    for (const width of [600, 390]) {
      await browser.setViewport(width, 830);
      await waitFor(`document.querySelector('[data-mt-menu="${focus.item_id}"]')?.checkVisibility()`);
      assert.ok(await evaluate("Array.from(document.querySelectorAll('.mt-face [data-stop=now] button')).every(el => el.getBoundingClientRect().right <= innerWidth + 1)"));
      await shot("10-inline-" + width);
    }
  });

});
