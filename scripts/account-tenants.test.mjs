import { createAccountSessionManager, createAccountAuthentication } from "@molis-ai/molis-work-service-account";

// WUA-19/20/21/22 and S-unified-account-tenants: real Host, real Auth, mock providers, tenant actions and browser paths.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMolisWorkLocalHost } from '@molis-ai/molis-work-app-local-host/testing';
import { createDesktopWebCore } from '@molis-ai/molis-work-app-desktop';
import { ChromeHarness } from '@molis-ai/molis-work-test-kit/browser';
const source = process.env.MOLIS_AUTH_SOURCE; assert.ok(source && isAbsolute(source));
const { getRustProxy, initializeLocalRuntime } = await import(pathToFileURL(resolve(source, 'worker/scripts/local-runtime.mjs')).href);
const home = await mkdtemp(join(tmpdir(), 'work06-')), control = randomBytes(32).toString('hex');
process.env.MOLIS_WORK_SECRET_BACKEND = 'file'; process.env.MOLIS_WORK_ENCRYPTION_KEY = '';
let proxy, host, server, browser, page, origin, authOrigin, otherSession, otherAuth;
const authServer = http.createServer(async (req, res) => {
  try {
    const chunks = []; for await (const c of req) chunks.push(c);
    const reply = await proxy.fetch(new Request(authOrigin + req.url, { method: req.method, headers: req.headers,
      ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body: Buffer.concat(chunks) }) }));
    res.writeHead(reply.status, Object.fromEntries(reply.headers)); res.end(Buffer.from(await reply.arrayBuffer()));
  } catch { res.writeHead(500); res.end('Isolated provider unavailable'); }
});
const listen = async s => { await new Promise(r => s.listen(0, '127.0.0.1', r)); return 'http://127.0.0.1:' + s.address().port; };
const stop = async s => { s.closeAllConnections(); await new Promise(r => s.close(r)); };
async function api(path, body, status = 200, method = body === undefined ? "GET" : "POST") {
  const r = await fetch(origin + '/api/account' + path, { method,
    headers: { Connection: 'close', Origin: origin, 'x-molis-work-control-token': control, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-molis-work-idempotency-key': crypto.randomUUID(), 'Idempotency-Key': crypto.randomUUID() }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await r.text(); assert.equal(r.status, status, text); assert.doesNotMatch(text, /"(?:accessToken|refreshToken|operationProof|codeVerifier|initiatorProof)"/); return JSON.parse(text).data;
}
const create = method => api('/auth/transactions', { purpose: 'LOGIN', method });
const step = (tx, input, status) => api('/auth/transactions/' + tx.handle + '/submit', input, status);
const logout = () => api('/logout', { scope: 'CURRENT_LOGIN' });
try {
  authOrigin = await listen(authServer);
  const reserve = http.createServer(); origin = await listen(reserve); await stop(reserve);
  proxy = await getRustProxy({ AUTH_ORIGIN: authOrigin, PROVIDER_STATE_KEY: randomBytes(32).toString('base64url'), UNIFIED_ACCOUNT_CONFIG: JSON.stringify({ environmentId: 'unified-local', kind: 'LOCAL', authOrigin, deliveryMode: 'MOCK', providerMode: 'MOCK' }) });
  await initializeLocalRuntime(proxy,false);
  for (const file of ['unified-account-local-seed.sql', 'mock-provider-local-seed.sql']) for (const sql of readFileSync(resolve(source, 'worker', file), 'utf8')
    .replaceAll('http://127.0.0.1:4207', origin).replaceAll('http://127.0.0.1:8787', authOrigin).replace(/--[^\n]*/g, '').split(';').map(v => v.trim()).filter(Boolean)) await proxy.env.DB.prepare(sql).run();
  const config = { environmentId: 'unified-local', environmentKind: 'LOCAL', authOrigin, productOrigin: origin, clientId: 'molis-work-unified-local', applicationId: 'molis-work-unified-local-app', redirectAllowlist: [origin + '/account/callback'], providerMode: 'MOCK', deliveryMode: 'MOCK' };
  const boot = async () => {
    host = createMolisWorkLocalHost({ homeDirectory: home, completeText: null });
    server = createDesktopWebCore({ ptyClientFilePath: () => join(home, 'unused.js') })({ homeDirectory: home, localHost: host, controlToken: control, account: { environment: config, fetch: async (url, init) => {
      const result = await proxy.fetch(new Request(url, init));
      return result;
    } } }); await new Promise(r => server.listen(Number(new URL(origin).port), '127.0.0.1', r));
  }; await boot();

  const db=proxy.env.DB, ownerPhone='+8613800000607', memberPhone='+8613800000608';
  const code=async target=>(await db.prepare('SELECT m.credential FROM auth_mock_delivery m JOIN auth_verification_challenge c ON c.delivery_id=m.delivery_id WHERE c.canonical_target=? ORDER BY c.created_at DESC LIMIT 1').bind(target).first()).credential;
  async function login(phone){
    await db.prepare('UPDATE auth_rate_bucket SET expires_at=0 WHERE bucket_hash=?').bind(createHash('sha256').update('delivery:resend:SMS:'+phone).digest('hex')).run();
    const tx=await create('PHONE_OTP'), sent=await step(tx,{step:'REQUEST_CHALLENGE',address:phone});
    await step(tx,{step:'VERIFY_CHALLENGE',challengeHandle:sent.challengeHandle,credential:await code(phone)});await step(tx,{step:'CODE_LOGIN'});return (await step(tx,{step:'COMPLETE'})).account;
  }
  let owner=await login(ownerPhone);
  for(const permission of ['TENANT_CREATE','TENANT_READ','TENANT_STATUS','AUDIT_READ'])
    await db.prepare("INSERT INTO auth_platform_permission(user_id,permission,status,granted_by,granted_at) VALUES (?,?,'ACTIVE',?,?)").bind(owner.user.userId,permission,owner.user.userId,Date.now()).run();
  owner=await api('/session');assert.ok(owner.capabilities.includes('TENANT_CREATE'));
  let saved=null;const current={assertCurrent(){}};
  otherSession=createAccountSessionManager(config,{storage:{read:()=>saved,write:value=>{saved=structuredClone(value);}},fetch:(url,init)=>proxy.fetch(new Request(url,init))});
  otherAuth=createAccountAuthentication(config,otherSession,(url,init)=>proxy.fetch(new Request(url,init)));
  await db.prepare('UPDATE auth_rate_bucket SET expires_at=0 WHERE bucket_hash=?').bind(createHash('sha256').update('delivery:resend:SMS:'+ownerPhone).digest('hex')).run();
  const st=await otherAuth.create({purpose:'LOGIN',method:'PHONE_OTP'},current);
  const sent=await otherAuth.submit(st.handle,{step:'REQUEST_CHALLENGE',address:ownerPhone},current);
  await otherAuth.submit(st.handle,{step:'VERIFY_CHALLENGE',challengeHandle:sent.challengeHandle,credential:await code(ownerPhone)},current);
  await otherAuth.submit(st.handle,{step:'CODE_LOGIN'},current);await otherAuth.submit(st.handle,{step:'COMPLETE'},current);
  const central=async(id,body,params)=>(await otherSession.invoke(id,{...(body?{body,idempotencyKey:crypto.randomUUID()}:{}),params},current)).data;
  const beta=await api('/platform/tenants',{name:'Work Beta',ownerUserId:owner.user.userId,reason:'WUA-19 fixture'});
  await api('/tenants?unknown=1',undefined,400);await api('/tenants?limit=1&limit=2',undefined,400);
  await api('/platform/tenants',{name:'Forged',ownerUserId:owner.user.userId,reason:'test',actorId:'foreign'},400);
  browser=await ChromeHarness.start(join(home,'chrome'));assert.ok(browser);page=await browser.page();await page.command('Page.enable');await page.viewport(1440,900);
  const ready=()=>page.wait("!document.querySelector('.account-form')?.hasAttribute('aria-busy')");
  const click=async text=>{await page.command('Page.bringToFront');await ready();await page.evaluate(`{const b=[...document.querySelectorAll('.account-dialog button')].find(b=>b.textContent===${JSON.stringify(text)});if(!b||b.disabled)throw Error('Unavailable '+${JSON.stringify(text)});document.querySelectorAll('[data-test-click]').forEach(b=>b.removeAttribute('data-test-click'));b.dataset.testClick='';}`);await page.click('[data-test-click]');};
  const confirmed=async text=>{
    await click(text);
    const accept='dialog[data-page-dialog="confirm"][open] button[type="submit"]';
    await page.wait(`Boolean(document.querySelector('${accept}'))`);
    await page.click(accept);
  };
  const open=async()=>{await Promise.all([browser.event('Page.domContentEventFired'),page.command('Page.navigate',{url:origin})]);await page.wait("document.readyState==='complete'");
  // A fresh Home opens in the personal space. T01-ACCOUNT-READY-01: its first card is put off once the client has shown it.
  if(await page.evaluate("Boolean(document.querySelector('[data-first-run-later]'))")){await page.wait("document.querySelector('[data-first-run-later]').checkVisibility()");await page.click('[data-first-run-later]');await page.wait("!document.querySelector('[data-first-run]')");await Promise.all([browser.event('Page.domContentEventFired'),page.command('Page.navigate',{url:origin})]);await page.wait("document.readyState==='complete'");}await page.click('[data-account-link]'); await page.click('#mw-account-menu [data-unified-account-link]');await page.wait("document.querySelector('.account-form')?.textContent.includes('个人空间与团队空间')");await click('个人空间与团队空间');await page.wait("Boolean(document.querySelector('select[name=accountScope]'))");await ready();};
  const select=async id=>{await ready();await page.evaluate(`{const s=document.querySelector('select[name=accountScope]');s.value=${JSON.stringify(id)};s.dispatchEvent(new Event('change',{bubbles:true}));}`);await page.wait("!document.querySelector('select[name=accountScope]')");await ready();};
  await open();
  await page.evaluate("globalThis.molisWorkOpenExternalUrl = async url => { globalThis.openedAccountUrl = url; }; void 0");
  await click('前往账号中心管理订阅与席位');
  await page.wait("Boolean(globalThis.openedAccountUrl)");
  assert.equal(await page.evaluate("globalThis.openedAccountUrl"), authOrigin + '/console');
  await click('平台团队空间管理');await page.wait("document.querySelector('.account-form').textContent.includes('创建并分配团队空间')");await click('创建并分配团队空间');
  await page.fill('input[name=tenantName]','Work Alpha');await page.fill('input[name=ownerUserId]',owner.user.userId);await page.fill('input[name=reason]','WUA-22 isolated UI fixture');await click('确认创建');await page.wait("document.querySelector('.account-message').textContent.includes('团队空间已创建')");
  const all=await api('/tenants?limit=1');assert.equal(all.items.length,1);assert.ok(all.nextCursor);assert.equal((await api('/tenants?limit=1&cursor='+encodeURIComponent(all.nextCursor))).items.length,1);
  let alpha=(await api('/tenants')).items.find(t=>t.name==='Work Alpha'), root='/tenants/'+alpha.tenantId;
  await click('返回空间选择');await page.wait("Boolean(document.querySelector('select[name=accountScope]'))");await select(alpha.tenantId);
  await click('修改团队空间资料');await page.fill('input[name=tenantName]','Work Alpha renamed');await click('保存团队空间资料');await page.wait("document.querySelector('.account-message').textContent.includes('团队空间资料已保存')");
  await api(root,{name:'Stale',expectedVersion:alpha.version},409,'PATCH');
  await select(alpha.tenantId);await click('邀请成员');await page.evaluate("{const s=document.querySelector('select[name=inviteKind]');s.value='PHONE';s.dispatchEvent(new Event('change',{bubbles:true}));}");await page.fill('input[name=inviteTarget]',memberPhone);await click('创建邀请');await page.wait("document.querySelector('.account-message').textContent.includes('邀请已创建')");
  assert.equal((await api(root+'/members')).items.length,1);
  // Switching from phone to account ID must clear the phone pattern and allow a valid invitation.
  await select(alpha.tenantId);await click('邀请成员');await page.evaluate("{const s=document.querySelector('select[name=inviteKind]');s.value='PHONE';s.dispatchEvent(new Event('change',{bubbles:true}));s.value='USER';s.dispatchEvent(new Event('change',{bubbles:true}));}");
  assert.equal(await page.evaluate("document.querySelector('input[name=inviteTarget]').hasAttribute('pattern')"),false);
  await page.fill('input[name=inviteTarget]',owner.user.userId);assert.ok(await page.evaluate("document.querySelector('input[name=inviteTarget]').checkValidity()"));await click('取消');await click('返回空间选择');

  await logout();const member=await login(memberPhone);await open();assert.ok(!(await page.evaluate("document.querySelector('.account-form').textContent.includes('平台团队空间管理')")));
  await api('/platform/tenants',undefined,403);await api('/platform/tenants',{name:'No',ownerUserId:member.user.userId,reason:'No'},403);
  await click('确认加入');await page.wait("document.querySelector('.account-message').textContent.includes('已加入团队空间')");await select(alpha.tenantId);
  assert.ok(!(await page.evaluate("document.querySelector('.account-form').textContent.includes('邀请成员')")));await api(root+'/invitations',{target:{kind:'USER',value:owner.user.userId}},403);
  await logout();await login(ownerPhone);await open();await select(alpha.tenantId);await click('设为管理员');await page.wait("document.querySelector('.account-message').textContent.includes('成员角色已更新')");
  let members=(await api(root+'/members')).items, ownerMember=members.find(m=>m.userId===owner.user.userId), memberMembership=members.find(m=>m.userId===member.user.userId);
  assert.equal(memberMembership.role,'ADMIN');await api(root+'/leave',{expectedVersion:ownerMember.version},409);

  await select(alpha.tenantId);await click('所有权交接');await page.evaluate(`document.querySelector('select[name=nextOwner]').value=${JSON.stringify(memberMembership.membershipId)}`);await confirmed('发起交接');await page.wait("document.querySelector('.account-message').textContent.includes('交接已发起')");
  await logout();await login(memberPhone);await open();await confirmed('接受所有权');await page.wait("document.querySelector('.account-message').textContent.includes('已完成所有权交接')");
  assert.equal((await central('getTenant',undefined,{tenantId:alpha.tenantId})).myRole,'MEMBER');
  await select(alpha.tenantId);
  const evidence=resolve('.impeccable/qa/review/account');await mkdir(evidence,{recursive:true});
  for(const width of [1440,1024,390])for(const theme of ['light','dark']){await page.viewport(width,900);await page.evaluate(`document.documentElement.dataset.theme=document.documentElement.dataset.resolvedTheme=${JSON.stringify(theme)}`);await page.screenshot(join(evidence,`tenant-${width}-${theme}.png`));assert.ok(await page.evaluate('document.querySelector(".account-dialog").getBoundingClientRect().right<=innerWidth'));}

  ownerMember=(await api(root+'/members')).items.find(m=>m.userId===owner.user.userId);await api(root+'/members/'+ownerMember.membershipId+'/remove',{expectedVersion:ownerMember.version});
  assert.ok(!(await api(root+'/members')).items.some(m=>m.userId===owner.user.userId && m.status==='ACTIVE'));

  await logout();await login(ownerPhone);await open();await click('平台团队空间管理');await page.wait("document.querySelector('.account-form').textContent.includes('Work Alpha renamed')");
  // Select exact tenant row, preserving separate Beta status.
  await page.evaluate("{const row=[...document.querySelectorAll('.account-method')].find(r=>r.textContent.includes('Work Alpha renamed'));row.querySelector('button').click();}");await page.wait("Boolean(document.querySelector('input[name=reason]'))");await page.fill('input[name=reason]','WUA-22 disabled');await click('确认操作');await page.wait("document.querySelector('.account-message').textContent.includes('团队空间状态已更新')");
  const disabled=await api('/platform/tenants/'+alpha.tenantId);assert.equal(disabled.status,'DISABLED');assert.equal((await api('/platform/tenants/'+beta.tenantId)).status,'ACTIVE');
  await logout();await login(memberPhone);await api(root+'/members');await api(root,undefined,403);await api(root,{name:'Disabled write',expectedVersion:disabled.version},403,'PATCH');await open();await select(alpha.tenantId);await page.wait("document.querySelector('.account-form').textContent.includes('团队空间已停用')");await click('返回空间选择');assert.equal((await api('/session')).state,'AUTHENTICATED');
  await logout();await login(ownerPhone);await open();await click('平台团队空间管理');await page.wait("document.querySelector('.account-form').textContent.includes('Work Alpha renamed')");

  await page.evaluate("{const row=[...document.querySelectorAll('.account-method')].find(r=>r.textContent.includes('Work Alpha renamed'));row.querySelector('button').click();}");await page.wait("Boolean(document.querySelector('input[name=reason]'))");await page.fill('input[name=reason]','WUA-22 restored');await click('确认操作');await page.wait("document.querySelector('.account-message').textContent.includes('团队空间状态已更新')");
  assert.equal((await api('/platform/tenants/'+alpha.tenantId)).status,'ACTIVE');assert.equal((await api('/session')).user.userId,owner.user.userId);
  // V2U-06: an ordinary user can create under the central self-service policy, without paid grants.
  await logout();await login(memberPhone);await open();await click('创建团队空间');await page.wait("Boolean(document.querySelector('input[name=name]'))");

  await page.fill('input[name=name]','Work self service');await click('创建团队空间');await page.wait("document.querySelector('.account-message').textContent.includes('团队空间已创建')");
  const own=(await api('/tenants')).items.find(t=>t.name==='Work self service');assert.ok(own);assert.equal(own.myRole,'OWNER');

  process.stdout.write('PASS V2U-06 Chrome: ordinary self-service tenant creation through the shared action gateway, owner from session, no billing grants\n');
  process.stdout.write('PASS WORK-06 WUA-19/20/21/22: actual Host actions/Auth/Chrome, platform create/assign/status, tenant pagination/switch/edit, phone invite and confirmation, role denial, two-party ownership handoff, member removal, verified account console URL, responsive light/dark, local Home preserved\n');
} catch(error){if(page){process.stderr.write(JSON.stringify(await page.evaluate('({text:document.querySelector(".account-dialog")?.innerText})').catch(()=>null))+'\n');await page.screenshot('/private/tmp/work06-browser-failure.png').catch(()=>{});}throw error;} finally {await browser?.close();otherAuth?.close();await otherSession?.close();if(server)await stop(server);await host?.close();await stop(authServer);await proxy?.dispose();await rm(home,{recursive:true,force:true});}
