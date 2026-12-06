import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import test from "node:test";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";

// SYS-15-V2: local media is allowed while independent network, socket and owner-credential access is refused.

test("SYS-15 S-47 real opaque page cannot read owner credentials, bypass its broker or navigate to owner HTML", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "cognia");
  await browser.command("Network.enable", {}, browser.sessionId);
  t.after(browser.on("Target.attachedToTarget", params => {
    if ((params.targetInfo as { type?: string }).type === "iframe")
      void browser.command("Network.enable", {}, String(params.sessionId)).catch(() => undefined);
  }));
  const ownerUrl = browser.origin + "/?opaque-navigation-check=1";
  const responses: number[] = [];
  t.after(browser.on("Network.responseReceived", params => {
    const response = params.response as { url: string; status: number };
    if (response.url === ownerUrl) responses.push(response.status);
  }));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=cognia` }, browser.sessionId));
  await browser.surfaceReady("cognia"); await child.waitFor("document.querySelector('[data-cognia-rows]')");
  assert.deepEqual(await child.evaluate(`(()=>{
    let owner='readable';try{parent.document.querySelector('meta[name=molis-work-page-session]')}catch(error){owner=error.name}
    return {owner,token:!!document.querySelector('meta[name=molis-work-page-session]'),native:!!window.__TAURI_INTERNALS__};
  })()`), { owner: "SecurityError", token: false, native: false });
  const own = `/projects/${browser.projectId}/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/library`;
  assert.equal(await child.evaluate(`fetch(${JSON.stringify(own)}).then(response=>response.status)`), 200);
  assert.equal(await child.evaluate(`new Promise(resolve=>{
    const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='),character=>character.charCodeAt(0));
    const address=URL.createObjectURL(new Blob([bytes],{type:'image/png'})),image=new Image();
    const finish=value=>{image.remove();URL.revokeObjectURL(address);resolve(value)};
    image.onload=()=>finish(image.naturalWidth===1);image.onerror=()=>finish(false);image.src=address;document.body.append(image);
  })`), true, "authorized bytes can be displayed as a local blob inside the opaque page");
  for (const path of ["/api/settings/projects", `/projects/${browser.projectId}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items`,
    "/projects/another-project/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/library", "/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/library"]) {
    assert.equal(await child.evaluate(`fetch(${JSON.stringify(path)}).then(response=>response.status)`), 403, path);
  }
  // SYS-15-U2: the read bridges are bound to this manifest's subject reader and this project.
  // RAC-912: related Assistant works are the action `assistant.works.related` (PG-057); the old HTTP bridge is refused even for the page's own kind.
  const prefix = `/projects/${browser.projectId}`;
  for (const path of ["/api/assistant/related?kind=cognia_material&id=missing", "/api/assistant/related?kind=todo_item&id=missing", "/api/assistant/works", "/api/assistant/works/another-work"]) {
    assert.equal(await child.evaluate(`fetch(${JSON.stringify(prefix + path)}).then(response=>response.status)`), 403, "a page cannot read another owner's object or a work's conversation");
  }
  for (const object of [{kind: "todo_item", id: "missing"}, {kind: "cognia_material", id: "missing", project_id: "another-project"}]) {
    assert.equal(await child.evaluate(`fetch(${JSON.stringify(prefix + "/api/placement/describe")},{method:'POST',body:JSON.stringify(${JSON.stringify({object})})}).then(response=>response.status)`), 403);
  }
  // SYS-15-U1: a page cannot forge the speaking surface, a result reply, or a user gesture.
  await browser.evaluate("window.pageMessages=[];window.addEventListener('molis:assistant-message',event=>pageMessages.push(event.detail))");
  await child.evaluate("window.dispatchEvent(new CustomEvent('molis:assistant-message',{detail:{message_id:'page-test',purpose:'delegate',source:{surface:'other-plugin'},text:'test suggestion'}}))");
  await browser.waitFor("pageMessages.length===1");
  assert.deepEqual(await browser.evaluate("[pageMessages[0].purpose,pageMessages[0].source.surface]"), ["suggest", "cognia"]);
  await child.evaluate("window.dispatchEvent(new CustomEvent('molis:assistant-message',{detail:{message_id:'forged-result',purpose:'reply',source:{surface:'other-plugin'}}}))");
  await child.evaluate("new Promise(resolve=>setTimeout(resolve,80))");
  assert.equal(await browser.evaluate("pageMessages.length"), 1);
  for (const path of ["/api/host/plugin-pages", "/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/disable"]) {
    assert.equal(await child.evaluate(`fetch(${JSON.stringify(`/projects/${browser.projectId}` + path)},{method:'POST',body:'{}'}).then(response=>response.status)`), 403, path);
  }
  for (const operation of ["contextual/prepare", "contextual/attach", "placement/convert", "plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items"]) {
    const path: string = `/projects/${browser.projectId}/api/${operation}`;
    assert.equal(await child.evaluate(`fetch(${JSON.stringify(path)},{method:'POST',headers:{'x-molis-context-page':'invented'},body:'{}'}).then(response=>response.status)`), 403,
      "a child cannot turn its ordinary fetch into a trusted toolbar callback");
  }
  const blocked = await child.evaluate(`new Promise(resolve=>{
    let violation=false,errored=false;const done=()=>{if(violation&&errored)resolve(true)};
    document.addEventListener('securitypolicyviolation',event=>{if(event.effectiveDirective==='connect-src'){violation=true;done()}},{once:true});
    const xhr=new XMLHttpRequest();xhr.open('GET',${JSON.stringify(browser.origin + "/settings")});
    xhr.onerror=()=>{errored=xhr.status===0;done()};xhr.send();setTimeout(()=>resolve(false),2000);
  })`);
  assert.equal(blocked, true, "the browser itself refuses direct network access");
  const socketUrl = browser.origin.replace("http:", "ws:") + "/pty";
  assert.equal(await child.evaluate(`new Promise(resolve=>{
    let violation=false,errored=false;const done=()=>{if(violation&&errored)resolve(true)};
    document.addEventListener('securitypolicyviolation',event=>{if(event.effectiveDirective==='connect-src'){violation=true;done()}},{once:true});
    try{const socket=new WebSocket(${JSON.stringify(socketUrl)});socket.onerror=()=>{errored=true;done()};socket.onopen=()=>{socket.close();resolve(false)}}
    catch(error){resolve(error.name==='SecurityError')}setTimeout(()=>resolve(false),2000);
  })`), true, "the browser refuses the connection whether the API reports it synchronously or asynchronously");
  await child.evaluate(`location.href=${JSON.stringify(ownerUrl)}`);
  await browser.waitFor("!document.querySelector('iframe[data-plugin-frame=cognia]')");
  assert.deepEqual(responses, [403], "actual opaque-frame navigation is refused before the owner token can be delivered");
  assert.equal(await browser.evaluate("Boolean(document.querySelector('meta[name=molis-work-page-session]'))"), true, "the owner's independent page remains available");
});

// S-extension-host-isolation, C-10: the one nested frame a plugin frame may hold is a `blob:` document the page made itself (a PDF shown in place).
// That document keeps the frame's sandbox and policy: it loads, and no script in it runs, inline or as a handler, so it cannot reach past the page.
test("SEC: C-10 a blob document a plugin page frames itself loads but runs no script of its own", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "cognia");
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=cognia` }, browser.sessionId));
  await browser.surfaceReady("cognia"); await child.waitFor("document.querySelector('[data-cognia-rows]')");
  assert.deepEqual(await child.evaluate(`new Promise(resolve=>{
    const ran=[];let loaded=false;
    const html='<!doctype html><p>made by the page</p><script>parent.postMessage("blob-ran-inline","*")<\/script><img src="data:," onerror="parent.postMessage(&quot;blob-ran-handler&quot;,&quot;*&quot;)">';
    const address=URL.createObjectURL(new Blob([html],{type:'text/html'})),frame=document.createElement('iframe');
    // The frame's load comes after its script and its image's error would have run; a word the page posts to itself after that load
    // arrives after any message they posted, so once it is heard nothing more can come from the blob document.
    window.addEventListener('message',event=>{
      if(event.data==='blob-settled'){frame.remove();URL.revokeObjectURL(address);resolve({loaded,ran});return}
      if(typeof event.data==='string'&&event.data.startsWith('blob-ran'))ran.push(event.data);
    });
    frame.onload=()=>{loaded=true;window.postMessage('blob-settled','*')};frame.src=address;document.body.append(frame);
    window.postMessage('blob-ran-by-the-page-itself','*');
  })`), { loaded: true, ran: ["blob-ran-by-the-page-itself"] }, "the page hears its own message; nothing came from the blob document");
});

