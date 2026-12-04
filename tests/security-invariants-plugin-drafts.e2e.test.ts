import assert from "node:assert/strict";
import test from "node:test";
import { COMPOSER_PLAIN_LABELS } from "./fixtures/composer-labels.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";

test("SYS-15-D1 opaque page drafts persist through reload, reject invalid writes and stay private to each plugin", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const cognia = await pluginFrameBrowser(t, browser, "cognia");
  const todo = await pluginFrameBrowser(t, browser, "todo");
  // Observe the public host passed to the actual plugin factory; the draft broker remains production code.
  await pluginFrameInitScript(t, browser, `
    window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,factory){
      target[key]=host=>{window.testPageDrafts=host.drafts;return factory(host)};return true;
    }});
  `);
  const open = async (name: string) => {
    await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/" + browser.projectId + "/?openPlugin=" + name }, browser.sessionId));
    await browser.surfaceReady(name);
  };
  await open("cognia");
  await cognia.waitFor("window.testPageDrafts");
  assert.equal(await cognia.evaluate("(async()=>{try{await caches.open('owner');return false}catch(error){return error.name}})()"), "SecurityError");
  await cognia.evaluate("testPageDrafts.write('private-draft','content saved by Cognia')");
  assert.equal(await cognia.evaluate("testPageDrafts.read('private-draft')"), "content saved by Cognia");
  for (const [key, value] of [["", "bad"], ["x".repeat(257), "bad"]]) {
    assert.equal(await cognia.evaluate(`testPageDrafts.write(${JSON.stringify(key)},${JSON.stringify(value)}).then(()=>false,error=>error.message)`), "Draft refused");
  }
  assert.equal(await cognia.evaluate("testPageDrafts.write('private-draft','x'.repeat(16*1024*1024+1)).then(()=>false,error=>error.message)"), "Draft refused");
  assert.equal(await cognia.evaluate("testPageDrafts.read('private-draft')"), "content saved by Cognia", "a refused overwrite preserves the previous draft");
  await open("todo"); await todo.waitFor("window.testPageDrafts");
  assert.equal(await todo.evaluate("testPageDrafts.read('private-draft')"), null, "the same key cannot read another plugin's cache");
  await todo.evaluate("testPageDrafts.write('private-draft','content saved by Todo')");
  await open("cognia"); await cognia.waitFor("window.testPageDrafts");
  assert.equal(await cognia.evaluate("testPageDrafts.read('private-draft')"), "content saved by Cognia", "the owner recovers its content after the page is replaced");
  await cognia.evaluate("testPageDrafts.write('private-draft',null)");
  assert.equal(await cognia.evaluate("testPageDrafts.read('private-draft')"), null);
  await open("todo"); await todo.waitFor("window.testPageDrafts");
  assert.equal(await todo.evaluate("testPageDrafts.read('private-draft')"), "content saved by Todo", "another plugin's overwrite and deletion have no effect");
});

