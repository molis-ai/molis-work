import assert from 'node:assert/strict';
import test from 'node:test';
import { openGoalBrowser } from './fixtures/goal-browser.js';
import { pageConfirmAnswerer } from './fixtures/page-dialog-answers.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { REVIEW_EVIDENCE, shouldSaveReviewScreenshots } from './fixtures/review-evidence.js';

test('an idle closed account menu does not poll, but focus, opening and a pending login still refresh', { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, evaluate, waitFor, click, setViewport } = browser;
  await setViewport(1280, 900);
  // Identity presentation only: the separate personal HTTP tests retain the real PKCE/session exchange.
  await command('Page.addScriptToEvaluateOnNewDocument', { source: `{
    const original = window.fetch.bind(window), interval = window.setInterval.bind(window), now = Date.now.bind(Date);
    window.accountPollProbe = { calls: [], ticks: [], offset: 0, complete: sessionStorage.getItem('accountPollProbeDone')==='1', loginUrl: '', popupClosed: sessionStorage.getItem('accountPopupClosed')==='1' };
    const probe = window.accountPollProbe;
    Date.now = () => now() + probe.offset;
    window.setInterval = (callback, delay, ...args) => {
      if (delay === 3000) { probe.ticks.push(() => callback(...args)); return interval(() => {}, delay); }
      return interval(callback, delay, ...args);
    };
    window.open = () => ({ closed: false, opener: null,
      location: { replace(url) { probe.loginUrl = url; } },
      close() { this.closed = true; probe.popupClosed = true; sessionStorage.setItem('accountPopupClosed','1'); } });
    window.fetch = (input, init) => {
      const url = new URL(String(input), location.href);
      if (url.pathname === '/api/personal/status') {
        probe.calls.push(url.search);
        if(probe.complete)sessionStorage.setItem('accountPollProbeDone','1');
        const response=Response.json({ configured: true, space: 'local',
          identity: probe.complete ? { userId: 'test-alice', displayName: '测试用户', email: 'alice@example.test' } : null,
          accountGeneration: probe.complete ? 2 : 1, ready: probe.complete, loginCompleted: probe.complete });
        if(probe.holdNext){probe.holdNext=false;return new Promise(resolve=>{probe.release=()=>resolve(response);});}
        return Promise.resolve(response);
      }
      if (url.pathname === '/api/personal/login') return Promise.resolve(Response.json({
        loginUrl: location.origin + '/health', loginAttempt: 'presentation-only-attempt' }));
      return original(input, init);
    };
  }` }, sessionId);
  await navigate(() => command('Page.navigate', { url: origin + '/projects/' + projectId + '/' }, sessionId));
  await waitFor("window.accountPollProbe?.calls.length > 0 && window.accountPollProbe.ticks.length > 0 && document.querySelector('#mw-account-menu')");
  await evaluate("new Promise(resolve => setTimeout(resolve, 0))");
  const initial = await evaluate<number>('window.accountPollProbe.calls.length');
  assert.equal(await evaluate("document.querySelector('#mw-account-menu').hidden"), true);
  await evaluate("(async () => { window.accountPollProbe.offset += 61000; window.accountPollProbe.ticks.forEach(tick => tick()); await new Promise(resolve => setTimeout(resolve, 0)); })()");
  assert.equal(await evaluate('window.accountPollProbe.calls.length'), initial, 'a full idle minute must not add an account HTTP request');
  await evaluate("window.dispatchEvent(new Event('focus'))");
  await waitFor(`window.accountPollProbe.calls.length > ${initial}`);
  const beforeOpen = await evaluate<number>('window.accountPollProbe.calls.length');
  await click('.bar-account [data-account-link]');
  await waitFor(`!document.querySelector('#mw-account-menu').hidden && window.accountPollProbe.calls.length > ${beforeOpen}`);
  await click('[data-personal-action=login]');
  await waitFor("window.accountPollProbe.loginUrl.endsWith('/health') && !document.querySelector('[data-personal-action=login]').disabled");
  await evaluate("window.accountPollProbe.ticks.forEach(tick => tick())");
  await waitFor("window.accountPollProbe.calls.some(query => new URLSearchParams(query).get('attempt') === 'presentation-only-attempt')");
  await evaluate("new Promise(resolve => setTimeout(resolve, 0))");
  // Completion now replaces the document. Wait for that real navigation rather than keeping a Runtime promise in the old context.
  await evaluate("window.accountPollProbe.holdNext=true;window.accountPollProbe.ticks.forEach(tick=>tick())");
  await waitFor("Boolean(window.accountPollProbe.release)");
  // WUA-36: a completion notification while a previous status read is pending is queued, not lost until the next poll.
  await navigate(() => command('Runtime.evaluate', {expression:"setTimeout(() => { const probe=window.accountPollProbe;probe.complete=true;const channel=new BroadcastChannel('molis-work-account');channel.postMessage('changed');channel.close();setTimeout(()=>probe.release(),50); }, 0)", returnByValue:true}, sessionId));
  await waitFor("document.querySelector('[data-personal-name]')?.textContent === '测试用户' && document.querySelector('#mw-account-menu').hidden && window.accountPollProbe.popupClosed");
  await waitFor("document.querySelector('.mw-account-toast:not([hidden])')?.textContent === '登录成功'");
  assert.equal(await evaluate("document.querySelector('.mw-account-toast:not([hidden])')?.textContent"), '登录成功');
  const completed = await evaluate<number>('window.accountPollProbe.calls.length');
  await evaluate("(async () => { window.accountPollProbe.offset += 61000; window.accountPollProbe.ticks.forEach(tick => tick()); await new Promise(resolve => setTimeout(resolve, 0)); })()");
  assert.equal(await evaluate('window.accountPollProbe.calls.length'), completed, 'completion stops the login poll again');
});

