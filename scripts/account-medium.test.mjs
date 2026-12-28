// WUA-34 / V2U-04/06/07: actual installation Host + actual Auth/D1 + Chrome. Only delivery is an explicit mock.
import {expectNoAccountCookie,requestPhoneChallenge,submitPhoneNumber} from './account-test-phone-challenge.mjs';
import assert from 'node:assert/strict';
import {channel} from 'node:diagnostics_channel';
const pageEvents=[];channel('molis-work.account-pages').subscribe(event=>pageEvents.push({event:event.event,reason:event.reason}));
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createDesktopWebHost} from '@molis-ai/molis-work-app-desktop';
import {ChromeHarness} from '@molis-ai/molis-work-test-kit/browser';
const source=process.env.MOLIS_AUTH_SOURCE;assert.ok(source&&isAbsolute(source));
const {getRustProxy,initializeLocalRuntime}=await import(pathToFileURL(resolve(source,'worker/scripts/local-runtime.mjs')).href);
const home=mkdtempSync(join(tmpdir(),'auth-account-medium-')),rootToken=randomBytes(32).toString('hex'),evidence=resolve('.impeccable/qa/review/account-medium-v2');mkdirSync(evidence,{recursive:true});
process.env.MOLIS_WORK_SECRET_BACKEND='file';
let proxy,server,browser,page,origin,authOrigin,cookie='',control=rootToken;
const authServer=http.createServer(async(req,res)=>{try{const chunks=[];for await(const c of req)chunks.push(c);const r=await proxy.fetch(new Request(authOrigin+req.url,{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(chunks)})}));res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));}catch{res.writeHead(500).end();}});
const listen=async(s,port=0)=>{await new Promise(r=>s.listen(port,'127.0.0.1',r));return 'http://127.0.0.1:'+s.address().port;};
const close=async s=>{s.closeAllConnections();await new Promise((resolve,reject)=>s.close(e=>e?reject(e):resolve()));};
// Keep the test driver independent from a retired Home's reusable HTTP connection; Chrome exercises its own transport.
async function request(path,body,expected=200,headers={}){const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',redirect:'manual',headers:{Connection:'close',Cookie:cookie,Origin:origin,'content-type':'application/json','x-molis-work-control-token':control,'x-molis-work-idempotency-key':crypto.randomUUID(),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});const set=r.headers.get('set-cookie');if(set?.startsWith('molis-work-session='))cookie=set.split(';')[0];assert.equal(r.status,expected,await r.clone().text());return r;}
async function json(path,body,expected,headers){return (await request(path,body,expected,headers)).json();}
async function readControl(){const {current}=await json('/api/spaces',undefined,200,{'x-molis-work-control-token':rootToken});control=readFileSync(join(home,'spaces',current.spaceId,'config/web-control-token'),'utf8').trim();}
async function browserCookie(){const result=await page.command('Network.getCookies',{urls:[origin]});cookie=result.cookies.filter(c=>c.name==='molis-work-session').map(c=>c.name+'='+c.value).join('; ');assert.ok(cookie);}


let stage='setup',retiredLogin;const streams=new Set();
const users=new Map(),projects=new Map(),retired=[];
function navigation(target,matches){const pending=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{off();reject(Error('Navigation timeout: '+stage));},15000);const off=browser.on('Page.frameNavigated',(params,session)=>{if(session===target.sessionId&&!params.frame.parentId&&matches(new URL(params.frame.url))){clearTimeout(timer);off();resolve();}});});void pending.catch(()=>{});return pending;}
async function ready(){await page.command('Page.bringToFront');await page.wait("document.readyState==='complete' && !document.body.inert && !document.body.hasAttribute('data-account-registering') && Boolean(document.querySelector('[data-account-link]')) && document.querySelector('[data-personal-action=logout]')?.hidden===false");}
async function form(target,phone){
 // Isolated Auth fixture: keep this lifecycle stress separate from OTP rate-limit coverage.

 await target.command('Page.bringToFront');await target.wait("document.visibilityState==='visible'");await target.wait("Boolean(document.querySelector('.account-dialog input[name=address]')) && !document.querySelector('.account-form').hasAttribute('aria-busy')");
 await requestPhoneChallenge(target,phone.slice(3));

 // The address bar holds the anonymous entry. Capture the URL of the actual pending attempt instead.
 await browserCookie();
 const started=await json('/api/personal/login',{});
 retiredLogin=started.loginUrl;
 assert.ok(new URL(retiredLogin).searchParams.get('accountLogin'));
 const sent=await proxy.env.DB.prepare('SELECT credential FROM auth_mock_delivery WHERE destination=? ORDER BY created_at DESC LIMIT 1').bind(phone).first();assert.ok(sent);await target.fill('input[name=code]',sent.credential);await target.click('.account-form button[type=submit]');
}
async function verified(phone){
 await browserCookie();await readControl();let state=await json('/api/personal/status');assert.ok(state.identity);assert.equal(state.ready,true);assert.equal(state.preparation,null);assert.equal(state.loginPending,false);
 const view=(await json('/api/account/session')).data;assert.equal(view.state,'AUTHENTICATED');assert.equal(view.user.userId,state.identity.userId);
 if(users.has(phone))assert.equal(state.identity.userId,users.get(phone));else users.set(phone,state.identity.userId);
 if(await page.evaluate("location.pathname==='/projects/personal/'")){await json('/api/onboarding/dismiss',{kind:'first_run',user_confirmed:true});const arrived=navigation(page,url=>url.origin===origin);await page.command('Page.navigate',{url:origin});await arrived;}
 await ready();
 if(!projects.has(phone)){const created=(await json('/api/settings/projects',{display_name:'rapid-'+users.size,user_confirmed:true},201)).project;projects.set(phone,created.project_id);}
 const visible=(await json('/api/settings/projects')).projects.map(p=>p.project_id);assert.ok(visible.includes(projects.get(phone)));for(const [other,id]of projects)if(other!==phone)assert.ok(!visible.includes(id),'another account project leaked');
 for(const stale of retired.slice(-2)){const old=await fetch(origin+'/api/personal/status',{headers:{Cookie:stale.cookie}});assert.equal((await old.json()).identity,null);const denied=await fetch(origin+'/api/settings/projects',{headers:{Cookie:cookie,'x-molis-work-control-token':stale.token}});assert.equal(denied.status,409);}
}
async function signIn(phone){stage='sign in';if(!await page.evaluate("Boolean(document.querySelector('.account-dialog input[name=address]'))")){const arrived=navigation(page,url=>url.searchParams.get('accountEntry')==='1');await page.command('Page.navigate',{url:origin});await arrived;}
 const landed=navigation(page,url=>url.origin===origin&&!url.searchParams.has('accountLogin'));await form(page,phone);await landed;await page.wait("document.readyState==='complete' && !document.body.hasAttribute('data-account-entry')");await verified(phone);}