test("ASR-04 existing draft writes finish before account preparation and a failed save keeps the page usable", {timeout:60_000}, async t => {
  const browser=await openGoalBrowser(t,true);if(!browser)return;
  const child=await pluginFrameBrowser(t,browser,"cognia");
  await pluginFrameInitScript(t,browser,`
    window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,factory){
      target[key]=host=>{window.testPageDrafts=host.drafts;return factory(host)};return true;
    }});
  `);
  await browser.navigate(()=>browser.command("Page.navigate",{url:browser.origin+"/projects/"+browser.projectId+"/?openPlugin=cognia"},browser.sessionId));
  await browser.surfaceReady("cognia");await child.waitFor("window.testPageDrafts");
  await browser.evaluate(`{
    window.originalDraftCacheOpen=caches.open.bind(caches);
    caches.open=async name=>{if(name.endsWith(':drafts')){window.draftGateReady=true;await new Promise(resolve=>window.releaseDraftGate=resolve);}return window.originalDraftCacheOpen(name);};
  }`);
  await child.evaluate("void testPageDrafts.write('prepared-draft','saved before revocation').then(()=>window.preparedDraftSaved=true)");
  await browser.waitFor("window.draftGateReady");
  await browser.evaluate("void molisWorkAccountTransition.prepare().then(()=>window.accountPrepared=true)");
  assert.equal(await browser.evaluate("molisWorkAccountTransition.preparing && !window.accountPrepared"),true);
  await browser.evaluate("caches.open=window.originalDraftCacheOpen;window.releaseDraftGate()");
  await browser.waitFor("window.accountPrepared");await child.waitFor("window.preparedDraftSaved");
  assert.equal(await child.evaluate("testPageDrafts.write('prepared-draft','too late').then(()=>false,()=>true)"),true);
  await browser.evaluate("molisWorkAccountTransition.resume()");
  assert.equal(await child.evaluate("testPageDrafts.read('prepared-draft')"),"saved before revocation");
  await browser.evaluate("caches.open=async()=>{throw new Error('synthetic draft save failure')}");
  assert.equal(await child.evaluate("testPageDrafts.write('prepared-draft','failed overwrite').then(()=>false,()=>true)"),true);
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare().then(()=>false,()=>true)"),true,"a failed save cannot acknowledge preparation");
  await browser.evaluate("caches.open=window.originalDraftCacheOpen;molisWorkAccountTransition.resume()");
  await child.waitFor("!document.body.inert");
  assert.equal(await child.evaluate("testPageDrafts.read('prepared-draft')"),"saved before revocation","failed preparation preserves the last successful draft and permits reading again");
  await child.evaluate("testPageDrafts.write('prepared-draft','saved after retry')");
  await browser.evaluate("molisWorkAccountTransition.prepare()");
  await browser.evaluate("molisWorkAccountTransition.resume()");
  await child.waitFor("!document.body.inert");
  assert.equal(await child.evaluate("testPageDrafts.read('prepared-draft')"),"saved after retry");
});

