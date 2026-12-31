import { SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { openCharacters } from './fixtures/characters-store.js';
import { CHARACTER_PLUGIN_ID } from '@molis-ai/molis-work-contracts/modules/characters';
import type { PluginInstanceRecord } from '@molis-ai/molis-work-contracts/platform/plugin';
import { SqlitePluginRuntimeRepository } from '@molis-ai/molis-work-plugin-runtime';
import { typedActionClient } from './fixtures/typed-actions.js';
import { markNativeWindow } from './fixtures/native-window.js';
import { scheduleActions } from '@molis-ai/molis-work-plugin-schedule';
import { molisWorkHostProjectReference, openHomePluginStore } from '@molis-ai/molis-work-app-local-host/testing';
import { openGoalBrowser, sharedGoalChrome } from './fixtures/goal-browser.js';

const chrome = sharedGoalChrome();
import { openTestShelfStore } from './shelf-direct-actions.js';

test('Characters still lists the person\'s drafts in a Home that keeps the removed Characters plugin\'s install record', { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome }); if (!b) return;
  const personal = openCharacters(b.homeDirectory, 'web-user');
  t.after(() => personal.close());
  const draft = personal.service.create({ title: '升级前的角色草稿', instructions: '保留原有做事方式', host_tools: null });
  // RAC-74: what an install of the Characters plugin left before Characters moved into the Host (CHR-1). Nothing starts or rewrites it;
  // it stays until the maintenance in docs/releases/CHECKLIST.md removes it.
  const left: PluginInstanceRecord = { install_id: 'plugin-install-characters-left', installation_generation: 'generation-1', plugin_id: CHARACTER_PLUGIN_ID,
    publisher_id: 'io.molis.work', manifest_digest: 'sha256:left-behind', deployment: 'local',
    selected_entrypoint: 'builtin', grants: ['artifact:read', 'artifact:write'], execution: 'host', state: 'running', recovery_count: 0, last_error_code: null,
    installed_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z', uninstalled_at: null, retain_private_data: true };
  // Installations are the Home's one install table (batch 109-3), so that is where such a record is left; a project's library keeps none.
  const installs = openHomePluginStore(b.homeDirectory);
  t.after(() => installs.db.close());
  const repository = new SqlitePluginRuntimeRepository(installs.db);
  repository.save(left);
  // Above the phone breakpoint, but too narrow for settings and the section list side by side.
  await b.setViewport(780, 493);
  await b.navigate(() => b.command('Page.navigate', { url: `${b.origin}/projects/${b.projectId}/` }, b.sessionId));
  // Characters' page is Settings › 角色 (specs/archive/page-interaction-flow), now a section of the Host's own settings.
  await b.click('#mw-account-menu [data-directory-open="settings"]');
  assert.equal(await b.evaluate("document.querySelector('[data-workspace]').dataset.directory"), 'over');
  await b.click('[data-directory-panel=settings] [data-settings-section="characters"]');
  assert.equal(await b.evaluate("document.querySelector('[data-plugin-stage]').inert"), false);
  // The first read of the person's roles opens the personal space (role actions are project actions): allow for its cold start.
  await b.waitFor(`document.querySelector('[data-characters] [data-character-id="${draft.character_id}"]')?.textContent.includes('升级前的角色草稿')`, 60_000);
  assert.deepEqual(repository.get(left.install_id), left, 'the left-behind record is neither started nor rewritten');
  assert.equal(personal.service.get(draft.character_id)?.instructions, '保留原有做事方式');
});