test('PCSYNC-KBD-01: account entry and Escape work by keyboard at desktop, tablet and phone widths', { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, evaluate, waitFor } = browser;
  const press = async (key: 'Enter' | ' ' | 'Tab' | 'Escape') => {
    const code = key === ' ' ? 'Space' : key;
    const windowsVirtualKeyCode = { Enter: 13, ' ': 32, Tab: 9, Escape: 27 }[key];
    const text = key === 'Enter' ? '\r' : key === ' ' ? ' ' : undefined;
    await command('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text, unmodifiedText: text }, sessionId);
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode }, sessionId);
  };
  // Only mock identity presentation. The HTTP suite tests the real PKCE/session flow.
  await command('Page.addScriptToEvaluateOnNewDocument', { source: `{
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => new URL(String(input),location.href).pathname.startsWith('/api/personal/status')
      ? Promise.resolve(Response.json({configured:true,identity:null}))
      : originalFetch(input, init);
  }` }, sessionId);
  for (const width of [1440, 1024, 390]) for (const theme of ['light', 'dark']) {
    await command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, sessionId);
    await navigate(() => command('Page.navigate', { url: origin + '/projects/' + projectId + '/' }, sessionId));
    // From 960px the account is the avatar in the foot's account bar (POLISH-05 as rewritten, POLISH-71); narrower it is the
    // first row of the project's menu at the strip's right end, and Escape gives the focus back to that menu's visible trigger.
    const bar = width >= 960, trigger = bar ? '.bar-account [data-account-link]' : '[data-personal-menu] [data-account-link]';
    const back = bar ? trigger : '[data-project-menu] > summary';
    await waitFor(`document.querySelector('#mw-account-menu') && document.querySelector('${back}')?.checkVisibility()`);
    if (bar) await evaluate(`document.querySelector('${trigger}').focus()`);
    else {
      await evaluate("document.querySelector('[data-project-menu] > summary').focus()");
      await press('Enter');
      // Opening <details> has a content-visibility transition. A box alone does not mean its children can take focus yet.
      await waitFor(`document.querySelector('${trigger}').checkVisibility({visibilityProperty:true})`);
      for (let step = 0; step < 8 && !await evaluate(`document.activeElement === document.querySelector('${trigger}')`); step++) await press('Tab');
    }
    assert.equal(await evaluate(`document.querySelector('${trigger}').tagName`), 'BUTTON');
    assert.equal(await evaluate(`document.activeElement === document.querySelector('${trigger}')`), true, 'Tab must reach the actual account trigger');
    await press(theme === 'light' ? 'Enter' : ' ');
    await waitFor("!document.querySelector('#mw-account-menu').hidden && document.activeElement?.dataset.personalAction === 'login'");
    assert.equal(await evaluate("(() => { const r=document.querySelector('#mw-account-menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()"), true);
    assert.equal(await evaluate("document.querySelector('[data-personal-action=switch]').hidden && document.querySelector('[data-personal-action=logout]').hidden"), true);
    assert.equal(await evaluate(`document.querySelector('${trigger}').getAttribute('aria-expanded')`), 'true');
    const shot = await command('Page.captureScreenshot', { format: 'png' }, sessionId) as { data: string };
    mkdirSync('.impeccable/qa/review', { recursive: true });
    writeFileSync(`.impeccable/qa/review/account-keyboard-${width}-${theme}.png`, Buffer.from(shot.data, 'base64'));
    await press('Escape');
    await waitFor("document.querySelector('#mw-account-menu').hidden");
    assert.equal(await evaluate(`document.activeElement === document.querySelector('${back}')`), true, 'Escape must restore focus to the visible trigger, not a hidden account row');
    assert.equal(await evaluate(`document.querySelector('${trigger}').getAttribute('aria-expanded')`), 'false');
    // 插件 and 设置 stand beside the account: in the account bar from 960px, in the project's menu narrower.
    const beside = bar ? '.bar-account' : '[data-personal-menu]';
    assert.equal(await evaluate(`!!document.querySelector('${beside} [data-capabilities-open]') && !!document.querySelector('${beside} [data-directory-open=settings]')`), true);
  }
  // Outside the project menu, Escape still returns to the account button itself.
  await navigate(() => command('Page.navigate', { url: origin + '/' }, sessionId));
  await waitFor("document.querySelector('#mw-account-menu') && document.querySelector('[data-account-link]').checkVisibility()");
  await evaluate("document.querySelector('[data-account-link]').focus()");
  await press('Enter');
  await waitFor("document.activeElement?.dataset.personalAction === 'login'");
  await press('Escape');
  assert.equal(await evaluate("document.querySelector('#mw-account-menu').hidden && document.activeElement === document.querySelector('[data-account-link]')"), true);
});

