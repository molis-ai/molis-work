// V2U-04/06/07: actual installation Host + actual Auth/D1 + Chrome. Only delivery is an explicit mock.
import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
const pageEvents=[];channel('molis-work.account-pages').subscribe(event=>pageEvents.push({event:event.event,reason:event.reason}));
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFileSync,mkdtempSync,mkdirSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createDesktopWebHost} from '@molis-ai/molis-work-app-desktop';
import {NATIVE_SESSION_FILE,NATIVE_SESSION_HEADER} from '@molis-ai/molis-work-app-local-host';
import {ChromeHarness} from '@molis-ai/molis-work-test-kit/browser';
import {reserveLoopbackPort} from './account-test-port.mjs';
const source=process.env.MOLIS_AUTH_SOURCE;assert.ok(source&&isAbsolute(source));
const {getRustProxy,initializeLocalRuntime}=await import(pathToFileURL(resolve(source,'worker/scripts/local-runtime.mjs')).href);
const home=mkdtempSync(join(tmpdir(),'auth-installation-')),rootToken=randomBytes(32).toString('hex'),evidence=resolve('.impeccable/qa/review/account-installation-v2');mkdirSync(evidence,{recursive:true});
process.env.MOLIS_WORK_SECRET_BACKEND='file';
let proxy,server,browser,page,origin,authOrigin,reserved,cookie='',control=rootToken;
const authServer=http.createServer(async(req,res)=>{try{const chunks=[];for await(const c of req)chunks.push(c);const r=await proxy.fetch(new Request(authOrigin+req.url,{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(chunks)})}));res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));}catch{res.writeHead(500).end();}});
const listen=async(s,port=0)=>{await new Promise(r=>s.listen(port,'127.0.0.1',r));return 'http://127.0.0.1:'+s.address().port;};
const close=async s=>{s.closeAllConnections();await new Promise((resolve,reject)=>s.close(e=>e?reject(e):resolve()));};
// Keep the test driver independent from a retired Home's reusable HTTP connection; Chrome exercises its own transport.
async function request(path,body,expected=200,headers={}){const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',redirect:'manual',headers:{Connection:'close',Cookie:cookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':control,'x-molis-work-idempotency-key':crypto.randomUUID(),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});const set=r.headers.get('set-cookie');if(set?.startsWith('molis-work-session='))cookie=set.split(';')[0];assert.equal(r.status,expected,await r.clone().text());return r;}
async function json(path,body,expected,headers){return (await request(path,body,expected,headers)).json();}
async function readControl(){const {current}=await json('/api/spaces',undefined,200,{'x-molis-work-control-token':rootToken});control=readFileSync(join(home,'spaces',current.spaceId,'config/web-control-token'),'utf8').trim();}
async function browserCookie(){const result=await page.command('Network.getCookies',{urls:[origin]});cookie=result.cookies.filter(c=>c.name==='molis-work-session').map(c=>c.name+'='+c.value).join('; ');assert.ok(cookie);}
// Every open page, including the earlier ones this test keeps in background tabs, saves and acknowledges an account change, and
// the product gives a window up to 30 s (account-cohort.ts). Background tabs are throttled on a loaded CI runner, so the waits for
// that acknowledgement and for the navigation that follows it stay above that window (40 s, 45 s) instead of failing first.
async function begin(){const state=await json('/api/personal/status?page=integration-owner');let prepared='';if(state.identity){const start=await json('/api/personal/prepare?action=start&page=integration-owner&intent=switch',{});await json('/api/personal/prepare?action=ack&page=integration-owner&id='+start.id,{});const deadline=Date.now()+40000;while(true){const state=await json('/api/personal/status?page=integration-owner');if(state.preparation&&state.preparation.id===start.id&&state.preparation.ready)break;assert.ok(Date.now()<deadline,'all open pages must save and acknowledge account switch');await new Promise(resolve=>setTimeout(resolve,50));}prepared='&page=integration-owner&preparation='+start.id;}const start=await json('/api/personal/'+(state.identity?'switch':'login')+'?returnTo=%2F'+prepared,{});const value=cookie.split('=');await page.command('Network.setCookie',{name:value[0],value:value[1],url:origin,httpOnly:true,sameSite:'Lax'});return start;}
function navigationTo(matches){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{stop();reject(Error('Expected login navigation'));},45000);const stop=browser.on('Page.frameNavigated',(params,session)=>{if(session===page.sessionId&&!params.frame.parentId&&matches(new URL(params.frame.url))){clearTimeout(timer);stop();resolve();}});});}
async function openEntry(){const arrived=navigationTo(url=>url.origin===origin&&!url.searchParams.has('accountLogin'));await page.command('Page.navigate',{url:origin});await arrived;await page.wait("document.body?.hasAttribute('data-local-workbench') && !document.body.inert && !!document.querySelector('#mw-account-menu')");}
async function chooseSpace(from, to) {
 const selector='dialog[aria-labelledby="space-switcher-title"][open]';
 await page.wait("document.readyState==='complete' && !document.body.inert && !!document.querySelector('#mw-account-menu [data-personal-action=spaces]:not([hidden])')");
 // A new cloud Home can open its first-run welcome before the chooser.
 if(await page.evaluate("!!document.querySelector('#cx-exit')")){
   const dismissed=navigationTo(url=>url.origin===origin&&url.pathname==='/');
   await page.click('#cx-exit');await dismissed;
   await page.wait("document.readyState==='complete' && !document.body.inert && !!document.querySelector('[data-account-link]') && !!document.querySelector('#mw-account-menu [data-personal-action=spaces]:not([hidden])')");
 }
 await page.click('[data-account-link]');
 await page.click('#mw-account-menu [data-personal-action=spaces]');
 await page.wait(`document.querySelector('${selector} select')?.options.length >= 2`);
 const values=await page.evaluate(`Array.from(document.querySelector('${selector} select').options, option=>option.value)`);
 assert.deepEqual(values.slice(0,2),['local','personal']);
 assert.equal(await page.evaluate(`document.querySelector('${selector} select').value`),from);
 await page.evaluate(`{const select=document.querySelector('${selector} select');select.value=${JSON.stringify(to)};select.dispatchEvent(new Event('change',{bubbles:true}));}`);
 const arrived=navigationTo(url=>url.origin===origin&&!url.searchParams.has('accountLogin'));
 await page.click(`${selector} .mw-form__footer .mw-btn--primary`);
 await arrived;
 await page.wait("document.readyState==='complete' && !document.body.inert && !!document.querySelector('#mw-account-menu [data-personal-action=spaces]:not([hidden])')");
 await browserCookie();
 if(to==='local')control=rootToken;
 else await readControl();
 assert.equal((await json('/api/spaces')).current.kind,to);
 assert.equal(await page.evaluate("!!document.querySelector('meta[name=molis-local-workbench]')"),to==='local');
}
async function expectOtherSpace(other, kind) {
 const until=Date.now()+15000;
 // Both the login handoff and the space change may replace the background document.
 while(Date.now()<until){
   const current=await other.evaluate(`!document.body?.inert && document.querySelector('[data-personal-action=spaces]')?.hidden===false && (document.querySelector('meta[name=molis-local-workbench]')?'local':'personal')`).catch(()=>null);
   if(current===kind)return;
   await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.fail('Background tab did not join the signed-in '+kind+' space');
}
async function login(phone,direct=false,other){await proxy.env.DB.prepare('UPDATE auth_rate_bucket SET expires_at=0').run();let started,previousPage;if(direct){
 // LOGIN-03 / LOGIN-09 Two cold page loads reserve no attempt. The first submit owns the new one.
 let startedCount=0;
 const countStarts=req=>{if(req.method==='POST'&&req.url.startsWith('/api/personal/login'))startedCount++;};
 server.on('request',countStarts);
 for(let n=0;n<2;n++){
   await openEntry();
   assert.equal(await page.evaluate("new URL(location.href).searchParams.has('accountLogin')"),false);
   assert.equal(await page.evaluate("Boolean(document.querySelector('.account-dialog,[data-account-entry]'))"),false);
   assert.equal(startedCount,0);
 }
 await page.click('[data-account-link]');
 await page.click('#mw-account-menu [data-personal-action=login]');
 await page.wait("Boolean(document.querySelector('dialog.account-dialog input[name=password]'))");
 assert.equal(startedCount,0);
 server.off('request',countStarts);
 await page.evaluate(`{const call=window.molisWorkRequest;window.molisWorkRequest=Object.assign(async(...args)=>{const result=await call(...args);if(result?.loginAttempt)window.startedId=result.loginAttempt;return result;},call);}`);
}else{started=await begin();previousPage=page;page=await browser.page();await page.command('Page.enable');await page.command('Network.enable');await page.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const original=fetch;window.fetch=async(...args)=>{const r=await original(...args);if(!r.ok)window.qaFailure={path:new URL(args[0],location.href).pathname,status:r.status,step:args[1]?.body?JSON.parse(args[1].body).step:undefined,body:await r.clone().json().catch(()=>null)};return r;};})()`});await page.viewport(1440,900);await page.command('Page.navigate',{url:started.loginUrl});}await page.command('Page.bringToFront');await page.wait("Boolean(document.querySelector('.account-dialog input[name=address]'))");if(direct)await page.screenshot(join(evidence,'direct-login.png'));const click=async text=>{await page.evaluate(`{const b=[...document.querySelectorAll('.account-dialog button')].find(b=>b.textContent===${JSON.stringify(text)}&&!b.disabled);if(!b)throw Error('Missing '+${JSON.stringify(text)});document.querySelectorAll('[data-qa]').forEach(b=>b.removeAttribute('data-qa'));b.dataset.qa='';}`);await page.click('[data-qa]');};await page.wait("!document.querySelector('.account-form').hasAttribute('aria-busy')");await click('手机验证');await page.fill('input[name=address]',phone.slice(3));await page.click('.account-form input[type=checkbox]');await page.click('.account-form button[type=submit]');await page.wait("Boolean(document.querySelector('input[name=code]'))");if(direct){
 await browserCookie();
 started=await json('/api/personal/login',{});
 assert.equal(started.loginAttempt,await page.evaluate('window.startedId'));
 assert.equal((await json('/api/personal/login',{})).loginUrl,started.loginUrl);
}
const sent=await proxy.env.DB.prepare('SELECT credential FROM auth_mock_delivery WHERE destination=? ORDER BY created_at DESC LIMIT 1').bind(phone).first();assert.ok(sent);await page.fill('input[name=code]',sent.credential);const completed=direct?navigationTo(url=>url.origin===origin&&!url.searchParams.has('accountLogin')):null;await page.click('.account-form button[type=submit]');if(completed)await completed;await page.wait(direct?"document.readyState==='complete' && !document.body.hasAttribute('data-account-entry')":"Boolean(document.querySelector('[data-account-login-complete]')) && !document.querySelector('.account-dialog')");await browserCookie();const status=await json('/api/personal/status?attempt='+started.loginAttempt);assert.equal(status.ready,true);assert.equal(status.loginCompleted,true);assert.equal(status.viewToken,undefined);
if(direct){
 assert.equal(status.space,'local');
 assert.equal((await json('/api/spaces')).current.kind,'local');
 assert.equal((await json('/api/sync')).loginRequired,false);
 if(other)await expectOtherSpace(other,'local');
 await chooseSpace('local','personal');
 if(other)await expectOtherSpace(other,'personal');
}else await readControl();
const account=(await json('/api/account/session')).data;assert.equal(account.state,'AUTHENTICATED');assert.equal(account.user.userId,status.identity.userId);if(previousPage)await browser.command('Target.closeTarget',{targetId:previousPage.targetId});return status;}
try{
 authOrigin=await listen(authServer);reserved=await reserveLoopbackPort();origin=reserved.origin;
 proxy=await getRustProxy({AUTH_ORIGIN:authOrigin,UNIFIED_ACCOUNT_CONFIG:JSON.stringify({environmentId:'unified-local',kind:'LOCAL',authOrigin,providerMode:'MOCK',deliveryMode:'MOCK'})});await initializeLocalRuntime(proxy,false);
 for(const sql of readFileSync(resolve(source,'worker/unified-account-local-seed.sql'),'utf8').replaceAll('http://127.0.0.1:8787',authOrigin).replaceAll('http://127.0.0.1:4207',origin).replace(/--[^\n]*/g,'').split(';').map(s=>s.trim()).filter(Boolean))await proxy.env.DB.prepare(sql).run();
 const {configureLocalAccount}=await import('../apps/local-host/dist/active-release-profile.js');
 configureLocalAccount('dev',{environmentId:'unified-local',environmentKind:'LOCAL',authOrigin,productOrigin:origin,applicationId:'molis-work-unified-local-app',clientId:'molis-work-unified-local',redirectAllowlist:[origin+'/account/callback'],providerMode:'MOCK',deliveryMode:'MOCK'},'installation-test','');
 const boot=()=>createDesktopWebHost({ptyClientFilePath:()=>resolve('dist/web/pty-client.js')})({homeDirectory:home,controlToken:rootToken});server=boot();await reserved.listen(server);
 browser=await ChromeHarness.start(join(home,'chrome'));assert.ok(browser);page=await browser.page();await page.command('Page.enable');await page.command('Network.enable');await page.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const original=fetch;window.fetch=async(...args)=>{const r=await original(...args);if(!r.ok)window.qaFailure={path:new URL(args[0],location.href).pathname,status:r.status,step:args[1]?.body?JSON.parse(args[1].body).step:undefined,body:await r.clone().json().catch(()=>null)};return r;};})()`});await page.viewport(1440,900);
 // LOCAL-03 The device workspace can start and save projects without contacting Auth.
 let authRequests=0;
 const countAuth=()=>{authRequests++;};authServer.on('request',countAuth);
 await openEntry();
 await page.wait("document.querySelector('#mw-account-menu [data-menu-name]')?.textContent==='未登录'");
 assert.equal(await page.evaluate("document.querySelector('.arrival-tools [data-personal-name]')?.textContent"),'未登录');
 const localProject=(await json('/api/settings/projects',{display_name:'Device only',user_confirmed:true},201)).project;
 assert.ok(existsSync(localProject.database_path));
 const syncPage=navigationTo(url=>url.origin===origin);
 await page.command('Page.navigate',{url:origin+'/settings/sync?desktop=1'});await syncPage;
 await page.wait("!!document.querySelector('[data-sync-login]:not([hidden])')");
 assert.equal(authRequests,0,'local startup, project creation and sync settings never contact Auth');
 await page.click('[data-sync-login]');
 await page.wait("!!document.querySelector('dialog.account-dialog input[name=password]')");
 assert.ok(authRequests>0);authServer.off('request',countAuth);
 await page.evaluate("document.querySelector('dialog.account-dialog').close()");
 assert.equal((await json('/api/personal/status')).identity,null);
 const a=await login('+8613800000611',true);
 await chooseSpace('personal','local');
 assert.ok((await json('/api/settings/projects')).projects.some(p=>p.project_id===localProject.project_id));
 await page.click('[data-account-link]');
 await page.click('#mw-account-menu [data-unified-account-link]');
 await page.wait("!!document.querySelector('dialog.account-dialog [data-personal-action=logout]')");
 assert.equal(await page.evaluate("!!document.querySelector('dialog.account-dialog input[name=password]')"),false);
 await page.evaluate("document.querySelector('dialog.account-dialog').close()");
 const syncSettings=navigationTo(url=>url.origin===origin);
 await page.command('Page.navigate',{url:origin+'/settings/sync?desktop=1'});await syncSettings;
 await page.wait("document.querySelector('[data-sync-status]')?.textContent==='请先切换到个人空间，再进行同步或复制。'");
 assert.equal(await page.evaluate("document.querySelector('[data-sync-login]').hidden"),true);
 const back=navigationTo(url=>url.origin===origin&&url.pathname==='/');
 await page.command('Page.navigate',{url:origin});await back;
 await chooseSpace('local','personal');
 assert.equal((await json('/api/personal/status')).identity.userId,a.identity.userId);
 process.stdout.write('PASS signed-in device space, sync guidance, and explicit space changes in Chrome\n');
 assert.ok(!(await json('/api/settings/projects')).projects.some(p=>p.project_id===localProject.project_id));
