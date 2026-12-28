import { pressSideTool } from "./fixtures/workbench-bar.js";
import { SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { molisWorkHostProjectReference, openProjectVersionStores, PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import test from "node:test";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { codeBundle } from "./fixtures/code-package.js";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { GoalProjectApplication, seedBoard } from "./fixtures/goal-application.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { STEADY_MS } from "./fixtures/steady-press.js";

// SYS-15-V2: local media is allowed while independent network, socket and owner-credential access is refused.

test("SYS-15 S-47 real opaque page cannot read owner credentials, bypass its broker or navigate to owner HTML", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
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
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("cognia")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia")); await child.waitFor("document.querySelector('[data-cognia-rows]')");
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
  assert.deepEqual(await browser.evaluate("[pageMessages[0].purpose,pageMessages[0].source.surface]"), ["suggest", builtinPluginUuid("cognia")]);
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
  await browser.waitFor(`!document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]')`);
  assert.deepEqual(responses, [403], "actual opaque-frame navigation is refused before the owner token can be delivered");
  assert.equal(await browser.evaluate("Boolean(document.querySelector('meta[name=molis-work-page-session]'))"), true, "the owner's independent page remains available");
});

// S-extension-host-isolation, C-10: the one nested frame a plugin frame may hold is a `blob:` document the page made itself (a PDF shown in place).
// That document keeps the frame's sandbox and policy: it loads, and no script in it runs, inline or as a handler, so it cannot reach past the page.
test("SEC: C-10 a blob document a plugin page frames itself loads but runs no script of its own", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("cognia")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia")); await child.waitFor("document.querySelector('[data-cognia-rows]')");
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
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
  const { command, sessionId, evaluate, navigate, waitFor } = browser;
  await navigate(() => command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("cognia")}` }, sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia")); await child.waitFor("document.querySelector('[data-cognia=directory]') && !document.querySelector('[data-cognia=directory] .cognia-loading')");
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
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
  const { command, sessionId, evaluate, navigate, waitFor } = browser;
  const other = (await createProject(browser.web, "另一个项目")).project_id, projectId = browser.projectId;
  assert.ok(projectId);
  await navigate(() => command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("cognia")}` }, sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia")); await child.waitFor("document.querySelector('[data-cognia=directory]') && !document.querySelector('[data-cognia=directory] .cognia-loading')");
  await evaluate("window.__ownerMarker='owner-page'");
  const followSynthetic = (href: string) => child.evaluate(`(() => { const link = document.createElement("a"); link.setAttribute("href", ${JSON.stringify(href)}); document.body.append(link); link.click(); link.remove(); })()`);
  const mountLink = (href: string) => child.evaluate(`(() => {
    document.querySelector('[data-wbr24-link]')?.remove();
    const link = document.createElement("a");
    link.setAttribute("data-wbr24-link", "1");
    link.setAttribute("href", ${JSON.stringify(href)});
    link.textContent = "Go";
    link.style.cssText = "position:fixed;left:24px;top:24px;z-index:2147483647;padding:8px 12px;background:#fff;color:#000;";
    document.body.append(link);
  })()`);
  const before = await evaluate<string>("location.href");
  // C-05 / S-47: synthetic click without a trusted user gesture cannot hijack top-level navigation to another project home.
  await followSynthetic(`/projects/${other}/`);
  await child.evaluate("new Promise(resolve=>setTimeout(resolve,100))");
  assert.deepEqual(await evaluate("[location.href, window.__ownerMarker]"), [before, "owner-page"], "synthetic cross-project link moved nothing");
  for (const refused of [`/projects/${other}/?openSurface=settings`, `/projects/${other}/desk`, `/projects/${other}/#x`, `/projects/${other}`, `/projects/${projectId}/`, `/projects/%${projectId.charCodeAt(0).toString(16)}${projectId.slice(1)}/`]) {
    await mountLink(refused);
    await child.click("[data-wbr24-link]");
    await child.evaluate("new Promise(resolve=>setTimeout(resolve,100))");
    assert.deepEqual(await evaluate("[location.href, window.__ownerMarker]"), [before, "owner-page"], `${refused} moved nothing`);
  }
  // The owner document goes away under a real user click: the page's own answer to it may never arrive.
  await mountLink(`/projects/${other}/`);
  await navigate(() => child.click("[data-wbr24-link]").catch(() => undefined));
  await waitFor(`location.pathname === ${JSON.stringify(`/projects/${other}/`)} && window.__ownerMarker === undefined`, 15_000);
  assert.equal(await evaluate<string>("location.search"), "", "the home, with nothing named in it");
  assert.ok(Date.now() - Number(await evaluate<string>("sessionStorage.getItem('molis-work:page-project-jump')")) < 60_000, "the jump is recorded, so a second one within half a second is refused");
});

