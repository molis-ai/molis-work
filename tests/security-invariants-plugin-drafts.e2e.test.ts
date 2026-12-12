import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { COMPOSER_PLAIN_LABELS } from "./fixtures/composer-labels.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";

const chrome = sharedGoalChrome();
/**
 * The shipped plugins' project on a board made without a Host: the sample Goals, which the default seed makes by starting a Host of
 * its own, are not part of what a draft does (that seed alone took about a third of each test on the slow CI runner).
 */
const openDrafts = (t: Parameters<typeof openGoalBrowser>[0]) => openGoalBrowser(t, true, seedBoard, undefined, undefined, undefined, { chrome });

test("SYS-15-D1 opaque page drafts persist through reload, reject invalid writes and stay private to each plugin", { timeout: 60_000 }, async t => {
  // The page is loaded four times over: a project with the two plugins it opens, as the person added them, keeps each load to what
  // those two need (with every shipped plugin, the four loads ran past the limit on the slow CI runner).
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, { chrome, projectPlugins: ["cognia", "todo"] }); if (!browser) return;
  const cognia = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
  const todo = await pluginFrameBrowser(t, browser, builtinPluginUuid("todo"));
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
  await open(builtinPluginUuid("cognia"));
  await cognia.waitFor("window.testPageDrafts");
  assert.equal(await cognia.evaluate("(async()=>{try{await caches.open('owner');return false}catch(error){return error.name}})()"), "SecurityError");
  await cognia.evaluate("testPageDrafts.write('private-draft','content saved by Cognia')");
  assert.equal(await cognia.evaluate("testPageDrafts.read('private-draft')"), "content saved by Cognia");
  for (const [key, value] of [["", "bad"], ["x".repeat(257), "bad"]]) {
    assert.equal(await cognia.evaluate(`testPageDrafts.write(${JSON.stringify(key)},${JSON.stringify(value)}).then(()=>false,error=>error.message)`), "Draft refused");
  }
  assert.equal(await cognia.evaluate("testPageDrafts.write('private-draft','x'.repeat(16*1024*1024+1)).then(()=>false,error=>error.message)"), "Draft refused");
  assert.equal(await cognia.evaluate("testPageDrafts.read('private-draft')"), "content saved by Cognia", "a refused overwrite preserves the previous draft");
  await open(builtinPluginUuid("todo")); await todo.waitFor("window.testPageDrafts");
  assert.equal(await todo.evaluate("testPageDrafts.read('private-draft')"), null, "the same key cannot read another plugin's cache");
  await todo.evaluate("testPageDrafts.write('private-draft','content saved by Todo')");
  await open(builtinPluginUuid("cognia")); await cognia.waitFor("window.testPageDrafts");
  assert.equal(await cognia.evaluate("testPageDrafts.read('private-draft')"), "content saved by Cognia", "the owner recovers its content after the page is replaced");
  await cognia.evaluate("testPageDrafts.write('private-draft',null)");
  assert.equal(await cognia.evaluate("testPageDrafts.read('private-draft')"), null);
  await open(builtinPluginUuid("todo")); await todo.waitFor("window.testPageDrafts");
  assert.equal(await todo.evaluate("testPageDrafts.read('private-draft')"), "content saved by Todo", "another plugin's overwrite and deletion have no effect");
});

