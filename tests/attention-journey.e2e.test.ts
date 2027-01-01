import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { DEMO_PROJECT_ID, molisWorkHostProjectReference, PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { codeBundle, withActionNamespace } from "./fixtures/code-package.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { GoalProjectApplication, boardSnapshot, seedBoard } from "./fixtures/goal-application.js";

test("Kanban routes wheel by pointer and axis without switching axes at column boundaries", { timeout: 60_000 }, async t => {
  const b = await openGoalBrowser(t, undefined, undefined, undefined, undefined, undefined, { chrome }); if (!b) return;
  const { command, sessionId, navigate, origin, click, evaluate, goals, setViewport } = b;
  const app = new GoalProjectApplication(b.store);
  for (let i = 0; i < 16; i++) app.goalEvents.createIntent({ project_id: DEMO_PROJECT_ID, title: `待处理工作 ${i + 1}`, outcome: "验证列内滚动仍可阅读完整任务", actor_id: "scroll-test", actor_kind: "user", idempotency_key: `scroll-${i}` });
  await setViewport(1440, 720);
  await navigate(() => command("Page.navigate", { url: origin + "/" }, sessionId));
  await click(`[data-work-surface-open="${builtinPluginUuid("goals")}"]`);
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded==='true'");
  await goals.click('[data-board-view-tab="kanban"]');
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView==='kanban'");
  await goals.waitFor("[...document.querySelectorAll('[data-kanban-cards]')].some(x=>x.scrollHeight>x.clientHeight+80)");
  const actual = await goals.evaluate<string>(`[...document.querySelectorAll('[data-kanban-cards]')].find(x=>x.scrollHeight>x.clientHeight+80)?.closest('[data-kanban-column]')?.dataset.kanbanColumn`);
  assert.ok(actual, "real created goals overflow a column");
  const cards = `[data-kanban-column="${actual}"] [data-kanban-cards]`;
  const painted = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))";
  const wheel = async (selector: string, dx: number, dy: number, modifiers = 0, inset = { x: 30, y: 20 }) => {
    // Main-thread style/layout (flexDirection, scrollHeight) settles before the parent and Goals OOPIF
    // commit their updated ScrollTree and Viz HitTestRegionList; dispatching mouseWheel before that
    // commit hits the stale desktop ActiveTree and arrives non-cancelable with 0 px scrolled.
    await evaluate(painted);
    await goals.evaluate(painted);
    const [frame, point] = await Promise.all([
      evaluate<{ x: number; y: number }>(`(()=>{const r=document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("goals")}"]').getBoundingClientRect();return {x:r.x,y:r.y}})()`),
      goals.evaluate<{ x: number; y: number }>(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+Math.min(${inset.x},Math.max(8,r.width/2)),y:r.y+Math.min(${inset.y},Math.max(8,r.height/2))}})()`),
    ]);
    const x = frame.x + point.x, y = frame.y + point.y;
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: dx, deltaY: dy, modifiers }, sessionId);
  };
  const left = () => goals.evaluate<number>("document.querySelector('[data-goal-kanban]').scrollLeft");
  const start = await left();
  await wheel(cards, 0, 180);
  await goals.waitFor(`document.querySelector('${cards}').scrollTop>80`);
  assert.equal(await left(), start, "vertical wheel reads the pointed column");
  await goals.evaluate(`document.querySelector('${cards}').scrollTop=99999`);
  const bottom = await goals.evaluate<number>(`document.querySelector('${cards}').scrollTop`);
  await wheel(cards, 0, 180);
  assert.equal(await left(), start, "column bottom never turns vertical wheel into horizontal movement");
  assert.equal(await goals.evaluate(`document.querySelector('${cards}').scrollTop`), bottom);
  assert.equal(await goals.evaluate("getComputedStyle(document.querySelector('.goal-kanban-board')).flexDirection"), "row");
  await setViewport(390, 844, true);
  await goals.waitFor("getComputedStyle(document.querySelector('.goal-kanban-board')).flexDirection==='column'");
  const stacked = await goals.evaluate<{ sw: number; cw: number; sh: number; ch: number }>("(() => { const el = document.querySelector('[data-goal-kanban]'); return { sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }; })()");
  assert.ok(stacked.sw <= stacked.cw + 1, "stacked kanban does not scroll sideways");
  assert.ok(stacked.sh > stacked.ch + 40, "stacked kanban reads vertically");
  await goals.evaluate("document.querySelector('[data-goal-kanban]').scrollTop=0");
  await wheel(".goal-kanban-board", 0, 220, 0, { x: 40, y: 80 });
  await goals.waitFor("document.querySelector('[data-goal-kanban]').scrollTop>40");
  assert.equal(await evaluate("document.scrollingElement.scrollTop"), 0);
  assert.equal(await evaluate("document.scrollingElement.scrollHeight <= innerHeight + 1"), true);
});

test("Frame picker adds a persistent reference in place; current tab, directory and form focus agree", { timeout: 60_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome, projectPlugins: ["goals"] }); if (!b) return;
  const { command, sessionId, navigate, origin, click, evaluate, waitFor, projectId: maybeProjectId, reloadPage, goals } = b;
  const projectId = maybeProjectId!;
  const app = new GoalProjectApplication(b.store);
  const goal = app.goalEvents.createIntent({project_id:projectId,title:"整理设计反馈",outcome:"明确下一轮体验改动",actor_id:"attention-test",actor_kind:"user",idempotency_key:"attention-intent"}).goal;
  // Install an authorized non-U-01 frame-assets producer (Goals intentionally lacks `feed:read` under U-01).
  const notesPluginId = "8b30df72-1812-4cf0-9b7a-7c1b3e9c9411";
  const notesItemId = "attention-reference";
  const notesBundle = codeBundle(undefined, (files, manifest) => {
    withActionNamespace(files, manifest, "attention.notes");
    const contribution_id = manifest.plugin_uuid + ".main";
    const descriptor = {
      contribution_id, kind: "primary-page", label: manifest.name, slots: [],
      surfaces: [
        { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
        { surface_id: "frame-block", target_slot_id: "workbench.main", format: "declarative-html" },
      ],
    };
    const list = manifest.actions![0]!;
    manifest.actions = [{ ...list, action: { ...list.action,
      input_schema: { type: "object", properties: { object_id: { type: "string" } } }, output_schema: { type: "object" } } }];
    manifest.ui = { contributions: [contribution_id], views: [{ slot: "stage", view_id: "notes", title: manifest.name, contribution_id,
      stage_data: { action: list.capability_id, object_action: list.capability_id, frame_assets: {} } }] };
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { views: [{ descriptor: ${JSON.stringify(descriptor)} }],
      actions: [{ capability_id: ${JSON.stringify(list.capability_id)}, version: 1, handle(_, { object_id }) {
        if (object_id) return { frame_reading: { body: "需要保留当前输入位置", source: "参考笔记", time: "", empty: "" } };
        return { frame_assets: { items: [{
          kind: "notes", id: ${JSON.stringify(notesItemId)}, reference: { kind: "note", id: ${JSON.stringify(notesItemId)} },
          title: "核对键盘焦点", caption: "需要保留当前输入位置",
          readingSurface: ${JSON.stringify(manifest.plugin_uuid)}, readingObject: ${JSON.stringify(notesItemId)},
          reading: { reason: "", relation: "", next: "", status: "" },
        }] } };
      } }] }; } };`;
    files[PLUGIN_PACKAGE_FILES.client] = 'export default host => { host.root.textContent = "Notes"; };';
  }, { pluginId: notesPluginId, name: "参考笔记" });
  const reference = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  const person = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: PLUGIN_INSTALL_PERMISSIONS, project_id: projectId,
    user_action: { source: "management" as const, conversation_ref: "attention:install", message_ref: "attention:confirm" },
  };
  const installClient = b.localHost!.actionClient(reference);
  const preview = await installClient.invoke(person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: notesBundle }) as { preview_id: string };
  await installClient.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true });
  const before = boardSnapshot(b.store, projectId);
  await command("Emulation.setDeviceMetricsOverride",{width:1280,height:800,deviceScaleFactor:1,mobile:false},sessionId);
  await navigate(()=>command("Page.navigate",{url:`${origin}/projects/${projectId}/`},sessionId));
  await click(`[data-work-surface-open="${builtinPluginUuid("goals")}"]`);
  await goals.clientReady();
  await goals.click(`.tree-node[data-select-goal="${goal.goal_id}"]`);
  await goals.evaluate(`document.querySelector('.tree-node[data-select-goal="${goal.goal_id}"]').dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, view:window, detail:2}))`);
  await goals.waitFor(`document.querySelector('[data-frame-goal-title]')?.textContent==='整理设计反馈'`);
  await waitFor("document.title.includes('整理设计反馈')");
  assert.match(await evaluate<string>("document.title"), /整理设计反馈/);
  assert.equal(await goals.evaluate(`document.querySelector('.tree-node[data-select-goal="${goal.goal_id}"]').classList.contains('is-selected')`),true);
  await waitFor(`document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id="${goal.goal_id}"]')`);
  assert.equal(await evaluate(`document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id="${goal.goal_id}"]').getBoundingClientRect().height>0`),true);
  await command("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false},sessionId);
  await goals.click('[data-frame-empty] [data-frame-add-content]');
  await goals.waitFor("document.querySelector('[data-frame-picker]').open");
  const assertPickerTargets = async (touch: boolean) => {
    await goals.waitFor(`matchMedia('(pointer: coarse)').matches === ${touch}`);
    await goals.evaluate("Promise.all(document.querySelector('[data-frame-picker]').getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})))");
    const targets = await goals.evaluate<{name:string;height:number;button:boolean}[]>(`[...document.querySelectorAll('.frame-picker-tools input,.frame-picker-tools select,.frame-picker header button,.frame-picker footer button,[data-frame-add-content]')]
      .filter(x=>x.getClientRects().length).map(x=>({name:x.getAttribute('aria-label')||x.textContent||x.tagName,height:x.getBoundingClientRect().height,button:x.matches('button')}))`);
    assert.ok(targets.some(target => target.button) && targets.some(target => !target.button));
    for (const target of targets) {
      if (!touch && target.button) assert.equal(target.height, 28, `${target.name} stays compact in a narrow desktop window`);
      else assert.ok(target.height>=44, `${target.name} has a 44px interactive height, got ${target.height}`);
    }
    assert.equal(await evaluate("document.scrollingElement.scrollHeight<=innerHeight+1"),true);
  };
  await assertPickerTargets(false);
  await command("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1},sessionId);
  await goals.frameCommand("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1});
  await assertPickerTargets(true);
  await command("Emulation.setDeviceMetricsOverride",{width:1280,height:800,deviceScaleFactor:1,mobile:false},sessionId);
  await assertPickerTargets(true);
  await goals.frameCommand("Emulation.setTouchEmulationEnabled",{enabled:false});
  await command("Emulation.setTouchEmulationEnabled",{enabled:false},sessionId);
  assert.equal(await goals.evaluate("document.activeElement?.hasAttribute('data-frame-picker-search')"),true);
  await goals.frameCommand("Input.insertText",{text:"不存在的内容"});
  assert.match(await goals.evaluate<string>("document.querySelector('[data-frame-picker-list]').textContent"),/没有匹配/);
  await goals.evaluate("document.querySelector('[data-frame-picker-search]').value='核对键盘';document.querySelector('[data-frame-picker-search]').dispatchEvent(new Event('input',{bubbles:true}))");
  await goals.click(`[data-frame-picker-asset="notes:${notesItemId}"]`);
  await goals.waitFor("!document.querySelector('[data-frame-picker]').open && [...document.querySelectorAll('[data-frame-block]')].some(block=>block.textContent.includes('核对键盘焦点'))");
  assert.equal(await goals.evaluate("document.querySelector('[data-frame-picker]').open"),false);
  assert.equal(await goals.evaluate("document.querySelector('[data-frame-block]').textContent.includes('核对键盘焦点')"),true);
  await reloadPage();
  await goals.clientReady();
  await goals.waitFor("document.querySelector('[data-frame-block]')?.textContent.includes('核对键盘焦点')");
  await goals.click('.frame-goal-actions [data-frame-add-content]');
  await goals.waitFor(`document.querySelector('[data-frame-picker]').open && document.querySelector('[data-frame-picker-asset="notes:${notesItemId}"]')`);
  assert.equal(await goals.evaluate(`document.querySelector('[data-frame-picker-asset="notes:${notesItemId}"]').disabled`),true);
  await goals.frameCommand("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
  await goals.waitFor("!document.querySelector('[data-frame-picker]').open");
  await b.openGoalWork();
  await goals.waitFor(`document.querySelector('[data-goal-event-document]')?.dataset.goalView==='${goal.goal_id}' && !document.querySelector('[data-goal-node-workspace]').hidden`);
  assert.equal(await goals.evaluate("document.querySelector('[data-event-sheet]').hidden"),true, "history begins collapsed");
  assert.match(await goals.evaluate<string>("document.querySelector('[data-current-summary]').textContent"),/还没有明确完成要求/);
  await goals.click('[data-record-menu] > summary');
  await goals.click('[data-record-menu] [data-event-form-open="note"]');
  await goals.waitFor("document.activeElement?.closest('[data-event-form=note]') && document.activeElement.tagName==='TEXTAREA'");
  await goals.frameCommand("Input.insertText",{text:"焦点应留在输入框"});
  assert.equal(await goals.evaluate("document.querySelector('[data-event-form=note] textarea').value"),"焦点应留在输入框");
  await goals.click('[data-event-form=note] footer [data-event-back]');
  await goals.waitFor("document.querySelector('[data-event-form=note]').hidden");
  await click(`[data-work-surface-open="${builtinPluginUuid("goals")}"]`);
  await waitFor(`document.body.dataset.desktopSurface==='${builtinPluginUuid("goals")}'`);
  await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded==='true'");
  await goals.evaluate(`document.querySelector('[data-momentum-node][data-goal-id="${goal.goal_id}"] [data-graph-frame]').click()`);
  await goals.waitFor("!document.querySelector('[data-goal-frame-surface]').hidden");
  assert.equal(await goals.evaluate("document.querySelector('[data-frame-goal-title]').textContent"),"整理设计反馈", "explicit Frame entry overrides the saved work view");
  assert.deepEqual(boardSnapshot(b.store, projectId).goals,before.goals);
  assert.equal(boardSnapshot(b.store, projectId).cursor, before.cursor, "navigation must not append Goal events");
});