test('ASR-02 signed-in account menu has switch and logout, without an anonymous workspace choice', {timeout:90_000}, async t => {
  const browser=await openGoalBrowser(t,true);if(!browser)return;
  const {command,sessionId,navigate,origin,projectId,evaluate,waitFor,click,setViewport}=browser;
  await setViewport(1280, 900);
  await command('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const original=window.fetch.bind(window);
    window.fetch=(input,init)=>new URL(String(input),location.href).pathname.startsWith('/api/personal/status')
      ? Promise.resolve(Response.json({configured:true,identity:{userId:'test-alice',displayName:'测试用户',email:'alice@example.test'},space:'local'}))
      : original(input,init);
  }`},sessionId);
  await navigate(()=>command('Page.navigate',{url:origin+'/projects/'+projectId+'/'},sessionId));
  await waitFor("document.querySelector('[data-personal-name]')?.textContent === '测试用户'");
  await click('.bar-account [data-account-link]');
  await waitFor("!document.querySelector('#mw-account-menu').hidden");
  assert.equal(await evaluate("document.querySelector('[data-menu-email]').textContent"),'alice@example.test','the menu shows the contract user email instead of the signed-out placeholder');
  assert.equal(await evaluate("document.activeElement?.dataset.personalAction"), 'spaces');
  assert.equal(await evaluate("document.querySelector('[data-personal-action=switch]').getClientRects().length > 0"), true);
  assert.equal(await evaluate("document.querySelector('[data-personal-action=local], [data-personal-action=space]')"),null);
  assert.equal(await evaluate("document.querySelector('[data-personal-action=login]').hidden"),true);
  assert.equal(await evaluate("document.querySelector('[data-personal-action=logout]').getClientRects().length > 0"),true);
  const shot=await command('Page.captureScreenshot',{format:'png'},sessionId) as {data:string};
  mkdirSync('.impeccable/qa/review',{recursive:true});
  writeFileSync('.impeccable/qa/review/personal-space-menu.png',Buffer.from(shot.data,'base64'));
});

test('BLIND-10 an expired login stays on the page with a quiet mark; 重新登录 takes the same person back without preparing or reloading; focus checks at most once a minute', {timeout:90_000}, async t => {
  const browser=await openGoalBrowser(t,true);if(!browser)return;
  const {command,sessionId,navigate,origin,projectId,evaluate,waitFor,click,setViewport}=browser;
  await setViewport(1280, 900);
  await command('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const original=window.fetch.bind(window),now=Date.now.bind(Date);
    const probe=window.expiryProbe={expired:sessionStorage.getItem('expiryProbeExpired')==='1',complete:false,abandon:false,offline:false,deviceOffline:false,offset:0,status:0,prepare:0,login:0};
    Date.now=()=>now()+probe.offset;
    Object.defineProperty(Navigator.prototype,'onLine',{configurable:true,get:()=>!probe.deviceOffline});
    window.open=()=>({closed:false,opener:null,location:{replace(){}},close(){this.closed=true;}});
    window.fetch=(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.pathname==='/api/personal/status'){
        probe.status++;
        return Promise.resolve(Response.json({configured:true,space:'local',accountGeneration:3,ready:true,
          identity:{userId:'test-alice',displayName:'测试用户',email:'alice@example.test'},
          ...(probe.expired?{expired:true}:{}),...(probe.offline?{offline:true}:{}),
          ...(probe.complete&&url.searchParams.get('attempt')==='renew-attempt'?{loginCompleted:true}:{}),
          ...(probe.abandon&&url.searchParams.get('attempt')==='renew-attempt'?{loginPending:false}:{})}));
      }
      if(url.pathname==='/api/personal/login-cancel')return Promise.resolve(Response.json({cancelled:true}));
      if(url.pathname.startsWith('/api/personal/prepare'))probe.prepare++;
      if(url.pathname==='/api/personal/login'){probe.login++;return Promise.resolve(Response.json({loginUrl:location.origin+'/health',loginAttempt:'renew-attempt'}));}
      if(url.pathname==='/api/sync'&&probe.expired)return Promise.resolve(Response.json({available:false,reason:'paused',expired:true}));
      // Review pictures only: the login window as the Host answers another account signing in over an expired login.
      if(sessionStorage.getItem('expiryProbeRefuse')==='1'){
        if(url.pathname==='/api/account/session')return Promise.resolve(Response.json({data:{state:'ANONYMOUS'}}));
        if(url.pathname==='/api/account/auth/capabilities')return Promise.resolve(Response.json({data:{methods:['ACCOUNT_PASSWORD']}}));
        if(url.pathname==='/api/account/auth/login/password')return Promise.resolve(Response.json({code:'account.forbidden',error:globalThis.t.text('workbench.personal-account.another-account-signed-in')},{status:403}));
      }
      return original(input,init);
    };
  }`},sessionId);
  await navigate(()=>command('Page.navigate',{url:origin+'/projects/'+projectId+'/'},sessionId));
  await waitFor("document.querySelector('[data-personal-name]')?.textContent === '测试用户' && document.querySelector('[data-personal-status]')?.textContent === '本地空间'");
  await evaluate("window.samePage = true");
  const note='登录已过期，云端同步已暂停。本机内容照常可用，重新登录后会自动继续同步。';
  // The login expires while the page is open (another tab's check found it): the page stays, marks it once, and keeps the person.
  await evaluate("window.expiryProbe.expired = true; { const channel = new BroadcastChannel('molis-work-account'); channel.postMessage('changed'); channel.close(); }");
  await waitFor("document.querySelector('[data-personal-status]')?.textContent === '登录已过期'");
  await waitFor("document.querySelector('.mw-account-toast:not([hidden])')?.textContent === '登录已过期，同步已暂停'");
  assert.equal(await evaluate("window.samePage === true && document.querySelector('[data-personal-name]').textContent"),'测试用户','no reload, no leaving: the person and the page stay');
  // The network coming back checks again; sync says it is paused (a quiet dot, not an error) instead of disappearing.
  await evaluate("window.dispatchEvent(new Event('online'))");
  await waitFor("document.querySelector('.bar-account-sync[data-sync-phase=paused]:not([hidden])')");
  assert.match(await evaluate<string>("document.querySelector('.bar-account-sync').title"),/重新登录后会自动继续同步/);
  await click('.bar-account [data-account-link]');
  await waitFor("!document.querySelector('#mw-account-menu').hidden");
  assert.equal(await evaluate("document.querySelector('[data-account-expired-note]').hidden"),false);
  assert.equal(await evaluate("document.querySelector('[data-account-expired-note]').textContent"),note);
  assert.equal(await evaluate("document.activeElement?.dataset.personalAction"),'login','重新登录 comes first');
  assert.equal(await evaluate("document.activeElement?.textContent"),'重新登录');
  // 重新登录 is the one thing to do here: a bounded primary button in the same block as the note, and sync is said once (the note).
  assert.equal(await evaluate("Boolean(document.querySelector('[data-account-renew] [data-account-expired-note] + [data-personal-action=login].mw-btn--primary'))"),true);
  assert.equal(await evaluate("document.querySelector('#mw-account-menu .mw-account-sync').getClientRects().length"),0,'no second 同步已暂停 under the note');
  assert.equal(await evaluate("document.querySelector('[data-personal-action=switch]').getClientRects().length > 0"),true,'switching account stays where it was');
  await click('[data-personal-action=login]');
  await waitFor("window.expiryProbe.login === 1");
  assert.equal(await evaluate("window.expiryProbe.prepare"),0,'signing in again prepares no page: nothing changes hands');
  assert.equal(await evaluate("document.querySelector('[data-account-transition-notice]').hidden && !document.body.inert"),true,'and nothing is locked while the person signs in');
  // The login window ends without the login coming back (another account was refused there): the page says what is still true.
  await evaluate("window.expiryProbe.abandon = true");
  await waitFor("document.querySelector('#mw-account-menu [role=alert]')?.textContent === '还没有重新登录成功，同步仍暂停。想换成另一个账号，请选「切换账号」。'", 10_000);
  assert.equal(await evaluate("window.samePage === true && document.querySelector('[data-personal-status]').textContent"),'登录已过期');
  await evaluate("window.expiryProbe.abandon = false");
  if (await evaluate<boolean>("document.querySelector('#mw-account-menu').hidden")) await click('.bar-account [data-account-link]');
  await click('[data-personal-action=login]');
  await waitFor("window.expiryProbe.login === 2");
  // The same person finishes signing in; the Host keeps the generation. The pending-login poll sees it and the page carries on.
  await evaluate("window.expiryProbe.expired = false; window.expiryProbe.complete = true");
  await waitFor("document.querySelector('[data-personal-status]')?.textContent === '本地空间'", 10_000);
  assert.equal(await evaluate("window.samePage === true"),true,'taking the same login back does not reload the page');
  assert.equal(await evaluate("document.querySelector('[data-personal-action=login]').hidden && document.querySelector('[data-account-expired-note]').hidden"),true);
  // Focus checks at most once a minute. The renewing check above has painted (the status line changed after its last request), and
  // nothing after the paint asks for status: the login poll stopped with the attempt, so the count below is the final one.
  await evaluate("new Promise(resolve => setTimeout(resolve, 0))");
  const settled=await evaluate<number>('window.expiryProbe.status');
  await evaluate("(async () => { window.dispatchEvent(new Event('focus')); await new Promise(resolve => setTimeout(resolve, 0)); })()");
  assert.equal(await evaluate('window.expiryProbe.status'),settled,'a focus right after a check asks nothing');
  await evaluate("window.expiryProbe.offset += 61000; window.dispatchEvent(new Event('focus'))");
  await waitFor(`window.expiryProbe.status > ${settled}`);
  // The account service being unreachable is not this device being offline: focus a minute later still checks, so the page recovers.
  await evaluate("window.expiryProbe.offline = true; { const channel = new BroadcastChannel('molis-work-account'); channel.postMessage('changed'); channel.close(); }");
  await waitFor(`window.expiryProbe.status > ${settled + 1}`);
  await evaluate("window.expiryProbe.offline = false; window.expiryProbe.offset += 61000; window.dispatchEvent(new Event('focus'))");
  await waitFor(`window.expiryProbe.status > ${settled + 2}`);
  // This device offline: focus asks nothing; the network coming back does.
  await evaluate("new Promise(resolve => setTimeout(resolve, 0))");
  const offline=await evaluate<number>('window.expiryProbe.status');
  await evaluate("(async () => { window.expiryProbe.deviceOffline = true; window.expiryProbe.offset += 61000; window.dispatchEvent(new Event('focus')); await new Promise(resolve => setTimeout(resolve, 0)); })()");
  assert.equal(await evaluate('window.expiryProbe.status'),offline,'offline, focus asks nothing');
  await evaluate("window.expiryProbe.deviceOffline = false; window.dispatchEvent(new Event('online'))");
  await waitFor(`window.expiryProbe.status > ${offline}`);
  // The bar's small line is the only status words on the bar: at 1280 it fits in every language, never an ellipsis.
  const pictures=shouldSaveReviewScreenshots();
  if (pictures) mkdirSync(REVIEW_EVIDENCE,{recursive:true});
  for (const language of ['zh','en','ja'] as const) {
    await command('Network.setCookie',{name:'molis_work_locale',value:language,url:origin},sessionId);
    await evaluate("sessionStorage.setItem('expiryProbeExpired','1')");
    await navigate(()=>command('Page.navigate',{url:origin+'/projects/'+projectId+'/'},sessionId));
    await setViewport(1280, 900);
    await waitFor("document.querySelector('.bar-account-sync[data-sync-phase=paused]:not([hidden])') && document.querySelector('.bar-account [data-personal-status]')?.textContent === globalThis.t.text('workbench.account-menu.login-expired')");
    assert.equal(await evaluate("(status => status.scrollWidth <= status.clientWidth)(document.querySelector('.bar-account [data-personal-status]'))"),true,language+': the expired word fits the bar at 1280');
    assert.equal(await evaluate("document.querySelector('.bar-account [data-personal-status]').title"),await evaluate<string>("globalThis.t.text('workbench.account-menu.login-expired-toast')"),language+': the whole sentence is its hover text');
    // Review pictures (MOLIS_WORK_SAVE_SCREENSHOTS=1): the expired menu in each language, light and dark. Narrow widths hide the
    // whole account bar (work-line.ts, a layout of its own that the U line takes on), so there is no narrow picture here.
    if (!pictures) continue;
    for (const theme of ['light','dark'] as const) {
      await evaluate(`localStorage.setItem('molis-work:theme',${JSON.stringify(theme)});dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:${JSON.stringify(theme)}}))`);
      if (await evaluate<boolean>("document.querySelector('#mw-account-menu').hidden")) await click('.bar-account [data-account-link]');
      await waitFor("!document.querySelector('#mw-account-menu').hidden");
      const shot=await command('Page.captureScreenshot',{format:'png'},sessionId) as {data:string};
      writeFileSync(`${REVIEW_EVIDENCE}/blind10-expired-${language}-${theme}-1280.png`,Buffer.from(shot.data,'base64'));
    }
    if (language === 'ja') continue;
    await evaluate("sessionStorage.setItem('expiryProbeRefuse','1')");
    await navigate(()=>command('Page.navigate',{url:origin+'/projects/'+projectId+'/?accountLogin=review&accountEntry=1'},sessionId));
    for (const theme of ['light','dark'] as const) {
      await setViewport(1280, 900);
      await evaluate(`localStorage.setItem('molis-work:theme',${JSON.stringify(theme)});dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:${JSON.stringify(theme)}}))`);
      await waitFor("document.querySelector('.account-dialog input[name=password]')");
      await evaluate("(() => { const form = document.querySelector('.account-dialog form'); form.elements.address.value = 'bob@example.test'; form.elements.password.value = 'review-only'; form.requestSubmit(); })()");
      await waitFor("document.querySelector('.account-dialog .account-message')?.textContent.length > 20");
      const shot=await command('Page.captureScreenshot',{format:'png'},sessionId) as {data:string};
      writeFileSync(`${REVIEW_EVIDENCE}/blind10-refused-${language}-${theme}.png`,Buffer.from(shot.data,'base64'));
    }
    await evaluate("sessionStorage.removeItem('expiryProbeRefuse')");
  }
});