test("ASR-04 existing draft writes finish before account preparation and a failed save keeps the page usable", {timeout:60_000}, async t => {
  const browser=await openDrafts(t);if(!browser)return;
  const child=await pluginFrameBrowser(t,browser,builtinPluginUuid("cognia"));
  await pluginFrameInitScript(t,browser,`
    window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,factory){
      target[key]=host=>{window.testPageDrafts=host.drafts;return factory(host)};return true;
    }});
  `);
  await browser.navigate(()=>browser.command("Page.navigate",{url:browser.origin+"/projects/"+browser.projectId+`/?openPlugin=${builtinPluginUuid("cognia")}`},browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia"));await child.waitFor("window.testPageDrafts");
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

// 113 U line, frame flush (decisions 93, 102): host.drafts stays open until the view answers the flush, so a page that reads and then
// writes (or redoes a write) once a draft call settles still saves its last words; after the answer the parent and the view refuse.
const openCogniaDrafts = async (t: Parameters<typeof openGoalBrowser>[0]) => {
  const browser=await openDrafts(t);if(!browser)return;
  const child=await pluginFrameBrowser(t,browser,builtinPluginUuid("cognia"));
  await pluginFrameInitScript(t,browser,`
    window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,factory){
      target[key]=host=>{window.testPageDrafts=host.drafts;return factory(host)};return true;
    }});
    // The port the view's drafts talk to the page over, so a test can post on it past the view's own gate, as a plugin could.
    const post=MessagePort.prototype.postMessage;window.rawDraftResults={};
    MessagePort.prototype.postMessage=function(message,...rest){
      if(message&&message.type==='draft'&&!window.draftPort){window.draftPort=this;
        this.addEventListener('message',event=>{if(event.data&&event.data.type==='draft-result'&&event.data.id>=1e9)window.rawDraftResults[event.data.id]=event.data;});}
      return post.call(this,message,...rest);
    };
  `);
  await browser.navigate(()=>browser.command("Page.navigate",{url:browser.origin+"/projects/"+browser.projectId+`/?openPlugin=${builtinPluginUuid("cognia")}`},browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia"));await child.waitFor("window.testPageDrafts");
  return {browser,child};
};

test("ASR-04 a frame keeps host.drafts open until it answers: a write after a read lands, a write after the answer is refused", {timeout:60_000}, async t => {
  const opened=await openCogniaDrafts(t);if(!opened)return;const {browser,child}=opened;
  await child.evaluate("testPageDrafts.write('read-then-write','typed')");
  // Neither listener hands its write to waitUntil: one writes in the listener, one reads, writes back, reads again and writes once more.
  await child.evaluate(`document.addEventListener('molis-work:draft-flush', () => {
    void testPageDrafts.write('in-listener', 'written in the listener');
    void testPageDrafts.read('read-then-write').then(value => testPageDrafts.write('read-then-write', value + ' +1'))
      .then(() => testPageDrafts.read('read-then-write')).then(value => testPageDrafts.write('read-then-write', value + ' +2'));
  }, {once: true})`);
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload')"),false,"what the view wrote landed, so nothing is reported as lost");
  assert.equal(await child.evaluate("testPageDrafts.write('after-answer','too late').then(()=>false,()=>true)"),true,"after the view answered, host.drafts refuses writes");
  // The view's own gate runs in the plugin's realm; the page's is the boundary: a draft posted straight on the port after the answer is refused.
  await child.evaluate("window.draftPort.postMessage({type:'draft',id:1e9,key:'raw-after-answer',value:'past the view gate'})");
  await child.waitFor("window.rawDraftResults[1e9]");
  assert.equal(typeof await child.evaluate("window.rawDraftResults[1e9].error"),"string","the page refuses a draft posted after the view answered");
  await browser.evaluate("molisWorkAccountTransition.resume()");await child.waitFor("!document.body.inert");
  assert.deepEqual(await child.evaluate("Promise.all(['in-listener','read-then-write','after-answer','raw-after-answer'].map(key => testPageDrafts.read(key)))"),
    ["written in the listener","typed +1 +2",null,null],"writes started in the listener and after a settled read were saved before the view answered; nothing after it was");
  // The page heard the refusal and owns what it shows next, so the view cannot tell whether words are still unsaved: the next
  // preparation asks once, and the one after does not.
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload')"),true,"a write refused after the answer makes the next flush ask");
  await browser.evaluate("molisWorkAccountTransition.resume()");await child.waitFor("!document.body.inert");
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload')"),false,"it asks once, not at every later switch");
  assert.equal(await child.evaluate("testPageDrafts.write('after-answer','too late again').then(()=>false,()=>true)"),true);
  await browser.evaluate("molisWorkAccountTransition.resume()");await child.waitFor("!document.body.inert");
  await child.evaluate("testPageDrafts.write('after-answer','saved later')");
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload')"),false,"a later write of the refused key that lands first means nothing to ask");
  await browser.evaluate("molisWorkAccountTransition.resume()");await child.waitFor("!document.body.inert");
  // A page that writes only once a read comes back (a draft store's read-then-swap): the read is held past the start of the flush, so
  // nothing of this view is on its way the moment that read settles, and the swap it starts must land before the view answers.
  await child.evaluate("testPageDrafts.write('held-read','before')");
  await browser.evaluate(`{ const open = window.originalDraftCacheOpen = caches.open.bind(caches);
    caches.open = async name => { if (name.endsWith(':drafts') && !window.draftGateUsed) { window.draftGateUsed = true;
      await new Promise(resolve => window.releaseDraftGate = resolve); } return open(name); }; }`);
  await child.evaluate("void testPageDrafts.read('held-read').then(value => testPageDrafts.compareAndSwap('held-read', value, value + ', then after the held read')).then(swapped => window.heldSwap = swapped, () => window.heldSwap = 'refused')");
  await browser.waitFor("window.releaseDraftGate");
  await browser.evaluate("window.accountPrepared = undefined; void molisWorkAccountTransition.prepare('reload').then(edited => window.accountPrepared = edited, error => window.accountPrepared = 'failed: ' + error.message)");
  await child.waitFor("document.body.inert");
  assert.equal(await browser.evaluate("molisWorkAccountTransition.preparing && window.accountPrepared === undefined"),true,"the held read keeps the view from answering");
  await browser.evaluate("caches.open = window.originalDraftCacheOpen; window.releaseDraftGate()");
  await browser.waitFor("window.accountPrepared !== undefined");
  assert.equal(await browser.evaluate("window.accountPrepared"),false,"the swap started after the read came back landed before the view answered");
  assert.equal(await child.evaluate("window.heldSwap"),true);
  await browser.evaluate("molisWorkAccountTransition.resume()");await child.waitFor("!document.body.inert");
  assert.equal(await child.evaluate("testPageDrafts.read('held-read')"),"before, then after the held read");
});

test("ASR-04 a frame whose draft another view wrote over, or whose compareAndSwap lost, is not reported kept", {timeout:60_000}, async t => {
  const opened=await openCogniaDrafts(t);if(!opened)return;const {browser,child}=opened;
  // Another view of the same plugin writes into the same owner store; the test finds that store the way the page opens it.
  await browser.evaluate(`{ const open = window.originalDraftCacheOpen = caches.open.bind(caches);
    caches.open = name => { if (name.endsWith(':drafts')) window.draftStore = name; return open(name); }; }`);
  await child.evaluate("testPageDrafts.write('shared','this view')");
  await browser.evaluate("caches.open = window.originalDraftCacheOpen");
  const otherView = (key: string, value: string) => browser.evaluate(`caches.open(window.draftStore).then(cache => cache.put(new URL('/.molis-draft/${key}', location.origin).href, new Response(${JSON.stringify(value)})))`);
  await otherView("shared","another view");
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload')"),true,"the view's draft holds another view's text, so its words count as not kept");
  await browser.evaluate("molisWorkAccountTransition.resume()");await child.waitFor("!document.body.inert");
  // A view whose last write took its draft away has nothing there to check: another view's text is not this view's to report.
  await child.evaluate("testPageDrafts.write('shared',null)");
  await otherView("shared","another view again");
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload')"),false,"a cleared draft is not asked about");
  await browser.evaluate("molisWorkAccountTransition.resume()");await child.waitFor("!document.body.inert");
  // A compareAndSwap inside the flush that finds another view's text did not save this view's words: the preparation fails and asks again.
  assert.equal(await child.evaluate("testPageDrafts.compareAndSwap('swap', null, 'mine')"),true);
  await otherView("swap","theirs");
  await child.evaluate(`document.addEventListener('molis-work:draft-flush', () => { void testPageDrafts.compareAndSwap('swap', 'mine', 'mine, later'); }, {once: true})`);
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload').then(()=>false,()=>true)"),true,"a lost compareAndSwap fails the flush like a failed write");
  await browser.evaluate("molisWorkAccountTransition.resume()");await child.waitFor("!document.body.inert");
  assert.equal(await child.evaluate("testPageDrafts.read('swap')"),"theirs","the lost swap left the other view's text in place");
  await child.evaluate("testPageDrafts.write('swap','mine, saved')");
  assert.equal(await browser.evaluate("molisWorkAccountTransition.prepare('reload')"),false,"a later write of the key that lands clears the failure");
  await browser.evaluate("molisWorkAccountTransition.resume()");
});

// 113 U line (#2577 follow-up): an input keeps its draft a typing pause (500ms) after the last key. Words typed inside that pause
// must not wait for it when the page reloads (a language switch) or switches accounts: the view asks its inputs to write now
// (`molis-work:draft-flush`) and answers the flush only after that write. The pause is held off here, so only the flush can save them.
test("FSS-35 ASR-04 words typed into a view's input within the typing pause are saved before the view answers the page's flush", {timeout:60_000}, async t => {
  const browser=await openDrafts(t);if(!browser)return;
  const child=await pluginFrameBrowser(t,browser,builtinPluginUuid("cognia"));
  await pluginFrameInitScript(t,browser,`
    window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,factory){
      target[key]=host=>{window.testPageDrafts=host.drafts;return factory(host)};return true;
    }});
  `);
  await browser.navigate(()=>browser.command("Page.navigate",{url:browser.origin+"/projects/"+browser.projectId+`/?openPlugin=${builtinPluginUuid("cognia")}`},browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia"));await child.waitFor("window.testPageDrafts && typeof window.molisComposer === 'function'");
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
  assert.equal(await prepared("'reload'"),"late","a view whose input's save never settles is reported as not kept at the deadline");
  assert.equal(await browser.evaluate("window.shellOwnSaveReleased"),true,"the shell's own save was released, so only the view's save held on");
  await releaseOn(child, "frameOwnSave");
  assert.equal(await prepared("'reload'"),"late","a shell input whose save never settles is reported as not kept at the deadline");
  assert.equal(await child.evaluate("window.frameOwnSaveReleased"),true,"the view's own save was released, so only the shell's save held on");
  // A view that never answers: one of its draft writes never lands, so it cannot answer the flush.
  await browser.evaluate("window.heldCacheOpen = caches.open; caches.open = () => new Promise(() => {})");
  await child.evaluate("void testPageDrafts.write('never-lands', 'held').catch(() => {})");
  // The caller then asks the person once before going on without that text (language-switch-reload, personal-menu ASR-04).
  for (const purpose of ["'reload'", "'account'"]) {
    await releaseOn(browser, "shellOwnSave");await releaseOn(child, "frameOwnSave");
    assert.equal(await prepared(purpose),"late",`a view that does not answer cannot hold the ${purpose} switch past the deadline`);
    assert.deepEqual(await Promise.all([browser.evaluate("window.shellOwnSaveReleased"), child.evaluate("window.frameOwnSaveReleased")]),[true,true],
      "both own saves were released, so only the silent view reached the deadline");
  }
  await browser.evaluate("window.setTimeout = window.fullTimeout; caches.open = window.heldCacheOpen");
});

// The CI sign-out in scripts/account-installation.test.mjs failed when the person clicked 退出登录 while a side view was still
// connecting: the view closed itself, and a view leaving mid-preparation cancels the sign-out.
test("ASR-04 a view still connecting when the account preparation starts stays open, keeps the preparation and connects after it", {timeout:60_000}, async t => {
  const browser=await openDrafts(t);if(!browser)return;
  await browser.command("Page.addScriptToEvaluateOnNewDocument",{source:`if(window.top===window)addEventListener('message',event=>{
    if(event.data?.type!=='molis:plugin-mount'||window.preparationStarted)return;
    const transition=window.molisWorkAccountTransition;window.preparationStarted=true;window.preparationChanges=0;
    transition.changed(()=>window.preparationChanges++);
    transition.prepare().then(()=>window.accountPrepared=true,error=>window.accountPrepared='failed: '+error.message);
  },true);`},browser.sessionId);
  await browser.navigate(()=>browser.command("Page.navigate",{url:browser.origin+"/projects/"+browser.projectId+`/?openPlugin=${builtinPluginUuid("cognia")}`},browser.sessionId));
  await browser.waitFor("window.accountPrepared");
  assert.equal(await browser.evaluate("window.accountPrepared"),true,"a view with nothing saved yet does not hold up or fail the preparation");
  assert.equal(await browser.evaluate("molisWorkAccountTransition.preparing && window.preparationChanges"),0,"the connecting view did not close (which would cancel a sign-out)");
  assert.equal(await browser.evaluate(`document.querySelector('[data-work-surface="${builtinPluginUuid("cognia")}"]')?.dataset.uiClientState`),"loading","the view waits instead of connecting during the preparation");
  await browser.evaluate("molisWorkAccountTransition.resume()");
  await browser.surfaceReady(builtinPluginUuid("cognia"));
  assert.equal(await browser.evaluate("window.preparationChanges"),0);
});