test("SYS-15-F1 SYS-15-F2 BLIND-07 desktop search releases only the file selected by a trusted click, then opens its owned copy", { timeout: 60_000 }, async t => {
  // Shelf is a Host surface (#3017). Exercise its real picker in a project with no optional plugins.
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const child = await pluginFrameBrowser(t, browser, SHELF_PLUGIN_ID);
  // The IPC adapter is simulated; the opaque page, trusted picker, authorization and Shelf import are production paths.
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: `if(window===top){
    window.nativeCalls=[];window.__TAURI__={core:{invoke:async(name,input)=>{
      nativeCalls.push({name,input});
      if(name==='shelf_find_files')return[{name:'Selected.txt',path:'/private/source/Selected.txt'}];
      if(name==='platform_read_selected_file')return{name:'Selected.txt',bytes_base64:btoa('ONLY_SELECTED_CONTENT')};
      return null;
    }}};
  }` }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/side/${SHELF_PLUGIN_ID}/side` }, browser.sessionId));
  await browser.waitFor(`document.querySelector('[data-work-surface="${SHELF_PLUGIN_ID}"]')?.dataset.uiClientState==='ready'`);
  await child.waitFor("document.querySelector('[data-shelf-search]')");
  const search = "[data-shelf-search]";
  await child.evaluate(`document.querySelector('${search}').value='Selected';document.querySelector('${search}').dispatchEvent(new Event('input',{bubbles:true}))`);
  await child.waitFor("document.querySelector('[data-shelf-bar-hint]').textContent.includes('请重新点击')");
  assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='shelf_find_files').length"), 0, "scripted input cannot start a native search without activation");
  const query = "Selected  file search phrase ".repeat(10) + "tail";
  const find = async (term = query) => {
    await child.click(search);
    await child.evaluate(`document.querySelector('${search}').value=${JSON.stringify(term)};document.querySelector('${search}').dispatchEvent(new Event('input',{bubbles:true}))`);
    await browser.waitFor("document.querySelector('[data-native-file-choice]')");
  };
  await find();
  assert.equal(await browser.evaluate("nativeCalls.find(call=>call.name==='shelf_find_files').input.query"), query);
  assert.equal(await child.evaluate("document.body.textContent.includes('/private/source')"), false, "search paths never enter the child");
  await browser.evaluate("document.querySelector('[data-native-file-browse]').click()");
  assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='platform_choose_file').length"), 0, "BLIND-07: a synthetic click does not open the system file chooser");
  await browser.evaluate("document.querySelector('[data-native-file-choice]').click()");
  assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='platform_read_selected_file').length"), 0, "a synthetic selection does not read bytes");
  for (const term of ["山", "🌱"]) {
    await browser.click("[data-native-file-cancel]");
    await browser.waitFor("!document.querySelector('[data-native-file-picker]')");
    await find(term);
    assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='shelf_find_files').at(-1).input.query"), term);
  }
  // The page brings the list up when it likes: a press as it comes up is not one on a name the person has read.
  await browser.click("[data-native-file-cancel]"); await browser.waitFor("!document.querySelector('[data-native-file-picker]')");
  await browser.evaluate(`void (() => { window.landed = 0; addEventListener("pointerdown", event => { if (event.target.closest("[data-native-file-choice]")) landed++; }, true);
    new MutationObserver((_, watch) => { if (document.querySelector("[data-native-file-choice]")) { watch.disconnect(); window.pickerAt = performance.timeOrigin + performance.now(); } }).observe(document.body, { childList: true }); })()`);
  await find();
  // Until the browser has drawn the list, a press there still goes to the page under it, which is a process of its own. However late it lands, it was made as the list came up.
  const timestamp = (await browser.evaluate<number>("pickerAt") + STEADY_MS / 10) / 1000;
  for (let tries = 0; tries < 50 && !await browser.evaluate<number>("landed"); tries++) {
    const name = await browser.evaluate<{ x: number; y: number }>("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { const box = document.querySelector('[data-native-file-choice]').getBoundingClientRect(); resolve({ x: box.x + box.width / 2, y: box.y + box.height / 2 }); })))");
    await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...name, button: "left", clickCount: 1, timestamp }, browser.sessionId);
    await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...name, button: "left", clickCount: 1 }, browser.sessionId);
  }
  assert.equal(await browser.evaluate("landed"), 1, "one press reached the name in the list");
  await browser.waitFor("document.querySelector('[data-native-file-picker] [role=status]').textContent === '位置刚发生变化，请重新点击。'");
  assert.equal(await browser.evaluate("nativeCalls.filter(call=>call.name==='platform_read_selected_file').length"), 0, "a press just as the list comes up does not read bytes");
  const refusedAt = await browser.evaluate<number>("performance.now()");
  await browser.waitFor(`performance.now() > ${refusedAt} + ${STEADY_MS + 100}`);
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
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const child = await pluginFrameBrowser(t,browser,builtinPluginUuid("cognia"));
  const target = `[data-plugin-embedded="${builtinPluginUuid("pages")}"] > [data-surface-host] > iframe[data-plugin-frame="${builtinPluginUuid("pages")}"]`;
  const embedded = await pluginFrameBrowser(t,browser,builtinPluginUuid("pages"),undefined,target);
  const store = openPagesStore(browser.homeDirectory, browser.projectId!);
  const page = (()=>{try{return store.create({title:"Embedded witness",body:{type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"PRIVATE_EMBEDDED_WITNESS"}]}]}})}finally{store.close()}})();
  // Observe only the public host ports that the production plugin factory already receives.
  browser.observePageClient(builtinPluginUuid("cognia"), "window.publicViewForTest = host.view;");
  await browser.navigate(()=>browser.command("Page.navigate",{url:browser.origin+"/projects/"+browser.projectId+`/?openPlugin=${builtinPluginUuid("cognia")}`},browser.sessionId));
  await child.waitFor("window.publicViewForTest && document.querySelector('[data-cognia-rows]')");
  await child.evaluate("window.slot=document.body.appendChild(document.createElement('div'));slot.style.cssText='position:absolute;left:-40px;top:-20px;width:2000px;height:1600px';");
  for(const surface of ["https://example.invalid/", "../settings", builtinPluginUuid("cognia"), "unavailable-surface"]){
    const rejected = await child.evaluate(`publicViewForTest.embed(slot,{surface:${JSON.stringify(surface)},itemId:'x'}).ready.then(()=>false,()=>true)`);
    assert.equal(rejected,true,surface);
    assert.equal(await browser.evaluate("document.querySelectorAll('[data-plugin-embedded]').length"),0);
  }
  await child.evaluate(`window.openEmbed=publicViewForTest.embed(slot,{surface:'${builtinPluginUuid("pages")}',itemId:${JSON.stringify(page.id)},title:'Embedded witness'});openEmbed.ready`);
  await embedded.waitFor("document.querySelector('.ProseMirror')?.textContent.includes('PRIVATE_EMBEDDED_WITNESS')");
  await browser.waitFor("document.querySelector('[data-plugin-embedded]')?.getBoundingClientRect().width>100");
  assert.equal(await browser.evaluate(`document.querySelector('${target}').getAttribute("sandbox")`), "allow-scripts allow-forms");
  assert.equal(await child.evaluate("document.body.textContent.includes('PRIVATE_EMBEDDED_WITNESS')"),false);
  assert.equal(await child.evaluate(`(()=>{try{return Boolean(parent.document.querySelector('${target}').contentDocument)}catch(error){return error.name}})()`),"SecurityError");
  const clipped=await browser.evaluate<boolean>(`(()=>{const box=document.querySelector('[data-plugin-embedded]'),clip=box.getBoundingClientRect(),root=document.querySelector('[data-work-surface="${builtinPluginUuid("cognia")}"]').getBoundingClientRect();
    return getComputedStyle(box).overflow === "hidden" && clip.left>=root.left && clip.top>=root.top && clip.right<=root.right && clip.bottom<=root.bottom;})()`);
  assert.equal(clipped,true,"a page cannot place its embedded region over owner controls");
  await child.evaluate("slot.remove()");
  await browser.waitFor("!document.querySelector('[data-plugin-embedded]')");
});

test("D0033-02 S-47 plugin printing reaches the trusted print document without executing supplied HTML", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  browser.observePageClient(builtinPluginUuid("cognia"), "globalThis.__printDocument = html => host.printDocument(html);");
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("cognia")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia")); await child.waitFor("typeof __printDocument === 'function'");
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
  assert.equal(await browser.evaluate(`document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]').getAttribute('sandbox')`), "allow-scripts allow-forms", "printing never grants the plugin frame same-origin access");
  assert.equal(await child.evaluate("(()=>{try{return parent.document.title}catch(error){return error.name}})()"), "SecurityError");
  await browser.evaluate("dispatchEvent(new Event('afterprint'))");
  assert.equal(await browser.evaluate("document.querySelectorAll('iframe[aria-hidden=true][srcdoc]').length"), 0, "the print document is released after printing");
});