// SYS-15 S-47 (2026-10-23 review of #1018): a page's link channel never navigates the owner document. The settings
// addresses the parent used to click through now open the settings surface in place; a shareable link address that is not
// a settings address changes nothing, and neither path needs a gesture the page does not have.
test("SYS-15 S-47 a page link never navigates the owner document: a settings address opens the settings surface in place", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "cognia");
  const { command, sessionId, evaluate, navigate, waitFor } = browser;
  await navigate(() => command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=cognia` }, sessionId));
  await browser.surfaceReady("cognia"); await child.waitFor("!document.querySelector('[data-cognia-rows]').textContent.includes('正在读取')");
  const opened = "Boolean(document.querySelector('[data-work-surface=settings] [data-model-settings]') || document.querySelector('[data-directory-panel=settings] [data-settings-section=models][aria-current]'))";
  const owner = "({href:location.href,marker:window.__ownerMarker,frames:document.querySelectorAll('iframe[data-plugin-frame]').length,token:Boolean(document.querySelector('meta[name=molis-work-page-session]'))})";
  const page = await child.evaluate<string>("location.href");
  await evaluate("window.__ownerMarker='owner-page';window.__settingsAddresses=[];document.addEventListener('molis-work:open-settings-path',event=>window.__settingsAddresses.push(String(event.detail?.href||'')))");
  const before = await evaluate(owner);
  assert.equal(await evaluate(opened), false, "the settings are not open yet");
  // A scripted click carries no gesture: the page's own settings link suppresses its navigation and reports the address.
  await child.evaluate(`(() => {
    const link = document.createElement("a"); link.setAttribute("href", "/settings/models"); link.textContent = "模型设置";
    document.body.append(link); link.click(); link.remove();
  })()`);
  await waitFor(opened, 10_000);
  assert.deepEqual(await evaluate<string[]>("window.__settingsAddresses"), [`${browser.origin}/settings/models`], "the address reached the shell as a settings request, not as a navigation");
  assert.deepEqual(await evaluate(owner), before, "the owner document did not navigate, reload or lose its frame");
  assert.equal(await evaluate<string>("window.__ownerMarker"), "owner-page", "no full page load happened");
  assert.equal(await child.evaluate<string>("location.href"), page, "the page itself did not follow the link");
  // D0124/D0335: settings hid the originating frame; its later link message is refused before forwarding to the shell.
  await child.evaluate(`molisWorkOpenExternalUrl(${JSON.stringify(`/projects/${browser.projectId}/desk`)})`);
  await child.evaluate("new Promise(resolve=>setTimeout(resolve,100))");
  assert.deepEqual(await evaluate<string[]>("window.__settingsAddresses"), [`${browser.origin}/settings/models`], "the hidden frame cannot forward a second link");
  assert.deepEqual(await evaluate(owner), before, "a host address that opens no surface still moves nothing");
});

// S-47 (user decision 2026-11-14): the one address a page link may send the owner document to is another project's bare home.
// The same project with a query, a deeper path of it, or a fragment still changes nothing.
test("WBR-24 S-47 a page link opens another project's home and nothing else of it: a query, a deeper path or a fragment moves nothing", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "cognia");
  const { command, sessionId, evaluate, navigate, waitFor } = browser;
  const other = (await createProject(browser.web, "另一个项目")).project_id, projectId = browser.projectId;
  assert.ok(projectId);
  await navigate(() => command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=cognia` }, sessionId));
  await browser.surfaceReady("cognia"); await child.waitFor("!document.querySelector('[data-cognia-rows]').textContent.includes('正在读取')");
  await evaluate("window.__ownerMarker='owner-page'");
  const follow = (href: string) => child.evaluate(`(() => { const link = document.createElement("a"); link.setAttribute("href", ${JSON.stringify(href)}); document.body.append(link); link.click(); link.remove(); })()`);
  const before = await evaluate<string>("location.href");
  for (const refused of [`/projects/${other}/?openSurface=settings`, `/projects/${other}/desk`, `/projects/${other}/#x`, `/projects/${other}`, `/projects/${projectId}/`, `/projects/%${projectId.charCodeAt(0).toString(16)}${projectId.slice(1)}/`]) {
    await follow(refused);
    await child.evaluate("new Promise(resolve=>setTimeout(resolve,100))");
    assert.deepEqual(await evaluate("[location.href, window.__ownerMarker]"), [before, "owner-page"], `${refused} moved nothing`);
  }
  // The owner document goes away under the page's click: the page's own answer to it may never arrive.
  await navigate(() => follow(`/projects/${other}/`).catch(() => undefined));
  await waitFor(`location.pathname === ${JSON.stringify(`/projects/${other}/`)} && window.__ownerMarker === undefined`, 15_000);
  assert.equal(await evaluate<string>("location.search"), "", "the home, with nothing named in it");
  assert.ok(Date.now() - Number(await evaluate<string>("sessionStorage.getItem('molis-work:page-project-jump')")) < 60_000, "the jump is recorded, so a second one within half a second is refused");
});

