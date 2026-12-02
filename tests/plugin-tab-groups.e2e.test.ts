import assert from "node:assert/strict";
import test from "node:test";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { runningPluginPlatform } from "@molis-ai/molis-work-app-local-host";

/** WCAG contrast of every tab title in a group against the tint it sits on, composited over the desk. */
const GROUP_CONTRAST = `(() => {
  const rgb = (c) => { const x = document.createElement("canvas").getContext("2d"); x.fillStyle = c; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (t, b) => [0, 1, 2].map((i) => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
  const lum = (c) => c.slice(0, 3).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const desk = rgb(getComputedStyle(document.body).backgroundColor);
  return [...document.querySelectorAll("[data-titlebar-tabs] .tab-group .tab-item")].map((tab) => {
    let bg = over(rgb(getComputedStyle(tab.closest(".tab-group")).backgroundColor), desk);
    const own = rgb(getComputedStyle(tab).backgroundColor);
    if (own[3]) bg = over(own, bg);
    const a = lum(rgb(getComputedStyle(tab.querySelector(".tab-item-name")).color)), b = lum(bg);
    return { tab: tab.dataset.plugin + "/" + tab.dataset.tabKind, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
  });
})()`;

test("RAC2804 RAC2805 RAC2806: the right Goals page stays readable beside CORE", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, {}, undefined, undefined, true);
  if (!browser) return;
  const { command, sessionId, evaluate, origin, projectId } = browser;
  const paneReads: Array<{ url: string; started: number; finished?: number }> = [];
  const observePane = (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => {
    if (request.method !== "GET" || !request.url?.includes("workbenchPane=")) return;
    const read = { url: request.url, started: Date.now(), finished: undefined as number | undefined }; paneReads.push(read); if (paneReads.length > 12) paneReads.shift();
    response.once("finish", () => { read.finished = Date.now(); });
  };
  browser.server?.on("request", observePane);
  t.after(() => { browser.server?.off("request", observePane); });
  const phases: Array<{ action: string; at: number }> = [];
  const mark = (action: string) => { phases.push({ action, at: Date.now() }); if (phases.length > 12) phases.shift(); };
  const click: typeof browser.click = (selector, options) => { mark('click ' + selector); return browser.click(selector, options); };
  const waitFor: typeof browser.waitFor = (expression, timeout) => { mark('wait ' + expression.slice(0, 180)); return browser.waitFor(expression, timeout); };
  const navigate: typeof browser.navigate = action => { mark('navigate'); return browser.navigate(action); };
  const reloadPage = () => { mark('reload'); return browser.reloadPage(); };
  const frameEvents: unknown[] = [];
  for (const method of ['Page.frameAttached', 'Page.frameDetached', 'Page.frameNavigated']) t.after(browser.on(method, (params, session) => {
    frameEvents.push({ method, session, frame: params.frame, frameId: params.frameId, reason: params.reason });
    if (frameEvents.length > 12) frameEvents.shift();
  }));
  let settled = false;
  t.signal.addEventListener('abort', () => { if (!settled) t.diagnostic('T405 Goals beside CORE aborted ' + JSON.stringify({ phases, frameEvents })); }, { once: true });
  try {
  const coreTitle = "让每项工作都有可信的完成依据";
  const coreOutcome = "用户能看到一项工作何时开始、做出了什么，以及为什么可以算完成";
  const interfacesTitle = "让不同 AI 对话看到同一项目进度";
  const interfacesOutcome = "用户换一个 Runtime 或新开对话后，仍能找到同一个项目的目标、进度和未完成工作";
  const pane = (id: string) => `[data-tab-pane=${JSON.stringify(id)}]`;
  const paneNode = (id: string) => `document.querySelector(${JSON.stringify(pane(id))})`;
  const gesture = async (point: { x: number; y: number }, clicks = 2) => {
    for (let count = 1; count <= clicks; count += 1) for (const type of ["mousePressed", "mouseReleased"] as const) {
      await command("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: count }, sessionId);
    }
  };
  const panePoint = async (id: string, selector: string) => evaluate<{ x: number; y: number }>(`(async () => {
    const p=${paneNode(id)}, row=p?.querySelector(${JSON.stringify(selector)});
    if (!p || !row) throw new Error('Missing visible row in pane: ' + ${JSON.stringify(selector)});
    row.scrollIntoView({block:'nearest',behavior:'instant'});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const r=row.getBoundingClientRect(), x=r.left+Math.min(40,r.width/2), y=r.top+r.height/2;
    const hit=document.elementFromPoint(x,y);
    if (!r.width || !r.height || !row.contains(hit)) throw new Error('Pane pointer target is not visible: ' + ${JSON.stringify(selector)});
    return {x,y};
  })()`);
  await browser.setViewport(1440, 1000);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: "light" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await click('[data-board-view-tab="list"]');
  await waitFor("document.querySelector('.tree-node[data-select-goal=CORE]')?.getClientRects().length > 0");
  await evaluate("window.__t380CoreTrusted = []; document.addEventListener('pointerdown', e => { const row=e.target.closest('[data-select-goal]'); if (row) window.__t380CoreTrusted.push({id:row.dataset.selectGoal,trusted:e.isTrusted}); }, true)");
  const corePoint = await evaluate<{ x: number; y: number }>("(() => { const r=document.querySelector('.tree-node[data-select-goal=CORE]').getBoundingClientRect(); return {x:r.left+Math.min(40,r.width/2),y:r.top+r.height/2}; })()");
  await gesture(corePoint);
  await waitFor("document.querySelector('.tab-item[aria-current][data-item-id=CORE]') && document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE'");
  assert.deepEqual(await evaluate("window.__t380CoreTrusted"), [{ id: "CORE", trusted: true }, { id: "CORE", trusted: true }]);
  await click('[data-layout-open]');
  await click('[data-layout-split="right"]');
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2 && document.querySelectorAll('iframe.tab-content-frame').length === 0");
  const paneIds = await evaluate<string[]>("[...document.querySelectorAll('[data-tab-pane]')].sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left).map(p=>p.dataset.tabPane)");
  const [leftId, rightId] = paneIds;
  await waitFor(`${paneNode(rightId)}?.querySelector('.tab-item[aria-current][data-item-id=CORE]') && ${paneNode(rightId)}?.querySelector('[data-goal-frame-surface]:not([hidden])')?.dataset.frameGoal === 'CORE'`, 15_000);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-title]')?.textContent`), coreTitle);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-outcome]')?.textContent`), coreOutcome);
  assert.equal(await evaluate(`${paneNode(rightId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-title]')?.textContent`), coreTitle);
  assert.equal(await evaluate(`${paneNode(rightId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-outcome]')?.textContent`), coreOutcome);
  const leftCoreTabId = await evaluate<string>(`${paneNode(leftId)}.querySelector('.tab-item[aria-current][data-item-id=CORE]').dataset.tabId`);
  await click(`${pane(rightId)} .tab-item[data-tab-kind=plugin][data-plugin=goals] .tab-item-trigger`);
  // RAC2804: the right pane, its current page tab, and a readable INTERFACES row agree.
  await waitFor(`${paneNode(rightId)}.querySelector('[data-goal-canvas-shell]:not([hidden]) .tree-node[data-select-goal=INTERFACES]')?.getClientRects().length > 0`, 10_000);
  assert.equal(await evaluate(`${paneNode(rightId)}.querySelector('.tab-item[aria-current]')?.dataset.tabKind`), "plugin");
  assert.equal(await evaluate(`${paneNode(rightId)}.querySelector('[data-goal-canvas-shell]').hidden`), false);
  assert.equal(await evaluate(`${paneNode(rightId)}.innerText.includes(${JSON.stringify(interfacesTitle)})`), true);
  assert.equal(await evaluate(`${paneNode(rightId)}.querySelector('[data-goal-canvas-shell]').closest('[data-tab-pane-body]') != null`), true);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-title]')?.textContent`), coreTitle);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-outcome]')?.textContent`), coreOutcome);
  await evaluate(`window.__t380RightTrusted=[]; ${paneNode(rightId)}.addEventListener('pointerdown', e => { const row=e.target.closest('[data-select-goal]'); if (row) window.__t380RightTrusted.push({id:row.dataset.selectGoal,trusted:e.isTrusted,pane:e.target.closest('[data-tab-pane]')?.dataset.tabPane}); }, true)`);
  await gesture(await panePoint(rightId, '[data-goal-canvas-shell]:not([hidden]) .tree-node[data-select-goal=INTERFACES]'));
  // RAC2805: a real double click in the right pane opens its item and leaves left CORE intact.
  await waitFor(`${paneNode(rightId)}.querySelector('.tab-item[aria-current][data-item-id=INTERFACES]') && ${paneNode(rightId)}.querySelector('[data-goal-frame-surface]:not([hidden])')?.dataset.frameGoal === 'INTERFACES'`, 15_000);
  assert.deepEqual(await evaluate("window.__t380RightTrusted"), [{ id: "INTERFACES", trusted: true, pane: rightId }, { id: "INTERFACES", trusted: true, pane: rightId }]);
  assert.equal(await evaluate(`${paneNode(rightId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-title]')?.textContent`), interfacesTitle);
  assert.equal(await evaluate(`${paneNode(rightId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-outcome]')?.textContent`), interfacesOutcome);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('.tab-item[aria-current]')?.dataset.tabId`), leftCoreTabId);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden])')?.dataset.frameGoal`), "CORE");
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-outcome]')?.textContent`), coreOutcome);
  await click(`${pane(rightId)} .tab-item[data-tab-kind=plugin][data-plugin=goals] .tab-item-trigger`);
  await waitFor(`${paneNode(rightId)}.querySelector('[data-goal-canvas-shell]:not([hidden]) .tree-node[data-select-goal=INTERFACES]')?.getClientRects().length > 0`, 15_000);
  assert.equal(await evaluate(`${paneNode(rightId)}.querySelector('.tab-item[data-item-id=CORE]') != null`), true);
  // RAC2806: reload retains the distinct page and item, then closing right retains the original left CORE tab.
  await reloadPage();
  await waitFor(`${paneNode(leftId)}?.querySelector('.tab-item[aria-current][data-item-id=CORE]') && ${paneNode(leftId)}?.querySelector('[data-goal-frame-surface]:not([hidden])')?.dataset.frameGoal === 'CORE'`, 15_000);
  await waitFor(`${paneNode(rightId)}?.querySelector('[data-goal-canvas-shell]:not([hidden]) .tree-node[data-select-goal=INTERFACES]')?.getClientRects().length > 0`, 15_000);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-title]')?.textContent`), coreTitle);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-outcome]')?.textContent`), coreOutcome);
  assert.equal(await evaluate(`${paneNode(rightId)}.innerText.includes(${JSON.stringify(interfacesTitle)})`), true);
  await click(`${pane(rightId)} [data-tab-pane-close]`);
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 1");
  assert.equal(await evaluate(`document.querySelector('[data-tab-pane]')?.dataset.tabPane`), leftId);
  await waitFor(`document.querySelector('[data-titlebar-tabs][data-chrome-pane=${JSON.stringify(leftId)}] .tab-item[aria-current][data-item-id=CORE]')`);
  assert.equal(await evaluate(`document.querySelector('[data-titlebar-tabs] .tab-item[aria-current]')?.dataset.tabId`), leftCoreTabId);
  await waitFor(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden])')?.dataset.frameGoal === 'CORE' && ${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-work]')?.getClientRects().length > 0`, 15_000);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-title]')?.textContent`), coreTitle);
  assert.equal(await evaluate(`${paneNode(leftId)}.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-goal-outcome]')?.textContent`), coreOutcome);
  await gesture(await panePoint(leftId, '[data-goal-frame-surface]:not([hidden]) [data-frame-goal-work]'), 1);
  await waitFor(`${paneNode(leftId)}.querySelector('[data-goal-node-workspace]')?.dataset.expandedGoal === 'CORE' && ${paneNode(leftId)}.querySelector('[data-goal-node-workspace]')?.getClientRects().length > 0`, 15_000);
  } catch (error) {
    const state = await command('Runtime.evaluate', { expression: "(()=>({url:location.href,ready:document.readyState,visibility:document.visibilityState,focus:document.hasFocus(),active:document.activeElement?.outerHTML.slice(0,180),surface:document.body?.dataset.desktopSurface,viewport:[innerWidth,innerHeight],panes:[...document.querySelectorAll('[data-tab-pane]')].map(p=>({id:p.dataset.tabPane,focused:p.classList.contains('is-focused'),tabs:[...p.querySelectorAll('.tab-item')].map(t=>({id:t.dataset.tabId,plugin:t.dataset.plugin,kind:t.dataset.tabKind,item:t.dataset.itemId,current:t.hasAttribute('aria-current')})),frameGoal:p.querySelector('[data-goal-frame-surface]:not([hidden])')?.dataset.frameGoal,shellHidden:p.querySelector('[data-goal-canvas-shell]')?.hidden}))}))()", returnByValue: true }, sessionId, 1500).catch(observation => ({ unavailable: String(observation) }));
    t.diagnostic('T405 Goals beside CORE failed ' + JSON.stringify({ phases, frameEvents, paneReads, state }));
    throw error;
  } finally { settled = true; }
});