test("D0033-01 S-47 the real side plugin cannot read either trusted ancestor, its token or IPC and cannot use another owner's bridge", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const ownerFrame = `[data-side-body="plugin:${SHELF_PLUGIN_ID}/side"] iframe`;
  const child = await pluginFrameBrowser(t, browser, SHELF_PLUGIN_ID, ownerFrame);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await pressSideTool(browser, `plugin:${SHELF_PLUGIN_ID}/side`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(ownerFrame)})?.contentDocument?.querySelector('[data-work-surface="${SHELF_PLUGIN_ID}"]')?.dataset.uiClientState==='ready'`);
  await child.waitFor("document.querySelector('[data-shelf-search]')");
  assert.deepEqual(await child.evaluate(`(()=>{
    const read=target=>{try{return Boolean(target.document.querySelector('meta[name=molis-work-page-session]'))}catch(error){return error.name}};
    return {parent:read(parent),top:read(top),token:!!document.querySelector('meta[name=molis-work-page-session]'),native:!!window.__TAURI_INTERNALS__,separate:parent!==top};
  })()`), { parent: "SecurityError", top: "SecurityError", token: false, native: false, separate: true });
  assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(ownerFrame)}).contentDocument.querySelector('iframe[data-plugin-frame="${SHELF_PLUGIN_ID}"]').getAttribute('sandbox')`), "allow-scripts allow-forms");
  for (const path of ["/api/settings/projects", `/projects/${browser.projectId}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items`, "/projects/another-project/api/platform/shelf/"]) {
    assert.equal(await child.evaluate(`fetch(${JSON.stringify(path)}).then(response=>response.status)`), 403, path);
  }
  assert.equal(await child.evaluate(`fetch(${JSON.stringify(`/projects/${browser.projectId}/api/platform/shelf/`)}).then(response=>response.status)`), 200, "the same isolated bridge still serves the side plugin's own content");
  await browser.click(`[data-side-block="plugin:${SHELF_PLUGIN_ID}/side"] [data-side-close]`);
  await browser.waitFor("document.body.dataset.sideOpen==='false'");
});

test("S-ui-text-page FSS-08 a replacement document before first connection never receives the frame port", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const { command, sessionId, origin, waitFor, evaluate, navigate } = browser;
  // A project's plugin frame (Cognia's): the standalone Home page that framed the test Home plugin went with the Home runtime in batch 109-3.
  const probe = { key: builtinPluginUuid("cognia"), frame: `iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]` };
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
  // A5: enable both participants so the visible frame can navigate to the same real target the hidden frame is denied.
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, requireChrome: true, projectPlugins: ["cognia", "todo"] });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  browser.observePageClient(builtinPluginUuid("cognia"), "window.uiForTest = host;");
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/" + browser.projectId + `/?openPlugin=${builtinPluginUuid("cognia")}` }, browser.sessionId));
  await child.waitFor("window.uiForTest && document.querySelector('[data-cognia-rows]')");
  const state = () => browser.evaluate("JSON.stringify({surface:document.body.dataset.workSurface,panes:[...document.querySelectorAll('[data-tab-pane]')].map(p=>[p.dataset.tabPane,[...p.querySelectorAll('[data-tab-id]')].map(t=>[t.dataset.tabId,t.getAttribute('aria-selected'),t.hasAttribute('data-current')])]),frames:[...document.querySelectorAll('iframe[data-plugin-frame]')].map(f=>f.dataset.pluginFrame)})");
  assert.ok(await browser.evaluate("document.querySelectorAll('[data-tab-pane]').length > 0"), "the actual workspace pane is observed");
  const before = await state();
  // What the frame asks the host page to say out loud: everything either region reads from here on.
  assert.equal(await child.evaluate("document.querySelectorAll('[data-mw-announce]').length"), 0, "the frame keeps no read-out region of its own");
  await browser.evaluate("window.__heard=[];for(const r of document.querySelectorAll('[data-mw-announce]'))new MutationObserver(()=>{if(r.textContent)__heard.push(r.textContent)}).observe(r,{childList:true,characterData:true,subtree:true});true");
  await browser.evaluate(`document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]').hidden=true`);
  assert.equal(await child.evaluate("typeof uiForTest.view.refreshShell"), "undefined", "D10: refreshShell is removed from UiPageView");
  await child.evaluate(`uiForTest.openPlugin('${builtinPluginUuid("todo")}');uiForTest.openItem('${builtinPluginUuid("todo")}','fake','Fake');uiForTest.openBeside('${builtinPluginUuid("todo")}','fake','Fake');molisAnnounce('hidden line');molisAnnounce('hidden alert',{urgent:true});new Promise(resolve=>setTimeout(resolve,100))`);
  assert.equal(await state(), before, "hidden messages do not change the active pane or create item tabs");
  await browser.evaluate(`document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]').hidden=false`);
  await child.evaluate("molisAnnounce('   ');molisAnnounce('visible line');true");
  await browser.waitFor("__heard.some(line=>line.includes('visible line'))");
  const heard = await browser.evaluate<string[]>("__heard");
  assert.deepEqual(heard.filter(line => line.includes("hidden")), [], "a hidden frame's lines are dropped");
  assert.equal(await child.evaluate("document.querySelectorAll('[data-mw-announce]').length"), 0, "the frame's words were said by the host, not by a region of its own");
  await child.evaluate(`uiForTest.openPlugin('${builtinPluginUuid("todo")}',{},[]);uiForTest.openItem('${builtinPluginUuid("todo")}',{},[]);uiForTest.openItem('${builtinPluginUuid("todo")}','fake',{});new Promise(resolve=>setTimeout(resolve,100))`);
  assert.equal(await state(), before, "malformed arguments are ignored before the trusted UI is called");
  await child.evaluate(`uiForTest.openPlugin('${builtinPluginUuid("todo")}')`);
  await browser.waitFor(`document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("todo")}"]')`);
  await browser.click(`[data-work-surface-open="${builtinPluginUuid("cognia")}"]`);
  await browser.waitFor(`document.body.dataset.desktopSurface==='${builtinPluginUuid("cognia")}'`);
  await child.evaluate(`uiForTest.openItem('${builtinPluginUuid("todo")}','fake',undefined)`);
  await browser.waitFor(`document.body.dataset.desktopSurface==='${builtinPluginUuid("todo")}'`);
});