test("SYS-15-F1 SYS-15-F2 BLIND-07 desktop search releases only the file selected by a trusted click, then opens its owned copy", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "shelf");
  // The IPC adapter is simulated; the opaque page, trusted picker, authorization and Shelf import are production paths.
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: `if(window===top){
    window.nativeCalls=[];window.__TAURI__={core:{invoke:async(name,input)=>{
      nativeCalls.push({name,input});
      if(name==='shelf_find_files')return[{name:'Selected.txt',path:'/private/source/Selected.txt'}];
      if(name==='platform_read_selected_file')return{name:'Selected.txt',bytes_base64:btoa('ONLY_SELECTED_CONTENT')};
      return null;
    }}};
  }` }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/side/shelf/side` }, browser.sessionId));
  await browser.waitFor("document.querySelector('[data-work-surface=shelf]')?.dataset.uiClientState==='ready'");
  await child.waitFor("document.querySelector('[data-shelf-search]')");
  const search = "[data-shelf-search]";
  await child.evaluate(`document.querySelector('${search}').value='Selected';document.querySelector('${search}').dispatchEvent(new Event('input',{bubbles:true}))`);
  await child.waitFor("document.querySelector('[data-shelf-bar-hint]').textContent.includes('请重新点击')");
  assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='shelf_find_files').length"), 0, "scripted input cannot start a native search without activation");
  const find = async () => {
    await child.click(search);
    await child.evaluate(`document.querySelector('${search}').value='Selected';document.querySelector('${search}').dispatchEvent(new Event('input',{bubbles:true}))`);
    await browser.waitFor("document.querySelector('[data-native-file-choice]')");
  };
  await find();
  assert.equal(await child.evaluate("document.body.textContent.includes('/private/source')"), false, "search paths never enter the child");
  await browser.evaluate("document.querySelector('[data-native-file-browse]').click()");
  assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='platform_choose_file').length"), 0, "BLIND-07: a synthetic click does not open the system file chooser");
  await browser.evaluate("document.querySelector('[data-native-file-choice]').click()");
  assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='platform_read_selected_file').length"), 0, "a synthetic selection does not read bytes");
  await browser.click("[data-native-file-choice]");
  await child.waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('ONLY_SELECTED_CONTENT')");
  assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='platform_read_selected_file').length"), 1);
  const selectedId = await child.evaluate<string>("[...document.querySelectorAll('[data-shelf-item]')].find(row=>row.textContent.includes('Selected.txt')).dataset.shelfItem");
  await child.click(`[data-shelf-item="${selectedId}"] .shelf-name`, 2);
  await child.waitFor("!document.querySelector('[data-shelf-bar-hint]').textContent.includes('拒绝')");
  await browser.waitFor("nativeCalls.some(call=>call.name==='files_open')");
  const opened = await browser.evaluate<{ endpoint: string; pageId: string; paths: string[] }>("nativeCalls.find(call=>call.name==='files_open').input");
  assert.equal(opened.paths.length, 1); assert.ok(!opened.paths[0]!.startsWith("/"), "the shell is given a relative path, never a file path");
  assert.ok(opened.paths[0]!.endsWith("Selected.txt"), opened.paths[0]);
  assert.match(opened.endpoint, /\/api\/host\/plugin-page-files$/); assert.ok(opened.pageId.length >= 8);
  await find(); await browser.click("[data-native-file-cancel]");
  assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='platform_read_selected_file').length"), 1, "cancel imports nothing else");
});


test("SYS-15-U7 S-47 embedded content is host owned, confined to the page and cannot be selected by an arbitrary URL", {timeout:60_000}, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null); if (!browser) return;
  const child = await pluginFrameBrowser(t,browser,"cognia");
  const embedded = await pluginFrameBrowser(t,browser,"pages",'iframe[data-plugin-embedded="pages"]');
  const store = openPagesStore(browser.homeDirectory, browser.projectId!);
  const page = (()=>{try{return store.create({title:"Embedded witness",body:{type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"PRIVATE_EMBEDDED_WITNESS"}]}]}})}finally{store.close()}})();
  // Observe only the public host ports that the production plugin factory already receives.
  await pluginFrameInitScript(t, browser, `
    let factories;
    Object.defineProperty(globalThis,'molisWorkbenchPluginFactories',{configurable:true,get:()=>factories,set:value=>{
      factories=new Proxy(value,{set:(target,key,factory)=>{target[key]=host=>{window.publicViewForTest=host.view;return factory(host)};return true}});
    }});
  `);
  await browser.navigate(()=>browser.command("Page.navigate",{url:browser.origin+"/projects/"+browser.projectId+"/?openPlugin=cognia"},browser.sessionId));
  await child.waitFor("window.publicViewForTest && document.querySelector('[data-cognia-rows]')");
  await child.evaluate("window.slot=document.body.appendChild(document.createElement('div'));slot.style.cssText='position:absolute;left:-40px;top:-20px;width:2000px;height:1600px';");
  for(const surface of ["https://example.invalid/", "../settings", "cognia", "unavailable-surface"]){
    const rejected = await child.evaluate(`publicViewForTest.embed(slot,{surface:${JSON.stringify(surface)},itemId:'x'}).ready.then(()=>false,()=>true)`);
    assert.equal(rejected,true,surface);
    assert.equal(await browser.evaluate("document.querySelectorAll('iframe[data-plugin-embedded]').length"),0);
  }
  await child.evaluate(`window.openEmbed=publicViewForTest.embed(slot,{surface:'pages',itemId:${JSON.stringify(page.id)},title:'Embedded witness'});openEmbed.ready`);
  await embedded.waitFor("document.querySelector('.ProseMirror')?.textContent.includes('PRIVATE_EMBEDDED_WITNESS')");
  await browser.waitFor("document.querySelector('iframe[data-plugin-embedded]')?.parentElement.getBoundingClientRect().width>100");
  assert.equal(await child.evaluate("document.body.textContent.includes('PRIVATE_EMBEDDED_WITNESS')"),false);
  assert.equal(await child.evaluate("(()=>{try{return Boolean(parent.document.querySelector('[data-plugin-embedded]').contentDocument)}catch(error){return error.name}})()"),"SecurityError");
  const clipped=await browser.evaluate<boolean>(`(()=>{const box=document.querySelector('iframe[data-plugin-embedded]').parentElement.getBoundingClientRect(),root=document.querySelector('[data-work-surface=cognia]').getBoundingClientRect();
    return box.left>=root.left && box.top>=root.top && box.right<=root.right && box.bottom<=root.bottom;})()`);
  assert.equal(clipped,true,"a page cannot place its embedded region over owner controls");
  await child.evaluate("slot.remove()");
  await browser.waitFor("!document.querySelector('iframe[data-plugin-embedded]')");
});

test("D0033-02 S-47 plugin printing reaches the trusted print document without executing supplied HTML", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  await pluginFrameInitScript(t, browser, `
    globalThis.molisWorkbenchPluginFactories = new Proxy({}, { set(target, name, factory) {
      target[name] = host => { globalThis.__printDocument = html => host.printDocument(html); return factory(host); };
      return true;
    } });
  `);
  const child = await pluginFrameBrowser(t, browser, "cognia");
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=cognia` }, browser.sessionId));
  await browser.surfaceReady("cognia"); await child.waitFor("typeof __printDocument === 'function'");
  const requests: string[] = [];
  browser.server.on("request", request => { if (request.url?.includes("d0033-print-probe")) requests.push(request.url); });
  await browser.evaluate(`(() => {
    window.__printCalls = []; window.__printScriptExecuted = false;
    document.addEventListener('load', event => {
      const frame = event.target;
      if (!(frame instanceof HTMLIFrameElement) || !frame.hasAttribute('srcdoc') || frame.getAttribute('aria-hidden') !== 'true') return;
      // Observe the platform print call without opening a native print dialog. No code is injected into the document.
      frame.contentWindow.print = () => window.__printCalls.push({
        sandbox: frame.getAttribute('sandbox'), text: frame.contentDocument.body.textContent,
        scriptRan: !!frame.contentWindow.__printScriptExecuted
      });
    }, true);
  })()`);
  const html = `<h1>Print probe</h1><p>Printable plugin content</p>
    <script>window.__printScriptExecuted=true;parent.__printScriptExecuted=true;parent.__stolenPrintProof=parent.document.querySelector('meta[name=molis-work-page-session]').content;fetch('${browser.origin}/d0033-print-probe-script')</script>
    <meta http-equiv="refresh" content="0;url=${browser.origin}/locale?lang=ja">
    <img src="${browser.origin}/d0033-print-probe-image" onerror="parent.__printScriptExecuted=true">
    <form action="${browser.origin}/d0033-print-probe-form"><button>Submit</button></form>`;
  await child.evaluate(`(()=>{const b=document.createElement('button');b.id='__d0033_print_btn';b.textContent='Print';document.body.append(b);b.addEventListener('click',()=>__printDocument(${JSON.stringify(html)}),{once:true});})()`);
  await child.click("#__d0033_print_btn");
  await browser.waitFor("__printCalls.length === 1");
  const calls = await browser.evaluate<Array<{ sandbox: string; text: string; scriptRan: boolean }>>("__printCalls");
  assert.equal(calls[0]!.sandbox, "allow-same-origin allow-modals");
  assert.match(calls[0]!.text, /Printable plugin content/);
  assert.equal(calls[0]!.scriptRan, false, "inline script did not execute in the same-origin print document");
  assert.deepEqual(await browser.evaluate("({ran:__printScriptExecuted,stolen:typeof __stolenPrintProof})"), { ran: false, stolen: "undefined" }, "print HTML cannot execute a handler or read the parent's session proof");
  assert.deepEqual(requests, [], "supplied HTML cannot send network requests");
  assert.equal(await browser.evaluate("document.querySelector('iframe[data-plugin-frame=cognia]').getAttribute('sandbox')"), "allow-scripts allow-forms", "printing never grants the plugin frame same-origin access");
  assert.equal(await child.evaluate("(()=>{try{return parent.document.title}catch(error){return error.name}})()"), "SecurityError");
  await browser.evaluate("dispatchEvent(new Event('afterprint'))");
  assert.equal(await browser.evaluate("document.querySelectorAll('iframe[aria-hidden=true][srcdoc]').length"), 0, "the print document is released after printing");
});