test('Shelf saves the last keystroke before returning and keeps a failed draft available to retry', { timeout: 60_000 }, async t => {
  const b = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome }); if (!b) return;
  const { navigate, command, sessionId, origin, projectId, evaluate } = b;
  const child = await pluginFrameBrowser(t,b,SHELF_PLUGIN_ID);
  const shelf = openTestShelfStore(b.homeDirectory);
  const a = await shelf.admit({ filename: '最后输入.md', bytes: Buffer.from('# A\n原文 A'), mime: 'text/markdown' });
  const second = await shelf.admit({ filename: '独立材料.md', bytes: Buffer.from('# B\n原文 B'), mime: 'text/markdown' });
  await command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const original=window.fetch;window.failShelfEdit=false;window.fetch=(url,options)=>window.failShelfEdit && String(url).endsWith('/${a.item_id}/edit')?Promise.resolve(new Response(JSON.stringify({error:'暂时无法写入副本'}),{status:503})):original(url,options)})()`},sessionId);
  // Pin the viewport to the regression scenario so geometry does not depend on the host window size.
  await command('Emulation.setDeviceMetricsOverride', { width: 756, height: 469, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command('Page.navigate', { url: `${origin}/projects/${projectId}/` }, sessionId));
  await b.waitFor("document.querySelector('[data-side-more]')?.checkVisibility()");
  const layout = await evaluate<any>(`(() => {
    const shelf = document.querySelector('[data-side-more]');
    const r = shelf?.getBoundingClientRect();
    const hit = r ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
    const neighbours = [...document.querySelectorAll('.workbench-bar button')].filter(e => e !== shelf && !e.contains(shelf) && e.getClientRects().length)
      .map(e => e.getBoundingClientRect()).filter(n => r && n.left < r.right && n.right > r.left && n.top < r.bottom && n.bottom > r.top).length;
    return { viewport: { w: innerWidth, h: innerHeight }, shelf: r ? { w: r.width, h: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null,
      hitsShelf: !!(hit && shelf.contains(hit)), hitTag: hit?.tagName.toLowerCase(), neighbours };
  })()`);
  assert.equal(layout.viewport.w, 756);
  assert.equal(layout.viewport.h, 469);
  assert.ok(layout.shelf, "the bar offers the overflow menu");
  assert.ok(layout.shelf.w >= 32 && layout.shelf.h >= 32, 'the side panel button keeps a whole target: ' + JSON.stringify(layout.shelf));
  assert.ok(layout.shelf.top >= 0 && layout.shelf.bottom <= layout.viewport.h && layout.shelf.right <= layout.viewport.w, 'the side panel button stays inside the viewport');
  assert.equal(layout.neighbours, 0, "no other bar control overlaps the side panel's glyph");
  assert.equal(layout.hitsShelf, true, `elementFromPoint must hit the side panel button (got ${layout.hitTag})`);
  // Shelf's side panel tab, in the document the panel's frame loads.
  await navigate(() => command('Page.navigate', { url: `${origin}/projects/${projectId}/side/${SHELF_PLUGIN_ID}/side` }, sessionId));
  const row = `[data-shelf-list=materials] [data-shelf-item="${a.item_id}"]`;
  await child.waitFor(`document.querySelector('${row}')`);
  await child.click(row);
  await child.click('[data-shelf-edit]');
  await child.waitFor("document.querySelector('[data-shelf-editor]')");
  await child.evaluate(`{ const editor = document.querySelector('[data-shelf-editor]'); editor.value = '# A\\n最后输入也要保存';
    editor.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-shelf-collapse]').click(); }`);
  await child.waitFor("document.querySelector('[data-shelf-stage-shell]').dataset.expanded === 'false'");
  assert.equal(shelf.readFile(a.item_id).bytes.toString('utf8'), '# A\n最后输入也要保存');
  assert.equal(shelf.readFile(second.item_id).bytes.toString('utf8'), '# B\n原文 B');
  await child.click(row);
  await child.click('[data-shelf-edit]');
  await child.waitFor("document.querySelector('[data-shelf-editor]')");
  assert.equal(await child.evaluate("document.querySelector('[data-shelf-editor]').value"), '# A\n最后输入也要保存');
  await evaluate('window.failShelfEdit=true');
  await child.evaluate(`{ const editor = document.querySelector('[data-shelf-editor]'); editor.value = '# A\\n失败后保留的原稿';
    editor.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-shelf-collapse]').click(); }`);
  await child.waitFor("document.querySelector('[data-shelf-edit-status]')?.textContent.includes('暂时无法写入副本')");
  assert.equal(await child.evaluate("document.querySelector('[data-shelf-stage-shell]').dataset.expanded"), 'true');
  assert.equal(await child.evaluate("document.querySelector('[data-shelf-editor]').value"), '# A\n失败后保留的原稿');
  assert.equal(await child.evaluate("document.querySelector('[data-shelf-editor]').readOnly"), false);
  assert.equal(shelf.readFile(a.item_id).bytes.toString('utf8'), '# A\n最后输入也要保存');
  await evaluate('window.failShelfEdit=false');
  await child.click('[data-shelf-collapse]');
  await child.waitFor("document.querySelector('[data-shelf-stage-shell]').dataset.expanded === 'false'");
  assert.equal(shelf.readFile(a.item_id).bytes.toString('utf8'), '# A\n失败后保留的原稿');
  assert.equal(shelf.readFile(second.item_id).bytes.toString('utf8'), '# B\n原文 B');
});