// 113 U line (#2577 follow-up): an input keeps its draft a typing pause (500ms) after the last key. Words typed inside that pause
// must not wait for it when the page reloads (a language switch) or switches accounts: the view asks its inputs to write now
// (`molis-work:draft-flush`) and answers the flush only after that write. The pause is held off here, so only the flush can save them.
test("FSS-35 ASR-04 words typed into a view's input within the typing pause are saved before the view answers the page's flush", {timeout:60_000}, async t => {
  const browser=await openGoalBrowser(t,true);if(!browser)return;
  const child=await pluginFrameBrowser(t,browser,"cognia");
  await pluginFrameInitScript(t,browser,`
    window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,factory){
      target[key]=host=>{window.testPageDrafts=host.drafts;return factory(host)};return true;
    }});
  `);
  await browser.navigate(()=>browser.command("Page.navigate",{url:browser.origin+"/projects/"+browser.projectId+"/?openPlugin=cognia"},browser.sessionId));
  await browser.surfaceReady("cognia");await child.waitFor("window.testPageDrafts && typeof window.molisComposer === 'function'");
  await child.evaluate(`(() => {
    const root = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'flush-probe' }));
    window.molisComposer(root, { kind: 'plain', labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: 'flush', placement: 'local',
      draft: { adapter: { read: async () => '', write: text => testPageDrafts.write('flush-composer', text) } }, submit: async () => ({ state: 'sent' }) });
  })()`);
  await child.waitFor("globalThis.molisComposerProgram && document.querySelector('#flush-probe .mw-composer__input')");
  await child.evaluate(`(() => {
    const later = window.setTimeout; window.setTimeout = (job, delay, ...rest) => delay === 500 ? 0 : later(job, delay, ...rest);
    const field = document.querySelector('#flush-probe .mw-composer__input');
    field.value = '切语言前刚敲的字'; field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload')"),false,"the input keeps its words, so nothing typed is reported as lost");
  await browser.evaluate("molisWorkAccountTransition.resume()");
  await child.waitFor("!document.body.inert");
  assert.equal(await child.evaluate("testPageDrafts.read('flush-composer')"),"切语言前刚敲的字","the flush saved the words before the typing pause ended");
  // The shell asks its inputs to write before it locks the page, so an input that saves over HTTP starts its request before the
  // account lock refuses requests outside /api/personal/.
  await browser.evaluate(`document.addEventListener('molis-work:draft-flush', () => { window.lockedAtFlush = molisWorkAccountTransition.preparing; }, {once: true})`);
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload')"),false);
  assert.equal(await browser.evaluate("window.lockedAtFlush"),false,"the shell's inputs were asked to write before the page locked");
  await browser.evaluate("molisWorkAccountTransition.resume()");
  await child.waitFor("!document.body.inert");
  // An input that saves to its owner's own store hands that save to waitUntil, in a view and in the shell alike; what is not kept is
  // decided only after every handed save has settled, so a field its owner marks kept once the save lands is not reported as lost.
  const ownSave = (name: string) => `(() => {
    const field = document.body.appendChild(Object.assign(document.createElement('textarea'), { id: '${name}' }));
    field.value = 'own store'; field.dispatchEvent(new Event('input', { bubbles: true }));
    document.addEventListener('molis-work:draft-flush', event => { window.${name}Asked = true;
      event.detail.waitUntil(new Promise(done => { window.${name}Release = () => { field.setAttribute('data-draft-kept', ''); done(); }; })); });
  })()`;
  await child.evaluate(ownSave("frameOwnSave"));await browser.evaluate(ownSave("shellOwnSave"));
  await browser.evaluate("window.ownPrepared = undefined; void molisWorkAccountTransition.prepare('reload').then(edited => window.ownPrepared = edited)");
  await child.waitFor("window.frameOwnSaveAsked");await browser.waitFor("window.shellOwnSaveAsked");
  await child.evaluate("frameOwnSaveRelease()");
  assert.equal(await browser.evaluate("new Promise(done => setTimeout(done, 200)).then(() => window.ownPrepared)"),undefined,"the shell's own save still holds the preparation");
  await browser.evaluate("shellOwnSaveRelease()");
  await browser.waitFor("window.ownPrepared !== undefined");
  assert.equal(await browser.evaluate("window.ownPrepared"),false,"the view answered after its own save landed, so the kept field is not reported as lost");
  assert.equal(await browser.evaluate("document.querySelector('#shellOwnSave').hasAttribute('data-draft-kept')"),true);
  await browser.evaluate("molisWorkAccountTransition.resume()");
  await child.waitFor("!document.body.inert");
  // A handed save that never settles cannot hold a language or account switch, whether a view's input or the shell's hands it, or a
  // view never answers at all: past the page's one deadline (account-transition.ts, shortened here) the preparation ends as if that
  // text were not kept, and what settles later is ignored. Each new flush hands a fresh save from the listeners above.
  await browser.evaluate(`(() => { const later = window.fullTimeout = window.setTimeout;
    window.setTimeout = (job, wait, ...rest) => later(job, wait === 10000 ? 0 : wait, ...rest); })()`);
  const prepared = async (purpose: string) => {
    await browser.evaluate(`window.ownPrepared = undefined; void molisWorkAccountTransition.prepare(${purpose}).then(edited => window.ownPrepared = edited, error => window.ownPrepared = 'failed: ' + error.message)`);
    await browser.waitFor("window.ownPrepared !== undefined");
    const result = await browser.evaluate("window.ownPrepared");
    await browser.evaluate("molisWorkAccountTransition.resume()");await child.waitFor("!document.body.inert");
    return result;
  };
  // The flush is dispatched on each document without bubbling, so a hook that releases one side listens on that document.
  const releaseOn = (side: { evaluate(expression: string): Promise<unknown> }, name: string) => side.evaluate(`window.${name}Released = false;
    document.addEventListener('molis-work:draft-flush', () => queueMicrotask(() => { window.${name}Release(); window.${name}Released = true; }), {once: true})`);
  await releaseOn(browser, "shellOwnSave");
  assert.equal(await prepared("'reload'"),true,"a view whose input's save never settles is reported as not kept at the deadline");
  assert.equal(await browser.evaluate("window.shellOwnSaveReleased"),true,"the shell's own save was released, so only the view's save held on");
  await releaseOn(child, "frameOwnSave");
  assert.equal(await prepared("'reload'"),true,"a shell input whose save never settles is reported as not kept at the deadline");
  assert.equal(await child.evaluate("window.frameOwnSaveReleased"),true,"the view's own save was released, so only the shell's save held on");
  // A view that never answers: one of its draft writes never lands, so it cannot answer the flush.
  await browser.evaluate("window.heldCacheOpen = caches.open; caches.open = () => new Promise(() => {})");
  await child.evaluate("void testPageDrafts.write('never-lands', 'held').catch(() => {})");
  // A reload then asks whether to go on without that text; an account change is refused as a draft that could not be saved, so the
  // person stays on the current account and can try again (ASR-04).
  const unsaved = "failed: " + await browser.evaluate<string>("globalThis.t.text('common.parent.draft-could-not-be-saved-return-page-try')");
  for (const [purpose, expected] of [["'reload'", true], ["'account'", unsaved]] as const) {
    await releaseOn(browser, "shellOwnSave");await releaseOn(child, "frameOwnSave");
    assert.equal(await prepared(purpose),expected,`a view that does not answer cannot hold the ${purpose} switch past the deadline`);
    assert.deepEqual(await Promise.all([browser.evaluate("window.shellOwnSaveReleased"), child.evaluate("window.frameOwnSaveReleased")]),[true,true],
      "both own saves were released, so only the silent view reached the deadline");
  }
  await browser.evaluate("window.setTimeout = window.fullTimeout; caches.open = window.heldCacheOpen");
});

// The CI sign-out in scripts/account-installation.test.mjs failed when the person clicked 退出登录 while a side view was still
// connecting: the view closed itself, and a view leaving mid-preparation cancels the sign-out.
test("ASR-04 a view still connecting when the account preparation starts stays open, keeps the preparation and connects after it", {timeout:60_000}, async t => {
  const browser=await openGoalBrowser(t,true);if(!browser)return;
  await browser.command("Page.addScriptToEvaluateOnNewDocument",{source:`if(window.top===window)addEventListener('message',event=>{
    if(event.data?.type!=='molis:plugin-mount'||window.preparationStarted)return;
    const transition=window.molisWorkAccountTransition;window.preparationStarted=true;window.preparationChanges=0;
    transition.changed(()=>window.preparationChanges++);
    transition.prepare().then(()=>window.accountPrepared=true,error=>window.accountPrepared='failed: '+error.message);
  },true);`},browser.sessionId);
  await browser.navigate(()=>browser.command("Page.navigate",{url:browser.origin+"/projects/"+browser.projectId+"/?openPlugin=cognia"},browser.sessionId));
  await browser.waitFor("window.accountPrepared");
  assert.equal(await browser.evaluate("window.accountPrepared"),true,"a view with nothing saved yet does not hold up or fail the preparation");
  assert.equal(await browser.evaluate("molisWorkAccountTransition.preparing && window.preparationChanges"),0,"the connecting view did not close (which would cancel a sign-out)");
  assert.equal(await browser.evaluate("document.querySelector('[data-work-surface=cognia]')?.dataset.uiClientState"),"loading","the view waits instead of connecting during the preparation");
  await browser.evaluate("molisWorkAccountTransition.resume()");
  await browser.surfaceReady("cognia");
  assert.equal(await browser.evaluate("window.preparationChanges"),0);
});