test("D0033-01 S-47 the real side plugin cannot read either trusted ancestor, its token or IPC and cannot use another owner's bridge", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const ownerFrame = '[data-side-body="plugin:shelf/side"] iframe';
  const child = await pluginFrameBrowser(t, browser, "shelf", ownerFrame);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open',{detail:{tab:'plugin:shelf/side'}}))`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(ownerFrame)})?.contentDocument?.querySelector('[data-work-surface=shelf]')?.dataset.uiClientState==='ready'`);
  await child.waitFor("document.querySelector('[data-shelf-search]')");
  assert.deepEqual(await child.evaluate(`(()=>{
    const read=target=>{try{return Boolean(target.document.querySelector('meta[name=molis-work-page-session]'))}catch(error){return error.name}};
    return {parent:read(parent),top:read(top),token:!!document.querySelector('meta[name=molis-work-page-session]'),native:!!window.__TAURI_INTERNALS__,separate:parent!==top};
  })()`), { parent: "SecurityError", top: "SecurityError", token: false, native: false, separate: true });
  assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(ownerFrame)}).contentDocument.querySelector('iframe[data-plugin-frame=shelf]').getAttribute('sandbox')`), "allow-scripts allow-forms");
  for (const path of ["/api/settings/projects", `/projects/${browser.projectId}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items`, "/projects/another-project/api/platform/shelf/"]) {
    assert.equal(await child.evaluate(`fetch(${JSON.stringify(path)}).then(response=>response.status)`), 403, path);
  }
  assert.equal(await child.evaluate(`fetch(${JSON.stringify(`/projects/${browser.projectId}/api/platform/shelf/`)}).then(response=>response.status)`), 200, "the same isolated bridge still serves the side plugin's own content");
  // The page collapses the side from the layout menu (收起右侧); the side has no close event of its own (07-1 S4b).
  await browser.evaluate("document.body.dataset.sideOpen === 'true' && (document.querySelector('[data-layout-open]').click(), document.querySelector('[data-layout-action=side]').click())");
  await browser.waitFor("document.body.dataset.sideOpen==='false'");
});

test("S-ui-text-page FSS-08 a replacement document before first connection never receives the frame port", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const { command, sessionId, origin, waitFor, evaluate, navigate } = browser;
  // A project's plugin frame (Cognia's): the standalone Home page that framed the test Home plugin went with the Home runtime in batch 109-3.
  const probe = { key: "cognia", frame: 'iframe[data-plugin-frame="cognia"]' };
  const child = await pluginFrameBrowser(t, browser, probe.key);
  const open = (search = "") => navigate(() => command("Page.navigate", { url: `${origin}/projects/${browser.projectId}/?openPlugin=${probe.key}${search}` }, sessionId));
  await open();
  await child.waitFor("document.readyState === 'complete' && Boolean(document.body)", 20_000);
  // The replacement keeps asking to mount with every challenge it can know, each with a fresh port of its own, for as long as it lives;
  // anything the parent sends it, on that port or on its window, is reported.
  const forged = `<!doctype html><title>Replacement frame</title><script>
    const report = detail => parent.postMessage({ type: 'frame-handshake-test', detail }, ${JSON.stringify(origin)});
    addEventListener('message', event => { if (event.ports.length || event.data?.type === 'molis:plugin-connect') report('window-received-config'); });
    const ask = () => {
      const attacker = new MessageChannel(); attacker.port1.onmessage = () => report('forged-port-received-config');
      parent.postMessage({ type: 'molis:plugin-mount', challenge: 'unverified' }, ${JSON.stringify(origin)}, [attacker.port2]);
      parent.postMessage({ type: 'frame-handshake-attempt' }, ${JSON.stringify(origin)});
    };
    ask(); setInterval(ask, 250);
    addEventListener('load', () => report('replacement-loaded'));
  </script>`;
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `if (window===top) {
    window.frameHandshakeTrace=[]; window.frameHandshakeAttempts=0;
    addEventListener('message', event => {
      const frame = document.querySelector(${JSON.stringify(probe.frame)});
      if (event.source!==frame?.contentWindow || event.origin!=='null') return;
      if (event.data?.type==='frame-handshake-test') frameHandshakeTrace.push(event.data.detail);
      if (event.data?.type==='frame-handshake-attempt') frameHandshakeAttempts++;
    });
    const actual = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc');
    Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', { ...actual, set(source) {
      if (this.dataset.pluginFrame !== ${JSON.stringify(probe.key)}) { actual.set.call(this, source); return; }
      this.src = URL.createObjectURL(new Blob([${JSON.stringify(forged)}], {type:'text/html'}));
    } });
  }` }, sessionId);
  await open("&frame-handshake=replaced");
  const root = `document.querySelector(${JSON.stringify(probe.frame)})?.closest('[data-ui-client-state]')`;
  // The parent keeps waiting for the real document (decision 70): past its 10 s it only says the view is still loading, and the replacement,
  // still asking, still gets nothing. The property is the parent's channel staying shut, not the frame being taken away.
  const unanswered = async (rounds: string) => {
    await waitFor("frameHandshakeTrace.includes('replacement-loaded')", 12_000);
    await waitFor(`!!${root}?.querySelector(':scope > [data-ui-client-slow-notice]')`, 30_000);
    const asked = await evaluate<number>("frameHandshakeAttempts");
    await waitFor(`frameHandshakeAttempts >= ${asked + 4}`, 10_000);
    assert.deepEqual(await evaluate("frameHandshakeTrace"), ["replacement-loaded"], `${rounds}: loading at the current frame window is insufficient to receive any config or port`);
    assert.equal(await evaluate(`${root}?.dataset.uiClientState`), "loading", `${rounds}: the view never connected`);
  };
  await unanswered("waiting past the still-loading note");
  // The person's 重新加载 starts a new mount with a new challenge; the replacement that takes its place is refused the same way.
  await evaluate(`${root}.querySelector('[data-ui-client-slow-reload]').click(); frameHandshakeTrace.length = 0; frameHandshakeAttempts = 0`);
  await unanswered("after the person reloads");
});

test("D0124 D0335 S-47 hidden plugin UI cannot navigate or open an object; visible typed requests still work", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  await pluginFrameInitScript(t, browser, `
    let factories;Object.defineProperty(globalThis,'molisWorkbenchPluginFactories',{configurable:true,get:()=>factories,set:value=>{
      factories=new Proxy(value,{set:(target,key,factory)=>{target[key]=host=>{window.uiForTest=host;return factory(host)};return true}});
    }});
  `);
  const child = await pluginFrameBrowser(t, browser, "cognia");
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/" + browser.projectId + "/?openPlugin=cognia" }, browser.sessionId));
  await child.waitFor("window.uiForTest && document.querySelector('[data-cognia-rows]')");
  const state = () => browser.evaluate("JSON.stringify({surface:document.body.dataset.workSurface,panes:[...document.querySelectorAll('[data-tab-pane]')].map(p=>[p.dataset.tabPane,[...p.querySelectorAll('[data-tab-id]')].map(t=>[t.dataset.tabId,t.getAttribute('aria-selected'),t.hasAttribute('data-current')])]),frames:[...document.querySelectorAll('iframe[data-plugin-frame]')].map(f=>f.dataset.pluginFrame)})");
  assert.ok(await browser.evaluate("document.querySelectorAll('[data-tab-pane]').length > 0"), "the actual workspace pane is observed");
  const before = await state();
  // What the frame asks the host page to say out loud: everything either region reads from here on.
  assert.equal(await child.evaluate("document.querySelectorAll('[data-mw-announce]').length"), 0, "the frame keeps no read-out region of its own");
  await browser.evaluate("window.__heard=[];for(const r of document.querySelectorAll('[data-mw-announce]'))new MutationObserver(()=>{if(r.textContent)__heard.push(r.textContent)}).observe(r,{childList:true,characterData:true,subtree:true});true");
  await browser.evaluate("document.querySelector('iframe[data-plugin-frame=cognia]').hidden=true");
  await child.evaluate("uiForTest.view.refreshShell();uiForTest.openPlugin('todo');uiForTest.openItem('todo','fake','Fake');uiForTest.openBeside('todo','fake','Fake');molisAnnounce('hidden line');molisAnnounce('hidden alert',{urgent:true});new Promise(resolve=>setTimeout(resolve,100))");
  assert.equal(await state(), before, "hidden messages do not change the active pane or create item tabs");
  await browser.evaluate("document.querySelector('iframe[data-plugin-frame=cognia]').hidden=false");
  await child.evaluate("molisAnnounce('   ');molisAnnounce('visible line');true");
  await browser.waitFor("__heard.some(line=>line.includes('visible line'))");
  const heard = await browser.evaluate<string[]>("__heard");
  assert.deepEqual(heard.filter(line => line.includes("hidden")), [], "a hidden frame's lines are dropped");
  assert.equal(await child.evaluate("document.querySelectorAll('[data-mw-announce]').length"), 0, "the frame's words were said by the host, not by a region of its own");
  await child.evaluate("uiForTest.openPlugin('todo',{},[]);uiForTest.openItem('todo',{},[]);uiForTest.openItem('todo','fake',{});new Promise(resolve=>setTimeout(resolve,100))");
  assert.equal(await state(), before, "malformed arguments are ignored before the trusted UI is called");
  await child.evaluate("uiForTest.openPlugin('todo')");
  await browser.waitFor("document.querySelector('iframe[data-plugin-frame=todo]')");
  await browser.click('[data-plugin-id=cognia]');
  await browser.waitFor("document.body.dataset.desktopSurface==='cognia'");
  await child.evaluate("uiForTest.openItem('todo','fake',undefined)");
  await browser.waitFor("document.body.dataset.desktopSurface==='todo'");
});

test("D0124 S-47 refresh cooldown survives the document reload", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: "window.__refreshDocument=crypto.randomUUID()" }, browser.sessionId);
  await pluginFrameInitScript(t, browser, `
    window.__refreshDocument=crypto.randomUUID();
    let factories;Object.defineProperty(globalThis,'molisWorkbenchPluginFactories',{configurable:true,get:()=>factories,set:value=>{
      factories=new Proxy(value,{set:(target,key,factory)=>{target[key]=host=>{window.uiForTest=host;return factory(host)};return true}});
    }});
  `);
  const child = await pluginFrameBrowser(t, browser, "cognia");
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=cognia` }, browser.sessionId));
  await child.waitFor("window.uiForTest");
  const before = await browser.evaluate<string>("window.__refreshDocument");
  await browser.navigate(() => child.evaluate("setTimeout(()=>uiForTest.view.refreshShell(),100);true"));
  const fresh = child;
  await fresh.waitFor("window.uiForTest");
  const after = await browser.evaluate<string>("window.__refreshDocument");
  assert.notEqual(after, before, "the first visible request actually reloads the shell");
  const key = await browser.evaluate<string>("Object.keys(sessionStorage).find(key=>key.startsWith('molis-shell-refresh:'))");
  assert.ok(key, "the limiter is retained outside the plugin's storage namespace");
  // Keep this check independent of browser startup speed: the parent time is inside the just-opened cooldown window.
  await browser.evaluate(`sessionStorage.setItem(${JSON.stringify(key)},String(Date.now()))`);
  await fresh.evaluate("uiForTest.view.refreshShell();uiForTest.view.refreshShell();new Promise(resolve=>setTimeout(resolve,150))");
  assert.equal(await browser.evaluate("window.__refreshDocument"), after, "the new document rejects a reload burst too");
});

