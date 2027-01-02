// WUA-13/14/15 and S-unified-account-provider-callback: real Host, real Auth, mock providers, browser/native-bridge paths.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMolisWorkLocalHost } from '@molis-ai/molis-work-app-local-host/testing';
import { createDesktopWebCore, createDesktopWebHost } from '@molis-ai/molis-work-app-desktop';
import { ChromeHarness } from '@molis-ai/molis-work-test-kit/browser';
import { reserveLoopbackPort } from './account-test-port.mjs';
const source = process.env.MOLIS_AUTH_SOURCE; assert.ok(source && isAbsolute(source));
const { getRustProxy, initializeLocalRuntime } = await import(pathToFileURL(resolve(source, 'worker/scripts/local-runtime.mjs')).href);
const directory = await mkdtemp(join(tmpdir(), 'work04-')), home = join(directory, 'home'), control = randomBytes(32).toString('hex');
process.env.MOLIS_WORK_SECRET_BACKEND = 'file'; process.env.MOLIS_WORK_ENCRYPTION_KEY = '';
let proxy, host, server, browser, page, origin, authOrigin, barrier, maliciousStart = false, reserved;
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
async function api(path, body, status = 200) {
  const r = await fetch(origin + '/api/account' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Connection: 'close', Origin: origin, 'x-molis-work-control-token': control, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-molis-work-idempotency-key': crypto.randomUUID(), 'Idempotency-Key': crypto.randomUUID() }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await r.text(); assert.equal(r.status, status, text); assert.doesNotMatch(text, /"(?:accessToken|refreshToken|operationProof|codeVerifier|initiatorProof)"/); return JSON.parse(text).data;
}
const create = method => api('/auth/transactions', { purpose: 'LOGIN', method });
const step = (tx, input, status) => api('/auth/transactions/' + tx.handle + '/submit', input, status);
const logout = () => api('/logout', { scope: 'CURRENT_LOGIN' });
async function callback(url, status = 200, init = {}) {
  const r = await new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', agent: false, ...init }, response => {
      const chunks = []; response.on('data', c => chunks.push(c)); response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString() }));
    }); req.on('error', reject); req.end();
  });
  assert.equal(r.status, status, r.text);
  if (status === 200) {
    // T01-CALLBACK-01: the callback acknowledges in plain text; account UI stays in the original workbench.
    assert.equal(r.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(r.headers['cache-control'], 'no-store'); assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    assert.match(r.text, /^Molis Work\n\n验证(?:完成|已取消)\n请回到 Molis Work，可以关闭这个窗口。\n$/);
    assert.doesNotMatch(r.text, /accessToken|refreshToken|<|>/);
  }
  return r.text;
}
async function grant(method, outcome = 'SUCCESS', accountId = 'mock-' + method.toLowerCase() + '-local') {
  const tx = await create(method), started = await step(tx, { step: 'START_PROVIDER' });
  return { tx, url: await authorizeMockProvider(started.browserStartUrl, method, outcome, accountId) };
}
async function authorizeMockProvider(startUrl, method, outcome, accountId) {
  const response = await proxy.fetch(new Request(startUrl)); assert.equal(response.status, 303);
  const cookie = response.headers.get('set-cookie').split(';')[0], authorize = response.headers.get('location');
  const html = await (await proxy.fetch(new Request(authorize, { headers: { Cookie: cookie } }))).text();
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  const accepted = await proxy.fetch(new Request(authOrigin + '/api/v1/auth/mock/' + method.toLowerCase() + '/authorize', {
    method: 'POST', headers: { Origin: authOrigin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ state: new URL(authorize).searchParams.get('state'), csrf, accountId, outcome }),
  })); assert.equal(accepted.status, 303);
  const returned = await proxy.fetch(new Request(accepted.headers.get('location'), { headers: { Cookie: cookie } }));
  assert.equal(returned.status, 303); return returned.headers.get('location');
}
try {
  authOrigin = await listen(authServer);
  reserved = await reserveLoopbackPort(); origin = reserved.origin;
  proxy = await getRustProxy({ AUTH_ORIGIN: authOrigin, PROVIDER_STATE_KEY: randomBytes(32).toString('base64url'), UNIFIED_ACCOUNT_CONFIG: JSON.stringify({ environmentId: 'unified-local', kind: 'LOCAL', authOrigin, deliveryMode: 'MOCK', providerMode: 'MOCK' }) });
  await initializeLocalRuntime(proxy,false);
  for (const file of ['unified-account-local-seed.sql', 'mock-provider-local-seed.sql']) for (const sql of readFileSync(resolve(source, 'worker', file), 'utf8')
    .replaceAll('http://127.0.0.1:4207', origin).replaceAll('http://127.0.0.1:8787', authOrigin).replace(/--[^\n]*/g, '').split(';').map(v => v.trim()).filter(Boolean)) await proxy.env.DB.prepare(sql).run();
  const config = { environmentId: 'unified-local', environmentKind: 'LOCAL', authOrigin, productOrigin: origin, clientId: 'molis-work-unified-local', applicationId: 'molis-work-unified-local-app', redirectAllowlist: [origin + '/account/callback'], providerMode: 'MOCK', deliveryMode: 'MOCK' };
  // First sign-in goes through the installation router, before there is an account Home.
  const { configureLocalAccount } = await import('../apps/local-host/dist/active-release-profile.js');
  configureLocalAccount('dev', config, 'provider-test', '');
  const installation = createDesktopWebHost({ ptyClientFilePath: () => join(home, 'unused.js') })({
    homeDirectory: join(directory, 'installation'), controlToken: control,
  });
  await reserved.listen(installation);
  try {
    let cookie = '';
    const submit = async (path, body, nonce) => {
      const reply = await fetch(origin + path, { method: 'POST', headers: { Connection: 'close', Origin: origin, Cookie: cookie,
        'content-type': 'application/json', 'x-molis-work-control-token': control, 'x-molis-work-idempotency-key': crypto.randomUUID(),
        ...(nonce ? { 'x-molis-account-login': nonce } : {}) }, body: JSON.stringify(body) });
      assert.equal(reply.status, 200, await reply.clone().text());
      if (reply.headers.has('set-cookie')) cookie = reply.headers.get('set-cookie').split(';')[0];
      return reply.json();
    };
    const login = await submit('/api/personal/login', {});
    const nonce = new URL(login.loginUrl).searchParams.get('accountLogin');
    const { data: tx } = await submit('/api/account/auth/transactions', { purpose: 'LOGIN', method: 'GITHUB' }, nonce);
    const { data: started } = await submit('/api/account/auth/transactions/' + tx.handle + '/submit', { step: 'START_PROVIDER' }, nonce);
    // LOGIN-08 The waiting page keeps its original cookie while the callback adopts a new one.
    const waiting = fetch(origin + '/api/account/auth/transactions/' + tx.handle + '/wait', {
      headers: { Origin: origin, Cookie: cookie, 'x-molis-work-control-token': control, 'x-molis-account-login': nonce },
    });
    const url = await authorizeMockProvider(started.browserStartUrl, 'GITHUB', 'SUCCESS', 'mock-github-local');
    const reply = await new Promise((resolve, reject) => {
      http.get(url, { headers: { Cookie: cookie, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }, resolve).on('error', reject);
    });
    let message = '';
    for await (const chunk of reply) message += chunk;
    assert.equal(reply.statusCode, 200, message);
    assert.match(message, /验证完成/);
    const event = await waiting;
    assert.equal(event.status, 200);
    const { data: consumed } = await event.json();
    assert.equal(consumed.status, 'CONSUMED');
    assert.equal(consumed.account.state, 'AUTHENTICATED');
    const sessionCookie = reply.headers['set-cookie'].find(value => value.startsWith('molis-work-session=')).split(';')[0];
    const status = await fetch(origin + '/api/personal/status', { headers: { Connection: 'close', Cookie: sessionCookie } });
    assert.ok((await status.json()).identity?.userId);
    process.stdout.write('PASS installation GitHub callback establishes a browser session\n');
  } finally { await stop(installation); }
  const boot = async () => {
    host = createMolisWorkLocalHost({ homeDirectory: home, completeText: null });
    server = createDesktopWebCore({ ptyClientFilePath: () => join(home, 'unused.js') })({ homeDirectory: home, localHost: host, controlToken: control, account: { environment: config, fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (maliciousStart && path.endsWith('/start')) return Response.json({ requestId: 'test', data: { browserStartUrl: 'https://example.test/steal' } });
      const result = await proxy.fetch(new Request(url, init));
      if (barrier && path === '/api/v1/auth/token') { const gate = barrier; barrier = null; gate.enter(); await gate.wait; }
      return result;
    } } }); await reserved.listen(server);
  }; await boot();
  for (const method of ['GOOGLE', 'GITHUB']) {
    const p = await grant(method); const wrong = new URL(p.url); wrong.searchParams.set('state', randomBytes(32).toString('base64url'));
    await callback(wrong, 403); await callback(p.url, 403, { headers: { Origin: 'https://wrong.example' } });
    await callback(p.url + '&clientId=other', 403); await callback(p.url, 403, { headers: { 'Sec-Fetch-Mode': 'cors' } });
    assert.match(await callback(p.url), /验证完成/); const view = await api('/session'); assert.equal(view.state, 'AUTHENTICATED');
    await callback(p.url, 403); await logout();
  }
  const cancelled = await grant('GOOGLE', 'CANCEL'); assert.match(await callback(cancelled.url), /验证已取消/); assert.equal((await api('/session')).state, 'ANONYMOUS');
  const late = await grant('GITHUB'); let entered, release; const arrived = new Promise(r => { entered = r; }); barrier = { enter: entered, wait: new Promise(r => { release = r; }) };
  const callbackPending = callback(late.url, 400); await arrived; await api('/auth/transactions/' + late.tx.handle + '/cancel', {}); release(); await callbackPending;
  assert.equal((await api('/session')).state, 'ANONYMOUS');
  const abandoned = await grant('GOOGLE'); await stop(server); await host.close(); await boot(); await callback(abandoned.url, 403);
  const invalid = await create('GOOGLE'); maliciousStart = true; await step(invalid, { step: 'START_PROVIDER' }, 502); maliciousStart = false;
  await api('/auth/transactions/' + invalid.handle + '/cancel', {});
  process.stdout.write('PASS WORK-04 HTTP: both providers, callback state/origin/shape/replay, cancellation, late token refusal, restart, unsafe provider URL\n');
  browser = await ChromeHarness.start(join(home, 'chrome')); assert.ok(browser);
  page = await browser.page(); process.stdout.write('Chrome: navigating Work entry\n'); await page.command('Page.enable'); await page.viewport(1440, 900); await Promise.all([browser.event('Page.domContentEventFired'), page.command('Page.navigate', { url: origin })]); await page.wait("document.readyState==='complete'");
  process.stdout.write('Chrome: entry loaded\n');
  // A fresh Home opens in the personal space. T01-ACCOUNT-READY-01: its first card is put off once the client has shown it.
  if (await page.evaluate("Boolean(document.querySelector('[data-first-run-later]'))")) {
    await page.wait("document.querySelector('[data-first-run-later]').checkVisibility()"); await page.click('[data-first-run-later]'); await page.wait("!document.querySelector('[data-first-run]')");
    await Promise.all([browser.event('Page.domContentEventFired'), page.command('Page.navigate', { url: origin })]); await page.wait("document.readyState==='complete'");
  }
  process.stdout.write('Chrome: local entry ready\n');
  const clickText = async text => { await page.command('Page.bringToFront'); await page.evaluate(`{const b=[...document.querySelectorAll('.account-dialog button')].find(b=>b.textContent===${JSON.stringify(text)});if(!b)throw Error('Button missing');document.querySelectorAll('[data-click]').forEach(b=>b.removeAttribute('data-click'));b.dataset.click='';}`); await page.click('[data-click]'); };
  await page.click('[data-account-link]'); await page.click('#mw-account-menu [data-unified-account-link]'); await page.wait("document.querySelector('.account-form button[type=submit]')&&!document.querySelector('.account-form button[type=submit]').disabled");
  const evidence = resolve('.impeccable/qa/review/account'); await mkdir(evidence, { recursive: true });
  for (const width of [1440, 1024, 390]) for (const theme of ['light', 'dark']) { await page.viewport(width, 900); await page.evaluate(`document.documentElement.dataset.theme=document.documentElement.dataset.resolvedTheme=${JSON.stringify(theme)}`); await page.screenshot(join(evidence, `providers-${width}-${theme}.png`)); assert.ok(await page.evaluate('document.querySelector(".account-dialog").getBoundingClientRect().right<=innerWidth')); }
  // Browser opens its own popup. Desktop bridge uses the same URL and Host state; no Token travels through IPC.
  for (const [name, desktop] of [['Google', false], ['GitHub', true]]) {
    // LOGIN-08 The Host combines provider start, then wakes the original tab with its validated view.
    const paths = [];
    const observe = req => paths.push(req.url);
    server.on('request', observe);
    let providerPage;
    if (desktop) await page.evaluate('globalThis.molisWorkOpenExternalUrl=async url=>{globalThis.__openedProvider=url;}');
    const beforeTargets = new Set((await browser.command('Target.getTargets')).targetInfos.map(t => t.targetId));
    await clickText('使用 ' + name + ' 登录'); await page.wait("document.querySelector('.account-form')?.textContent.includes('浏览器')");
    if (desktop) { const url = await page.evaluate('globalThis.__openedProvider'); assert.ok(url.startsWith(authOrigin + '/api/v1/auth/external/github/browser-start?ticket=')); providerPage = await browser.page(); await providerPage.command('Page.navigate', { url }); }
    else { const targets = (await browser.command('Target.getTargets')).targetInfos; const target = targets.find(t => t.type === 'page' && !beforeTargets.has(t.targetId)); assert.ok(target); providerPage = await browser.page(target.targetId); }
    // A popup starts at about:blank before the provider navigation replaces its execution context.
    // Retry only that document replacement; missing controls and other CDP errors must still fail.
    const providerDeadline = Date.now() + 14_000;
    for (;;) {
      try { await providerPage.wait("Boolean(document.querySelector('button[name=outcome]'))", { timeoutMs: Math.max(1, providerDeadline - Date.now()) }); break; }
      catch (error) { if (!String(error).includes('"message":"Execution context was destroyed."') || Date.now() >= providerDeadline) throw error; }
    }
    await providerPage.command('Network.enable');
    // Observe the navigation response before the opener closes its completed popup; do not inspect a destroyed document.
    const [returned] = await Promise.all([
      browser.event('Network.responseReceived', event => event.response?.url.startsWith(origin + '/account/callback?')),
      providerPage.click('button[name=outcome][value=SUCCESS]'),
    ]);
    assert.equal(returned.response.mimeType, 'text/plain');
    await page.wait("document.querySelector('.account-form')?.textContent.includes('退出登录')");
    server.off('request', observe);
    assert.equal((await api('/session')).state, 'AUTHENTICATED');
    assert.equal(paths.filter(path => path === '/api/account/auth/providers/' + name.toUpperCase() + '/start').length, 1);
    assert.equal(paths.filter(path => path === '/api/account/auth/transactions' || path.endsWith('/submit')).length, 0);
    assert.ok(paths.some(path => path.endsWith('/wait')));
    assert.ok(!paths.includes('/api/account/session'), 'LOGIN-08 completion never re-identifies the account');
    // Reset only the core fixture; account-installation.test.mjs verifies the actual installation logout through Chrome.
    await logout(); assert.equal((await api('/session')).state, 'ANONYMOUS'); await clickText('关闭'); await page.click('[data-account-link]'); await page.click('#mw-account-menu [data-unified-account-link]'); await page.wait("document.querySelector('.account-form button[type=submit]')&&!document.querySelector('.account-form button[type=submit]').disabled");
  }
  process.stdout.write('PASS WORK-04 Chrome: browser popup and desktop bridge to mock providers, real local callback and original dialog recovery, responsive screenshots\n');
} catch (error) { if(page) { process.stderr.write(JSON.stringify(await page.evaluate('({url:location.href, text:document.body?.innerText?.slice(0,1200),state:document.readyState})').catch(()=>null))+'\n'); await page.screenshot(join(tmpdir(), 'work04-browser-failure.png')).catch(()=>{}); } throw error; } finally { await reserved?.release(); await browser?.close(); if (server) await stop(server); await host?.close(); await stop(authServer); await proxy?.dispose(); await rm(directory, { recursive: true, force: true }); }