test("RAC-2515 FULL16: revision updates and a hidden refresh retain the item tab of a real structured frame", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null); if (!browser) return;
  const { projectId, store, localHost, origin, command, sessionId, navigate, evaluate, waitFor, click } = browser;
  const source = createLocalFeedSourceService(store.db, projectId!).register({ kind: "web_query", query: "frame item binding", name: "Frame binding" }).source;
  const feedLibrary = createLocalFeedApplication(store.db);
  const make = (name: string) => feedLibrary.ingestItem({ source, externalId: "frame-binding-" + name, title: "Binding " + name, summary: "Item navigation after a display update", body: "Body " + name, occurredAt: new Date().toISOString(), attention: false }).item;
  const a = make("A"), b = make("B");
  await pluginFrameInitScript(t, browser, `
    window.t403Tagged=[];window.t403HiddenSignals=0;
    const listen=MessagePort.prototype.addEventListener;
    MessagePort.prototype.addEventListener=function(type,listener,options){
      if(type==='message')listen.call(this,type,event=>{if(event.data?.type==='molis:plugin-connect')window.t403InitialItem=event.data.config.itemTab;},{once:true});
      return listen.call(this,type,listener,options);
    };
    const descriptor=Object.getOwnPropertyDescriptor(MessagePort.prototype,'onmessage');
    Object.defineProperty(MessagePort.prototype,'onmessage',{...descriptor,set(handler){const port=this;descriptor.set.call(port,typeof handler!=='function'?handler:event=>{if(event.data?.type==='ui'&&event.data.name==='openItem')window.t403Tagged.push({tab:event.data.itemTabId,id:event.data.args[1]});handler.call(port,event);});}});
    let frameApi;Object.defineProperty(globalThis,'molisPluginFrames',{configurable:true,get:()=>frameApi,set(api){const mount=api.mount;api.mount=(root,host,pack)=>{if(pack.id==='feed'){const request=globalThis.molisWorkRequest;let pollingSignal,polls=0;globalThis.molisWorkRequest=Object.assign(async(...args)=>{const own=root.dataset.pluginSurface==='workbench'&&String(args[0]).endsWith('/04e96c4f-993a-405f-8b01-d65d1b47ef51/view-revision')&&args[1]?.signal&&args[1].headers?.['x-molis-plugin-page']===root.dataset.pluginPage;if(own){if(pollingSignal!==args[1].signal){pollingSignal=args[1].signal;polls=0;}window.t403OwningPolls=++polls;window.t403PollingPage=root.dataset.pluginPage;}const value=await request(...args);if(own&&!args[1].signal.aborted)window.t403PolledRevision=value.revision;return value;},request);window.t403TrustedRefresh=()=>host.invalidateView(root);root.addEventListener('molis-work:select-item',event=>{if(event.detail?.invalidate&&!root.checkVisibility())window.t403HiddenSignals++;});}return mount(root,host,pack);};frameApi=api;}});
    globalThis.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,factory){target[key]=host=>{if(key==='feed'){
      window.t403Host=host;window.t403Invalidations=0;window.t403PendingReads=0;window.t403ReadTrace=[];
      // Hold actual read results: the initial selected detail stays pending until a real refresh has taken it over.
      const handoff=window.t403ReadHandoff={initial:null,refresh:null,takeover:null,refreshWaiters:[],releaseRefresh(){this.refreshReleased=true;for(const release of this.refreshWaiters.splice(0))release();},releaseAll(){this.releaseInitial?.();this.releaseRefresh();}};
      host.scope.own(()=>handoff.releaseAll());
      let sequence=0;const read=host.view.readDocument;
      host.view.readDocument=async(...args)=>{
        const object=args[0]?.object,entry={id:++sequence,object,phase:'start'};
        const initial=object?.surface==='persisted-detail'&&!handoff.initial;
        const refresh=!object&&!handoff.refreshReleased;
        if(initial)handoff.initial={request:entry.id,itemId:object.id};
        if(refresh&&!handoff.refresh)handoff.refresh={request:entry.id};
        if(object?.surface==='persisted-detail'&&!initial&&handoff.refreshReleased&&!handoff.initialReleased&&!handoff.takeover)handoff.takeover={request:entry.id,itemId:object.id};
        t403ReadTrace.push(entry);t403ReadTrace.splice(0,Math.max(0,t403ReadTrace.length-8));t403PendingReads++;
        try{
          let value,failure,failed=false;
          try{value=await read(...args);}catch(error){failure=error;failed=true;}
          entry.outcome=failed?'error':'ok';
          if(initial){handoff.initialSettled=failed?'error':'ok';entry.phase='held';await new Promise(resolve=>{handoff.releaseInitial=()=>{handoff.initialReleased=true;resolve();};});}
          if(refresh&&!handoff.refreshReleased){entry.phase='held';await new Promise(resolve=>handoff.refreshWaiters.push(resolve));}
          if(failed)throw failure;
          entry.phase='ok';return value;
        }catch(error){entry.phase='error';entry.error={name:error?.name,code:error?.code,message:String(error?.message||error).slice(0,160)};throw error;}
        finally{t403PendingReads--;}
      };
      host.root.addEventListener('molis-work:select-item',event=>{if(event.detail?.invalidate)window.t403Invalidations++;});
    }return factory(host);};return true;}});
  `);
  const feed = await pluginFrameBrowser(t, browser, "feed");
  await browser.setViewport(1440, 1000);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=feed&openItem=${a.item_id}` }, sessionId));
  await feed.waitFor("window.t403Host?.mount?.surface==='workbench' && window.t403InitialItem");
  const initial = await feed.evaluate<{ tabId: string; itemId: string }>("window.t403InitialItem");
  assert.equal(initial.itemId, a.item_id);
  await feed.waitFor("Boolean(t403ReadHandoff.initialSettled)");
  assert.equal(await feed.evaluate("t403ReadHandoff.initial.itemId"), a.item_id, "the held result is the actual initial A detail read");
  // Use the existing owning page's real invalidation path while the initial A result is held.
  await evaluate("t403TrustedRefresh()");
  await feed.waitFor("t403ReadTrace.some(entry=>!entry.object && entry.id>t403ReadHandoff.initial.request && entry.phase==='held' && entry.outcome==='ok')");
  await feed.evaluate("t403ReadHandoff.releaseRefresh()");
  try { await feed.waitFor("Boolean(t403ReadHandoff.takeover)"); }
  catch (error) {
    t.diagnostic("FULL16 handoff setup " + JSON.stringify(await feed.evaluate("({initial:t403ReadHandoff.initial,initialSettled:t403ReadHandoff.initialSettled,refresh:t403ReadHandoff.refresh,refreshReleased:t403ReadHandoff.refreshReleased,initialReleased:t403ReadHandoff.initialReleased,takeover:t403ReadHandoff.takeover,pending:t403PendingReads,trace:t403ReadTrace})").catch(observation=>({observation:String(observation)}))));
    throw error;
  }
  const takeoverRead = await feed.evaluate<{ initial: { itemId: string }; takeover: { itemId: string }; initialSettled: string; refreshReleased: boolean; initialReleased?: boolean; trace: unknown[] }>("({initial:t403ReadHandoff.initial,takeover:t403ReadHandoff.takeover,initialSettled:t403ReadHandoff.initialSettled,refreshReleased:t403ReadHandoff.refreshReleased,initialReleased:t403ReadHandoff.initialReleased,trace:t403ReadTrace})");
  assert.equal(takeoverRead.takeover.itemId, a.item_id, "the real list refresh takes over the same selected A before its first result is delivered");
  assert.equal(takeoverRead.refreshReleased, true); assert.notEqual(takeoverRead.initialReleased, true);
  t.diagnostic("FULL16 real read handoff " + JSON.stringify(takeoverRead));
  await feed.evaluate("t403ReadHandoff.releaseInitial()");
  await waitFor("t403OwningPolls>=2 && t403PollingPage===document.querySelector('[data-plugin-owner=\"04e96c4f-993a-405f-8b01-d65d1b47ef51\"][data-plugin-surface=workbench]').dataset.pluginPage");
  assert.ok(localHost);
  // Feed runs in the project since batch 109-1: its page reads the project platform's Feed revision.
  const reference = localHost.projects().find(project => project.project_id === projectId);
  assert.ok(reference);
  const platform = await localHost.withProject(reference, runtime => runningPluginPlatform(runtime.store, projectId!, "04e96c4f-993a-405f-8b01-d65d1b47ef51"));
  assert.ok(platform);
  // An open item takes the whole Feed page (36A-3): the list, and this row in it, stays behind 返回 through a revision.
  const rowState = () => feed.evaluate<{ visible: boolean }>(`(()=>{const target=document.querySelector('[data-frame-asset=feed][data-frame-asset-id="${b.item_id}"]');return{visible:Boolean(target?.isConnected),workbench:{...document.querySelector('[data-feed-workbench]').dataset},filters:[...document.querySelectorAll('[data-feed-search],[data-feed-source-filter],[data-feed-type-filter],[data-feed-time-filter],[data-feed-status-filter]')].map(field=>({name:[...field.attributes].find(a=>a.name.startsWith('data-feed-')).name,value:field.value})),rows:[...document.querySelectorAll('[data-feed-entry-id]')].map(row=>({id:row.dataset.feedEntryId,type:row.dataset.feedEntryType,source:row.dataset.feedEntrySourceId,status:row.dataset.feedEntryStatus,visible:row.checkVisibility(),hidden:row.closest('[data-feed-item-wrap]')?.hidden})),ancestors:(()=>{const nodes=[];for(let node=target;node;node=node.parentElement)nodes.push({tag:node.tagName,class:node.className,hidden:node.hidden,display:getComputedStyle(node).display});return nodes;})()};})()`);
  const beforeRevision = await rowState();
  assert.equal(beforeRevision.visible, true, JSON.stringify(beforeRevision));
  try { await feed.waitFor(`document.querySelector('[data-feed-entry-id="${a.item_id}"]').dataset.feedEntryRead==='read' && t403PendingReads===0`); }
  catch (error) {
    t.diagnostic('revision owner read state '+JSON.stringify(await feed.evaluate(`({pending:t403PendingReads,trace:t403ReadTrace,row:{...document.querySelector('[data-feed-entry-id="${a.item_id}"]')?.dataset},expanded:document.querySelector('[data-feed-stage-shell]')?.dataset.expanded,retry:document.querySelector('[data-retry-feed-detail]')?.checkVisibility(),placeholder:document.querySelector('[data-feed-detail-empty]')?.textContent})`).catch(observation=>({observation:String(observation)}))));
    throw error;
  }
  const revision = platform.viewRevision("04e96c4f-993a-405f-8b01-d65d1b47ef51");
  await waitFor(`t403PolledRevision===${JSON.stringify(revision)}`);
  assert.equal(await evaluate("t403PolledRevision"), revision, "the actual owning page reads its project's Feed revision");
  const beforeInvalidation = await feed.evaluate<number>("t403Invalidations");
  platform.invalidateView("04e96c4f-993a-405f-8b01-d65d1b47ef51");
  const nextRevision = platform.viewRevision("04e96c4f-993a-405f-8b01-d65d1b47ef51");
  assert.notEqual(nextRevision, revision);
  await waitFor(`t403PolledRevision===${JSON.stringify(nextRevision)}`);
  await feed.waitFor(`t403Invalidations>${beforeInvalidation} && t403PendingReads===0`);
  const afterRevision = await rowState();
  assert.equal(afterRevision.visible, true, JSON.stringify(afterRevision));
  await feed.click(`button[data-frame-asset=feed][data-frame-asset-id="${b.item_id}"]`);
  const layout = () => evaluate<{ focusedPaneId: string; panes: Array<{ id: string; activeTabId: string; tabs: Array<{ id: string; itemId?: string }> }> }>(`JSON.parse(localStorage.getItem('molis-work-tab-workspace:${projectId}'))`);
  await waitFor(`(()=>{const state=JSON.parse(localStorage.getItem('molis-work-tab-workspace:${projectId}')),pane=state.panes.find(p=>p.id===state.focusedPaneId);return pane.tabs.find(tab=>tab.id===pane.activeTabId)?.itemId===${JSON.stringify(b.item_id)};})()`);
  const saved = await layout(), pane = saved.panes.find(p => p.id === saved.focusedPaneId)!, bTab = pane.activeTabId;
  assert.deepEqual(await evaluate("t403Tagged.at(-1)"), { tab: initial.tabId, id: b.item_id }, "a real click after a revision still names its original item tab");
  await click("[data-plugin-picker-toggle]"); await click('[data-plugin-strip] [data-plugin-id=goals]');
  await waitFor("document.body.dataset.desktopSurface==='goals'");
  const invalidations = await feed.evaluate<number>("t403Invalidations");
  await evaluate("t403TrustedRefresh()");
  await waitFor("t403HiddenSignals>0");
  assert.equal(await feed.evaluate("t403Invalidations"), invalidations, "the hidden root queues its refresh instead of sending it to the child");
  await click(`[data-titlebar-tabs] .tab-item[data-tab-id="${bTab}"] .tab-item-trigger`);
  await feed.waitFor(`t403Invalidations>${invalidations} && t403PendingReads===0 && document.body.hidden===false`);
  await feed.click(`button[data-frame-asset=feed][data-frame-asset-id="${a.item_id}"]`);
  await waitFor(`JSON.parse(localStorage.getItem('molis-work-tab-workspace:${projectId}')).panes.find(p=>p.id===${JSON.stringify(pane.id)}).activeTabId===${JSON.stringify(initial.tabId)}`);
  assert.deepEqual(await evaluate("t403Tagged.at(-1)"), { tab: bTab, id: a.item_id }, "a real click after the queued refresh still names B's item tab");
  assert.equal((await layout()).panes.find(p => p.id === pane.id)!.tabs.filter(tab => tab.itemId === a.item_id).length, 1, "returning to A reuses its exact original tab");
});

test("PTG-01 PTG-06 PTG-07 PTG-09 plugins stay on the strip as coloured groups; ⌘-click opens a record in its group", { timeout: 90_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId } = browser;
  await addProjectPlugin(browser.web, projectId!, "feed");
  await browser.setViewport(1440, 1000);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home' && !document.querySelector(':is([data-titlebar-tabs], [data-tab-strip]) .tab-item[aria-current]')");
  const plugin = (id: string) => `[data-titlebar-tabs] .tab-item[data-tab-kind=plugin][data-plugin=${id}]`;

  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor(`document.querySelector('${plugin("goals")}[aria-current]')`);
  await click('[data-plugin-strip] [data-plugin-id="feed"]');
  await waitFor(`document.querySelector('${plugin("feed")}[aria-current]') && document.querySelector('${plugin("goals")}:not([aria-current])')`);
  // PTG-07 the plugin tab is the place; no location chip ahead of the tabs.
  assert.equal(await evaluate("document.querySelector('.tab-view-chip:not(.is-exclusive)')"), null);
  await click(`${plugin("goals")} .tab-item-trigger`);
  await waitFor(`document.body.dataset.desktopSurface === 'goals' && document.querySelector('${plugin("goals")}[aria-current]')`);

  // PTG-06 a ⌘-click on a Goal in the list opens it in the Goals group and the pane stays on the list.
  // D24 the Goals tree does not pick several, so the ⌘-click is still the tab group's (the other side of the D24 case below).
  await evaluate("document.querySelector('[data-board-view-tab=list]')?.click()");
  await waitFor("document.querySelector('.tree-node[data-select-goal=\"CORE\"]')?.getClientRects().length > 0");
  const point = await evaluate<{ x: number; y: number }>("(() => { const r = document.querySelector('.tree-node[data-select-goal=\"CORE\"]').getBoundingClientRect(); return { x: r.x + Math.min(40, r.width / 2), y: r.y + r.height / 2 }; })()");
  for (const type of ["mousePressed", "mouseReleased"] as const) {
    await command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1, modifiers: 4 }, sessionId);
  }
  await waitFor("document.querySelector('[data-plugin-group=goals] .tab-item[data-tab-kind=item][data-item-id=CORE]')");
  assert.equal(await evaluate(`document.querySelector('${plugin("goals")}')?.getAttribute('aria-current')`), "page");
  assert.equal(await evaluate("[...document.querySelectorAll('[data-plugin-group=goals] .tab-item')].map((tab) => tab.dataset.tabKind).join()"), "plugin,item");

  // PTG-09 a plugin's group takes the plugin's hue, and every title in it reads at 4.5:1 or better in both themes.
  assert.equal(await evaluate("document.querySelector('[data-plugin-group=goals]').style.getPropertyValue('--group-color')"), "var(--hue-blue)");
  assert.equal(await evaluate("document.querySelector('[data-plugin-group=feed]').style.getPropertyValue('--group-color')"), "var(--hue-brown)");
  for (const scheme of ["light", "dark"] as const) {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: scheme }] }, sessionId);
    await evaluate(`(() => { document.documentElement.dataset.theme = "${scheme}"; document.documentElement.dataset.resolvedTheme = "${scheme}"; })()`);
    await waitFor(`getComputedStyle(document.body).getPropertyValue('--hue-blue').trim() === ${JSON.stringify(scheme === "light" ? "#316896" : "#7ab3e0")}`);
    const low = (await evaluate<Array<{ tab: string; ratio: number }>>(GROUP_CONTRAST)).filter((entry) => entry.ratio < 4.5);
    assert.deepEqual(low, [], `${scheme}: every title in a group reads at 4.5:1`);
  }

  // PTG-06 in a split pane (an iframe) the ⌘-click is handed to the workbench and opens in that pane's Goals group.
  await evaluate("document.querySelector('[data-plugin-group=goals] .tab-item[data-item-id=CORE] [data-tab-close]').click()");
  await waitFor("!document.querySelector('[data-plugin-group=goals] .tab-item[data-item-id=CORE]')");
  await evaluate(`(() => {
    const transfer = new DataTransfer(), body = document.querySelector('[data-tab-pane-body]'), r = body.getBoundingClientRect();
    document.querySelector('${plugin("feed")}').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
    // D0029: browsers can still send pointermove during native drag; this must not cancel the tab's drag state.
    document.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:r.left+10,clientY:r.top+10}));
    if(!document.querySelector('.is-tab-dragging'))throw new Error('D0029 pointermove cancelled native drag');
    const target=document.querySelector('${plugin("goals")}'), surface=target.closest('[data-tab-panes],[data-titlebar-tabs]'), box=target.getBoundingClientRect();
    if(!surface)throw new Error("D0029 target has no real drag surface");
    surface.dispatchEvent(new DragEvent('dragenter',{bubbles:true,dataTransfer:transfer}));
    target.dispatchEvent(new DragEvent('dragenter',{bubbles:true,dataTransfer:transfer}));
    target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:transfer,clientX:box.left+box.width/2,clientY:box.top+box.height/2}));
    const preview=document.querySelector('[data-tab-reorder-slot]:not([data-tab-slot-leaving])');
    if(!preview)throw new Error('D0029 real tab reorder slot was not painted');
    target.dispatchEvent(new DragEvent('dragleave',{bubbles:true,dataTransfer:transfer,relatedTarget:null}));
    if(!preview.isConnected||preview!==document.querySelector('[data-tab-reorder-slot]:not([data-tab-slot-leaving])'))throw new Error('D0029 nested leave changed the reorder slot while still inside the surface');

    const at = { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: r.left + r.width * 0.95, clientY: r.top + r.height / 2 };
    body.dispatchEvent(new DragEvent('dragover', at)); body.dispatchEvent(new DragEvent('drop', at));
  })()`);
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  const goalsPaneId = await evaluate<string>("[...document.querySelectorAll('[data-tab-pane]')].find((pane) => pane.querySelector('[data-plugin-group=goals]')).dataset.tabPane");
  const goalsPaneSelector = `[data-tab-pane=${JSON.stringify(goalsPaneId)}]`;
  const goalsPane = `document.querySelector(${JSON.stringify(goalsPaneSelector)})`;
  await evaluate(`${goalsPane}.querySelector('.tab-item[data-tab-kind=plugin][data-plugin=goals] .tab-item-trigger').click()`);
  await waitFor(`${goalsPane}.querySelector('[data-record-owner=goals]:not([hidden]) [data-tree-item][data-goal-id=CORE] .tree-node')`, 15_000);
  await evaluate(`(() => { ${goalsPane}.querySelector('[data-record-owner=goals]:not([hidden]) [data-tree-item][data-goal-id=CORE] .tree-node').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true, ctrlKey: true })); })()`);
  await waitFor(`${goalsPane}.querySelector('[data-plugin-group=goals] .tab-item[data-tab-kind=item][data-item-id=CORE]')`);
  assert.equal(await evaluate(`${goalsPane}.querySelector('[data-plugin-group=goals] .tab-item[aria-current]')?.dataset.tabKind`), "plugin", "the pane stays on the Goals page");

  // PRR-07 PTG-05: the parent owns the split pane's visible strip; the embedded page's strip is hidden and does not own CORE.
  // Keep the pane identity through closing the group, then use its visible undo chip to restore the group and current page.
  await click(`${goalsPaneSelector} [data-tab-kind=plugin][data-plugin=goals] [data-tab-close]`);
  await waitFor(`!${goalsPane}.querySelector('[data-plugin-group=goals] [data-tab-kind=plugin][data-plugin=goals]')`);
  await waitFor(`${goalsPane}.querySelector('[data-tab-undo]')`, 10_000);
  await click(`${goalsPaneSelector} [data-tab-undo]`);
  await waitFor(`${goalsPane}.querySelector('[data-plugin-group=goals] .tab-item[data-tab-kind=item][data-item-id=CORE]')`);
  assert.equal(await evaluate(`${goalsPane}.querySelector('[data-plugin-group=goals] .tab-item[aria-current]')?.dataset.tabKind`), "plugin", "undo restores the Goals page as current");
});

test("D24 BL-340 QA-024 PTG-06 Pages treegrid keeps ⌘-click/middle-click and supports pure keyboard multi-select, folder toggle, inline actions, and single Tab stop", { timeout: 90_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true, undefined, async () => "# Combined sources");
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, origin, projectId, homeDirectory } = browser;
  const child = await pluginFrameBrowser(t, browser, "pages");
  const store = openPagesStore(homeDirectory, projectId!);
  const seeded = (() => {
    try {
      const folder = store.createFolder({ title: "Work" });
      const a = store.create({ folder_id: folder.id, title: "Page A", body: { type: "doc", content: [] } });
      const b = store.create({ folder_id: folder.id, title: "Page B", body: { type: "doc", content: [] } });
      const c = store.create({ title: "Page C", body: { type: "doc", content: [] } });
      return { folder, pages: [a, b, c] as const };
    } finally { store.close(); }
  })();
  const c = seeded.pages[2].id;
  const folderGroup = `[data-folder-id="${seeded.folder.id}"]`;
  const key = async (name: string, code: string, windowsVirtualKeyCode: number, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"] as const) {
      await command("Input.dispatchKeyEvent", {
        type, key: name, code, windowsVirtualKeyCode, modifiers,
        ...(type === "keyDown" && name === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}),
      }, sessionId);
    }
  };
  await browser.setViewport(1440, 1000);
  // An open document takes the whole Pages page (36A-3), so several are picked in the list, with none open.
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=pages` }, sessionId));
  await child.waitFor(`document.querySelector('[data-pages=workbench]')?.dataset.expanded !== 'true' && document.querySelector('[data-pages-rows] button[data-page-id="${c}"]')?.getClientRects().length > 0`);
  const order = await child.evaluate<string[]>(`[...document.querySelectorAll('${folderGroup} button[data-page-id]')].map((row) => row.dataset.pageId)`);
  assert.deepEqual([...order].sort(), seeded.pages.slice(0, 2).map((page) => page.id).sort());
  const [a, b] = order;
  await evaluate(`(() => {
    document.addEventListener('molis:surface-focus', (event) => { window.bl340Focus = event.detail; });
    const fetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (response.ok && response.url.endsWith('/api/contextual/candidates')) window.bl340Plan = (await response.clone().json()).plan;
      if (response.ok && response.url.endsWith('/api/contextual/prepare')) window.bl340Prepared = await response.clone().json();
      return response;
    };
  })()`);
  const selected = `[...document.querySelectorAll('[data-pages-rows] [role=row][data-page-id]')].filter((row) => row.getAttribute('aria-selected') === 'true').map((row) => row.dataset.pageId).sort().join()`;
  assert.deepEqual(await child.evaluate(`(() => {
    const grid = document.querySelector('[data-pages-rows]');
    const folderRow = grid.querySelector('[data-pages-folder-row]');
    const docRow = grid.querySelector('[role=row][data-page-id]');
    return {
      role: grid.getAttribute('role'),
      multi: grid.getAttribute('aria-multiselectable'),
      detailsCount: grid.querySelectorAll('details, summary').length,
      rowgroups: grid.querySelectorAll('[role=rowgroup]').length,
      folderLevel: folderRow?.getAttribute('aria-level'),
      folderExpanded: folderRow?.getAttribute('aria-expanded'),
      docRole: docRow?.getAttribute('role'),
      docLevel: docRow?.getAttribute('aria-level'),
      docSelected: docRow?.getAttribute('aria-selected'),
      docCells: docRow?.querySelectorAll('[role=gridcell]').length,
      tabStops: grid.querySelectorAll('button[tabindex="0"]').length,
    };
  })()`), {
    role: "treegrid",
    multi: "true",
    detailsCount: 0,
    rowgroups: 2,
    folderLevel: "1",
    folderExpanded: "true",
    docRole: "row",
    docLevel: "2",
    docSelected: "false",
    docCells: 3,
    tabStops: 1,
  }, "BL-340 Pages directory is a multi-selectable treegrid with folder rowgroups, gridcells, and one Tab stop");

  // BL-340: pure keyboard flow starting from normal page focus ([data-pages-search] immediately before the treegrid).
  await child.click("[data-pages-search]");
  await child.waitFor("document.activeElement === document.querySelector('[data-pages-search]')");
  await key("Tab", "Tab", 9);
  await child.waitFor(`document.activeElement?.dataset.pagesFolderToggle === ${JSON.stringify(seeded.folder.id)}`);
  // Collapse and re-expand the folder row with ArrowLeft / ArrowRight.
  await key("ArrowLeft", "ArrowLeft", 37);
  await child.waitFor(`document.querySelector('[data-pages-folder-row=${JSON.stringify(seeded.folder.id)}]')?.getAttribute('aria-expanded') === 'false' && document.querySelector('[role=row][data-page-id="${a}"]')?.hidden === true`);
  await key("a", "KeyA", 65, 2);
  await child.waitFor(`(${selected}) === ${JSON.stringify(c)}`);
  await key("ArrowDown", "ArrowDown", 40);
  await key("ArrowDown", "ArrowDown", 40);
  await child.waitFor(`document.activeElement?.dataset.pageId === ${JSON.stringify(c)}`);
  await key(" ", "Space", 32);
  await child.waitFor(`(${selected}) === ''`);
  await key("ArrowUp", "ArrowUp", 38);
  await key("ArrowUp", "ArrowUp", 38);
  await child.waitFor(`document.activeElement?.dataset.pagesFolderToggle === ${JSON.stringify(seeded.folder.id)}`);
  await key("ArrowRight", "ArrowRight", 39);
  await child.waitFor(`document.querySelector('[data-pages-folder-row=${JSON.stringify(seeded.folder.id)}]')?.getAttribute('aria-expanded') === 'true' && document.querySelector('[role=row][data-page-id="${a}"]')?.hidden === false`);
  // Move down to Page A, traverse inline Move/Star cells with ArrowRight/ArrowLeft, then multi-select with Space.
  await key("ArrowDown", "ArrowDown", 40);
  await child.waitFor(`document.activeElement?.dataset.pageId === ${JSON.stringify(a)}`);
  await key("ArrowRight", "ArrowRight", 39);
  await child.waitFor(`document.activeElement?.dataset.pagesMove === ${JSON.stringify(a)}`);
  await key("Enter", "Enter", 13);
  await child.waitFor(`document.activeElement?.dataset.pagesMoveTo === ${JSON.stringify(seeded.folder.id)}`);
  await key("Escape", "Escape", 27);
  await child.waitFor(`document.querySelector('[data-pages-move-menu]').hidden && document.activeElement?.dataset.pagesMove === ${JSON.stringify(a)}`);
  await key("ArrowRight", "ArrowRight", 39);
  await child.waitFor(`document.activeElement?.dataset.pagesStar === ${JSON.stringify(a)}`);
  await key("ArrowLeft", "ArrowLeft", 37);
  await key("ArrowLeft", "ArrowLeft", 37);
  await child.waitFor(`document.activeElement?.dataset.pageId === ${JSON.stringify(a)}`);
  await key(" ", "Space", 32);
  await child.waitFor(`(${selected}) === ${JSON.stringify(a)}`);
  await key("ArrowDown", "ArrowDown", 40);
  await child.waitFor(`document.activeElement?.dataset.pageId === ${JSON.stringify(b)}`);
  await key(" ", "Space", 32);
  await child.waitFor(`(${selected}) === ${JSON.stringify([a, b].sort().join())} && document.querySelectorAll('[data-pages-rows] .pages-doc-row.is-picked').length === 2`);
  await waitFor(`window.bl340Focus?.granularity === 'objects' && window.bl340Focus.screen?.rect.width > 0 && window.bl340Focus.targets.map((target) => target.ref.id).sort().join() === ${JSON.stringify([a, b].sort().join())}`);
  assert.equal(await child.evaluate("document.querySelector('[data-pages=workbench]').dataset.expanded"), "false", "Space multi-select does not open the editor");
  assert.equal(await evaluate(`document.querySelector('[data-plugin-group=pages] .tab-item[data-tab-kind=item]')`), null, "Space multi-select opens no item tab");
  // Deselect B and A purely with keyboard.
  await key(" ", "Space", 32);
  await child.waitFor(`(${selected}) === ${JSON.stringify(a)}`);
  await key("ArrowUp", "ArrowUp", 38);
  await key(" ", "Space", 32);
  await child.waitFor(`(${selected}) === '' && document.querySelectorAll('[data-pages-rows] .pages-doc-row.is-picked').length === 0`);
  // Starring a document adds a second occurrence. The original row keeps keyboard focus through the refresh.
  await key("ArrowRight", "ArrowRight", 39);
  await key("ArrowRight", "ArrowRight", 39);
  await child.waitFor(`document.activeElement?.dataset.pagesStar === ${JSON.stringify(a)}`);
  await key("Enter", "Enter", 13);
  await child.waitFor(`document.querySelector('[data-folder-id=starred] button[data-page-id="${a}"]') && document.activeElement?.matches('${folderGroup} [data-pages-star="${a}"][tabindex="0"]')`);
  await key("Enter", "Enter", 13);
  await child.waitFor(`!document.querySelector('[data-folder-id=starred]') && document.activeElement?.matches('${folderGroup} [data-pages-star="${a}"]')`);
  await key("Home", "Home", 36);
  await child.waitFor(`document.activeElement?.dataset.pageId === ${JSON.stringify(a)}`);
  // Tab enters and leaves the treegrid in a single stop.
  await key("Tab", "Tab", 9, 8);
  await child.waitFor("document.activeElement === document.querySelector('[data-pages-search]')");
  await key("Tab", "Tab", 9);
  await child.waitFor(`document.activeElement?.dataset.pageId === ${JSON.stringify(a)}`);
  await key("Tab", "Tab", 9);
  await child.waitFor("!document.querySelector('[data-pages-rows]').contains(document.activeElement)");

  const press = async (id: string, button: "left" | "middle", modifiers: number) => {
    const point = await child.point(`[data-pages-rows] button[data-page-id="${id}"]`);
    for (const type of ["mousePressed", "mouseReleased"] as const) await command("Input.dispatchMouseEvent", { type, ...point, button, clickCount: 1, modifiers }, sessionId);
  };

  // D24 real ⌘-clicks on A and B pick both and open neither: no tab, no editor.
  await press(a, "left", 4);
  await press(b, "left", 4);
  await child.waitFor(`(${selected}) === ${JSON.stringify([a, b].sort().join())} && document.querySelectorAll('[data-pages-rows] .pages-doc-row.is-picked').length === 2`);
  assert.equal(await evaluate(`document.querySelector('[data-plugin-group=pages] .tab-item[data-tab-kind=item][data-item-id="${b}"]')`), null, "a ⌘-click in the list opens no tab");

  // D24 a middle click on C still opens it behind in the Pages group; the picks stay and the Pages tab stays current.
  const current = `(() => { const tab = document.querySelector('[data-titlebar-tabs] .tab-item[aria-current]'); return tab ? tab.dataset.tabKind + ":" + (tab.dataset.itemId ?? tab.dataset.plugin) : null; })()`;
  const before = await evaluate<string | null>(current);
  assert.equal(before, "plugin:pages", "the pane is on Pages before the middle click");
  await press(c, "middle", 0);
  await waitFor(`document.querySelector('[data-plugin-group=pages] .tab-item[data-tab-kind=item][data-item-id="${c}"]')`);
  assert.equal(await evaluate(current), before, "the pane stays where it was");
  assert.equal(await child.evaluate("document.querySelector('[data-pages=workbench]').dataset.expanded"), "false", "the list stays in front: no document opened in the editor");
  assert.equal(await child.evaluate(selected), [a, b].sort().join(), "the middle click leaves the picks alone");

  // Clear the mouse picks, then pick both sources and invoke the existing synthesis action entirely by keyboard.
  await child.evaluate("document.querySelector('[data-pages-search]').focus()", undefined, "person");
  await key("Tab", "Tab", 9);
  await key("Home", "Home", 36);
  await key("Home", "Home", 36, 2);
  await key("ArrowDown", "ArrowDown", 40);
  await key(" ", "Space", 32);
  await key("ArrowDown", "ArrowDown", 40);
  await key(" ", "Space", 32);
  await child.waitFor(`(${selected}) === ''`);
  await key(" ", "Space", 32);
  await key("ArrowUp", "ArrowUp", 38);
  await key(" ", "Space", 32);
  await child.waitFor(`(${selected}) === ${JSON.stringify([a, b].sort().join())}`);
  const toolbar = ".mw-ctx:not([hidden]):not([data-away])";
  await waitFor(`window.bl340Plan?.context_id === window.bl340Focus?.context_id && window.bl340Plan?.candidates.some((candidate) => candidate.offer_id === 'synthesize' && candidate.available) && document.querySelector(${JSON.stringify(toolbar)})`);
  const synthesis = await evaluate<string>("window.bl340Plan.candidates.find((candidate) => candidate.offer_id === 'synthesize').key");
  const action = `[data-key=${JSON.stringify(synthesis)}]`;
  const mod = await child.evaluate<number>("/Mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? 4 : 2");
  await key(".", "Period", 190, mod);
  await waitFor(`document.activeElement?.closest(${JSON.stringify(toolbar)})`);

  const reach = async (scope: string, target: string, moveKey: "ArrowRight" | "ArrowDown", code: number) => {
    const steps = await evaluate<number>(`(() => {
      const buttons = [...document.querySelector(${JSON.stringify(scope)}).querySelectorAll('button:not(:disabled)')];
      const at = buttons.indexOf(document.activeElement), next = buttons.findIndex((button) => button.matches(${JSON.stringify(target)}));
      return at < 0 || next < 0 ? -1 : (next - at + buttons.length) % buttons.length;
    })()`);
    assert.ok(steps >= 0, "the action is keyboard reachable");
    for (let i = 0; i < steps; i++) await key(moveKey, moveKey, code);
    await waitFor(`document.activeElement.matches(${JSON.stringify(target)})`);
  };
  if (await evaluate(`!!document.querySelector(${JSON.stringify(toolbar + " " + action)})`)) {
    await reach(toolbar, action, "ArrowRight", 39);
  } else {
    await reach(toolbar, "[data-more]", "ArrowRight", 39);
    await key("Enter", "Enter", 13);
    await waitFor("document.activeElement?.closest('.mw-ctx-menu')");
    await reach(".mw-ctx-menu", action, "ArrowDown", 40);
  }
  await key("Enter", "Enter", 13);
  await waitFor("window.bl340Prepared?.input?.inputs");
  assert.deepEqual(await evaluate("window.bl340Prepared.input.inputs.map((item) => item.item_id).sort()"), [a, b].sort(), "Pages prepares the two keyboard-selected sources");
});