// D0109 / S-47: use the actual child SDK and parent bridge, but keep the browser's print UI out of this lifecycle check.
test("D0109 S-47 scriptless print frames release on timeout, afterprint and owner disposal", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  await pluginFrameInitScript(t, browser, `
    const factories = {};
    globalThis.molisWorkbenchPluginFactories = new Proxy(factories, { set(target, name, factory) {
      target[name] = host => { globalThis.__printHost = host; return factory(host); }; return true;
    } });
  `);
  const child = await pluginFrameBrowser(t, browser, "cognia");
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const schedule = window.setTimeout;
    window.__printTimeouts = [];
    window.setTimeout = (callback, ms, ...args) => { if (ms === 120000) window.__printTimeouts.push(callback); return schedule(callback, ms, ...args); };
    document.addEventListener('load', event => { const frame = event.target;
      if (frame instanceof HTMLIFrameElement && frame.hasAttribute('srcdoc') && frame.getAttribute('sandbox') === 'allow-same-origin allow-modals') frame.contentWindow.print = () => {};
    }, true);
  })()` }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/" + browser.projectId + "/?openPlugin=cognia" }, browser.sessionId));
  await browser.surfaceReady("cognia");
  await child.waitFor("Boolean(globalThis.__printHost)");
  const frame = "document.querySelector('iframe[sandbox=\"allow-same-origin allow-modals\"]')";
  const print = async () => {
    await child.evaluate("(()=>{let b=document.getElementById('__d0109_print_btn');if(!b){b=document.createElement('button');b.id='__d0109_print_btn';b.textContent='Print';document.body.append(b);b.addEventListener('click',()=>globalThis.__printHost.printDocument('<p>Printable</p><script>parent.__printEscape=true</scr'+'ipt>'));}})()");
    await child.click("#__d0109_print_btn");
    await browser.waitFor(frame + "?.isConnected");
    assert.equal(await browser.evaluate("Boolean(globalThis.__printEscape)"), false);
  };
  await print();
  await browser.evaluate("Object.defineProperty(" + frame + ", 'contentWindow', { get() { throw new DOMException('Opaque print window', 'SecurityError'); } });window.__printTimeouts.at(-1)()");
  assert.equal(await browser.evaluate("!!(" + frame + ")"), false, "a browser that omits afterprint still releases the frame");
  await print();
  await browser.evaluate("window.dispatchEvent(new Event('afterprint'))");
  assert.equal(await browser.evaluate("!!(" + frame + ")"), false);
  await print();
  await browser.evaluate("document.querySelector('[data-work-surface=cognia]').remove()");
  await browser.waitFor("!(" + frame + ")");
  assert.equal(await browser.evaluate("!!(" + frame + ")"), false, "disposing the owner removes its still-pending print frame");
});

test("C-04 D-19 a real workbench paste lets Shelf read the chosen local page through its opaque frame", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null); if (!browser) return;
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? "");
    res.writeHead(203, { "content-type": "text/html" });
    res.end("<title>Company handbook D19</title><article>The handbook contains a full paragraph from the local document server.</article>");
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/handbook`;
  const child = await pluginFrameBrowser(t, browser, "shelf");
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/side/shelf/side` }, browser.sessionId));
  // The menu is server-rendered before the child installs its request client.
  await browser.waitFor("document.querySelector('[data-work-surface=shelf]')?.dataset.uiClientState === 'ready'");
  const route = `/projects/${browser.projectId}/api/platform/shelf/items`;
  const forge = () => child.evaluate<string>(`(async () => {
    const response = await molisWorkRequest(${JSON.stringify(route)}, { method: "POST", as: "response",
      headers: { "x-molis-work-pasted-field": "text" },
      body: { text: ${JSON.stringify(url)}, principal: { kind: "human", entry: "workbench" } } });
    return (await response.json()).code;
  })()`);
  assert.equal(await forge(), "material.source.invalid_url");
  assert.deepEqual(paths, []);
  await child.click("[data-shelf-side-more]");
  await child.click("[data-shelf-paste-clip]");
  const prompt = "[data-page-dialog=prompt]";
  await browser.waitFor(`document.querySelector('${prompt} input') === document.activeElement`);
  assert.equal(await browser.evaluate(`document.querySelector('${prompt} input').value`), "");
  // Route keyboard input back to the workbench after the pointer was used inside the opaque frame.
  await browser.click(prompt + " input");
  // That click gives this side document's window the focus, and the side hands the focus to its plugin frame in the task after
  // (navigation.ts). The field the person clicked keeps it: in the task after that handoff, the text still goes into the field.
  assert.equal(await browser.evaluate(`(dispatchEvent(new Event('focus')), new Promise(resolve => setTimeout(() =>
    resolve(document.hasFocus() && document.activeElement === document.querySelector('${prompt} input')))))`), true);
  await browser.command("Input.insertText", { text: url }, browser.sessionId);
  await browser.click(prompt + " button[type=submit]");
  await child.waitFor("[...document.querySelectorAll('.shelf-name')].some(row => row.textContent.includes('Company handbook D19'))");
  assert.equal(await forge(), "material.source.invalid_url", "a frame cannot replay the workbench paste");
  assert.deepEqual(paths, ["/handbook"]);
});