test('account menu localizes its dynamic controls and accessible labels in English', {timeout:90_000}, async t => {
  const browser=await openGoalBrowser(t,true);if(!browser)return;
  const {command,sessionId,navigate,origin,projectId,evaluate,waitFor,click,setViewport}=browser;
  await setViewport(1280, 900);
  await command('Network.setCookie',{name:'molis_work_locale',value:'en',url:origin},sessionId);
  await command('Page.addScriptToEvaluateOnNewDocument',{source:`{
    window.accountEnglishSignedIn=sessionStorage.getItem('accountEnglishSignedIn')==='1';
    const original=window.fetch.bind(window);
    window.fetch=(input,init)=>new URL(String(input),location.href).pathname.startsWith('/api/personal/status')
      ? Promise.resolve(Response.json({configured:true,identity:window.accountEnglishSignedIn
        ? {userId:'test-alice',displayName:'<img src=x onerror=alert(1)>',email:null} : null,space:'local'}))
      : original(input,init);
  }`},sessionId);
  await navigate(()=>command('Page.navigate',{url:origin+'/projects/'+projectId+'/'},sessionId));
  await waitFor("document.querySelector('#mw-account-menu') && document.querySelector('[data-personal-name]')?.textContent === 'Not signed in'");
  await click('.bar-account [data-account-link]');
  await waitFor("!document.querySelector('#mw-account-menu').hidden");
  assert.equal(await evaluate("document.querySelector('#mw-account-menu').getAttribute('aria-label')"),'Account');
  assert.deepEqual(await evaluate("['login','switch','logout'].map(action=>document.querySelector('[data-personal-action='+action+']').textContent)"),['Sign in / sign up','Switch account','Sign out']);
  assert.equal(await evaluate("document.querySelector('[data-menu-name]').textContent"),'Not signed in');
  assert.equal(await evaluate("document.querySelector('[data-menu-email]').textContent"),'Sign in to manage your Molis account');
  assert.equal(await evaluate("document.querySelector('[data-account-link]').getAttribute('aria-label')"),'Sign in / sign up to Molis AI');
  // The menu's opening status read must finish before the sign-in elsewhere is announced (idle pages deliberately do not poll).
  await evaluate("new Promise(resolve => setTimeout(resolve, 0))");
  await evaluate("window.accountEnglishSignedIn=true; sessionStorage.setItem('accountEnglishSignedIn','1'); setTimeout(() => { const channel = new BroadcastChannel('molis-work-account'); channel.postMessage('changed'); channel.close(); }, 0)");
  await waitFor("document.querySelector('[data-menu-name]').textContent === '<img src=x onerror=alert(1)>'");
  assert.equal(await evaluate("document.querySelector('[data-account-link]').getAttribute('aria-label')"),'<img src=x onerror=alert(1)> · Switch account / Sign out');
  assert.equal(await evaluate("document.querySelector('#mw-account-menu img')"),null,'identity text is never interpreted as HTML');
  assert.equal(await evaluate("document.querySelector('[data-personal-action=local], [data-personal-action=space]')"),null);
});

