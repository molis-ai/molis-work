import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { DEMO_PROJECT_ID } from '@molis-ai/molis-work-app-local-host';
import { openGoalBrowser } from './fixtures/goal-browser.js';
import { REVIEW_EVIDENCE } from "./fixtures/review-evidence.js";
import { GoalProjectApplication } from './fixtures/goal-application.js';

for (const [width, height] of [[1024, 400], [390, 500]]) {
  test(`Goal forms ${width}×${height}: scrolling, draft recovery and a single persisted concern`, { timeout: 60000 }, async t => {
    const b = await openGoalBrowser(t, true); if (!b) return;
    const { command, sessionId, navigate, evaluate, waitFor, origin, projectId, goals } = b;
    // The catalog's project owns the Goal: its pages and Runtime plugin routes are served under the project prefix.
    const prefix = `/projects/${projectId}`;
    const app = new GoalProjectApplication(b.store);
    const goalId = app.goalEvents.createIntent({ project_id: DEMO_PROJECT_ID, title: '低窗口里的目标编辑', outcome: '表单保存取消清楚可达', actor_id: 'web-user', actor_kind: 'user', idempotency_key: 'viewport' }).goal.goal_id;
    const read = () => app.goalEvents.readState(DEMO_PROJECT_ID, goalId);
    const form = '[data-event-form=concern]';
    const field = (name: string) => `${form} [name=${name}]`;
    const fill = async (name: string, value: string) => goals.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(field(name))});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    const frameOrigin = () => evaluate<{ x: number; y: number }>("(()=>{const r=document.querySelector('iframe[data-plugin-frame=\"goals\"]').getBoundingClientRect();return {x:r.x,y:r.y}})()");
    const rect = async (selector: string) => {
      const box = await frameOrigin();
      const r = await goals.evaluate<{ top: number; bottom: number }>(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {top:r.top,bottom:r.bottom}})()`);
      return { top: box.y + r.top, bottom: box.y + r.bottom };
    };
    const contained = async (selector: string) => {
      const r = await rect(selector);
      assert.ok(r.top >= 0 && r.bottom <= height, `${selector} outside viewport: ${JSON.stringify(r)}`);
      return r;
    };
    // Keep Chrome producing frames while checking transition completion.
    const settleExpr = `new Promise((resolve,reject)=>{const until=Date.now()+3000;const check=()=>{const running=document.getAnimations().some(a=>a.playState==='running'&&a.effect?.getComputedTiming().iterations!==Infinity);if(!running)return resolve(true);if(Date.now()>until)return reject(new Error('Transitions did not finish'));requestAnimationFrame(check);};requestAnimationFrame(check);})`;
    const settle = async () => { await evaluate(settleExpr); await goals.evaluate(settleExpr); };
    const capture = async (name: string) => {
      await settle();
      const dir = process.env.MOLIS_CONTENT_CAPTURE || `${REVIEW_EVIDENCE}/goal-forms-v10`;
      await mkdir(dir, { recursive: true });
      const png = await command<{ data: string }>('Page.captureScreenshot', { format: 'png' }, sessionId);
      await writeFile(`${dir}/${name}-${width}.png`, Buffer.from(png.data, 'base64'));
    };
    const openConcern = async () => {
      await goals.click('[data-record-menu] > summary');
      await goals.click('[data-record-menu] [data-event-form-open=concern]');
      await goals.waitFor(`document.activeElement.closest('${form}') && document.activeElement.name==='title'`);
      await settle();
    };
    await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await command('Network.enable', {}, sessionId);
    await command('Page.addScriptToEvaluateOnNewDocument', {source: `(()=>{
      const original=window.fetch;window.__concernPosts=0;
      window.fetch=function(input,init){
        const concern=String(input).endsWith('/event-concern')&&init?.method==='POST';
        if(concern)window.__concernPosts++;
        const hold=concern&&window.__holdConcernResponse;if(hold)window.__holdConcernResponse=false;
        const response=original.apply(this,arguments);
        return hold?response.then(async response=>{await new Promise(resolve=>window.__releaseConcernResponse=resolve);return response;}):response;
      };
    })()`},sessionId);
    await navigate(() => command('Page.navigate', { url: origin + prefix + '/goals/' + goalId }, sessionId));
    await b.openGoalWork();
    await goals.waitFor(`document.querySelector('[data-goal-event-document]')?.dataset.goalView==='${goalId}' && !document.querySelector('[data-goal-node-workspace]').hidden`);
    await openConcern();
    const header = await contained(`${form} > header`);
    const footer = await contained(`${form} footer`);
    const body = `${form} .event-form-body`;
    const metrics = await goals.evaluate<{ x: number; y: number; ch: number; sh: number }>(`(()=>{const e=document.querySelector('${body}'),r=e.getBoundingClientRect();return {x:r.x+8,y:r.y+8,ch:e.clientHeight,sh:e.scrollHeight}})()`);
    assert.ok(metrics.ch >= 80 && metrics.sh > metrics.ch);
    assert.ok((await rect(body)).bottom <= (await rect(`${form} .event-form-bottom`)).top, 'field scroll ends before the actions');
    assert.equal(await goals.evaluate(`document.querySelector('${form}').scrollHeight===document.querySelector('${form}').clientHeight`), true, 'form itself does not scroll');
    await capture('concern');
    const framePos = await frameOrigin();
    await command('Input.dispatchMouseEvent', { type: 'mouseWheel', x: framePos.x + metrics.x, y: framePos.y + metrics.y, deltaX: 0, deltaY: 900 }, sessionId);
    await goals.waitFor(`document.querySelector('${body}').scrollTop>0`);
    assert.deepEqual(await rect(`${form} > header`), header);
    assert.deepEqual(await rect(`${form} footer`), footer);
    const before = read().goal_event_cursor;
    await fill('title', '首屏操作栏不能盖住输入');
    const statement = '在较低的窗口中，检查问题说明、影响范围与保存反馈。\n'.repeat(12).trim();
    await fill('statement', statement);
    await goals.click(`${form} footer [data-event-back]`);
    await goals.waitFor("document.activeElement.matches('[data-record-menu] > summary')");
    assert.equal(read().goal_event_cursor, before);
    assert.equal(read().concerns.length, 0);
    await openConcern();
    await goals.click(`${form} .form-disclosure > summary`);
    await fill('scope_action', 'complete');
    await command('Network.setBlockedURLs', { urls: [origin + prefix + '/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/' + goalId + '/event-concern'] }, sessionId);
    await goals.click(`${form} button[type=submit]`);
    await goals.waitFor(`!document.querySelector('${form} [data-form-status]').hidden && !document.querySelector('${form} button[type=submit]').disabled`);
    assert.match(await goals.evaluate<string>(`document.querySelector('${form} [data-form-status]').textContent`), /你刚填的内容都保留着/);
    assert.equal(await goals.evaluate(`document.querySelector('${field('statement')}').value`), statement);
    assert.equal(await goals.evaluate(`document.querySelector('${body}').inert`), false);
    await contained(`${form} [data-form-status]`);
    await contained(`${form} footer`);
    assert.equal(read().concerns.length, 0);
    await capture('concern-error');
    await evaluate("localStorage.setItem('molis-work:theme','dark');window.dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:'dark'}))");
    await goals.waitFor("document.documentElement.dataset.resolvedTheme === 'dark'");
    await goals.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    await capture('concern-error-dark');
    await command('Network.setBlockedURLs', { urls: [] }, sessionId);
    // QEA-03: hold the real response until the pending assertions finish; elapsed network latency is not an operation state.
    await evaluate('window.__holdConcernResponse=true');
    try {
      await goals.click(`${form} button[type=submit]`);
      await waitFor('typeof window.__releaseConcernResponse==="function"');
      assert.equal(read().concerns.length, 1, 'the real request has persisted while its response is held');
      assert.equal(await goals.evaluate(`document.querySelector('${body}').inert && document.querySelector('${form} footer [data-event-back]').disabled`), true);
      assert.equal(await goals.evaluate(`document.querySelector('${form} button[type=submit]').textContent`), '正在保存…');
      // A second submit event exercises the production in-flight guard, bypassing only the disabled button.
      await goals.evaluate(`document.querySelector('${form}').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))`);
    } finally {
      await evaluate('window.__holdConcernResponse=false;window.__releaseConcernResponse?.()');
    }
    await goals.waitFor(`document.querySelector('[data-document-pane]')?.getAttribute('aria-busy')!=='true' && document.querySelector('${form}')?.hidden===true`, 6000);
    assert.equal(read().concerns.length, 1);
    assert.equal(read().concerns[0].title, '首屏操作栏不能盖住输入');
    assert.equal(read().concerns[0].status, 'open');
    assert.equal(read().concerns[0].statement, statement);
    assert.equal(read().concerns[0].scope.action, 'complete');
    assert.equal(await evaluate('window.__concernPosts'), 2, 'one failed request and one retry; duplicate submit does not send another request');
    const after = read().goal_event_cursor;
    assert.ok(after > before);
    await b.reloadPage();
    await goals.clientReady();
    assert.equal(read().goal_event_cursor, after);
    assert.equal(read().concerns.length, 1);
    assert.equal(await evaluate('document.scrollingElement.scrollHeight<=innerHeight+1 && document.scrollingElement.scrollTop===0'), true);
    assert.equal(await goals.evaluate('document.scrollingElement.scrollHeight<=innerHeight+1 && document.scrollingElement.scrollTop===0'), true);
  });
}