process.stdout.write('PASS installation login A\n');const firstAToken=control;const repeated=await login('+8613800000611');assert.equal(repeated.identity.userId,a.identity.userId);assert.notEqual(control,firstAToken);assert.equal((await json('/api/personal/status')).preparation,null);process.stdout.write('PASS WUA-30 same-user replacement retires old login and clears preparation\n');const aCookie=cookie,aToken=control;const project=(await json('/api/settings/projects',{display_name:'A original',user_confirmed:true},201)).project;assert.ok(existsSync(project.database_path));
 for(const width of [1440,1024,390])for(const theme of ['light','dark']){await page.viewport(width,900);await page.evaluate(`document.documentElement.dataset.theme=document.documentElement.dataset.resolvedTheme=${JSON.stringify(theme)}`);assert.ok(await page.evaluate('document.documentElement.scrollWidth<=innerWidth'));await page.screenshot(join(evidence,'login-'+width+'-'+theme+'.png'));}
 const b=await login('+8613800000612');process.stdout.write('PASS installation login B\n');assert.notEqual(a.identity.userId,b.identity.userId);assert.ok(existsSync(project.database_path));assert.equal((await json('/api/settings/projects')).projects.length,0);await request('/api/settings/projects',undefined,409,{'x-molis-work-control-token':aToken});assert.equal((await(await fetch(origin+'/api/personal/status',{headers:{Cookie:aCookie}})).json()).identity,null);
 const aAgain=await login('+8613800000611');process.stdout.write('PASS installation return A\n');assert.equal(aAgain.identity.userId,a.identity.userId);assert.notEqual(control,aToken);assert.ok((await json('/api/settings/projects')).projects.some(p=>p.project_id===project.project_id));
 const proof=readFileSync(join(home,NATIVE_SESSION_FILE),'utf8').trim();const savedSession=(await json('/api/account/session')).data.session.loginSessionId;
 await close(server);server=boot();await reserved.listen(server);assert.equal((await(await fetch(origin+'/api/personal/status',{headers:{Cookie:cookie}})).json()).identity,null);const native=await json('/api/personal/status',undefined,200,{[NATIVE_SESSION_HEADER]:proof,'x-molis-work-control-token':rootToken});assert.equal(native.identity.userId,a.identity.userId);assert.equal(native.ready,true);assert.equal(native.viewToken,undefined);const attached=await request('/api/personal/native-attach?ticket='+native.browserSessionTicket,{},200,{'x-molis-work-control-token':rootToken});assert.ok(attached.headers.get('set-cookie'));await readControl();assert.equal((await json('/api/account/session')).data.session.loginSessionId,savedSession);
 // The installation owns logout, including preparation and clearing the browser's account cookie.
 const split=cookie.indexOf('=');await page.command('Network.setCookie',{name:cookie.slice(0,split),value:cookie.slice(split+1),url:origin,httpOnly:true,sameSite:'Lax'});
 // The Host just restarted, so this is a cold first page (see account-authentication.test.mjs): 45 s, not the CDP default 15 s.
 await Promise.all([browser.event('Page.domContentEventFired',undefined,45000),page.command('Page.navigate',{url:origin})]);
 await page.wait("Boolean(document.querySelector('[data-unified-account-link]')) && document.querySelector('[data-personal-action=logout]')?.hidden===false");
 // Registration paints account controls before it releases the document's inert state.
 await page.wait("!document.body.inert && !document.body.hasAttribute('data-account-registering')");
 await page.command('Page.bringToFront');
 await page.click('[data-account-link]'); await page.click('#mw-account-menu [data-unified-account-link]');await page.wait("Boolean(document.querySelector('.account-dialog [data-personal-action=logout]'))");
 let cookieCleared=false;server.prependListener('request',(req,res)=>{if(req.url?.startsWith('/api/personal/logout'))res.once('finish',()=>{cookieCleared=String(res.getHeader('set-cookie')).includes('molis-work-session=;')&&String(res.getHeader('set-cookie')).includes('Max-Age=0');});});
 const signedOut=navigationTo(url=>url.origin===origin&&!url.searchParams.has('accountLogin'));await page.click('.account-dialog [data-personal-action=logout]');await signedOut;
 await page.wait("document.body?.hasAttribute('data-local-workbench') && !document.body.inert");
 assert.equal((await json('/api/personal/status',undefined,200,{'x-molis-work-control-token':rootToken})).identity,null);
 assert.equal(cookieCleared,true,'logout clears the authenticated cookie before the new anonymous login begins');
 const afterLogout=await page.command('Network.getCookies',{urls:[origin]});
 assert.equal(afterLogout.cookies.some(c=>c.name==='molis-work-session'),false,'the local workspace must not recreate a session cookie');
 cookie='';assert.equal((await json('/api/personal/status',undefined,200,{'x-molis-work-control-token':rootToken})).identity,null);control=rootToken;
 assert.deepEqual((await json('/api/settings/projects')).projects.map(p=>p.project_id),[localProject.project_id]);
 process.stdout.write('PASS LOCAL-03 offline startup, sync prompt, device and account project isolation\n');
 const other=await browser.page();await other.command('Page.enable');
 await other.command('Page.navigate',{url:origin});
 await other.wait("document.body?.hasAttribute('data-local-workbench') && !document.body.inert && document.querySelector('#mw-account-menu [data-menu-name]')?.textContent==='未登录'");
 await page.command('Page.bringToFront');
 await login('+8613800000611',true,other);
 await browser.command('Target.closeTarget',{targetId:other.targetId});
 process.stdout.write('PASS background local tab joins the same authenticated account and space\n');
 process.stdout.write('PASS WUA-29 direct entry, owner resume and real logout/relogin from device workspace\n');
 // WUA-30: opening the home while another page prepares must recover without exposing raw JSON or starting a new login.
 await json('/api/personal/status?page=html-wait-owner');
 const waiting=await json('/api/personal/prepare?action=start&page=html-wait-owner&intent=logout',{});
 const waitPage=await browser.page();await waitPage.command('Page.enable');await waitPage.command('Page.navigate',{url:origin});
 await waitPage.wait("document.querySelector('[data-account-entry-status]')?.textContent==='账号正在切换，请稍候'");
 assert.equal(await waitPage.evaluate("Boolean(document.querySelector('.account-dialog'))"),false);
 assert.equal((await json('/api/personal/status')).loginPending,false);
 let recovered=false;const stopRecovery=browser.on('Page.frameNavigated',(params,session)=>{if(session===waitPage.sessionId&&!params.frame.parentId)recovered=true;});
 await json('/api/personal/prepare?action=cancel&page=html-wait-owner&id='+waiting.id,{});
 const recoveryDeadline=Date.now()+10000;while(!recovered){assert.ok(Date.now()<recoveryDeadline,'waiting navigation must retry automatically');await new Promise(resolve=>setTimeout(resolve,50));}stopRecovery();
 await waitPage.wait("document.readyState==='complete' && !document.body.hasAttribute('data-account-entry')");
 process.stdout.write('PASS WUA-30 preparation page recovers automatically and never starts another login\n');
 process.stdout.write('PASS installation real browser logout: account cleared, cookie removed, stable local workspace\n');
 process.stdout.write('PASS V2U-04/06/07 real Auth + installation Host + Chrome: same account/session, A/B/A data and credentials, popup, durable restart, old cookie refusal and native reattachment\n');
}catch(error){process.stderr.write(JSON.stringify(pageEvents)+'\n');if(page){process.stderr.write(JSON.stringify(await page.evaluate('window.qaFailure').catch(()=>null))+'\n');process.stderr.write(String(await page.evaluate('document.body.innerText').catch(()=>''))+'\n');await page.screenshot(join(evidence,'failure.png')).catch(()=>undefined);}throw error;}finally{await reserved?.release();await browser?.close();if(server)await close(server);await close(authServer);await proxy?.dispose();rmSync(home,{recursive:true,force:true});}