async function menu(){await ready();if(await page.evaluate("document.querySelector('#mw-account-menu').hidden"))await page.click('[data-account-link]');await page.wait("!document.querySelector('#mw-account-menu').hidden");}
async function signOut(){stage='logout';retired.push({cookie,token:control});await menu();const arrived=navigation(page,url=>url.searchParams.get('accountEntry')==='1');await page.click('[data-personal-action=logout]');await arrived;await page.wait("Boolean(document.querySelector('.account-dialog input[name=address]')) && !document.querySelector('.account-form').hasAttribute('aria-busy')");await expectNoAccountCookie(page,origin);cookie='';control=rootToken;const state=await json('/api/personal/status');assert.equal(state.identity,null);assert.equal(state.ready,false);assert.equal(state.switching,false);assert.equal(Object.hasOwn(state,'preparation'),false);assert.equal(streams.size,0,'logout must close all previous account event streams');const denied=await fetch(origin+'/api/settings/projects',{headers:{Cookie:cookie,'x-molis-work-control-token':rootToken}});assert.equal(denied.status,401);}
try{
 authOrigin=await listen(authServer);const reserve=http.createServer();origin=await listen(reserve);await close(reserve);
 proxy=await getRustProxy({AUTH_ORIGIN:authOrigin,UNIFIED_ACCOUNT_CONFIG:JSON.stringify({environmentId:'unified-local',kind:'LOCAL',authOrigin,providerMode:'MOCK',deliveryMode:'MOCK'})});await initializeLocalRuntime(proxy,false);
 for(const sql of readFileSync(resolve(source,'worker/unified-account-local-seed.sql'),'utf8').replaceAll('http://127.0.0.1:8787',authOrigin).replaceAll('http://127.0.0.1:4207',origin).replace(/--[^\n]*/g,'').split(';').map(s=>s.trim()).filter(Boolean))await proxy.env.DB.prepare(sql).run();
 process.env.MOLIS_WORK_ACCOUNT_CONFIG=JSON.stringify({environmentId:'unified-local',environmentKind:'LOCAL',authOrigin,productOrigin:origin,applicationId:'molis-work-unified-local-app',clientId:'molis-work-unified-local',redirectAllowlist:[origin+'/account/callback'],providerMode:'MOCK',deliveryMode:'MOCK'});
 const boot=()=>createDesktopWebHost({ptyClientFilePath:()=>resolve('dist/web/pty-client.js')})({homeDirectory:home,controlToken:rootToken});server=boot();server.prependListener('request',(req,res)=>{if(req.url?.startsWith('/api/personal/events')){streams.add(res);res.once('close',()=>streams.delete(res));}});await listen(server,Number(new URL(origin).port));
 browser=await ChromeHarness.start(join(home,'chrome'));assert.ok(browser);page=await browser.page();await page.command('Page.enable');await page.command('Network.enable');await page.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const original=fetch;window.fetch=async(...args)=>{const r=await original(...args);if(!r.ok)window.qaFailure={path:new URL(args[0],location.href).pathname,status:r.status,body:await r.clone().json().catch(()=>null)};return r;};})()`});await page.viewport(1440,900);

 // WUA-32: real browser history and retired login URL cannot restore a logged-out identity.
 const phone='+8613800000811';
 const initial=navigation(page,url=>url.searchParams.get('accountEntry')==='1');await page.command('Page.navigate',{url:origin});await initial;
 await page.wait("location.search.includes('accountEntry=1') && Boolean(document.querySelector('input[name=address]'))");
 await expectNoAccountCookie(page,origin);
 await signIn(phone);
 // Current phone login returns the account in one step. The account-session suite owns duplicate adoption (WUA-08/09).
 assert.ok((await json('/api/personal/status')).identity);
 const projectUrl=new URL('/projects/'+encodeURIComponent(projects.get(phone))+'/',origin);
 const goTo=async url=>{
  const arrived=navigation(page,location=>location.href===url.href);
  await page.command('Page.navigate',{url:url.href});await arrived;await ready();
 };
 await goTo(projectUrl);
 // Search opens from the workspace's own key, as a person does.
 await page.evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',metaKey:true,bubbles:true,cancelable:true}))");
 await page.click('[data-global-search-scope-option="project"]');
 const scope="sessionStorage.getItem('molis-work:search-scope')";
 assert.equal(await page.evaluate(scope),'project','the project search control saved its selection');
 const beforeHistory=await page.command('Page.getNavigationHistory'),currentEntry=beforeHistory.entries[beforeHistory.currentIndex];
 const marker=new URL(projectUrl);marker.searchParams.set('historyMarker','1');
 await goTo(marker);
 const returned=navigation(page,url=>url.href===currentEntry.url);
 await page.command('Page.navigateToHistoryEntry',{entryId:currentEntry.id});await returned;await ready();
 assert.equal(await page.evaluate(scope),'project','same-account history retains the search selection');
 await goTo(marker);
 await signOut();
 const history=await page.command('Page.getNavigationHistory');
 const oldEntry=history.entries.find(e=>e.url.includes('historyMarker=1'));assert.ok(oldEntry);
 stage='history restore';const historyLanding=navigation(page,url=>url.searchParams.get('accountEntry')==='1');await page.command('Page.navigateToHistoryEntry',{entryId:oldEntry.id});await historyLanding;
 await page.wait("Boolean(document.querySelector('.account-dialog input[name=address]'))");
 assert.equal((await json('/api/personal/status')).identity,null);
 assert.equal(await page.evaluate("Object.keys(sessionStorage).some(k=>k.endsWith('molis-work:search-scope'))"),false,'logout history has no retired cache');
 stage='retired login';const retiredLanding=navigation(page,url=>url.searchParams.get('accountEntry')==='1'&&url.href!==retiredLogin);await page.command('Page.navigate',{url:retiredLogin});await retiredLanding;
 await page.wait("Boolean(document.querySelector('.account-dialog input[name=address]'))");
 assert.equal((await json('/api/personal/status')).identity,null);
 // Exercise current phone login protocol from the rendered page.
 const otpPhone='+8613800000812';
 await requestPhoneChallenge(page,otpPhone.slice(3));
 await browserCookie();assert.equal((await json('/api/personal/status')).loginPending,true);
 assert.equal(await page.evaluate("document.querySelector('.account-form [data-resend]').disabled"),true,'the rendered cooldown blocks an immediate second request');
 const delivered=await proxy.env.DB.prepare('SELECT credential FROM auth_mock_delivery WHERE destination=? ORDER BY created_at DESC LIMIT 1').bind(otpPhone).first();assert.ok(delivered);
 await page.fill('input[name=code]',delivered.credential==='000000'?'111111':'000000');await page.click('.account-form button[type=submit]');
 await page.wait('Boolean(window.qaFailure)');assert.equal((await json('/api/personal/status')).identity,null);
 const wrongCode=await page.evaluate('window.qaFailure');assert.equal(wrongCode.path,'/api/account/auth/login/code');assert.equal(wrongCode.status,403);assert.equal(wrongCode.body.details.authCode,'INVALID_CREDENTIALS');
 // Expire only the isolated challenge, preserving the schema created_at < expires_at constraint.
 const changed=await proxy.env.DB.prepare('UPDATE auth_verification_challenge SET created_at=1,expires_at=2 WHERE canonical_target=?').bind(otpPhone).run();assert.equal(changed.meta.changes,1);
 await page.evaluate('window.qaFailure=null');await page.fill('input[name=code]',delivered.credential);await page.click('.account-form button[type=submit]');
 await page.wait('Boolean(window.qaFailure)');assert.equal((await json('/api/personal/status')).identity,null);
 const expired=await page.evaluate('window.qaFailure');assert.equal(expired.path,'/api/account/auth/login/code');assert.equal(expired.body.details.authCode,'INVALID_CREDENTIALS');
 // Start the ordinary phone form again during the delivery cooldown. The Worker must refuse another message.
 await page.evaluate('window.qaFailure=null');
 await submitPhoneNumber(page,otpPhone.slice(3));
 await page.wait("window.qaFailure?.path === '/api/account/auth/verification-codes' && window.qaFailure.status === 429");
 const deliveries=await proxy.env.DB.prepare('SELECT COUNT(*) AS n FROM auth_mock_delivery WHERE destination=?').bind(otpPhone).first();
 assert.equal(deliveries.n,1,'repeated requests did not deliver a second code');
 assert.equal((await json('/api/personal/status')).identity,null);

 // Closing the harness terminates its Chrome process; restart the same on-disk profile.
 await browser.close();browser=undefined;
 browser=await ChromeHarness.start(join(home,'chrome'));assert.ok(browser);page=await browser.page();await page.command('Page.enable');await page.command('Network.enable');await page.viewport(1440,900);
 stage='Chrome process restart';
 // The interrupted OTP form still owns a pending sign-in. A new browser opening the retired URL must stay anonymous.
 const landing=navigation(page,url=>url.origin===origin&&url.searchParams.get('accountEntry')==='1'&&!url.searchParams.has('accountLogin'));
 await page.command('Page.navigate',{url:retiredLogin});await landing;
 await page.wait("document.querySelector('.account-form button[type=submit]')?.disabled===false");
 await expectNoAccountCookie(page,origin);
 const entryRequest=browser.event('Network.responseReceived',(params,session)=>session===page.sessionId&&params.response.url===origin+'/api/personal/login?entry=1');
 await submitPhoneNumber(page,otpPhone.slice(3));
 const entry=await entryRequest;assert.equal(entry.response.status,409,'the retired page cannot take over the pending sign-in');
 await page.wait("document.querySelector('.account-message[data-error]')?.textContent===globalThis.t.text('common.error.account-busy')");
 await expectNoAccountCookie(page,origin);
 assert.equal(await page.evaluate("Boolean(document.querySelector('.account-form input[name=code]'))"),false);
 const afterRestart=await page.evaluate("fetch('/api/personal/status').then(response=>response.json())");
 assert.equal(afterRestart.identity,null,'restarted Chrome profile cannot restore logged-out identity');
 for(const stale of retired){const denied=await fetch(origin+'/api/settings/projects',{headers:{Cookie:stale.cookie,'x-molis-work-control-token':stale.token}});assert.ok([401,409].includes(denied.status),'old page token remains denied after Chrome restart');}
 process.stdout.write(JSON.stringify({result:'PASS',checks:['logout browser history','retired login URL','wrong OTP denied','expired OTP denied','actual resend rate limit','one delivery during cooldown','same-account history retains cache','logout history removes physical cache','Chrome process restart with same profile and old URL remains anonymous','retired tokens denied after Chrome restart'],limitations:[]})+'\n');
}catch(error){
 console.error(JSON.stringify({stage,pageEvents}));
 if(page)await page.screenshot(join(evidence,'failure.png')).catch(()=>undefined);
 throw error;
}
finally{await browser?.close();if(server)await close(server);await close(authServer);await proxy?.dispose();rmSync(home,{recursive:true,force:true});}