// D0109 / S-47: use the actual child SDK and parent bridge, but keep the browser's print UI out of this lifecycle check.
test("D0109 S-47 scriptless print frames release on timeout, afterprint and owner disposal", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  browser.observePageClient(builtinPluginUuid("cognia"), "globalThis.__printHost = host;");
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const schedule = window.setTimeout;
    window.__printTimeouts = [];
    window.setTimeout = (callback, ms, ...args) => { if (ms === 120000) window.__printTimeouts.push(callback); return schedule(callback, ms, ...args); };
    document.addEventListener('load', event => { const frame = event.target;
      if (frame instanceof HTMLIFrameElement && frame.hasAttribute('srcdoc') && frame.getAttribute('sandbox') === 'allow-same-origin allow-modals') frame.contentWindow.print = () => {};
    }, true);
  })()` }, browser.sessionId);
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/" + browser.projectId + `/?openPlugin=${builtinPluginUuid("cognia")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia"));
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
  await browser.evaluate(`document.querySelector('[data-work-surface="${builtinPluginUuid("cognia")}"]').remove()`);
  await browser.waitFor("!(" + frame + ")");
  assert.equal(await browser.evaluate("!!(" + frame + ")"), false, "disposing the owner removes its still-pending print frame");
});

test("C-04 D-19 a real workbench paste lets Shelf read the chosen local page through its opaque frame", async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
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
  const child = await pluginFrameBrowser(t, browser, SHELF_PLUGIN_ID);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/side/${SHELF_PLUGIN_ID}/side` }, browser.sessionId));
  // The menu is server-rendered before the child installs its request client.
  await browser.waitFor(`document.querySelector('[data-work-surface="${SHELF_PLUGIN_ID}"]')?.dataset.uiClientState === 'ready'`);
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
  await browser.waitFor(`document.querySelector('${prompt} textarea') === document.activeElement`);
  assert.equal(await browser.evaluate(`document.querySelector('${prompt} textarea').value`), "");
  // Route keyboard input back to the workbench after the pointer was used inside the opaque frame.
  await browser.click(prompt + " textarea");
  // That click gives this side document's window the focus, and the side hands the focus to its plugin frame in the task after
  // (navigation.ts). The field the person clicked keeps it: in the task after that handoff, the text still goes into the field.
  assert.equal(await browser.evaluate(`(dispatchEvent(new Event('focus')), new Promise(resolve => setTimeout(() =>
    resolve(document.hasFocus() && document.activeElement === document.querySelector('${prompt} textarea')))))`), true);
  const mixed = url + "\nEditorial notes";
  await browser.command("Input.insertText", { text: mixed }, browser.sessionId);
  assert.equal(await browser.evaluate(`document.querySelector('${prompt} textarea').value`), mixed);
  await browser.evaluate(`document.querySelector('${prompt} textarea').select()`);
  await browser.command("Input.insertText", { text: url }, browser.sessionId);
  await browser.click(prompt + " button[type=submit]");
  await child.waitFor("[...document.querySelectorAll('.shelf-name')].some(row => row.textContent.includes('Company handbook D19'))");
  assert.equal(await forge(), "material.source.invalid_url", "a frame cannot replay the workbench paste");
  assert.deepEqual(paths, ["/handbook"]);
});

// Only data from the selected owner crosses the port. A page cannot select a shell URL as its data source.
test("SEC: C-01 C-02 C-10 S-47 a page read returns neither molis-work-page-session nor sibling plugin surfaces", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  browser.observePageClient(builtinPluginUuid("goals"), "globalThis.__secHost = host;");
  const goals = await pluginFrameBrowser(t, browser, builtinPluginUuid("goals"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("goals")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("goals"));
  await goals.waitFor("Boolean(globalThis.__secHost?.view?.readData)");

  const liveProof = await browser.evaluate<string>("document.querySelector('meta[name=\"molis-work-page-session\"]')?.content || ''");
  assert.ok(liveProof.length > 8, "parent shell holds a live page-session proof");
  const siblingSurfaces = await browser.evaluate<string[]>(`[...document.querySelectorAll('[data-work-surface]')].map(el => el.getAttribute('data-work-surface')).filter(id => id && id !== '${builtinPluginUuid("goals")}')`);
  assert.ok(siblingSurfaces.length > 0, "project shell embeds sibling plugin surfaces alongside Goals");

  const root = `/projects/${browser.projectId}/`;
  const refusals: [string, number][] = [];
  browser.server.on("request", (request, response) => {
    const url = new URL(request.url!, browser.origin);
    const path = url.searchParams.get("path");
    if (path !== null && url.pathname === root + "api/stage/" + builtinPluginUuid("goals"))
      response.once("finish", () => refusals.push([path, response.statusCode]));
  });
  for (const path of [root, root + "settings"]) {
    const refused = await goals.evaluate<boolean>(`globalThis.__secHost.view.readData({ input: { path: ${JSON.stringify(path)} } })
      .then(() => false, () => true)`);
    assert.equal(refused, true, path);
  }
  assert.deepEqual(refusals, [[root, 400], [root + "settings", 400]], "the owner rejects each undeclared input");
  const page = await goals.evaluate<{ data: { selection: string } }>(`globalThis.__secHost.view.readData({ input: { collection: "archive" } })`);
  // Check the original keys and values. JSON serialization escapes the quotes in surface attributes.
  const pageText = (value: unknown): string => value && typeof value === "object"
    ? Object.entries(value).map(([key, item]) => key + "\n" + pageText(item)).join("\n")
    : String(value);
  const marker = `data-work-surface="${siblingSurfaces[0]}"`;
  assert.ok(pageText({ data: [{ body: `<section ${marker}></section>` }] }).includes(marker));
  const result = { selection: page.data.selection, text: pageText(page) };
  assert.equal(result.selection, "archive", "a permitted read returns the owner's actual archive");
  assert.equal(result.text.includes("molis-work-page-session"), false, "shell session meta tag never enters child frame");
  assert.equal(result.text.includes(liveProof), false, "live parent session proof never enters child frame");
  for (const sibling of siblingSurfaces) {
    assert.equal(result.text.includes(`data-work-surface="${sibling}"`), false, `sibling surface ${sibling} never enters child frame`);
  }
});

// Gate 1 · C-08/C-10/S-17/S-47: `projectReview` requires active frame focus + fresh user activation on both `request`
// and `decide`, restricts `action.provider_id` to the calling plugin, rejects forged tokens, and consumes tokens once decided.
test("SEC: C-08 C-10 S-17 S-47 projectReview refuses cross-plugin provider_id, unfocused/no-gesture frames, forged tokens and replays", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const projectId = browser.projectId!;
  const goalsUuid = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
  const goalsApp = new GoalProjectApplication(browser.store);
  const proposal = goalsApp.goalTreeSubmission.submitGoalTreeProposal({
    project_id: projectId, actor_id: "security-test-planner", root_goal_id: "CORE",
    summary: "验证 projectReview 边界", idempotency_key: "sec-project-review-proposal",
    items: [{
      item_id: "sec-review-child", kind: "goal", operation: "create",
      payload: { goal_id: "sec-review-child", title: "受保护的审批子目标", outcome: "仅在获焦点并由用户点击时写入" },
      source_refs: ["conversation://sec-review"], reason: "测试边界", confidence: 1,
    }],
  }).proposal;
  const proposalDraft = {
    proposal_id: proposal.proposal_id, reason: "", idempotency_key: "sec-review-apply-1",
    observed_version: String(proposal.version), confirm_all_pending: true,
  };
  const ownAction = { capability_id: "goals.tree.decide", provider_id: goalsUuid };

  browser.observePageClient(builtinPluginUuid("goals"), "globalThis.__reviewHost = host;");
  const goals = await pluginFrameBrowser(t, browser, builtinPluginUuid("goals"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("goals")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("goals"));
  await goals.waitFor("Boolean(globalThis.__reviewHost?.projectReview)");
  const reviewVersion = await goals.evaluate<string>(`document.querySelector('[data-goal-tree-proposal-id=${JSON.stringify(proposal.proposal_id)}]')?.dataset.reviewVersion || ''`);
  assert.ok(reviewVersion.length > 0, "rendered proposal form exposes its reviewVersion");
  proposalDraft.observed_version = reviewVersion;

  // 1. No user activation / unfocused frame -> 403
  const noGesture = await goals.evaluate<{ status?: number; message: string }>(`globalThis.__reviewHost.projectReview.request({ action: ${JSON.stringify(ownAction)}, request_id: 'no-gesture', draft: ${JSON.stringify(proposalDraft)} }).then(() => ({ message: 'allowed' }), error => ({ status: error.status, message: error.message }))`);
  assert.equal(noGesture.status, 403, "unfocused / no-gesture request is refused");

  // 2. Parent shell click activates navigator.userActivation while iframe is NOT document.activeElement -> still 403
  await browser.evaluate(`(() => {
    const btn = document.createElement('button');
    btn.id = '__sec_shell_focus_btn';
    btn.textContent = 'Shell focus';
    btn.style.cssText = 'position:fixed;bottom:8px;right:8px;z-index:99999';
    document.body.append(btn);
  })()`);
  await browser.click("#__sec_shell_focus_btn");
  assert.deepEqual(
    await browser.evaluate(`({ active: navigator.userActivation.isActive, frameFocused: document.activeElement === document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("goals")}"]') })`),
    { active: true, frameFocused: false },
    "shell holds userActivation while Goals iframe is NOT focused",
  );
  const unfocused = await goals.evaluate<{ status?: number; message: string }>(`globalThis.__reviewHost.projectReview.request({ action: ${JSON.stringify(ownAction)}, request_id: 'unfocused', draft: ${JSON.stringify(proposalDraft)} }).then(() => ({ message: 'allowed' }), error => ({ status: error.status, message: error.message }))`);
  assert.equal(unfocused.status, 403, "unfocused visible frame is refused even when shell has userActivation");

  // Helper button inside Goals iframe so real CDP clicks give genuine focus + userActivation.
  await goals.evaluate(`(() => {
    const button = document.createElement('button');
    button.id = '__sec_review_btn';
    button.textContent = 'Run review check';
    button.style.cssText = 'position:fixed;top:8px;left:8px;z-index:99999';
    button.addEventListener('click', () => { globalThis.__secReviewPromise = globalThis.__secReviewFn(); });
    document.body.append(button);
  })()`);
  const runFocused = async <T>(fnSource: string): Promise<T> => {
    await goals.evaluate(`globalThis.__secReviewFn = async () => (${fnSource}); globalThis.__secReviewPromise = null;`);
    await goals.click("#__sec_review_btn");
    return await goals.evaluate<T>("globalThis.__secReviewPromise");
  };

  // 3. Cross-plugin provider_id -> 400
  const crossPlugin = await runFocused<{ status?: number; message: string }>(
    `globalThis.__reviewHost.projectReview.request({ action: { capability_id: 'io.molis.work.todo.delete-item', version: 1, provider_id: 'e09bb1cc-e709-492a-a1f8-b27ed89514c8' }, request_id: 'cross-plugin', draft: {} }).then(() => ({ message: 'allowed' }), error => ({ status: error.status, message: error.message }))`,
  );
  assert.equal(crossPlugin.status, 400, "cross-plugin provider_id is refused");

  // 4. Forged reference_token -> 400
  const forged = await runFocused<{ status?: number; message: string }>(
    `globalThis.__reviewHost.projectReview.decide({ reference_token: 'forged-token', choice_id: 'apply', request_key: 'forged-key' }).then(() => ({ message: 'allowed' }), error => ({ status: error.status, message: error.message }))`,
  );
  assert.equal(forged.status, 400, "forged reference_token is refused");

  // 5. Focused request mints opaque reference_token (without leaking raw reference); unfocused decide is refused (403);
  //    focused decide succeeds; replaying the consumed reference_token is refused (400).
  const minted = await runFocused<{ ok: boolean; status: number; hasReference: boolean; token: string | null }>(
    `globalThis.__reviewHost.projectReview.request({ action: ${JSON.stringify(ownAction)}, request_id: 'sec-review-apply-1', draft: ${JSON.stringify(proposalDraft)} }).then(res => ({ ok: res.ok, status: res.status, hasReference: Boolean(res.body && typeof res.body === 'object' && 'reference' in res.body), token: res.body?.reference_token ?? null }))`,
  );
  assert.equal(minted.ok, true);
  assert.equal(minted.hasReference, false, "raw server reference never leaves parent");
  assert.ok(minted.token, "opaque reference_token is returned");

  // Click parent shell so frame loses focus while shell retains userActivation -> decide must be refused with 403
  await browser.click("#__sec_shell_focus_btn");
  assert.deepEqual(
    await browser.evaluate(`({ active: navigator.userActivation.isActive, frameFocused: document.activeElement === document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("goals")}"]') })`),
    { active: true, frameFocused: false },
  );
  const unfocusedDecide = await goals.evaluate<{ status?: number; message: string }>(
    `globalThis.__reviewHost.projectReview.decide({ reference_token: ${JSON.stringify(minted.token)}, choice_id: 'apply', request_key: 'sec-review-apply-1' }).then(() => ({ message: 'allowed' }), error => ({ status: error.status, message: error.message }))`,
  );
  assert.equal(unfocusedDecide.status, 403, "unfocused frame cannot submit decide");

  // Focused decide succeeds and consumes reference_token
  const decided = await runFocused<{ ok: boolean; status: number }>(
    `globalThis.__reviewHost.projectReview.decide({ reference_token: ${JSON.stringify(minted.token)}, choice_id: 'apply', request_key: 'sec-review-apply-1' }).then(res => ({ ok: res.ok, status: res.status }))`,
  );
  assert.equal(decided.ok, true);

  // Replaying the consumed reference_token is refused (400)
  const replayed = await runFocused<{ status?: number; message: string }>(
    `globalThis.__reviewHost.projectReview.decide({ reference_token: ${JSON.stringify(minted.token)}, choice_id: 'apply', request_key: 'sec-review-apply-2' }).then(() => ({ message: 'allowed' }), error => ({ status: error.status, message: error.message }))`,
  );
  assert.equal(replayed.status, 400, "consumed reference_token cannot be replayed");
});