test("T405-FULL-16 FULL16-A FULL16-B: item navigation preserves the original Pages editor and refuses stale tagged frame intents", { timeout: 120_000 }, async t => {
  const heldSaves: Array<() => void> = [];
  t.after(() => { heldSaves.splice(0).forEach(release => release()); });
  const browser = await openGoalBrowser(t, true, undefined, null); if (!browser) return;
  const { evaluate, waitFor, click, navigate, command, sessionId, origin, projectId, homeDirectory, server } = browser;
  const store = openPagesStore(homeDirectory, projectId!);
  const makePage = (name: string) => store.create({ title: `Item ${name}`, body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `Saved body ${name}` }] }] } });
  const a = makePage("A"), b = makePage("B"), c = makePage("C"), d = makePage("D"); store.close();
  let holdSaves = false, heldStatus = 0, saveArrived!: () => void;
  const saveHeld = new Promise<void>(resolve => { saveArrived = resolve; });
  const appearanceStreams = new Set<import("node:http").ServerResponse>();
  const appearanceSources: string[] = [];
  let peakAppearanceStreams = 0;
  const handlers = server.listeners("request"); server.removeAllListeners("request");
  server.on("request", (request, response) => {
    if (request.method === "GET" && request.url === "/api/ui/appearance/events") {
      appearanceStreams.add(response);
      appearanceSources.push(new URL(request.headers.referer ?? "/", origin).search);
      peakAppearanceStreams = Math.max(peakAppearanceStreams, appearanceStreams.size);
      response.once("close", () => appearanceStreams.delete(response));
    }
    if (holdSaves && request.method === "POST" && new URL(request.url!, origin).pathname === `/projects/${projectId}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${a.id}`) {
      const end = response.end;
      response.end = (...args: Parameters<typeof end>) => {
        heldStatus = response.statusCode;
        heldSaves.push(() => { Reflect.apply(end, response, args); }); saveArrived();
        return response;
      };
    }
    for (const handler of handlers) handler.call(server, request, response);
  });
  await pluginFrameInitScript(t, browser, `
    window.t405HeldItemIntents=[];window.t405TaggedCount=0;window.t405IntentBarriers=0;
    addEventListener('message',event=>{
      if(event.data?.type==='t405-record-intent-barrier')window.t405IntentBarriers++;
    },true);
    const listen=MessagePort.prototype.addEventListener;
    MessagePort.prototype.addEventListener=function(type,listener,options){
      if(type==='message')listen.call(this,type,event=>{if(event.data?.type==='molis:plugin-connect')window.t405InitialItem=event.data.config.itemTab;},{once:true});
      return listen.call(this,type,listener,options);
    };
    const descriptor=Object.getOwnPropertyDescriptor(MessagePort.prototype,'onmessage');
    Object.defineProperty(MessagePort.prototype,'onmessage',{...descriptor,set(handler){
      const port=this;
      descriptor.set.call(port,typeof handler!=='function'?handler:event=>{
        if(event.data?.type==='ui'&&event.data.name==='openItem'&&event.data.itemTabId){
          window.t405TaggedCount++;
          if(window.t405HoldItemIntent){window.t405HeldItemIntents.push({message:event.data,deliver:()=>handler.call(port,event)});return;}
        }
        handler.call(port,event);
      });
    }});
    window.t405ReleaseItemIntent=()=>{const held=window.t405HeldItemIntents.shift();if(!held)throw Error('No held record intent');held.deliver();parent.postMessage({type:'t405-record-intent-barrier'},location.origin);};
    let frameApi;
    Object.defineProperty(globalThis,'molisPluginFrames',{configurable:true,get:()=>frameApi,set(api){
      const mount=api.mount;
      api.mount=(root,host,pack)=>{if(pack.id==='pages'&&!host.side&&new URLSearchParams(root.dataset.paneSearch||location.search).get('paneItem')===${JSON.stringify(a.id)}){window.t405EarlySelects=(window.t405EarlySelects||0)+1;root.dispatchEvent(new CustomEvent('molis-work:select-item',{detail:{itemId:${JSON.stringify(a.id)}}}));}return mount(root,host,pack);};frameApi=api;
    }});
    globalThis.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,factory){target[key]=host=>{
      if(key==='pages'&&!host.side){window.t405Host=host;const editor=window.MolisWorkPagesEditor;
        window.MolisWorkPagesEditor={...editor,mount(...args){return window.t405Editor=editor.mount(...args);}};}
      return factory(host);
    };return true;}});
  `);
  const aRight = await pluginFrameBrowser(t, browser, "pages", undefined, '[data-full16-owner="right-a"] iframe[data-plugin-frame="pages"]');
  const aLeft = await pluginFrameBrowser(t, browser, "pages", undefined, '[data-full16-owner="left-a"] iframe[data-plugin-frame="pages"]');
  const bRight = await pluginFrameBrowser(t, browser, "pages", undefined, '[data-full16-owner="right-b"] iframe[data-plugin-frame="pages"]');
  const defaultPage = await pluginFrameBrowser(t, browser, "pages", undefined, '[data-full16-owner="right-default"] iframe[data-plugin-frame="pages"]');
  // What is under test is the platform's item navigation from a declared row pressed in a frame (T405). An open document takes
  // the whole Pages page (36A-3) and its list is the page behind it, so the test lays the list back beside the document in the
  // frame it presses, to have a declared row under a real pointer while that frame's editor stays open.
  const pressRow = async (frame: typeof aRight, id: string) => {
    await frame.evaluate(`(()=>{if(document.getElementById('t405-list-beside'))return;const style=document.createElement('style');style.id='t405-list-beside';
      style.textContent='html body.immersive-workbench .plugin-stage-shell[data-expanded="true"] .plugin-stage-list.plugin-stage-list{display:block!important;position:relative;z-index:5;width:280px;background:var(--paper)}';document.head.append(style);})()`);
    await frame.click(`button[data-page-id="${id}"]`);
  };
  await browser.setViewport(2200, 1000);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=pages&openItem=${a.id}` }, sessionId));
  await waitFor("document.querySelector('[data-tab-edge=right]')");
  await evaluate("document.querySelector('[data-tab-edge=right]').click()");
  await waitFor("document.querySelectorAll('[data-tab-pane]').length===2 && document.querySelectorAll('iframe.tab-content-frame').length===0 && [...document.querySelectorAll('[data-tab-pane]')].every(p=>p.querySelector('[data-work-surface=pages]:not([hidden]) iframe[data-plugin-frame=pages]'))");
  const paneIds = await evaluate<string[]>("[...document.querySelectorAll('[data-tab-pane]')].sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left).map(p=>p.dataset.tabPane)");
  const [left, right] = paneIds;
  const layout = () => evaluate<{ panes: Array<{ id: string; activeTabId: string; tabs: Array<{ id: string; kind: string; itemId?: string; title?: string }> }> }>(`JSON.parse(localStorage.getItem('molis-work-tab-workspace:${projectId}'))`);
  const initial = await layout(), leftTab = initial.panes.find(p => p.id === left)!.activeTabId, rightTab = initial.panes.find(p => p.id === right)!.activeTabId;
  const ownerSelector = (paneId: string, tabId: string) => `[data-tab-pane="${paneId}"] [data-work-surface="pages"][data-pane-tab="${tabId}"]`;
  const sourceSelector = ownerSelector(right!, rightTab);
  const ownerWindow = "window";
  await evaluate(`document.querySelector(${JSON.stringify(sourceSelector)}).dataset.full16Owner='right-a';document.querySelector(${JSON.stringify(ownerSelector(left!, leftTab))}).dataset.full16Owner='left-a'`);
  await aRight.waitFor("document.querySelector('[data-pages-title]')?.value==='Item A'");
  await aLeft.waitFor("document.querySelector('[data-pages-title]')?.value==='Item A'");
  const rightBinding = await aRight.evaluate<{ tabId: string; itemId: string }>("window.t405InitialItem");
  const leftBinding = await aLeft.evaluate<{ tabId: string; itemId: string }>("window.t405InitialItem");
  assert.equal(rightBinding.itemId, a.id); assert.equal(leftBinding.itemId, a.id); assert.notEqual(rightBinding.tabId, leftBinding.tabId, "initial bindings belong to their own pane, never the globally focused one");
  assert.ok(await evaluate(`${ownerWindow}.t405EarlySelects>0`), "a select deliberately preceded the mount's listener; initial config still reads the owner");
  const itemCount = async (id: string) => (await layout()).panes.find(p => p.id === right)!.tabs.filter(tab => tab.kind === "item" && tab.itemId === id).length;
  // Programmatic selection keeps its existing in-place behavior; it emits no new item intent.
  await aRight.evaluate(`document.querySelector('button[data-page-id="${b.id}"]').click()`);
  await aRight.waitFor("document.querySelector('[data-pages-title]').value==='Item B'");
  assert.equal(await itemCount(b.id), 0); assert.equal(await evaluate(`${ownerWindow}.t405TaggedCount`), 0);
  await aRight.evaluate(`document.querySelector('button[data-page-id="${a.id}"]').click()`);
  await aRight.waitFor("document.querySelector('[data-pages-title]').value==='Item A'");
  // An open document takes the whole Pages page (36A-3): the list stays in the pane behind 返回, so the row is there but not shown.
  assert.equal(await aRight.evaluate(`Boolean(document.querySelector('button[data-page-id="${b.id}"]'))`), true, "the actual right-A pane keeps its Pages row before independent control input");
  // An independent control inside a broad declared row keeps its own action, rather than opening the row's item.
  await aRight.evaluate(`(()=>{const row=document.querySelector('button[data-page-id="${b.id}"]');const control=document.createElement('span');control.dataset.t405RowControl='1';control.setAttribute('role','button');control.tabIndex=0;control.textContent='control';control.addEventListener('click',event=>{event.stopPropagation();window.t405ControlClicks=(window.t405ControlClicks||0)+1;});row.append(control);})()`);
  await aRight.evaluate("document.querySelector('[data-t405-row-control]').click()");
  assert.equal(await aRight.evaluate("window.t405ControlClicks"), 1); assert.equal(await itemCount(b.id), 0);
  await aRight.evaluate("(()=>{window.t405OriginalEditor=window.t405Editor;window.t405OriginalEditorNode=document.querySelector('[data-pages-editor] .ProseMirror');})()");
  await aLeft.evaluate("void(window.t405OriginalEditorNode=document.querySelector('[data-pages-editor] .ProseMirror'))");
  await evaluate(`void(window.t405OriginalAFrame=document.querySelector(${JSON.stringify(sourceSelector)}))`);
  const draft = "Original A editor draft held across B navigation";
  holdSaves = true;
  await aRight.evaluate(`(()=>{const view=window.t405Editor.view;view.dispatch(view.state.tr.replaceWith(0,view.state.doc.content.size,view.state.schema.nodes.paragraph.create(null,view.state.schema.text(${JSON.stringify(draft)}))));})()`);
  await saveHeld; assert.equal(heldStatus, 200, "the real A save handler completed while its reply remains held");
  await pressRow(aRight, b.id);
  await waitFor(`(()=>{const s=JSON.parse(localStorage.getItem('molis-work-tab-workspace:${projectId}')),p=s.panes.find(p=>p.id===${JSON.stringify(right)});return p.tabs.find(t=>t.id===p.activeTabId)?.itemId===${JSON.stringify(b.id)};})()`);
  let saved = await layout(), rightPane = saved.panes.find(p => p.id === right)!, bTab = rightPane.activeTabId;
  assert.equal(rightPane.tabs.find(tab => tab.id === rightTab)?.itemId, a.id); assert.equal(rightPane.tabs.find(tab => tab.id === bTab)?.title, "Item B");
  assert.equal(saved.panes.find(p => p.id === left)!.activeTabId, leftTab);
  await evaluate(`document.querySelector(${JSON.stringify(ownerSelector(right!, bTab))}).dataset.full16Owner='right-b'`);
  await bRight.waitFor("document.querySelector('[data-pages-title]')?.value==='Item B'");
  assert.match(await bRight.evaluate<string>("window.t405Editor.view.state.doc.textContent"), /Saved body B/);
  assert.deepEqual(await aRight.evaluate(`({id:JSON.parse(document.querySelector('[data-work-surface]').dataset.assistantContext).object.id,title:document.querySelector('[data-pages-title]').value,text:window.t405Editor.view.state.doc.textContent,sameEditor:window.t405Editor===window.t405OriginalEditor,sameNode:document.querySelector('[data-pages-editor] .ProseMirror')===window.t405OriginalEditorNode})`),
    { id: a.id, title: "Item A", text: draft, sameEditor: true, sameNode: true });
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(sourceSelector)})===window.t405OriginalAFrame && window.t405OriginalAFrame.hidden`), true);
  assert.equal(await aLeft.evaluate("document.querySelector('[data-pages-title]').value==='Item A' && document.querySelector('[data-pages-editor] .ProseMirror')===window.t405OriginalEditorNode"), true);
  assert.equal(await evaluate(`new URLSearchParams(document.querySelector(${JSON.stringify(ownerSelector(right!, bTab))}).dataset.paneSearch || '').get('paneItem')`), b.id, "read the actual B surface, not retained hidden A");
  const selectTab = async (id: string) => { await click(`[data-tab-pane="${right}"] [data-tab-strip] .tab-item[data-tab-id="${id}"] .tab-item-trigger`); };
  await selectTab(rightTab);
  await aRight.waitFor("document.querySelector('[data-pages-title]').value==='Item A'");
  assert.equal(await aRight.evaluate(`window.t405Editor===window.t405OriginalEditor && window.t405Editor.view.state.doc.textContent===${JSON.stringify(draft)}`), true);
  holdSaves = false; heldSaves.splice(0).forEach(release => release());
  await aRight.waitFor("document.querySelector('[data-pages-editor-status]').textContent==='已保存'");
  await pressRow(aRight, b.id);
  await waitFor(`JSON.parse(localStorage.getItem('molis-work-tab-workspace:${projectId}')).panes.find(p=>p.id===${JSON.stringify(right)})?.activeTabId===${JSON.stringify(bTab)}`);
  await bRight.waitFor("document.querySelector('[data-pages-title]').value==='Item B'");
  assert.equal(await itemCount(b.id), 1); assert.equal((await layout()).panes.find(p => p.id === right)!.activeTabId, bTab, "B deduplicates to its original tab");
  const taggedBeforeSameClick = await evaluate<number>(`${ownerWindow}.t405TaggedCount`);
  await pressRow(bRight, b.id);
  assert.equal(await evaluate<number>(`${ownerWindow}.t405TaggedCount`), taggedBeforeSameClick, "same-item clicks do not emit a new item intent");
  await evaluate(`document.querySelector('[data-tab-pane="${left}"]').click()`);
  await evaluate(`document.querySelector('[data-tab-pane="${right}"]').click()`);
  await bRight.waitFor("document.querySelector('[data-pages-title]').value==='Item B'");
  const holdIntent = async (id: string) => {
    await selectTab(rightTab); await aRight.waitFor("document.querySelector('[data-pages-title]').value==='Item A'");
    await evaluate(`${ownerWindow}.t405HoldItemIntent=true`);
    await pressRow(aRight, id);
    await waitFor(`${ownerWindow}.t405HeldItemIntents.length===1`);
  };
  const releaseIntent = async (before = "", after = "") => {
    const barriers = await evaluate<number>("window.t405IntentBarriers");
    await evaluate(`(()=>{const view=${ownerWindow};${before}view.t405ReleaseItemIntent();${after}view.t405HoldItemIntent=false;})()`);
    await waitFor(`window.t405IntentBarriers===${barriers + 1}`);
  };
  await holdIntent(c.id); await selectTab(bTab); await releaseIntent();
  assert.equal(await itemCount(c.id), 0, "an actual held intent from a now-hidden A frame opens nothing");
  for (const kind of ["default", "different item"] as const) {
    await holdIntent(c.id);
    const change = `const tab=document.querySelector('[data-full16-owner="right-a"]').closest('[data-tab-pane]').querySelector('[data-tab-strip] [data-tab-id="'+CSS.escape(view.t405HeldItemIntents[0].message.itemTabId)+'"][aria-current="page"]'),saved={...tab.dataset};`;
    const mutate = kind === "default" ? "tab.dataset.tabKind='plugin';delete tab.dataset.itemId;" : `tab.dataset.tabId='later-item-tab';tab.dataset.itemId=${JSON.stringify(b.id)};`;
    await releaseIntent(change + mutate, "Object.assign(tab.dataset,saved);");
    assert.equal(await itemCount(c.id), 0, `${kind} owner state rejects the earlier tagged intent`);
  }
  await holdIntent(d.id);
  await releaseIntent('document.querySelector(\'[data-full16-owner="right-a"]\').remove();');
  assert.equal(await itemCount(d.id), 0, "a removed source root cannot replay its earlier item intent");
  await selectTab(bTab);
  await bRight.evaluate(`window.t405Host.openItem('pages',${JSON.stringify(c.id)},'Item C')`);
  await waitFor(`JSON.parse(localStorage.getItem('molis-work-tab-workspace:${projectId}')).panes.find(p=>p.id===${JSON.stringify(right)}).tabs.some(t=>t.itemId===${JSON.stringify(c.id)})`);
  assert.equal(await itemCount(c.id), 1, "the existing untagged legal openItem still works");
  const defaultTrigger = `[data-tab-pane="${right}"] [data-tab-strip] .tab-item[data-plugin=pages][data-tab-kind=plugin] .tab-item-trigger`;
  await click(defaultTrigger);
  const defaultOwner = JSON.stringify(ownerSelector(right!, right + ":view"));
  await waitFor(`document.querySelector(${defaultOwner})?.checkVisibility()`);
  await evaluate(`document.querySelector(${defaultOwner}).dataset.full16Owner='right-default'`);
  await defaultPage.waitFor("window.t405InitialItem===null && document.querySelector('[data-pages-rows]')");
  await pressRow(defaultPage, c.id);
  await defaultPage.waitFor("document.querySelector('[data-pages-title]').value==='Item C'");
  assert.equal((await layout()).panes.find(p => p.id === right)!.activeTabId, null, "a default plugin page still selects in place");
  // FSS-07: active and retained split surfaces update on the single connection, including after an in-page link.
  await evaluate(`history.replaceState(null, '', '#pages')`);
  await evaluate(`molisWorkRequest('/api/ui/appearance', { body: { request_id: 'split-pages-folio', expected_revision: 0,
    choice: { kind: 'selection', selection: { skin: { id: 'folio', revision: 1 }, font: { policy: 'follow-skin' }, mono: null } } } })`);
  await waitFor("document.documentElement.dataset.uiSkin==='folio@1'");
  await defaultPage.waitFor("document.documentElement.dataset.uiSkin==='folio@1'");
  await aLeft.waitFor("document.documentElement.dataset.uiSkin==='folio@1'");
  await selectTab(bTab);
  await bRight.waitFor("document.documentElement.dataset.uiSkin==='folio@1' && document.querySelector('[data-pages-title]')?.value==='Item B'");
  assert.equal(peakAppearanceStreams, 1, JSON.stringify(appearanceSources));
  assert.ok(appearanceSources.every(source => !source.includes('workbenchPane=')), JSON.stringify(appearanceSources));
  await browser.reloadPage();
  await waitFor(`document.querySelector(${JSON.stringify(ownerSelector(right!, bTab))})`);
  await evaluate(`document.querySelector(${JSON.stringify(ownerSelector(right!, bTab))}).dataset.full16Owner='right-b'`);
  await bRight.waitFor("document.querySelector('[data-pages-title]')?.value==='Item B'");
  saved = await layout(); rightPane = saved.panes.find(p => p.id === right)!;
  assert.equal(rightPane.activeTabId, bTab); assert.equal(rightPane.tabs.find(tab => tab.id === rightTab)?.itemId, a.id);
  assert.equal(saved.panes.find(p => p.id === left)!.activeTabId, leftTab);
});