test('Schedule keeps the submitting draft stable, retries failures, and opens the created task once', { timeout: 60_000 }, async t => {
  // Use the same model-free Host for the browser and the other window's edits.
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!b) return;
  assert.ok(b.localHost && b.projectId);
  const { navigate, command, sessionId, origin, projectId, click, evaluate, waitFor } = b, SCHEDULE = builtinPluginUuid("schedule");
  const child = await pluginFrameBrowser(t, b, SCHEDULE);
  await markNativeWindow(command, sessionId);
  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await command('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{
    const original = window.fetch; window.scheduleRequests = window.scheduleUpdates = 0;
    window.fetch = async (url, options) => {
      if (!String(url).includes('/api/host/plugin-page-actions')) return original(url, options);
      if (String(options?.body).includes('"schedule.tasks.update"') && ++window.scheduleUpdates === 1) {
        const response = await original(url, options);
        if (response.ok) throw new TypeError("Lost the reply after changing the time");
        return response;
      }
      if (window.scheduleRequests === 3 && String(options?.body).includes('"schedule.tasks.created"')) {
        await new Promise(resolve => { window.releaseLookup = resolve; });
      }
      if (String(options?.body).includes('"schedule.tasks.create"')) {
        window.scheduleRequests++;
        if (window.scheduleRequests === 1) return new Response(JSON.stringify({ error: '服务暂时不可用' }), { status: 503 });
        const response = await original(url, options);
        if (window.scheduleRequests === 2) await new Promise(resolve => { window.releaseScheduleResponse = resolve; });
        if (window.scheduleRequests === 3 && response.ok) throw new TypeError("Lost the reply after creation");
        return response;
      }
      return original(url, options);
    };
})()` }, sessionId);
  await navigate(() => command('Page.navigate', { url: `${origin}/projects/${projectId}/` }, sessionId));
  await click(`[data-plugin-strip] [data-work-surface-open="${SCHEDULE}"]`);
  await child.click('[data-schedule-act="new"]');
  const form = "document.querySelector('[data-schedule-form]')", save = '[data-schedule-act="save"]';
  await child.waitFor(form);
  await child.evaluate(`${form}.elements.title.value = '第二轮交互检查'; ${form}.elements.instructions.value = '仅用于隔离测试';`);
  await child.click(save);
  await child.waitFor("document.querySelector('.sch-panel [data-schedule-error]').textContent.includes('服务暂时不可用')");
  assert.equal(await child.evaluate(`${form}.elements.title.value`), '第二轮交互检查');
  await child.click(save);
  await waitFor('Boolean(window.releaseScheduleResponse)');
  // 服务接入 §10.6 ASC-85 (renumbered from duplicate ASC-40): leaving is deliberately attempted while the real save response is held.
  assert.deepEqual(await child.evaluate("document.querySelector('.sch-panel').inert"), true);
  const closeBox = await child.evaluate<{ x: number; y: number }>("(()=>{const r=document.querySelector('.sch-panel [data-schedule-act=\"back\"]').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
  const frameBox = await evaluate<{ x: number; y: number }>(`(()=>{const r=document.querySelector('iframe[data-plugin-frame="${SCHEDULE}"]').getBoundingClientRect();return{x:r.x,y:r.y}})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await command('Input.dispatchMouseEvent', { type, x: closeBox.x + frameBox.x, y: closeBox.y + frameBox.y, button: 'left', clickCount: 1 }, sessionId);
  for (const type of ['keyDown', 'keyUp']) await command('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
  await child.evaluate(`${form}.requestSubmit()`);
  assert.equal(await evaluate('window.scheduleRequests'), 2);
  assert.equal(await child.evaluate(`${form}.elements.title.value`), '第二轮交互检查');
  await evaluate('window.releaseScheduleResponse()');
  await child.waitFor("document.querySelector('.sch-open > h1')?.textContent === '第二轮交互检查' && !document.querySelector('[data-schedule-form]') && document.querySelector('[data-schedule-row]')");
  assert.equal(await child.evaluate("document.querySelectorAll('[data-schedule-row]').length"), 1);
  await child.click('[data-schedule-act="close"]');
  await child.click('[data-schedule-act="new"]');
  await child.waitFor(form);
  assert.deepEqual(await child.evaluate(`[${form}.elements.title.value, document.querySelector('${save}').disabled, document.querySelector('.sch-panel').inert]`), ['', false, false]);

  // The new editor gets its own task. Losing its receipt and changing the time must not schedule a third.
  await child.click('[data-schedule-mode="once"]');
  await child.evaluate(`${form}.elements.title.value = '核对发货'; ${form}.elements.instructions.value = '列出还未发货的订单'; ${form}.elements.time.value = '09:30'`);
  await child.click(save);
  const failed = "document.querySelector('.sch-panel [data-schedule-error]:not([hidden])')?.textContent";
  await child.waitFor(failed);
  await child.evaluate(`${form}.elements.time.value = '11:15'`);
  await child.click(save);
  // Quitting during the receipt lookup must leave the changed time for the person to confirm.
  await waitFor("Boolean(window.releaseLookup)");
  assert.equal(await evaluate('globalThis.molisWorkQuit("start", true)'), "waiting");
  await child.waitFor("document.body.inert");
  await evaluate('window.releaseLookup()');
  await waitFor('globalThis.molisWorkQuit("status", true) === "stay"');
  await evaluate('globalThis.molisWorkQuit("resume", true)');
  await child.waitFor("!document.body.inert");
  const current = '.sch-row[aria-current=true]';
  await child.waitFor(`document.querySelector('${current} .sch-title')?.textContent === '核对发货' && ${form}?.elements.time?.value === '11:15'`);
  const writes = () => evaluate('[window.scheduleRequests, window.scheduleUpdates]');
  assert.deepEqual(await writes(), [3, 0]);
  const task = await child.evaluate<string>(`document.querySelector('${current}').dataset.scheduleRow`);
  const notice = "document.querySelector('dialog[open] .sch-panel > [role=status]')?.textContent";
  assert.match(await child.evaluate<string>(notice), /9:30/);
  assert.match(await child.evaluate<string>(`document.querySelector('${current} .sch-when').textContent`), /9:30/);
  // Another window changes the words before the person confirms the new time.
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  const client = typedActionClient(b.localHost.actionClient(ref)), person = await b.localHost.localPersonContext(ref);
  const saved = async () => (await client.invoke(person, scheduleActions.get, { id: task })).item;
  const time = (at: string) => child.evaluate<string>(`new Date(${form}.elements.date.value + 'T${at}').toISOString()`);
  const title = '核对发货\n和退货', instructions = '同时列出\r\n已退货的订单';
  await client.invoke(person, scheduleActions.update, { task_id: task, title, instructions });
  await child.click(save);
  await child.waitFor(failed);
  assert.equal((await saved()).run_at, await time('11:15'));
  // After losing the edit reply the person changes back. Compare with the actual task before another write.
  await child.evaluate(`${form}.elements.time.value = '09:30'`);
  await child.click(save);
  await child.waitFor(`${notice}?.includes('11:15')`);
  assert.deepEqual(await writes(), [3, 1]);
  assert.equal(await child.evaluate(`${form}.elements.time.value`), '09:30');
  const later = await time('13:00');
  await client.invoke(person, scheduleActions.update, { task_id: task, at: later });
  await client.invoke(person, scheduleActions.setEnabled, { id: task, enabled: false });
  await child.click(save);
  await child.waitFor(`${notice}?.includes('13:00')`);
  const paused = await saved();
  assert.deepEqual([paused.state, paused.run_at, await writes()], ['paused', later, [3, 1]]);
  assert.match(await child.evaluate<string>(notice), /已停用/);
  assert.equal(await child.evaluate(`${form}.elements.time.value`), '09:30');
  await child.evaluate(`${form}.elements.time.value = '11:15'`);
  await child.click(save);
  await child.waitFor(`!${form} && document.querySelector('${current} .sch-when')?.textContent.includes('11:15')`);
  assert.equal(await child.evaluate(`document.querySelector('${current}').dataset.scheduleRow`), task);
  const updated = await saved();
  assert.deepEqual([updated.state, updated.title, updated.instructions, await writes()], ['on', title, instructions, [3, 2]]);
  assert.deepEqual(await child.evaluate("[document.querySelector('.sch-open > h1').textContent, document.querySelector('.sch-open .sch-said').textContent]"),
    [title, '同时列出\n已退货的订单']);
  await child.click('[data-schedule-act="close"]');
  await child.waitFor("document.querySelector('.sch-main .sch-notice')?.checkVisibility()");
  assert.ok(await child.evaluate("document.querySelector('.sch-notice p')?.textContent.includes('第二轮交互检查')"), "the earlier task is still next");
  assert.equal(await child.evaluate("document.querySelectorAll('[data-schedule-row]').length"), 2);
});