// Gate 1 · C-09/C-10/C-11/S-15/S-47: `frameAssets.readBlock` carries `x-molis-plugin-page` and enforces server-side
// `artifacts:read` manifest+grant checks and live `UnifiedPermissionService` checks on stage object blocks.
test("SEC: C-09 C-10 C-11 S-15 S-47 frameAssets.readBlock enforces artifacts:read and UnifiedPermissionService authorization", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, {
    chrome, requireChrome: true, projectPlugins: ["cognia", "goals", "feed", "inbox"],
  });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const projectId = browser.projectId!;

  // Seed one project artifact version and one Feed item.
  installProducers(browser.store.db, { plugin_id: "44ae035b-b4ac-4d0d-9e1f-54cb341b930f", artifact_types: ["example.note"] });
  // The 成果库 keeps the body in the Home the browser's Host reads (batch 111-3b).
  const { artifact } = await keepLibraryVersion(browser.homeDirectory, openProjectVersionStores(browser.store).artifacts, {
    ...pinnedArtifact("Secret frame artifact", undefined, "1"),
    project_id: projectId, actor_id: "security-test", artifact_id: "sec-artifact", version: 1,
    artifact_type_id: "example.note", schema_version: 1,
    producer: { plugin_id: "44ae035b-b4ac-4d0d-9e1f-54cb341b930f" },
    payload: { text: "Top secret artifact body" }, metadata: {},
  });
  const feed = createLocalFeedApplication(browser.store.db);
  const now = new Date().toISOString();
  const source = feed.sources.upsert({
    project_id: projectId, source_id: "sec-feed-source", kind: "rss", definition_id: "rss", sync_kind: "manual",
    name: "Security feed", description: "", status: "active", enabled: true, item_count: 0, origin: "molis_work",
    config: {}, schedule: { mode: "manual" }, cursor: null, credential_ref: null, account_label: null,
    last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
  });
  const feedItem = feed.ingestItem({
    source, externalId: "sec-feed-item", title: "Feed block title",
    summary: "Feed block summary", body: "Feed block private content", occurredAt: now, attention: false,
  }).item;

  for (const owner of ["cognia", "goals", "inbox"]) {
    browser.observePageClient(builtinPluginUuid(owner), "globalThis.__blockHost = host;");
  }

  // 1. Cognia does NOT declare `artifacts:read`: reading an artifact block via frameAssets.readBlock is refused (403).
  const cognia = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("cognia")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("cognia"));
  await cognia.waitFor("Boolean(globalThis.__blockHost?.frameAssets?.readBlock)");

  const cogniaArtifactRead = await cognia.evaluate<{ ok: boolean; error?: string }>(
    `globalThis.__blockHost.frameAssets.readBlock({ kind: 'artifact', version_uuid: '${artifact.version_uuid}' }).then(() => ({ ok: true }), error => ({ ok: false, error: error.message }))`,
  );
  assert.equal(cogniaArtifactRead.ok, false, "plugin without artifacts:read cannot read artifact frame-block");

  // 2. Goals declares `artifacts:read` (not `feed:read`): artifact reads succeed while granted,
  //    but Feed stage reads are refused under U-01 (external private-account Feed requires explicit `feed:read`),
  //    and denying `service:artifacts:read` in UPS immediately blocks the next artifact read (C-09).
  const goals = await pluginFrameBrowser(t, browser, builtinPluginUuid("goals"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("goals")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("goals"));
  await goals.waitFor("Boolean(globalThis.__blockHost?.frameAssets?.readBlock)");

  const artifactBlock = await goals.evaluate<{ kind: string; version: { version_uuid: string; selected: { artifact_id: string; title: string } } }>(`globalThis.__blockHost.frameAssets.readBlock({ kind: 'artifact', version_uuid: '${artifact.version_uuid}' })`);
  assert.equal(artifactBlock.kind, "artifact");
  assert.equal(artifactBlock.version.version_uuid, artifact.version_uuid);
  assert.equal(artifactBlock.version.selected.artifact_id, "sec-artifact");
  assert.equal(artifactBlock.version.selected.title, "Secret frame artifact");
  assert.equal(JSON.stringify(artifactBlock).includes("Top secret artifact body"), false);

  const goalsFeedStageRead = await goals.evaluate<{ ok: boolean; error?: string }>(
    `globalThis.__blockHost.frameAssets.readBlock({ kind: 'stage', surface: '${builtinPluginUuid("feed")}', objectId: ${JSON.stringify(feedItem.item_id)} }).then(() => ({ ok: true }), error => ({ ok: false, error: error.message }))`,
  );
  assert.equal(goalsFeedStageRead.ok, false, "Goals without explicit feed:read is refused Feed stage block under U-01");

  const goalsUuid = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: projectId };
  const permissions = browser.localHost!.permissions!.service;
  await permissions.recordGrant(me, {
    scope: { kind: "partition", partitionId: projectId },
    subjectKey: pluginSubjectKey(goalsUuid),
    capability: capability.service("artifacts:read"),
    origin: "explicit_grant",
    effect: "deny",
  });

  const revokedArtifactRead = await goals.evaluate<{ ok: boolean; error?: string }>(
    `globalThis.__blockHost.frameAssets.readBlock({ kind: 'artifact', version_uuid: '${artifact.version_uuid}' }).then(() => ({ ok: true }), error => ({ ok: false, error: error.message }))`,
  );
  assert.equal(revokedArtifactRead.ok, false, "revoked artifacts:read immediately blocks artifact frame-block read (C-09)");

  // 3. Inbox explicitly declares `feed:read` (auto-enabled as Feed's companion): Feed stage read succeeds while granted,
  //    and denying `action:feed.items.reader` for Inbox in UPS immediately blocks the next stage read (C-09/C-11).
  const inbox = await pluginFrameBrowser(t, browser, builtinPluginUuid("inbox"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("inbox")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("inbox"));
  await inbox.waitFor("Boolean(globalThis.__blockHost?.frameAssets?.readBlock)");

  const stageBlock = await inbox.evaluate<{ kind: string; reading: { body: string } }>(`globalThis.__blockHost.frameAssets.readBlock({ kind: 'stage', surface: '${builtinPluginUuid("feed")}', objectId: ${JSON.stringify(feedItem.item_id)} })`);
  assert.equal(stageBlock.kind, "stage");
  assert.equal(stageBlock.reading.body, "Feed block private content");
  assert.deepEqual(Object.keys(stageBlock).sort(), ["kind", "reading"]);
  assert.equal("item" in stageBlock.reading, false);

  const inboxUuid = "41df8c2c-f1c7-4cd6-8f20-e59848760bc1";
  await permissions.recordGrant(me, {
    scope: { kind: "partition", partitionId: projectId },
    subjectKey: pluginSubjectKey(inboxUuid),
    capability: capability.action("feed.items.reader"),
    origin: "explicit_grant",
    effect: "deny",
  });

  const revokedStageRead = await inbox.evaluate<{ ok: boolean; error?: string }>(
    `globalThis.__blockHost.frameAssets.readBlock({ kind: 'stage', surface: '${builtinPluginUuid("feed")}', objectId: ${JSON.stringify(feedItem.item_id)} }).then(() => ({ ok: true }), error => ({ ok: false, error: error.message }))`,
  );
  assert.equal(revokedStageRead.ok, false, "denied feed.items.reader immediately blocks stage frame-block read (C-09/C-11)");
});