test('ASR-04/05 account switching waits for the Host preparation and cancellation keeps editing available', {timeout:90_000}, async t => {
  const browser=await openGoalBrowser(t,true);if(!browser)return;
  const {command,sessionId,navigate,origin,projectId,evaluate,waitFor,click,setViewport}=browser;
  await setViewport(1280, 900);
  // The account menu closes when the page asks, so each choice opens it again first.
  const choose = async (action: string) => {
    if (await evaluate<boolean>("document.querySelector('#mw-account-menu').hidden")) await click('.bar-account [data-account-link]');
    await click(`[data-personal-action=${action}]`);
  };
  // Presentation harness: the separate HTTP/cohort tests exercise the real participant owner and lease.
  await command('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const original=window.fetch.bind(window), Source=window.EventSource;
    window.preparationProbe={confirm:false,acks:0,cancels:0,logins:0,connections:0};
    const probe=window.preparationProbe;
    window.pageConfirmAnswer=()=>probe.confirm;
    window.open=()=>({closed:false,opener:null,location:{replace(){}},close(){this.closed=true;}});
    window.EventSource=function(url,options){
      if(new URL(url,location.href).pathname==='/api/personal/events'){probe.connections++;return probe.events={close(){}};}
      return new Source(url,options);
    };
    window.fetch=(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.pathname==='/api/personal/status')return Promise.resolve(Response.json({configured:true,identity:{userId:'alice',displayName:'Alice',email:null},pageBinding:'synthetic-page-binding',accountGeneration:1,ready:true,space:'account'}));
      if(url.pathname==='/api/personal/prepare'){
        const action=url.searchParams.get('action');
        if(action==='start')probe.preparation={id:'test-preparation',ownerPageId:url.searchParams.get('page'),intent:'switch',ready:false};
        if(action==='ack')probe.acks++;
        if(action==='cancel'){probe.cancels++;probe.preparation=null;}
        return Promise.resolve(Response.json(probe.preparation||{preparation:null}));
      }
      if(url.pathname==='/api/personal/switch'){probe.logins++;return Promise.resolve(Response.json({loginUrl:location.origin+'/health',loginAttempt:'prepared-attempt'}));}
      return original(input,init);
    };
    ${pageConfirmAnswerer}
  }`},sessionId);
  await navigate(()=>command('Page.navigate',{url:origin+'/projects/'+projectId+'/'},sessionId));
  await waitFor("document.querySelector('[data-personal-name]')?.textContent==='Alice' && window.preparationProbe.events");
  await evaluate("const dirty=document.createElement('div');dirty.dataset.accountDirtyProbe='';dirty.setAttribute('data-assistant-context',JSON.stringify({unsaved:true}));document.body.append(dirty)");
  await choose('switch');
  await waitFor("window.preparationProbe.cancels===1 && !document.querySelector('[data-personal-action=switch]').disabled");
  assert.equal(await evaluate("window.preparationProbe.logins"),0);
  assert.equal(await evaluate("molisWorkAccountTransition.preparing"),false);
  // The question is asked inside the page, so a preparation cancelled while it is open (here the Host's) closes it unanswered.
  await evaluate("window.pageConfirmAnswer=()=>new Promise(()=>{})");
  await choose('switch');
  await waitFor("Boolean(document.querySelector('dialog[data-page-dialog=confirm][open]'))");
  assert.equal(await evaluate("document.querySelector('[data-account-transition-notice]').hidden"),true,'while the page asks, the please-wait notice and its second Cancel are not shown');
  assert.deepEqual(await evaluate("(() => { const dialog = document.querySelector('dialog[data-page-dialog=confirm][open]'); return [dialog.querySelector('h2').textContent, dialog.querySelector('.mw-form__body').textContent, dialog.querySelector('button[type=submit]').textContent]; })()"),
    await evaluate("['switch-accounts-question','switch-unsaved-or-running','switch-accounts-confirm'].map(key => globalThis.t.text('workbench.personal-account.' + key))"),
    'the question names the step, the body says what is lost, and the accept button says what it does');
  assert.equal(await evaluate("document.querySelector('#mw-account-menu').hidden"),true,'the account menu closes before the page asks');
  await evaluate("window.preparationProbe.preparation=null;window.preparationProbe.events.onmessage({data:JSON.stringify({type:'cancelled',reason:'timeout',preparation:null})})");
  await waitFor("!document.querySelector('dialog[data-page-dialog]') && !molisWorkAccountTransition.preparing && !document.querySelector('[data-personal-action=switch]').disabled");
  assert.deepEqual(await evaluate("[window.preparationProbe.acks, window.preparationProbe.logins]"),[0,0],'a dialog closed by the cancellation acknowledges nothing');
  await evaluate("window.pageConfirmAnswer=()=>window.preparationProbe.confirm;window.preparationProbe.confirm=true");
  await choose('switch');
  await waitFor("window.preparationProbe.acks===1");
  assert.equal(await evaluate("window.preparationProbe.logins"),0,'this page ACK cannot substitute for other Host participants');
  assert.equal(await evaluate("molisWorkAccountTransition.preparing && document.querySelector('[data-account-dirty-probe]').inert"),true);
  assert.equal(await evaluate("!document.querySelector('[data-account-transition-notice]').hidden && !document.querySelector('[data-account-transition-notice] button').disabled"),true,'a following or initiating page can visibly cancel while business editing is frozen');
  await evaluate("window.preparationProbe.events.onerror()");
  await waitFor("window.preparationProbe.cancels===2 && !molisWorkAccountTransition.preparing && !document.querySelector('[data-personal-action=switch]').disabled");
  assert.equal(await evaluate("window.preparationProbe.logins"),0,'a disconnected participant stream cancels the preparation before authentication');
  assert.equal(await evaluate("document.querySelector('[data-account-dirty-probe]').inert"),false);
  assert.equal(await evaluate("document.querySelector('[data-account-transition-notice]').hidden"),true);
  await waitFor("window.preparationProbe.connections===2");
  await choose('switch');
  await waitFor("window.preparationProbe.acks===2");
  await evaluate("const probe=window.preparationProbe;probe.preparation.ready=true;probe.events.onmessage({data:JSON.stringify({type:'changed',preparation:probe.preparation})})");
  await waitFor("window.preparationProbe.logins===1");
});

// User decision 102 (2026-12-04): when some text has still not finished saving at the page's deadline (account-transition.ts,
// shortened here), switching accounts and signing out each ask once; cancelling keeps account A and editing, going ahead continues.
for (const intent of ['switch', 'logout'] as const) test(`ASR-04 ${intent} asks once when a draft save is still running at the page's deadline; cancel keeps A, confirm goes on`, {timeout:90_000}, async t => {
  const browser=await openGoalBrowser(t,true);if(!browser)return;
  const {command,sessionId,navigate,origin,projectId,evaluate,waitFor,click,setViewport}=browser;
  await setViewport(1280, 900);
  // The account menu closes when the page asks, so each choice opens it again first.
  const choose = async (action: string) => {
    if (await evaluate<boolean>("document.querySelector('#mw-account-menu').hidden")) await click('.bar-account [data-account-link]');
    await click(`[data-personal-action=${action}]`);
  };
  // Presentation harness as in ASR-04/05 above; the Host's participant set and lease are covered by the HTTP/cohort tests.
  await command('Page.addScriptToEvaluateOnNewDocument',{source:`{
    const original=window.fetch.bind(window), Source=window.EventSource;
    const probe=window.preparationProbe={confirm:false,asked:[],acks:0,cancels:0,sent:0};
    window.pageConfirmAnswer=(title,body,accept,dialog)=>{probe.asked.push([title,body,accept,dialog.ownerDocument===document && dialog.open]);if(!probe.confirm)return false;probe.dwell?.();return new Promise(resolve=>probe.later(()=>resolve(true),50));};
    // A Cache write that never lands, before the page wraps Cache.put for its account (account-cache.ts).
    const put=Cache.prototype.put;Cache.prototype.put=function(request,response){return String(request).endsWith('/stuck-draft')?new Promise(()=>{}):put.call(this,request,response);};
    window.open=()=>({closed:false,opener:null,location:{replace(){}},close(){this.closed=true;}});
    window.EventSource=function(url,options){
      if(new URL(url,location.href).pathname==='/api/personal/events')return probe.events={close(){}};
      return new Source(url,options);
    };
    window.fetch=(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.pathname==='/api/personal/status')return Promise.resolve(Response.json({configured:true,identity:{userId:'alice',displayName:'Alice',email:null},pageBinding:'synthetic-page-binding',accountGeneration:1,ready:true,space:'account'}));
      if(url.pathname==='/api/personal/prepare'){
        const action=url.searchParams.get('action');
        if(action==='start')probe.preparation={id:'test-preparation',ownerPageId:url.searchParams.get('page'),intent:url.searchParams.get('intent'),ready:false};
        if(action==='ack')probe.acks++;
        if(action==='cancel'){probe.cancels++;probe.preparation=null;}
        return Promise.resolve(Response.json(probe.preparation||{preparation:null}));
      }
      // The account request itself is held: reaching it is what going ahead means here.
      if(url.pathname==='/api/personal/${intent}'){probe.sent++;return new Promise(()=>{});}
      return original(input,init);
    };
    ${pageConfirmAnswerer}
  }`},sessionId);
  await navigate(()=>command('Page.navigate',{url:origin+'/projects/'+projectId+'/'},sessionId));
  await waitFor("document.querySelector('[data-personal-name]')?.textContent==='Alice' && window.preparationProbe.events");
  // An input that saves to the page's draft cache hands a Cache write that never lands; nothing else on the page is unsaved. The page's deadline
  // is shortened to now; the 30 seconds other windows have to answer (account-cohort.ts) are kept, and the person going ahead
  // reads the question for longer than that: every such wait already running runs out while the question is still open.
  await evaluate(`(() => {
    document.addEventListener('molis-work:draft-flush', event => event.detail.waitUntil(caches.open('molis-plugin-page:probe:drafts').then(cache => cache.put('/stuck-draft', new Response('typed')))));
    const later = window.setTimeout, stop = window.clearTimeout, armed = new Map();
    window.setTimeout = (job, wait, ...rest) => {
      if (wait !== 30000) return later(job, wait === 10000 ? 0 : wait, ...rest);
      const id = later(() => { armed.delete(id); job(); }, wait);
      armed.set(id, {job, real: id});
      return id;
    };
    window.clearTimeout = id => { const record = armed.get(id); armed.delete(id); stop(record ? record.real : id); };
    window.preparationProbe.later = (job, wait) => later(job, wait);
    window.preparationProbe.dwell = () => { for (const [id, record] of armed) { stop(record.real); record.real = later(() => { armed.delete(id); record.job(); }, 0); } };
  })()`);
  const keys = intent === 'switch' ? ['switch-accounts-question', 'switch-accounts-confirm'] : ['sign-out-question', 'sign-out-confirm'];
  const late = await evaluate<string[]>(`[${JSON.stringify(keys[0])}, 'text-not-saved-lost-on-leaving', ${JSON.stringify(keys[1])}].map(key => globalThis.t.text('workbench.personal-account.' + key))`);
  await choose(intent);
  await waitFor("window.preparationProbe.cancels===1 && !molisWorkAccountTransition.preparing");
  assert.deepEqual(await evaluate("window.preparationProbe.asked"),[[...late,true]],"the person is asked once, under this step's own title and button, about text that has not finished saving");
  assert.deepEqual(await evaluate("[window.preparationProbe.acks, window.preparationProbe.sent]"),[0,0],"cancelling keeps account A: nothing is acknowledged or sent");
  assert.equal(await evaluate("document.querySelector('[data-account-transition-notice]').hidden"),true,"editing is available again");
  assert.equal(await evaluate("[...document.body.children].some(node => node.inert)"),false,"the page lock is released");
  await waitFor(`!document.querySelector('[data-personal-action=${intent}]')?.disabled`);
  await evaluate("window.preparationProbe.confirm=true");
  await choose(intent);
  await waitFor("window.preparationProbe.acks===1");
  assert.deepEqual(await evaluate("window.preparationProbe.asked"),[[...late,true],[...late,true]],"going ahead is asked the same way");
  await evaluate("const probe=window.preparationProbe;probe.preparation.ready=true;probe.events.onmessage({data:JSON.stringify({type:'changed',preparation:probe.preparation})})");
  await waitFor("window.preparationProbe.sent===1");
  assert.equal(await evaluate("window.preparationProbe.cancels"),1,"the person's own time on the question is not another window failing to answer");
});
