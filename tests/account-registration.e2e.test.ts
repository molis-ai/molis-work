import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {openGoalBrowser} from './fixtures/goal-browser.js';
import {pluginFrameBrowser} from './fixtures/plugin-frame-browser.js';
import {addProjectPlugin} from '@molis-ai/molis-work-test-kit/local-host-http';
import {PERSONAL_SPACE_PROJECT_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {accountRefreshFixture} from './fixtures/account-refresh.js';
import {createSingleHomeTestCore} from './fixtures/local-web-core.js';
import {createLocalHostWorkbenchRenderer} from '@molis-ai/molis-work-app-local-host';
import {createLocalWebAssets} from '@molis-ai/molis-work-app-local-host/testing';
import {desktopWorkbenchRendererPorts} from '@molis-ai/molis-work-app-desktop';

test('ASR-04 first installation page stays inert until registration, while its real plugin frame can mount', {timeout:180_000}, async t => {
  const browser = await openGoalBrowser(t,true); if (!browser) return;
  // The page and its plugin frame are laid out for a desktop; the CI browser starts at 780px. The wider test timeout is for a slow runner.
  await browser.setViewport(1440, 900);
  // The existing installation fixture owns real Auth, cookie leases and page registration.
  // Its callback exposes only the selected Home, so supply the production presentation flag explicitly.
  const f = await accountRefreshFixture(t,(home,options) => createSingleHomeTestCore({...options,homeDirectory:home,accountRegistration:true}));
  // The HTTP-only fixture deliberately has no entry asset handler. Production serves these public bundles
  // before account selection: opaque srcdoc script requests cannot depend on the business Cookie.
  const assets=createLocalWebAssets({ptyClientFilePath:()=>'/unused',renderer:createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts)});
  const handlers=f.server.listeners('request');f.server.removeAllListeners('request');
  f.server.on('request',(request,response)=>{
    if(assets.serveWorkbenchAsset(request,response,new URL(request.url??'/',f.origin).pathname))return;
    for(const handler of handlers)handler.call(f.server,request,response);
  });
  const network:unknown[]=[],consoleErrors:unknown[]=[];
  t.after(browser.on('Network.responseReceived',params=>{
    const response=params.response as {url?:string;status?:number;mimeType?:string};
    if(!response.url?.startsWith(f.origin+'/'))return;
    const path=new URL(response.url).pathname;
    if(path.startsWith('/assets/')||/\/client\.(?:mjs|css)$/u.test(path))network.push({path,status:response.status,mimeType:response.mimeType});
  }));
  t.after(browser.on('Runtime.exceptionThrown',params=>{consoleErrors.push(params.exceptionDetails);}));
  try {
    await f.login('alice');
    // Cognia is a partition plugin (batch 108): the page opens it in the personal space it is added to.
    const web={get:async<T,>(path:string)=>await (await f.request(path)).json() as T,post:async<T,>(path:string,body:unknown)=>{const response=await f.request(path,'POST',{},body);assert.equal(response.status,200,path);return await response.json() as T;}};
    await addProjectPlugin(web as never,PERSONAL_SPACE_PROJECT_ID,builtinPluginUuid('cognia'));
    // The search box shows once there is something to search.
    await web.post(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugins/${builtinPluginUuid('cognia')}/library/materials`,{title:'Note',body:'Text'});
    const cogniaPage=`/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${builtinPluginUuid("cognia")}`;
    const html = await (await f.request(cogniaPage)).text();
    assert.match(html, /<body[^>]*\binert\b[^>]*data-account-registering/u, 'the interaction gate is present in SSR, before browser scripts run');
    await browser.command('Network.enable',{},browser.sessionId);
    await browser.command('Network.setCookie',{name:'molis-work-session',value:f.cookie.slice(f.cookie.indexOf('=')+1),url:f.origin},browser.sessionId);
    const holdRegistration = await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`{
      const original=window.fetch.bind(window);
      window.registrationProbe={held:false,homeReads:0};
      window.fetch=(input,init)=>{
        const url=new URL(String(input),location.href),probe=window.registrationProbe;
        if(url.pathname.endsWith('/api/host/surface-home')){
          probe.homeReads++;
          return original(input,init).then(reply=>{probe.homeStatus=reply.status;return reply;});
        }
        if(url.pathname==='/api/personal/status' && url.searchParams.has('page') && !probe.held){
          probe.held=true;
          return new Promise((resolve,reject)=>{probe.release=()=>original(input,init).then(resolve,reject);});
        }
        return original(input,init);
      };
    }`},browser.sessionId) as {identifier:string};
    await t.test('project overview yields to initial account registration and reads automatically when it completes', async () => {
      await browser.navigate(()=>browser.command('Page.navigate',{url:f.origin+'/projects/'+PERSONAL_SPACE_PROJECT_ID+'/'},browser.sessionId));
      await browser.waitFor("window.registrationProbe?.held && document.readyState === 'complete' && document.querySelector('[data-work-surface=home]')?.checkVisibility()");
      assert.equal(await browser.evaluate('document.body.inert && window.registrationProbe.homeReads === 0'),true);
      await browser.evaluate('window.registrationProbe.release()');
      await browser.waitFor('!document.body.inert && window.registrationProbe.homeStatus !== undefined');
      assert.equal(await browser.evaluate('window.registrationProbe.homeStatus'),200);
    });
    const child = await pluginFrameBrowser(t,browser,builtinPluginUuid("cognia"));
    await browser.navigate(()=>browser.command('Page.navigate',{url:f.origin+cogniaPage},browser.sessionId));
    await browser.waitFor('window.registrationProbe?.held && document.body.inert');
    await child.waitFor("document.querySelector('[data-cognia-search]')?.checkVisibility()");
    const sheet = await child.evaluate<string>(`document.querySelector('link[href*="/client.css?"]')?.href ?? ""`);
    assert.ok(sheet.startsWith(f.origin + "/projects/" + PERSONAL_SPACE_PROJECT_ID + "/plugins/" + builtinPluginUuid("cognia") + "/client.css?"));
    const loadSheet = (url: string, dest = "style") => fetch(url, { headers: { origin: "null", "sec-fetch-dest": dest } });
    const served = await loadSheet(sheet);
    assert.equal(served.status, 200);
    assert.match(served.headers.get("content-type") ?? "", /^text\/css/u);
    assert.match(served.headers.get("cache-control") ?? "", /no-store/u);
    await served.arrayBuffer();
    const changed = new URL(sheet);
    changed.searchParams.delete("r");
    assert.equal((await loadSheet(changed.href)).status, 404, "a file without this page's grant stays private");
    assert.equal((await loadSheet(sheet, "script")).status, 404, "a stylesheet cannot be loaded as code");
    assert.equal((await fetch(sheet)).status, 404, "a regular read is not a frame load");
    await browser.waitFor(`Boolean(document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]')) && !document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]').closest('[data-ui-client-state=loading]')`);
    assert.equal(await browser.evaluate('molisWorkAccountTransition.preparing'),false,'initial input registration must not freeze the frame mounting lifecycle');
    const pressSearch = async (text:string) => {
      const inner = await child.evaluate<{x:number;y:number}>("(()=>{const r=document.querySelector('[data-cognia-search]').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
      const outer = await browser.evaluate<{x:number;y:number}>(`(()=>{const r=document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]').getBoundingClientRect();return{x:r.x,y:r.y}})()`);
      const point={x:inner.x+outer.x,y:inner.y+outer.y};
      await browser.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point},browser.sessionId);
      await browser.command('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point},browser.sessionId);
      await browser.command('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point},browser.sessionId);
      await browser.command('Input.insertText',{text},browser.sessionId);
    };
    await pressSearch('must-not-edit');
    assert.equal(await child.evaluate("document.querySelector('[data-cognia-search]').value"),'','trusted pointer and text input cannot edit an unregistered page');
    await browser.evaluate('window.registrationProbe.release()');
    await browser.waitFor("!document.body.inert && !document.body.hasAttribute('data-account-registering')");
    const inputState = async () => ({
      owner:await browser.evaluate(`(()=>{const frame=document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]');return{bodyInert:document.body.inert,registration:document.body.hasAttribute('data-account-registering'),preparing:molisWorkAccountTransition.preparing,active:document.activeElement?.outerHTML.slice(0,300),inertAncestor:frame.closest('[inert]')?.outerHTML.slice(0,300),mount:frame.closest('[data-ui-client-state]')?.dataset.uiClientState,rect:frame.getBoundingClientRect().toJSON()}})()`),
      child:await child.evaluate("({bodyInert:document.body.inert,active:document.activeElement?.outerHTML.slice(0,300),search:document.querySelector('[data-cognia-search]').getBoundingClientRect().toJSON()})"),
    });
    assert.equal(await child.evaluate('document.body.inert'),false,'initial registration must not leave the child frozen: '+JSON.stringify(await inputState()));
    // Use the existing frame fixture's trusted pointer receipt and hit-test warmup; a parsed child input alone does not mean Chrome has routed input to it.
    try { await child.click('[data-cognia-search]'); }
    catch(error) { t.diagnostic(JSON.stringify(await inputState())); throw error; }
    assert.equal(await child.evaluate("document.activeElement?.matches('[data-cognia-search]')"),true,'the real click must focus the input: '+JSON.stringify(await inputState()));
    await browser.command('Input.insertText',{text:'registered-edit'},browser.sessionId);
    assert.equal(await child.evaluate("document.querySelector('[data-cognia-search]').value"),'registered-edit','the same mounted frame accepts real input once the Host has registered its document: '+JSON.stringify(await inputState()));
    await t.test('ASR-04 a delayed null status snapshot cannot resume a newer real Host SSE preparation', async () => {
      await browser.evaluate(`{
        const original=window.fetch.bind(window),probe=window.registrationProbe;
        probe.acks=0;probe.holdNextStatus=true;
        window.fetch=async(input,init)=>{
          const url=new URL(String(input),location.href);
          if(url.pathname==='/api/personal/prepare' && url.searchParams.get('action')==='ack')probe.acks++;
          const response=await original(input,init);
          if(url.pathname==='/api/personal/status' && url.searchParams.has('page') && probe.holdNextStatus){
            probe.holdNextStatus=false;probe.oldStatus=await response.clone().json();probe.oldCaptured=true;
            return new Promise(resolve=>{probe.releaseOld=()=>resolve(response);});
          }
          return response;
        };
        // Another tab's account change asks this page for a fresh status read (focus would wait out its once-a-minute check).
        const channel=new BroadcastChannel('molis-work-account');channel.postMessage('changed');channel.close();
      }`);
      await browser.waitFor('window.registrationProbe.oldCaptured');
      assert.equal(await browser.evaluate('window.registrationProbe.oldStatus.preparation'),null,'capture a real older Host status before a preparation exists');
      const started = await f.request('/api/personal/prepare?action=start&page=account-refresh-page&intent=switch','POST');
      assert.equal(started.status,200,await started.clone().text());
      const preparation = await started.json() as {id:string};
      await browser.waitFor('window.registrationProbe.acks > 0 && molisWorkAccountTransition.preparing');
      assert.equal((await loadSheet(sheet)).status, 404, "a switch in progress freezes frame reads");
      await browser.evaluate('window.registrationProbe.releaseOld()');
      await browser.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      assert.equal(await browser.evaluate('molisWorkAccountTransition.preparing'),true,'the older HTTP null cannot thaw a page already prepared through the live Host stream');
      assert.equal(await child.evaluate('document.body.inert'),true,'the actual opaque frame remains frozen after the stale status is delivered');
      const cancelled = await f.request('/api/personal/prepare?action=cancel&page=account-refresh-page&id='+encodeURIComponent(preparation.id),'POST');
      assert.equal(cancelled.status,200);
      await browser.waitFor('!molisWorkAccountTransition.preparing');
      await child.waitFor('!document.body.inert');
      assert.equal((await loadSheet(sheet)).status, 200, "cancelling the switch restores this same page");
    });
    await browser.command('Page.removeScriptToEvaluateOnNewDocument', holdRegistration, browser.sessionId);
    await t.test('a first status check a busy Host leaves unanswered is asked again before the page says so', async () => {
      const openUnanswered = async (failures:number) => {
        const script = await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`{
          const original=window.fetch.bind(window),probe=window.busyProbe={failures:${failures},asked:0,dialogs:0};
          const showModal=HTMLDialogElement.prototype.showModal;
          HTMLDialogElement.prototype.showModal=function(){if(this.querySelector('[data-account-registration-retry]'))probe.dialogs++;return showModal.call(this);};
          window.fetch=(input,init)=>{
            const url=new URL(String(input),location.href);
            if(url.pathname==='/api/personal/status'&&url.searchParams.has('page')&&probe.asked++<probe.failures)return Promise.reject(new TypeError('no answer'));
            return original(input,init);
          };
        }`},browser.sessionId) as {identifier:string};
        await browser.navigate(()=>browser.command('Page.navigate',{url:f.origin+cogniaPage},browser.sessionId));
        await browser.command('Page.removeScriptToEvaluateOnNewDocument',script,browser.sessionId);
      };
      const registered = "!document.body.inert && !document.body.hasAttribute('data-account-registering')";
      await openUnanswered(2);
      await browser.waitFor(`window.busyProbe?.asked >= 3 && ${registered}`);
      assert.equal(await browser.evaluate('window.busyProbe.dialogs'),0,'a check answered on a later try never interrupts the person');
      await openUnanswered(4);
      await browser.waitFor("window.busyProbe?.dialogs === 1 && Boolean(document.querySelector('dialog[open] [data-account-registration-retry]'))");
      assert.equal(await browser.evaluate('document.body.inert'),true,'the page stays inert while its account is unknown');
      await browser.evaluate("document.querySelector('[data-account-registration-retry]').click()");
      await browser.waitFor(`${registered} && !document.querySelector('[data-account-registration-retry]')`);

      // A retry can hit the same busy Host. One click gets a fresh, bounded set of status reads.
      const retry = "document.querySelector('dialog[open] [data-account-registration-retry]')";
      await openUnanswered(9);
      await browser.waitFor(`window.busyProbe?.asked === 4 && ${retry}`);
      const status = "document.querySelector('dialog[open] [role=status]')?.innerText";
      const failure = await browser.evaluate(status);
      assert.ok(failure, 'the modal explains why the page is still locked');
      assert.deepEqual(await browser.evaluate(`(() => {
        const button = ${retry};
        button.click(); button.click();
        return [button.disabled, document.body.inert];
      })()`), [true, true]);
      const checking = await browser.evaluate(status);
      assert.ok(checking && checking !== failure, 'the status changes while retrying instead of continuing to report failure');
      await browser.waitFor(`window.busyProbe.asked === 8 && ${retry} && !${retry}.disabled`);
      assert.equal(await browser.evaluate(status), failure, 'the failure returns with the retry button');
      assert.deepEqual(await browser.evaluate("[window.busyProbe.dialogs,document.body.inert]"), [1, true]);
      await browser.evaluate(`${retry}.click()`);
      await browser.waitFor(`${registered} && !${retry}`);
      assert.equal(await browser.evaluate("window.busyProbe.dialogs"), 1);
    });
    await t.test('PCSYNC-03 first sync choice waits for the current device receipt and offers a way out', async () => {
      // Keep the installation page, real session and language packs. Substitute only sync responses.
      const script = await browser.command('Page.addScriptToEvaluateOnNewDocument', { source:`{
        const original = window.fetch.bind(window);
        const policy = {spaceId:'personal:review',revision:4,selections:[]};
        const probe = window.consentProbe = {sent:[]};
        window.fetch = async (input, init) => {
          const url = new URL(String(input),location.href);
          if (url.pathname === '/api/sync' && !url.search)
            return Response.json({available:true,device:{automatic:null},policy});
          if (url.pathname !== '/api/sync/device') return original(input,init);
          const {automatic} = JSON.parse(init.body);
          probe.sent.push([init.method,new Headers(init.headers).get('x-molis-sync-space'),automatic]);
          if (probe.sent.length === 1) return Response.json({available:false,expired:true});
          if (probe.sent.length === 2) return Response.json({available:true,device:{automatic:!automatic},policy});
          return Response.json({available:true,device:{automatic},policy});
        };
      }`}, browser.sessionId) as {identifier:string};
      const selector = '[data-sync-consent][open]';
      try {
        for (const [locale, choice] of [['en',true],['ja',false],['zh',null]] as const) {
          await browser.setViewport(locale === 'ja' ? 1024 : 390,830);
          const url = f.origin+'/locale?lang='+locale+'&next='+encodeURIComponent(cogniaPage);
          await browser.navigate(()=>browser.command('Page.navigate',{url},browser.sessionId));
          await browser.waitFor(`document.documentElement.lang.startsWith('${locale}') && document.querySelector('${selector}')`);
          const label = choice ? 'workbench.sync-consent.enable-auto-sync' : 'workbench.sync-consent.not-now';
          const press = async (key:string) => {
            const n = await browser.evaluate<number>(`[...document.querySelectorAll('${selector} footer button')].findIndex(b=>b.checkVisibility() && b.textContent===t.text('${key}'))`);
            assert.ok(n >= 0,key);
            await browser.click(selector+' footer button:nth-of-type('+(n+1)+')');
          };
          const warning = (key:string) => `document.querySelector('${selector} [role=alert]:not([hidden])')?.textContent===t.text('${key}')`;
          await press(label);
          await browser.waitFor(warning('common.error.account-session-expired'));
          await press(label);
          await browser.waitFor(warning('workbench.sync-consent.sync-temporarily-unavailable'));
          assert.equal(await browser.evaluate(`(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().right<=innerWidth)(document.querySelector('${selector}'))`),true);
          if (process.env.BL_SCREENSHOT_DIR) {
            const { data } = await browser.command<{data:string}>('Page.captureScreenshot',{format:'png'},browser.sessionId);
            await writeFile(join(process.env.BL_SCREENSHOT_DIR,'sync-consent-'+locale+'.png'),Buffer.from(data,'base64'));
          }
          await press(choice === null ? 'common.control.close' : label);
          await browser.waitFor(`!document.querySelector('${selector}')`);
          assert.deepEqual(await browser.evaluate('window.consentProbe.sent'),
            Array.from({length:choice === null ? 2 : 3},()=>['PUT','personal:review',Boolean(choice)]));
        }
      } finally {
        await browser.command('Page.removeScriptToEvaluateOnNewDocument',script,browser.sessionId);
        await browser.setViewport(1440,900);
      }
    });
    await t.test('ASR-04 a browser leaving while its first status reply is pending does not block logout', async () => {
      await browser.command('Page.addScriptToEvaluateOnNewDocument', {source:`{
        const original = window.fetch.bind(window);
        const probe = window.leavingProbe = {};
        window.fetch = async (input, init) => {
          const url = new URL(String(input), location.href);
          const response = await original(input, init);
          if (url.pathname === '/api/personal/status' && url.searchParams.has('page') && !probe.registered) {
            probe.page = url.searchParams.get('page');
            probe.registered = Boolean((await response.clone().json()).pageBinding);
            if (probe.registered) return new Promise(() => {});
          }
          if (url.pathname === '/api/personal/prepare' && url.searchParams.get('action') === 'leave' && url.searchParams.get('page') === probe.page)
            probe.departure = response.status;
          return response;
        };
      }`}, browser.sessionId);
      await browser.navigate(() => browser.command('Page.navigate', {url:f.origin+cogniaPage}, browser.sessionId));
      await browser.waitFor('window.leavingProbe?.registered && document.body.hasAttribute("data-account-registering")');
      await browser.evaluate('window.dispatchEvent(new PageTransitionEvent("pagehide"))');
      await browser.waitFor('window.leavingProbe?.departure === 200');
      // Hold a separate real page open. A 404 for the page that already left would not prove revocation on logout.
      const shell = await fetch(f.origin + cogniaPage, { headers: { cookie: f.cookie } });
      assert.equal(shell.status, 200);
      const html = await shell.text();
      const proof = /name="molis-work-page-session" content="([^"]+)"/u.exec(html)?.[1];
      const scopeCookie = shell.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
      assert.ok(scopeCookie && proof);
      const projection = await fetch(f.origin + "/projects/" + PERSONAL_SPACE_PROJECT_ID + "/plugins/" + builtinPluginUuid("cognia") + "?frame=workbench", {
        headers: { cookie: f.cookie + "; " + scopeCookie, "x-molis-work-page-session": proof, accept: "application/json" },
      });
      assert.equal(projection.status, 200);
      const activeSheet = f.origin + (await projection.json()).page.style;
      assert.equal((await loadSheet(activeSheet)).status, 200);
      const logout = await f.logout();
      assert.equal(logout.status,200,await logout.clone().text());
      const result = await logout.json();
      assert.equal(result.signedOut,true);
      assert.equal(result.remoteRevoked,true);
      assert.equal((await loadSheet(activeSheet)).status, 404, "the former account's file URL has expired");
    });
  } catch(error) {
    t.diagnostic(JSON.stringify({network,consoleErrors,owner:await browser.evaluate("({url:location.pathname,bodyInert:document.body.inert,registration:document.body.hasAttribute('data-account-registering'),roots:[...document.querySelectorAll('[data-ui-client-state]')].map(node=>({state:node.dataset.uiClientState,inert:node.inert,busy:node.getAttribute('aria-busy')})),alerts:[...document.querySelectorAll('[role=alert]')].map(node=>node.textContent)})").catch(()=>null)}));
    throw error;
  } finally {
    await browser.navigate(()=>browser.command('Page.navigate',{url:'about:blank'},browser.sessionId));
    await f.close();
  }
});