// Gate 1 · U-01/C-09/C-10/S-15/S-47: `host.frameAssets.list()`, `resolve()` and `drag()` carry `x-molis-plugin-page`
// + `x-molis-work-fragment: frame-assets`, enforce UnifiedPermissionService (including U-01 explicit `feed:read` on
// Feed and Inbox and live C-09 denies), and return only `{ producer, frame_assets }` display projections.
test("SEC: U-01 C-09 C-10 S-15 S-47 host.frameAssets.list and resolve enforce UPS authorization and minimal projection", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, {
    chrome, requireChrome: true, projectPlugins: ["goals", "feed", "inbox"],
  });
  assert.ok(browser, "Chrome is required for security-invariants plugin-pages E2E");
  const projectId = browser.projectId!;
  const feedUuid = builtinPluginUuid("feed");
  const goalsUuid = builtinPluginUuid("goals");
  const inboxUuid = builtinPluginUuid("inbox");

  // Seed one Feed item and one Inbox attention entry so BOTH Feed and Inbox have live frame_assets.
  const feed = createLocalFeedApplication(browser.store.db);
  const now = new Date().toISOString();
  const source = feed.sources.upsert({
    project_id: projectId, source_id: "sec-assets-feed-source", kind: "rss", definition_id: "rss", sync_kind: "manual",
    name: "Private account feed", description: "", status: "active", enabled: true, item_count: 0, origin: "molis_work",
    config: {}, schedule: { mode: "manual" }, cursor: null, credential_ref: null, account_label: null,
    last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
  });
  const feedItem = feed.ingestItem({
    source, externalId: "sec-assets-feed-item", title: "Private account Feed secret title",
    summary: "Private account Feed summary", body: "Private account Feed body", occurredAt: now, attention: false,
  }).item;
  feed.ensureInboxEntryForFeedItem(projectId, feedItem.item_id, "manual");

  // Install a zero-permission external plugin (`permissions: []`) with a stage iframe.
  const zeroPermId = "9d8a597c-2f2e-4f16-a011-7a9944c3185e";
  const zeroBundle = codeBundle(undefined, (files, manifest) => {
    const contribution_id = manifest.plugin_uuid + ".main";
    const descriptor = {
      contribution_id, kind: "primary-page", label: manifest.name, slots: [],
      surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
    };
    manifest.permissions = [];
    manifest.actions = [];
    manifest.ui = { contributions: [contribution_id], views: [{ slot: "stage", view_id: "probe", title: manifest.name, contribution_id }] };
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { views: [{ descriptor: ${JSON.stringify(descriptor)} }], actions: [] }; } };`;
    files[PLUGIN_PACKAGE_FILES.client] = "export default host => { globalThis.__assetsHost = host; host.root.dataset.ready = 'true'; };";
  }, { pluginId: zeroPermId, name: "Zero Perm Probe" });
  const reference = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId });
  const person = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: PLUGIN_INSTALL_PERMISSIONS, project_id: projectId,
    user_action: { source: "management" as const, conversation_ref: "sec-assets:install", message_ref: "sec-assets:confirm" },
  };
  const installClient = browser.localHost!.actionClient(reference);
  const preview = await installClient.invoke(person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: zeroBundle }) as { preview_id: string };
  await installClient.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true });

  for (const owner of [goalsUuid, inboxUuid]) {
    browser.observePageClient(owner, "globalThis.__assetsHost = host;");
  }

  // 1. Goals lacks `feed:read` (U-01): host.frameAssets.list() returns ZERO Feed items and ZERO Inbox items.
  const goals = await pluginFrameBrowser(t, browser, goalsUuid);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${goalsUuid}` }, browser.sessionId));
  await browser.surfaceReady(goalsUuid);
  await goals.waitFor("Boolean(globalThis.__assetsHost?.frameAssets?.list)");

  const goalsListed = await goals.evaluate<Array<{ kind: string; id: string }>>("globalThis.__assetsHost.frameAssets.list()");
  assert.deepEqual(goalsListed.filter(item => item.kind === "feed"), [], "Goals without feed:read gets zero Feed items from frameAssets.list (U-01)");
  assert.deepEqual(goalsListed.filter(item => item.kind === "inbox"), [], "Goals without feed:read gets zero Inbox items from frameAssets.list (U-01)");

  // Plain unfragmented GET /api/stage/<producer> and undeclared frame-assets producers are refused 403 for plugin pages.
  assert.equal(await goals.evaluate<number>(`fetch(${JSON.stringify(`/projects/${projectId}/api/stage/${feedUuid}`)}).then(r => r.status)`), 403,
    "plugin page cannot read raw stage data without frame-assets fragment");
  assert.equal(await goals.evaluate<number>(
    `fetch(${JSON.stringify(`/projects/${projectId}/api/stage/${goalsUuid}`)}, { headers: { "x-molis-work-fragment": "frame-assets" } }).then(r => r.status)`,
  ), 403, "plugin page cannot request frame-assets from a stage that does not declare stage_data.frame_assets");

  // 2. Zero-permission external plugin calling host.frameAssets.list() gets ZERO Feed items and ZERO Inbox items.
  const zeroFrame = await pluginFrameBrowser(t, browser, zeroPermId);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${zeroPermId}` }, browser.sessionId));
  await browser.surfaceReady(zeroPermId);
  await zeroFrame.waitFor("Boolean(globalThis.__assetsHost?.frameAssets?.list)");

  const zeroListed = await zeroFrame.evaluate<Array<{ kind: string; id: string }>>("globalThis.__assetsHost.frameAssets.list()");
  assert.deepEqual(zeroListed.filter(item => item.kind === "feed"), [], "zero-permission plugin gets zero Feed items from frameAssets.list");
  assert.deepEqual(zeroListed.filter(item => item.kind === "inbox"), [], "zero-permission plugin gets zero Inbox items from frameAssets.list");

  // 3. Inbox declares and holds `feed:read`: host.frameAssets.list() lists Feed items using only minimal `{ producer, frame_assets }`
  //    (never full stage `page`/`data`/`snapshot`/`context`), and denying `feed:read` in UPS immediately blocks both `list()` and `resolve()` (C-09).
  await browser.command("Network.enable", {}, browser.sessionId);
  const feedStageRequestIds: string[] = [];
  t.after(browser.on("Network.responseReceived", params => {
    const response = params.response as { url: string; status: number };
    if (response.url.includes(`/projects/${projectId}/api/stage/${feedUuid}?`) && response.status === 200) {
      feedStageRequestIds.push(String(params.requestId));
    }
  }));

  const inbox = await pluginFrameBrowser(t, browser, inboxUuid);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${inboxUuid}` }, browser.sessionId));
  await browser.surfaceReady(inboxUuid);
  await inbox.waitFor("Boolean(globalThis.__assetsHost?.frameAssets?.list)");

  const inboxListed = await inbox.evaluate<Array<{ kind: string; id: string; sourceId?: string; reference: { kind: string; id: string } }>>("globalThis.__assetsHost.frameAssets.list()");
  const feedAsset = inboxListed.find(item => item.kind === "feed" && item.id === feedItem.item_id);
  assert.ok(feedAsset, "authorized plugin declaring feed:read lists Feed frame assets");
  assert.ok(feedStageRequestIds.length > 0, "observed authorized GET /api/stage/<feed> response");
  const { body: rawStageBody } = await browser.command<{ body: string }>(
    "Network.getResponseBody", { requestId: feedStageRequestIds.at(-1)! }, browser.sessionId,
  );
  const parsedStageBody = JSON.parse(rawStageBody) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsedStageBody).sort(), ["frame_assets", "producer"],
    "plugin-page frame-assets stage read returns ONLY { producer, frame_assets } without full stage data or context (C-10/S-47)");
  assert.equal("page" in parsedStageBody || "snapshot" in parsedStageBody || "context" in parsedStageBody, false);

  const resolvedWhileGranted = await inbox.evaluate<{ id: string } | null>(
    `globalThis.__assetsHost.frameAssets.resolve(${JSON.stringify(feedAsset)}).then(asset => asset ?? null)`,
  );
  assert.equal(resolvedWhileGranted?.id, feedItem.item_id, "resolve succeeds while feed:read is granted");

  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: projectId };
  const permissions = browser.localHost!.permissions!.service;
  await permissions.recordGrant(me, {
    scope: { kind: "partition", partitionId: projectId },
    subjectKey: pluginSubjectKey(inboxUuid),
    capability: capability.service("feed:read"),
    origin: "explicit_grant",
    effect: "deny",
  });

  const inboxAfterDeny = await inbox.evaluate<Array<{ kind: string; id: string }>>("globalThis.__assetsHost.frameAssets.list()");
  assert.deepEqual(inboxAfterDeny.filter(item => item.kind === "feed"), [],
    "explicit UPS deny on feed:read immediately yields zero Feed items from frameAssets.list even for a plugin declaring feed:read (C-09)");

  const resolveAfterDeny = await inbox.evaluate<{ ok: boolean; error?: string }>(
    `globalThis.__assetsHost.frameAssets.resolve(${JSON.stringify(feedAsset)}).then(() => ({ ok: true }), error => ({ ok: false, error: error.message }))`,
  );
  assert.equal(resolveAfterDeny.ok, false, "explicit UPS deny on feed:read immediately blocks frameAssets.resolve on previously listed source (C-09)");
});
