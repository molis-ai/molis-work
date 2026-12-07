import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { addProjectPlugin, LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import test from "node:test";
import { openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { boardSnapshot, GoalProjectApplication, ownedPartitionAttention, seedBoard } from "./fixtures/goal-application.js";
import { createLocalFeedApplication, feedDatabaseOf } from "./fixtures/feed-library.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";

/** A separate same-origin Window writes storage; the host forwards storage-sync into the Goals frame which runs its real storage listener. */
async function syncFrameStorage(
  browser: NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>,
  goalsFrame: Awaited<ReturnType<typeof pluginFrameBrowser>>,
  change: string,
  redundant = false,
) {
  const innerKey = "molis-work-frame-container:" + browser.projectId + ":goal:CORE";
  await browser.waitFor(`Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).some(k=>k&&k.startsWith('molis-plugin-page:')&&k.endsWith(${JSON.stringify(":" + innerKey)}))`);
  const prep = await browser.evaluate<{ fullKey: string; oldValue: string; newValue: string }>(`(() => {
    const suffix=${JSON.stringify(":" + innerKey)};
    const fullKey=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).find(k=>k&&k.startsWith('molis-plugin-page:')&&k.endsWith(suffix));
    if(!fullKey)throw Error('Scoped plugin storage key not found');
    const oldValue=localStorage.getItem(fullKey),value=JSON.parse(oldValue);
    ${change};
    const newValue=JSON.stringify(value${redundant ? ",null,2" : ""});
    if(newValue===oldValue)throw Error('The storage writer must actually change the saved value');
    return {fullKey,oldValue,newValue};
  })()`);
  await goalsFrame.evaluate(`(() => {
    const key=${JSON.stringify(innerKey)},expected=${JSON.stringify(prep.newValue)};
    window.__t403StorageSync=new Promise(resolve => {
      const done=event=>{
        if(event.key!==key||event.newValue!==expected)return;
        window.removeEventListener('storage',done);
        queueMicrotask(()=>{
          const matrix=new DOMMatrix(getComputedStyle(document.querySelector('[data-frame-world]')).transform);
          resolve({camera:{x:matrix.e,y:matrix.f,z:matrix.a}});
        });
      };
      window.addEventListener('storage',done);
    });
  })()`);
  const receipt = await browser.evaluate<{ trusted: boolean; oldValue: string; newValue: string }>(`new Promise(resolve => {
    const fullKey=${JSON.stringify(prep.fullKey)},newValue=${JSON.stringify(prep.newValue)};
    const writer=document.createElement('iframe');writer.hidden=true;document.body.append(writer);
    const done=event=>{
      if(event.key!==fullKey||event.newValue!==newValue)return;
      window.removeEventListener('storage',done);
      queueMicrotask(()=>{
        writer.remove();
        resolve({trusted:event.isTrusted,oldValue:event.oldValue,newValue:event.newValue});
      });
    };
    window.addEventListener('storage',done);
    const scope=document.querySelector('meta[name="molis-work-page-session"]')?.content.split('.')[1];
    writer.contentWindow.localStorage.setItem((scope?'molis-account-cache:'+encodeURIComponent(scope)+':':'')+fullKey,newValue);
  })`);
  const applied = await goalsFrame.evaluate<{ camera: { x: number; y: number; z: number } }>("window.__t403StorageSync");
  assert.equal(receipt.trusted, true, "the browser delivers storage from another same-origin Window");
  assert.notEqual(receipt.newValue, receipt.oldValue, "the other Window really writes storage");
  assert.deepEqual(applied.camera, JSON.parse(receipt.newValue).camera, "the visible camera consumes the incoming state");
  return { ...receipt, camera: applied.camera };
}



test("RAC-2516 RAC-2518 trusted Feed and Inbox drag handles reach the actual Goal pane; child messages and late withdrawn sources cannot add blocks", { timeout: 90000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"] }, undefined, undefined, true); if (!b) return;
  const { command, sessionId, projectId, origin } = b;
  assert.ok(projectId);
  new GoalProjectApplication(b.store).goalEvents.createIntent({ project_id: projectId, goal_id: "CORE", title: "核心拖拽目标", outcome: "验证原生拖拽与画框隔离", actor_id: "web-user", actor_kind: "user", idempotency_key: "t403-core" });
  const capture = async (name: string) => {
    const output=reviewEvidenceUrl("t403-native/"); await mkdir(output,{recursive:true});
    await writeFile(new URL(name+".png",output),Buffer.from((await command<{data:string}>("Page.captureScreenshot",{format:"png"},sessionId)).data,"base64"));
  };
  const owner = new LocalHostHttpClient({ origin, controlToken: b.controlToken });
  await owner.post(`/api/settings/projects/${projectId}/plugins`, { plugin_id: "feed", expected_revision: await projectPluginRevision(owner, projectId) });
  await owner.post(`/api/settings/projects/${projectId}/plugins`, { plugin_id: "inbox", expected_revision: await projectPluginRevision(owner, projectId) });
  const feed = createLocalFeedApplication(b.store.db), now = new Date().toISOString();
  const source = feed.sources.upsert({ project_id: projectId!, source_id: "native-frame-source", kind: "rss", definition_id: "rss", sync_kind: "manual", name: "Frame drag source", description: "", status: "active", enabled: true, item_count: 0, origin: "molis_work", config: {}, schedule: { mode: "manual" }, cursor: null, credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now });
  const item = feed.ingestItem({ source, externalId: "native-frame-drag", title: "Actual opaque drag", summary: "Owner display fields", body: "Original material", occurredAt: now, attention: false }).item;
  const inboxEntry = feed.ensureInboxEntryForFeedItem(projectId!, item.item_id, "manual").entry;
  for (let index=0;index<8;index++) feed.ingestItem({ source, externalId: "drag-scroll-"+index, title: "Other drag material "+index, summary: "Actual rows make the source list scroll", occurredAt: new Date(Date.parse(now)-(index+1)*1000).toISOString(), attention: false });
  await pluginFrameInitScript(t, b, `const receive=MessagePort.prototype.addEventListener;MessagePort.prototype.addEventListener=function(type,listener,options){if(type==='message')receive.call(this,type,event=>{if(event.data?.type==='molis:plugin-connect'){window.t403Port=event.ports[0];receive.call(t403Port,'message',event=>{if(event.data?.type==='frame-asset-source')window.t403Handle=event.data.handle})}},{once:true});return receive.call(this,type,listener,options)};
    window.t403OpaqueTrace=[];window.t403Reads={pending:0,total:0,trace:[],pendingIds:new Set()};
    window.molisWorkbenchPluginFactories=new Proxy({}, {set(target,key,value){target[key]=['feed','inbox'].includes(key)?host=>{
      window.t403Host=host;const read=host.view.readDocument;
      host.view.readDocument=async(...args)=>{
        const query=args[0],id=++t403Reads.total,started=performance.now();
        const trace={id,object:query?.object?{id:query.object.id,surface:query.surface||query.object.kind}:'stage',phase:'start',aborted:Boolean(query?.signal?.aborted)};
        t403Reads.trace.push(trace);t403Reads.trace.splice(0,Math.max(0,t403Reads.trace.length-12));t403Reads.pending++;t403Reads.pendingIds.add(id);
        try{
          const html=await read(...args),doc=new DOMParser().parseFromString(html,'text/html'),detail=doc.querySelector('[data-feed-detail="'+${JSON.stringify(item.item_id)}+'"]');
          Object.assign(trace,{phase:'ok',hasTargetDetail:Boolean(detail),hasAction:Boolean(detail?.querySelector('[data-feed-action]')),revision:Number(detail?.querySelector('[data-feed-revision]')?.dataset.feedRevision||0)});
          return html;
        }catch(error){Object.assign(trace,{phase:'error',error:{name:error?.name,code:error?.code,message:String(error?.message||error).slice(0,200)}});throw error;}
        finally{trace.duration=Math.round(performance.now()-started);trace.aborted=Boolean(query?.signal?.aborted);t403Reads.pending--;t403Reads.pendingIds.delete(id);}
      };return value(host);
    }:value;return true}});`);
  const child = await pluginFrameBrowser(t, b, "feed", undefined, '[data-tab-pane][data-t403-feed-pane] iframe[data-plugin-frame="feed"]');
  const inboxChild = await pluginFrameBrowser(t, b, "inbox", undefined, '[data-tab-pane][data-t403-feed-pane] iframe[data-plugin-frame="inbox"]');
  const goalChild = await pluginFrameBrowser(t, b, "goals", undefined, '[data-tab-pane][data-t403-goal-pane] iframe[data-plugin-frame="goals"]');
  const { targetInfo } = await command<{ targetInfo: { targetId: string } }>("Target.getTargetInfo", {}, sessionId);
  const { windowId } = await command<{ windowId: number }>("Browser.getWindowForTarget", { targetId: targetInfo.targetId });
  await command("Browser.setWindowBounds", { windowId, bounds: { width: 1440, height: 1100 } });
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await b.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await b.click('[data-plugin-strip] [data-plugin-id=goals]');
  await b.goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded==='true'");
  await b.goals.evaluate("document.querySelector('[data-board-view-tab=canvas]').click()");
  await b.goals.waitFor("document.querySelector('[data-graph-node][data-goal-id=CORE] [data-graph-frame]')");
  await b.goals.evaluate("document.querySelector('[data-graph-node][data-goal-id=CORE] [data-graph-frame]').click()");
  await b.goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal==='CORE' && !document.querySelector('[data-goal-frame-surface]').hidden");
  await b.waitFor("!!window.molisPluginFrames");
  await b.click('[data-layout-open]'); await b.click('[data-layout-split=right]');
  await b.waitFor("document.querySelectorAll('[data-tab-pane]').length===2 && document.querySelectorAll('iframe.tab-content-frame').length===0");
  try { await b.click('[data-plugin-strip] [data-plugin-id=feed]'); }
  catch (error) {
    // T405-FULL-03: observation cannot replace the original click error or its 15 s deadline.
    const snapshot = await b.command('Runtime.evaluate', { expression: "(()=>({url:location.href,ready:document.readyState,visibility:document.visibilityState,focus:document.hasFocus(),active:document.activeElement?.outerHTML.slice(0,180),surface:document.body?.dataset.desktopSurface,viewport:[innerWidth,innerHeight],panes:[...document.querySelectorAll('[data-tab-pane]')].map(p=>({id:p.dataset.tabPane,focused:p.classList.contains('is-focused'),tabs:[...p.querySelectorAll('.tab-item')].map(t=>({id:t.dataset.tabId,plugin:t.dataset.plugin,kind:t.dataset.tabKind,item:t.dataset.itemId,current:t.hasAttribute('aria-current')}))}))}))()", returnByValue: true }, sessionId, 1500).catch(observation => ({ unavailable: String(observation) }));
    t.diagnostic('T405 Feed click failed ' + JSON.stringify(snapshot));
    throw error;
  }
  await b.waitFor("[...document.querySelectorAll('[data-tab-pane]')].some(pane=>pane.querySelector('[data-work-surface=feed]:not([hidden]) iframe[data-plugin-frame=feed]'))");
  await b.evaluate("for(const pane of document.querySelectorAll('[data-tab-pane]')){pane.removeAttribute('data-t403-feed-pane');pane.removeAttribute('data-t403-goal-pane');if(pane.querySelector('[data-work-surface=feed]:not([hidden])'))pane.setAttribute('data-t403-feed-pane','');else if(pane.querySelector('[data-work-surface=goals]:not([hidden])'))pane.setAttribute('data-t403-goal-pane','');}");
  const sourcePane = await b.evaluate<string>("document.querySelector('[data-tab-pane][data-t403-feed-pane]').dataset.tabPane");
  const goalPane = await b.evaluate<string>("document.querySelector('[data-tab-pane][data-t403-goal-pane]').dataset.tabPane");
  const focusSource = () => b.click(`[data-tab-pane="${sourcePane}"] .tab-item[aria-current] .tab-item-trigger`);
  await child.waitFor(`window.t403Port && t403Reads.pending===0 && document.querySelector('[data-feed-item-id="${item.item_id}"]')`);
  const count = () => goalChild.evaluate<number>("document.querySelector('[data-goal-frame-surface]:not([hidden])').querySelectorAll('[data-frame-block]').length");
  // The rest of the row still receives an actual owner click; only its new small slot belongs to the Host.
  await child.click(`[data-frame-asset-id="${item.item_id}"] strong`);
  try { await child.waitFor(`document.querySelector('[data-feed-detail="${item.item_id}"] [data-feed-action]') && t403Reads.pending===0`); }
  catch (error) {
    const snapshot = await Promise.allSettled([
      child.evaluate(`(()=>{const detail=document.querySelector('[data-feed-detail="${item.item_id}"]'),row=document.querySelector('[data-feed-entry-id="${item.item_id}"]');return {reads:{total:t403Reads.total,pending:t403Reads.pending,ids:[...t403Reads.pendingIds],trace:t403Reads.trace},detail:{connected:Boolean(detail?.isConnected),hasAction:Boolean(detail?.querySelector('[data-feed-action]'))},row:row?{...row.dataset}:null,placeholder:document.querySelector('[data-feed-detail-empty]')?.textContent.slice(-200),retry:document.querySelector('[data-retry-feed-detail]')?.checkVisibility(),scope:{alive:t403Host.scope.alive,visible:t403Host.scope.visible},bodyHidden:document.body.hidden}})()`),
      b.evaluate("(()=>{const pane=document.querySelector('[data-tab-pane][data-t403-feed-pane]'),root=pane.querySelector('[data-plugin-owner=\"04e96c4f-993a-405f-8b01-d65d1b47ef51\"][data-plugin-surface=workbench]'),frame=root?.querySelector('iframe[data-plugin-frame=feed]');return {pane:pane.dataset.tabPane,page:location.href,root:root?{...root.dataset}:null,frame:frame?{...frame.dataset}:null}})()"),
    ]);
    t.diagnostic(JSON.stringify(snapshot.map(value=>value.status==='fulfilled'?value.value:{unavailable:String(value.reason)})));
    throw error;
  }
  await child.click('[data-feed-collapse]');
  await child.waitFor("t403Reads.pending === 0");
  await child.evaluate(`document.querySelector('[data-frame-asset-id="${item.item_id}"]').scrollIntoView({block:'center'})`);
  const sourceHandle = (id = item.item_id) => b.waitFor(`document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-host-frame-drag="${id}"]')`);
  await sourceHandle();
  // A fresh owner document can gain B while this still-current handle's original projection contains only A.
  const originalHandle = await child.evaluate<string>("t403Handle");
  const originalProjection = await b.evaluate<string>("document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-plugin-owner=\"04e96c4f-993a-405f-8b01-d65d1b47ef51\"][data-plugin-surface=workbench] script[data-plugin-document]').textContent");
  const revisionHold = await sendBarrier(b,[{urlPattern:"*/api/host/plugin-page-check",requestStage:"Request"}]);
  try {
    const added = feed.ingestItem({source,externalId:"fresh-outside-drag-projection",title:"Fresh owner material outside the old handle",summary:"A later real record outside the original drag projection",occurredAt:new Date(Date.parse(now)-20000).toISOString(),attention:false}).item;
    assert.equal(originalProjection.includes(added.item_id),false);
    assert.equal(await b.evaluate(`fetch(location.href).then(response=>response.text()).then(html=>html.includes(${JSON.stringify(added.item_id)}))`),true,"the real fresh owner HTML contains the later reference");
    assert.equal(await child.evaluate("t403Handle"),originalHandle,"the source handle has not rotated while revision delivery is held");
    assert.equal(await b.evaluate(`document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-plugin-owner="04e96c4f-993a-405f-8b01-d65d1b47ef51"][data-plugin-surface=workbench] script[data-plugin-document]').textContent`),originalProjection);
    assert.equal(await b.evaluate(`window.molisPluginFrames.assets.localDrag({handle:${JSON.stringify(originalHandle)},reference:{kind:'feed_item',id:${JSON.stringify(added.item_id)}}}).then(asset=>asset?.reference??null)`),null,"production localDrag refuses a fresh-only ref absent from this handle's original projection");
  } finally { await revisionHold.close(); }
  await child.evaluate(`document.querySelector('[data-feed-search]').value='no matching drag source';document.querySelector('[data-feed-search]').dispatchEvent(new Event('input',{bubbles:true}))`);
  await b.waitFor(`!document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-host-frame-drag="${item.item_id}"]')`);
  await child.evaluate("document.querySelector('[data-feed-search]').value='';document.querySelector('[data-feed-search]').dispatchEvent(new Event('input',{bubbles:true}))");
  await child.waitFor(`document.querySelector('[data-frame-asset-id="${item.item_id}"]') && t403Reads.pending === 0`);
  await child.evaluate(`document.querySelector('[data-frame-asset-id="${item.item_id}"]').scrollIntoView({block:'center'})`); await sourceHandle();
  await child.evaluate(`(() => {const row=document.querySelector('[data-frame-asset-id="${item.item_id}"]'),list=row.closest('.mw-stage-tree');list.scrollTop=row.getBoundingClientRect().top-list.getBoundingClientRect().top<list.clientHeight/2?list.scrollHeight:0;})()`);
  await b.waitFor(`!document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-host-frame-drag="${item.item_id}"]')`);
  await child.evaluate(`document.querySelector('[data-frame-asset-id="${item.item_id}"]').scrollIntoView({block:'center'})`); await sourceHandle();
  const restoreSlots = async () => {
    await child.evaluate(`document.querySelector('[data-frame-asset-id="${item.item_id}"] [data-frame-drag-slot]').hidden=true;new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    await child.evaluate(`document.querySelector('[data-frame-asset-id="${item.item_id}"] [data-frame-drag-slot]').hidden=false`);
    await sourceHandle();
  };
  for (const slot of [{ reference: { kind: "foreign", id: "not-in-the-owner-view" }, box: {x:0,y:0,width:24,height:24} }, { reference: {kind:"feed_item",id:item.item_id}, box: {x:0,y:0,width:999,height:999} }]) {
    await child.evaluate(`t403Port.postMessage({type:'frame-asset-layout',handle:t403Handle,slots:[${JSON.stringify(slot)}],title:'forged title',goalId:'OTHER'})`);
    await b.waitFor(`!document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-host-frame-drag="${item.item_id}"]')`);
    assert.equal(await count(),0,"layout proposals and forged fields grant no Frame write"); await restoreSlots();
  }
  await child.evaluate(`t403Port.postMessage({type:'frame-add',reference:{kind:'feed_item',id:${JSON.stringify(item.item_id)}},goalId:'CORE',isTrusted:true});t403Port.postMessage({type:'frame-assets',rows:[],isTrusted:true})`);
  await child.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  assert.equal(await count(), 0, "an ordinary child message has no Frame write authority");
  const destination = async () => {
    const inner = await goalChild.evaluate<{ x: number; y: number }>(`(() => {
      const canvas=document.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-canvas]'),rect=canvas.getBoundingClientRect();
      const point={x:rect.left+rect.width/2,y:rect.top+Math.min(180,rect.height/2)};
      const hit=document.elementFromPoint(point.x,point.y);
      if(!hit||!canvas.contains(hit))throw Error('Native Frame destination is not hit inside Goals frame: '+JSON.stringify({rect:rect.toJSON(),point,hit:hit?.outerHTML.slice(0,200)}));
      return point;
    })()`);
    return b.evaluate<{ x: number; y: number }>(`(() => {
      const pane=document.querySelector('[data-tab-pane][data-t403-goal-pane]'),frame=pane.querySelector('iframe[data-plugin-frame="goals"]'),rect=frame.getBoundingClientRect();
      const point={x:rect.left+${inner.x},y:rect.top+${inner.y}};
      const hit=document.elementFromPoint(point.x,point.y);
      window.t403Destination={frame:rect.toJSON(),inner:${JSON.stringify(inner)},point,visible:pane.checkVisibility({visibilityProperty:true}),hit:hit?.outerHTML.slice(0,200),workspace:document.querySelector('[data-tab-workspace]')?.className,narrow:document.querySelector('[data-tab-workspace]')?.hasAttribute('data-split-narrow')};
      if(!t403Destination.visible||hit!==frame)throw Error('Native Frame destination is not hit: '+JSON.stringify(t403Destination));
      return point;
    })()`);
  };
  type DragData = { items: Array<{ mimeType: string; data: string }>; dragOperationsMask: number };
  let interceptedSession: string | undefined;
  let lastDrag: DragData | undefined;
  let lastDragPoint: { x: number; y: number } = { x: 0, y: 0 };
  const drag = async (reference = { kind: "feed_item", id: item.item_id }) => {
    await destination();
    await (reference.kind === "feed_item" ? child : inboxChild).evaluate(`document.querySelector('[data-frame-asset-id="${reference.id}"]').scrollIntoView({block:'center'})`);
    await sourceHandle(reference.id);
    const point = await b.evaluate<{x:number;y:number}>(`(() => {
      const pane=document.querySelector('[data-tab-pane][data-t403-feed-pane]'),node=pane.querySelector('[data-host-frame-drag="${reference.id}"]'),box=node.getBoundingClientRect(),point={x:box.x+box.width/2,y:box.y+box.height/2};
      if(!pane.checkVisibility()||box.width>24||box.height>24||document.elementFromPoint(point.x,point.y)!==node)throw Error('Trusted drag handle is not hit');
      if(!window.t403SourceObserved){window.t403SourceObserved=true;window.t403FrameTrace||=[];for(const type of ['dragstart','dragend'])document.addEventListener(type,event=>{window.t403FrameTrace.push({type,trusted:event.isTrusted});if(type==='dragstart')window.t403NativeDrag={trusted:event.isTrusted,raw:event.dataTransfer.getData('application/x-molis-work-asset')};});}
      window.t403NativeDrag=null;return point;
    })()`);
    let deliver!: (data: DragData) => void;
    const intercepted = new Promise<DragData>(resolve => { deliver = resolve; });
    const off = b.on("Input.dragIntercepted", (event, sourceSession) => { interceptedSession = sourceSession; deliver(event.data as DragData); });
    await command("Input.setInterceptDrags", { enabled: true }, sessionId);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point, buttons: 0 }, sessionId);
      await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1 }, sessionId);
      for (const delta of [8, 18, 32]) await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x + delta, y: point.y + 3, button: "left", buttons: 1 }, sessionId);
      const data = await Promise.race([intercepted, new Promise<never>((_, reject) => { timeout=setTimeout(()=>reject(Error('Native drag was not intercepted')),5000); })]);
      await b.waitFor("window.t403NativeDrag?.trusted");
      const receipt = await b.evaluate<{ trusted: boolean; raw: string }>("window.t403NativeDrag"), payload = JSON.parse(receipt.raw);
      assert.deepEqual(payload.reference, reference);
      assert.deepEqual(Object.keys(payload).sort(), ["handle", "reference"]);
      assert.equal(data.items.find(value=>value.mimeType==='application/x-molis-work-asset')?.data,receipt.raw,"the browser's original DragData carries the actual native payload");
      lastDrag = data;
      lastDragPoint = point;
      return data;
    } finally { off(); clearTimeout(timeout); }
  };
  const drop = async (data: DragData) => {
    const point = await destination();
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point, button: "left", buttons: 1 }, sessionId);
    for(const type of ['dragEnter','dragOver','drop'])await command("Input.dispatchDragEvent",{type,...point,data},sessionId);
    await command("Input.dispatchDragEvent", { type: "dragCancel", ...lastDragPoint, data }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...lastDragPoint, button: "left", buttons: 0, clickCount: 1 }, sessionId);
    await command("Input.setInterceptDrags", { enabled: false }, sessionId);
  };
  await goalChild.waitFor("document.querySelector('[data-goal-frame-surface]')?.hidden===false");
  await b.waitFor("!!window.molisPluginFrames");
  await b.evaluate(`(() => {
    window.t403FrameTopTrace=[];
    window.t403FrameTrace=[];
    window.t403SourceObserved=true;
    for(const type of ['dragstart','dragenter','dragover','drop','dragend','pointerdown','pointerup','click'])document.addEventListener(type,event=>{
      const raw=event.dataTransfer?.getData('application/x-molis-work-asset');
      window.t403FrameTrace.push({type,trusted:event.isTrusted,target:event.target.outerHTML?.slice(0,200),raw});
      if(type==='dragstart')window.t403NativeDrag={trusted:event.isTrusted,raw};
    },type!=='dragstart');
    const assets=window.molisPluginFrames.assets;
    for(const method of ['drag','localDrag']) {
      const original=assets[method];
      assets[method]=async(...args)=>{window.t403FrameTrace.push({method,input:args[0]});try{const result=await original.apply(assets,args);window.t403FrameTrace.push({method,result:result?.id});return result}catch(error){window.t403FrameTrace.push({method,error:String(error)});throw error}};
    }
  })()`);
  await goalChild.evaluate(`(() => {
    window.t403GoalDropTrace=[];
    for(const type of ['dragenter','dragover','drop'])document.addEventListener(type,event=>{
      const raw=event.dataTransfer?.getData('application/x-molis-work-asset');
      window.t403GoalDropTrace.push({type,trusted:event.isTrusted,target:event.target.outerHTML?.slice(0,200),raw});
    },true);
  })()`);
  const firstDrag = await drag();
  // A forged DOM drop is a negative control; the same browser drag still has to complete through a trusted drop.
  await goalChild.evaluate(`(() => {const data=new DataTransfer();data.setData('application/x-molis-work-asset',${JSON.stringify(firstDrag.items.find(value=>value.mimeType==='application/x-molis-work-asset')!.data)});document.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-canvas]').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:data}));})()`);
  assert.equal(await count(),0,"a synthetic Host drop is refused even with the current real native payload");
  const firstBarrier = await sendBarrier(b, [{ urlPattern: `*/projects/${projectId}/`, requestStage: "Request" }]);
  try {
    await drop(firstDrag); await firstBarrier.next();
    await goalChild.waitFor("window.t403GoalDropTrace.some(event=>event.type==='drop'&&event.trusted)");
    assert.equal(await count(),0,"normal native drop does not grant a block before its fresh owner read");
  } finally { await firstBarrier.close(); }
  try { await goalChild.waitFor("document.querySelector('[data-goal-frame-surface]:not([hidden])').querySelectorAll('[data-frame-block]').length===1"); }
  catch (error) {
    t.diagnostic(JSON.stringify({ interceptedSession, targetSession: sessionId, drag: lastDrag, opaque: await child.evaluate("t403OpaqueTrace"), goalDrops: await goalChild.evaluate("window.t403GoalDropTrace"), host: await b.evaluate("({destination:t403Destination,trace:t403FrameTrace})") }));
    throw error;
  }
  const dropped = await goalChild.evaluate<{trusted:boolean;raw:string}>("window.t403GoalDropTrace.find(event=>event.type==='drop'&&event.trusted)");
  assert.equal(dropped.trusted,true,"the target Goals frame receives the real trusted drop");
  assert.equal(JSON.parse(dropped.raw).reference.id,item.item_id);
  const stored = () => goalChild.evaluate<{ camera: { x: number; y: number; z: number }; expanded: string; blocks: Array<{ id: string; kind: string; itemId: string; title: string; x: number; y: number }> }>(`JSON.parse(localStorage.getItem('molis-work-frame-container:${projectId}:goal:CORE'))`);
  const firstStored = await stored(); assert.equal(firstStored.blocks[0]!.kind, "feed"); assert.equal(firstStored.blocks[0]!.itemId, item.item_id); assert.equal(firstStored.blocks[0]!.title, item.title);
  assert.ok(firstStored.blocks[0]!.x >= 16 && firstStored.blocks[0]!.y >= 16, "the actual target canvas chooses the stored position");
  await b.click(`[data-tab-pane="${goalPane}"] .tab-item[aria-current] .tab-item-trigger`);
  const gesture = <T>(expression: string) => goalChild.evaluate<T>(`(() => {const doc=document.querySelector('[data-goal-frame-surface]:not([hidden])'),p=window.t403Gesture;return (${expression});})()`);
  await goalChild.evaluate(`(() => {
    const doc=document.querySelector('[data-goal-frame-surface]:not([hidden])'),p=window.t403Gesture={events:[],target:null,article:null};
    for(const type of ['pointerdown','pointerup','click'])doc.addEventListener(type,event=>{
      if(type==='pointerdown'){p.target=event.target;p.article=event.target.closest('[data-frame-block]');}
      if(!p.article)return;
      p.events.push({type,trusted:event.isTrusted,sameArticle:event.target.closest('[data-frame-block]')===p.article});
    },true);
  })()`);
  await b.evaluate(`(() => {
    window.t403OwnerReads=[];
    const fetch=window.fetch;window.fetch=(input,...args)=>{
      const url=String(input?.url||input);if(url.includes('/api/stage/')&&url.includes('/objects/'))window.t403OwnerReads.push(url);
      return fetch.call(window,input,...args);
    };
  })()`);
  const pressBlock = async () => {
    await gesture("(p.events=[],p.target=null,p.article=null)");
    await b.evaluate("window.t403OwnerReads=[]");
    const local = await goalChild.evaluate<{x:number;y:number}>(`(() => {const node=document.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-block-kind=feed]'),rect=node.getBoundingClientRect(),point={x:rect.left+80,y:rect.top+20};if(!node.contains(document.elementFromPoint(point.x,point.y)))throw Error('Frame block is not hit inside Goals frame');return point;})()`);
    const point = await b.evaluate<{x:number;y:number}>(`(() => {const pane=document.querySelector('[data-tab-pane][data-t403-goal-pane]'),frame=pane.querySelector('iframe[data-plugin-frame="goals"]'),rect=frame.getBoundingClientRect(),point={x:rect.left+${local.x},y:rect.top+${local.y}};if(!pane.checkVisibility({visibilityProperty:true})||document.elementFromPoint(point.x,point.y)!==frame)throw Error('Frame block is not hit');return point;})()`);
    await command("Input.dispatchMouseEvent",{type:"mousePressed",...point,button:"left",buttons:1,clickCount:1},sessionId);
    assert.equal(await gesture("p.events.some(event=>event.type==='pointerdown'&&event.trusted)"),true);
    return point;
  };
  // FCS-03: changing the identity or deleting the pressed block must still invalidate its real gesture.
  for (const change of [
    `Object.assign(value.blocks[0],{kind:'inbox',itemId:${JSON.stringify(attentionEntryKey(inboxEntry))},itemRef:${JSON.stringify(attentionEntryKey(inboxEntry))},entryId:${JSON.stringify(attentionEntryKey(inboxEntry))}})`,
    "value.blocks=[]",
  ]) {
    const point = await pressBlock();
    const changed = await syncFrameStorage(b,goalChild,change);
    assert.equal(await gesture("p.target.isConnected||p.article.isConnected"),false,"changed block data discards the pressed DOM");
    assert.deepEqual(await gesture("[...doc.querySelectorAll('[data-frame-block]')].map(node=>({id:node.dataset.frameBlock,kind:node.dataset.frameBlockKind}))"),JSON.parse(changed.newValue).blocks.map((block: { id: string; kind: string })=>({id:block.id,kind:block.kind})),"the changed identity or removal is actually drawn");
    await command("Input.dispatchMouseEvent",{type:"mouseReleased",...point,button:"left",buttons:0,clickCount:1},sessionId);
    assert.equal(await gesture("p.events.some(event=>event.type==='pointerup'&&event.trusted)"),true);
    assert.equal((await stored()).expanded,"","a stale release cannot expand the removed or replacement block");
    assert.deepEqual(await b.evaluate("window.t403OwnerReads"),[],"a stale release cannot read either owner");
    await syncFrameStorage(b,goalChild,`Object.assign(value,${JSON.stringify(firstStored)})`);
  }
  // FCS-01/FCS-04: keep the original trusted click and owner assertions, interleaving a real camera-only write.
  const blockPoint = await pressBlock();
  const cameraSync = await syncFrameStorage(b,goalChild,"value.camera.x+=1");
  assert.deepEqual(JSON.parse(cameraSync.newValue).blocks,firstStored.blocks);
  assert.equal(JSON.parse(cameraSync.newValue).expanded,firstStored.expanded);
  assert.equal(await gesture("p.target.isConnected&&p.article.isConnected&&doc.querySelector('[data-frame-block]')===p.article"),true,"camera-only storage keeps the pressed target and the exact block node");
  await command("Input.dispatchMouseEvent",{type:"mouseReleased",...blockPoint,button:"left",buttons:0,clickCount:1},sessionId);
  try { await goalChild.waitFor("document.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-block-body]')?.textContent.includes('Original material')"); }
  catch(error){t.diagnostic(JSON.stringify({stored:await stored(),goal:await goalChild.evaluate("({html:document.querySelector('[data-goal-frame-surface]:not([hidden]) [data-frame-block]')?.outerHTML})"),host:await b.evaluate("({trace:window.t403FrameTrace,reads:window.t403OwnerReads})")}));throw error;}
  assert.equal(await gesture("p.events.some(event=>event.type==='pointerup'&&event.trusted&&event.sameArticle)"),true,"the original block receives the trusted release");
  assert.equal(await gesture("p.events.filter(event=>event.type==='click'&&event.trusted&&event.sameArticle).length"),1,"one real release produces one click on the original block");
  assert.equal((await stored()).expanded,firstStored.blocks[0]!.id);
  assert.equal(await b.evaluate("window.t403OwnerReads.length"),1,"the click reads its owner once");
  assert.match(await b.evaluate<string>("window.t403OwnerReads[0]"),new RegExp("/api/stage/feed/objects/"+item.item_id));
  await gesture("(p.body=doc.querySelector('[data-frame-block-body]'))");
  await syncFrameStorage(b,goalChild,"value.camera.x+=1");
  assert.equal(await gesture("p.body.isConnected&&doc.querySelector('[data-frame-block-body]')===p.body&&p.body.dataset.loaded==='feed:'+"+JSON.stringify(item.item_id)),true);
  assert.equal(await b.evaluate("window.t403OwnerReads.length"),1,"camera-only storage does not reread the completed Feed body");
  const markSource = async (plugin: string) => {
    await b.waitFor(`[...document.querySelectorAll('[data-tab-pane]')].some(pane=>pane.querySelector('[data-work-surface=${JSON.stringify(plugin)}]:not([hidden]) iframe[data-plugin-frame=${JSON.stringify(plugin)}]'))`);
    await b.evaluate(`for(const pane of document.querySelectorAll('[data-tab-pane]')){pane.removeAttribute('data-t403-feed-pane');if(pane.querySelector('[data-work-surface=${JSON.stringify(plugin)}]:not([hidden])'))pane.setAttribute('data-t403-feed-pane','')}`);
  };
  await focusSource(); await sourceHandle(); await capture("feed-goal-pane");
  await b.click('[data-plugin-strip] [data-plugin-id=inbox]'); await markSource("inbox");
  await inboxChild.waitFor("t403Reads.total>0 && t403Reads.pending===0"); await sourceHandle(attentionEntryKey(inboxEntry));
  await drop(await drag({kind:"inbox_entry",id:attentionEntryKey(inboxEntry)}));
  await goalChild.waitFor("document.querySelector('[data-goal-frame-surface]:not([hidden])').querySelectorAll('[data-frame-block]').length===2");
  const before = await stored(); assert.equal(before.blocks[1]!.kind,"inbox"); assert.equal(before.blocks[1]!.itemId,attentionEntryKey(inboxEntry)); assert.equal(before.blocks[1]!.title,item.title);
  await capture("inbox-goal-pane");
  await b.click('[data-plugin-strip] [data-plugin-id=feed]'); await markSource("feed");
  // Back on Feed the child context can be a fresh document: wait until it has been handed its source handle before reading it.
  await child.waitFor("t403Reads.pending===0 && typeof window.t403Handle==='string'");
  const settled = () => b.evaluate<number>("window.t403FrameTrace.filter(event=>event.method==='drag'&&('result' in event||'error' in event)).length");
  for (const reason of ["hidden", "producer"] as const) {
    const previous = await settled(), originalHandle = await child.evaluate<string>("t403Handle"), pending = await drag();
    const held = await sendBarrier(b, [{urlPattern:`*/projects/${projectId}/`,requestStage:"Request"}]);
    try {
      await drop(pending); await held.next();
      await b.evaluate(reason === "hidden" ? "document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-plugin-owner=\"04e96c4f-993a-405f-8b01-d65d1b47ef51\"][data-plugin-surface=workbench]').hidden=true" : "(()=>{const root=document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-plugin-owner=\"04e96c4f-993a-405f-8b01-d65d1b47ef51\"][data-plugin-surface=workbench]');window.t403OriginalProducer=root.dataset.pluginProducer;root.dataset.pluginProducer='replaced-producer';})()");
      await b.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      await b.evaluate(reason === "hidden" ? "document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-plugin-owner=\"04e96c4f-993a-405f-8b01-d65d1b47ef51\"][data-plugin-surface=workbench]').hidden=false" : "document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-plugin-owner=\"04e96c4f-993a-405f-8b01-d65d1b47ef51\"][data-plugin-surface=workbench]').dataset.pluginProducer=t403OriginalProducer");
    } finally { await held.close(); }
    await b.waitFor(`window.t403FrameTrace.filter(event=>event.method==='drag'&&('result' in event||'error' in event)).length>${previous}`);
    assert.deepEqual(await stored(),before,reason+" during the fresh read rejects the late add even after the surface returns");
    await sourceHandle(); await child.waitFor(`t403Handle && t403Handle!==${JSON.stringify(originalHandle)}`);
    await child.evaluate(`t403Port.postMessage({type:'frame-asset-layout',handle:${JSON.stringify(originalHandle)},slots:[]});new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    assert.equal(await b.evaluate(`!!document.querySelector('[data-tab-pane][data-t403-feed-pane] [data-host-frame-drag="${item.item_id}"]')`),true,"old-handle layout cannot remove the current control");
  }
  const data = await drag();
  const barrier = await sendBarrier(b, [{ urlPattern: `*/projects/${projectId}/`, requestStage: "Request" }]);
  try {
    await drop(data); await barrier.next();
    await owner.delete(`/api/settings/projects/${projectId}/plugins`, { plugin_id: "feed", expected_revision: await projectPluginRevision(owner, projectId) });
    await b.evaluate(`document.querySelector('[data-tab-pane="${goalPane}"] .tab-item[data-tab-kind=plugin][data-plugin=goals] .tab-item-trigger').click()`);
  } finally { await barrier.close(); }
  await b.waitFor("!document.querySelector('[data-tab-pane][data-t403-goal-pane] [data-work-surface=goals][data-pane-key=\"goals:item:CORE\"]:not([hidden])')");
  await goalChild.waitFor("document.body.hidden || !document.querySelector('[data-goal-frame-surface]:not([hidden])')");
  await b.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  assert.deepEqual(await stored(), before, "source withdrawal and a target switch discard the late add without changing the original Goal");
  await b.reloadPage();
  const persisted = await b.evaluate<{ camera: { x: number; y: number; z: number }; expanded: string; blocks: Array<{ id: string; kind: string; itemId: string; title: string; x: number; y: number }> }>(`(() => {
    const suffix=${JSON.stringify(":molis-work-frame-container:" + projectId + ":goal:CORE")};
    const key=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).find(k=>k&&k.startsWith('molis-plugin-page:')&&k.endsWith(suffix));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  })()`);
  assert.deepEqual(persisted, before, "the successful native drop retains its exact reference and position after reload");
});

test("Goal Frames use outer tabs, preserve references, and isolate project state", { timeout: 90_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, { projectPlugins: ["goals", "feed", "inbox"] });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, store, projectId, goals } = browser;
  assert.ok(projectId);
  // RAR-09 / T01-FRAME-01: a Frame redraw can replace the ready preview between two CDP calls.
  // Capture readiness, content and forbidden controls together, with the original 10 s deadline.
  const readPreview = async (ready: string, forbidden: string) => {
    const inner = await goals.evaluate<{ text: string; hasForbidden: boolean; expanded: number }>(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 10000;
      const read = () => {
        const block = document.querySelector('[data-frame-block].is-expanded');
        if (block?.querySelector(${JSON.stringify(ready)})) return resolve({ text: block.textContent || '', hasForbidden: !!block.querySelector(${JSON.stringify(forbidden)}), expanded: document.querySelectorAll('[data-frame-block].is-expanded').length });
        if (Date.now() >= deadline) reject(new Error('Frame preview did not become ready: ' + ${JSON.stringify(ready)}));
        else setTimeout(read, 16);
      }; read();
    })`);
    const surface = await evaluate<string>("document.body.dataset.desktopSurface");
    return { ...inner, surface };
  };
  // Keep the three real owners in this project from its first open. The second project below starts blank.
  const now = new Date().toISOString();
  const feed = createLocalFeedApplication(store.db);
  const source = feed.sources.upsert({
    project_id: projectId, source_id: "frame-rss", kind: "rss", definition_id: "rss", sync_kind: "manual",
    name: "产品观察", description: "Frame 验证", status: "active", enabled: true, item_count: 0, origin: "molis_work",
    config: {}, schedule: { mode: "manual" }, cursor: null, credential_ref: null, account_label: null,
    last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
  });
  const feedItem = feed.ingestItem({
    source, externalId: "frame-feed", title: "核对 Frame 的 Feed 条目",
    summary: "点进 Frame 后应变成引用卡片。", body: "只验证引用，不打开整页。", occurredAt: now, attention: false,
  });
  const inbox = feed.ensureInboxEntryForFeedItem(projectId, feedItem.item.item_id, "manual");
  const archived = feed.ingestItem({ source, externalId: "frame-archived", title: "已忽略的 Frame 材料", summary: "隐藏筛选仍可引用", occurredAt: now, attention: false }).item;
  feed.setDisposition(projectId, archived.item_id, "archived");
  // FBR-05: the cold picker traverses beyond the first owner page, including archived metadata, without mounting its client.
  feedDatabaseOf(store.db, projectId).transaction(() => {
    for (let n = 0; n < 201; n++) feed.ingestItem({ source, externalId: `picker-page-${n}`, title: `Picker page ${n}`,
      summary: "Metadata only", occurredAt: new Date(Date.parse(now) + 1000 + n).toISOString(), attention: false });
  })();
  const historyItem = feed.ingestItem({ source, externalId: "frame-history", title: "已处理的 Frame 事项", summary: "保留历史引用", occurredAt: now, attention: false }).item;
  const history = feed.ensureInboxEntryForFeedItem(projectId, historyItem.item_id, "manual").entry;
  feed.setInboxEntryStatus(projectId, history.entry_id, "done");
  const goalsApp = new GoalProjectApplication(store);
  goalsApp.goalEvents.createIntent({ project_id: projectId, goal_id: "CORE", title: "核心画框目标", outcome: "验证画框引用与项目隔离", actor_id: "web-user", actor_kind: "user", idempotency_key: "frame-core" });
  goalsApp.goalTreeSubmission.submitGoalTreeProposal({ project_id: projectId, actor_id: "runtime:frame-fixture:session", root_goal_id: "CORE", summary: "Frame 中保留待决定事项", items: [{ item_id: "frame-pending-child", kind: "goal", operation: "create", payload: { goal_id: "frame-pending-child", title: "待确认的 Frame 子目标", outcome: "保留原候选范围" }, source_refs: ["runtime"], reason: "用户确认后创建", confidence: 1 }], idempotency_key: "frame-pending-goal" });
  const decision = ownedPartitionAttention(goalsApp.goalsStore).query.findForSubject(projectId, "goal_decision", "CORE", "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891")[0]!;
  assert.ok(decision, "Goals creates its own pending decision before the cold picker opens");
  installProducers(store.db, { plugin_id: "44ae035b-b4ac-4d0d-9e1f-54cb341b930f", artifact_types: ["example.note"] });
  for (const version of [1, 2]) openProjectVersionStores(store).artifacts.commands.registerVersion({ ...pinnedArtifact("Frame artifact", undefined, String(version)),
    project_id: projectId, actor_id: "frame-container", artifact_id: "frame-note", version,
    artifact_type_id: "example.note", schema_version: 1,
    producer: { plugin_id: "44ae035b-b4ac-4d0d-9e1f-54cb341b930f", binding_signature: "fixture" },
    content: { kind: "inline", payload: { text: "Frame artifact" } }, metadata: {},
  });
  const before = boardSnapshot(store, projectId);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home'");
  // 07-S2: the project home is not a tab; the titlebar's strip is drawn once its ＋ is there.
  await waitFor("Boolean(document.querySelector('[data-titlebar-tabs] .tab-add-button'))");
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals' && !document.querySelector('.tab-item[data-tab-kind=mother]')");
  await goals.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true'");
  await goals.evaluate("document.querySelector('[data-board-view-tab=canvas]')?.click()");
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'canvas' && Boolean(document.querySelector('[data-graph-node][data-goal-id=CORE] [data-graph-frame]'))");
  assert.equal(await evaluate("document.querySelector('[data-directory-open=frame],[data-plugin-id=frame]')"), null);
  assert.doesNotMatch(await goals.evaluate<string>("document.querySelector('[data-goal-momentum]')?.textContent || ''"), /箭头从前置成果指向后续工作|单击看血缘/);
  await goals.evaluate("document.querySelector('[data-graph-node][data-goal-id=\"CORE\"] [data-graph-frame]').click()");
  await waitFor("document.querySelector('[data-titlebar-tabs] .tab-item[data-plugin=goals][data-item-id=CORE][aria-current]')");
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-canvas-shell]').hidden"), true);
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-frame-surface]').hidden"), false);
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-node-workspace]').hidden"), true);
  assert.doesNotMatch(await goals.evaluate<string>("document.querySelector('[data-goal-frame-surface]')?.textContent || ''"), /把会话、Feed|这些内容只为完成|从目录把会话/);
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals'");
  await goals.waitFor("!document.querySelector('[data-goal-canvas-shell]').hidden");
  await goals.evaluate("document.querySelector('[data-graph-node][data-goal-id=\"CORE\"] [data-graph-frame]').click()");
  await waitFor("document.querySelector('[data-titlebar-tabs] .tab-item[data-plugin=goals][data-item-id=CORE][aria-current]')");
  await goals.waitFor("!document.querySelector('[data-goal-frame-surface]').hidden && document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE'");
  assert.equal(await evaluate("document.querySelectorAll('[data-titlebar-tabs] .tab-item[data-item-id=CORE]').length"), 1);
  // RAC-2516/2517: a cold picker reads every authorized owner without mounting either opaque client.
  assert.equal(await evaluate("document.querySelector('iframe[data-plugin-frame=feed],iframe[data-plugin-frame=inbox]')"), null);
  // FBR-05/FBR-06: refusal on a later owner page cannot leave first-page candidates available.
  await evaluate(`{const original=window.fetch;window.__refuseFeedPage=true;window.fetch=(url,options)=>window.__refuseFeedPage&&String(url).includes('/api/stage/feed?')&&new URL(String(url),location.href).searchParams.has('cursor')?Promise.resolve(new Response(JSON.stringify({error:'Owner page refused',code:'actions.forbidden'}),{status:403,headers:{'content-type':'application/json'}})):original(url,options);}`);
  await goals.click('.frame-goal-actions [data-frame-add-content]');
  await goals.waitFor("document.querySelector('[data-frame-picker]').open", 30_000);
  assert.equal(await goals.evaluate("document.querySelectorAll('[data-frame-picker-asset^=\"feed:\"]').length"), 0, "a later refusal discards this owner's entire candidate projection");
  assert.equal(await goals.evaluate(`!!document.querySelector('[data-frame-picker-asset="inbox:${attentionEntryKey(history)}"]')`), true, "other authorized owners remain available");
  await goals.click('[data-frame-picker-close]');
  await evaluate("window.__refuseFeedPage=false");
  await goals.click('.frame-goal-actions [data-frame-add-content]');
  await goals.waitFor("document.querySelector('[data-frame-picker]').open", 30_000);
  for (const value of ['feed:' + archived.item_id, 'inbox:' + attentionEntryKey(history), 'inbox:' + attentionEntryKey(decision)]) {
    assert.equal(await goals.evaluate(`!!document.querySelector('[data-frame-picker-asset="${value}"]')`), true, value + " remains in the original picker range");
  }
  assert.equal(await evaluate("document.querySelector('iframe[data-plugin-frame=feed],iframe[data-plugin-frame=inbox]')"), null, "opening the picker does not start a factory");
  await goals.evaluate("document.querySelector('[data-frame-picker-search]').value='核对 Frame';document.querySelector('[data-frame-picker-search]').dispatchEvent(new Event('input',{bubbles:true}))");
  await goals.click(`[data-frame-picker-asset="feed:${feedItem.item.item_id}"]`);
  await goals.waitFor("document.querySelectorAll('[data-frame-block]').length === 1");
  assert.match(await goals.evaluate<string>("[...document.querySelectorAll('[data-frame-block]')].map(block => block.textContent).join(' ')"), /核对 Frame 的 Feed 条目/);
  assert.equal(await evaluate("document.querySelector('[data-work-surface=feed]').hidden"), true);
  await goals.evaluate(`(() => {
    const canvas = document.querySelector("[data-frame-canvas]");
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { getData: (type) => type === "application/x-molis-work-asset" ? JSON.stringify({ kind: "artifact", id: "frame-note#1", title: "Frame artifact" }) : "" },
    });
    canvas.dispatchEvent(event);
  })()`);
  await goals.waitFor("document.querySelectorAll('[data-frame-block]').length === 2");
  assert.match(await goals.evaluate<string>("[...document.querySelectorAll('[data-frame-block]')].map(block => block.textContent).join(' ')"), /Frame artifact/);
  assert.equal(await evaluate("document.querySelector('[data-work-surface=artifacts]').hidden"), true);
  await goals.click('.frame-goal-actions [data-frame-add-content]');
  await goals.waitFor("document.querySelector('[data-frame-picker]').open", 30_000);
  assert.equal(await goals.evaluate(`document.querySelector('[data-frame-picker-asset="feed:${feedItem.item.item_id}"]').disabled`), true, "already added references remain disabled");
  await goals.evaluate("document.querySelector('[data-frame-picker-kind]').value='inbox';document.querySelector('[data-frame-picker-kind]').dispatchEvent(new Event('change',{bubbles:true}))");
  await goals.click(`[data-frame-picker-asset="inbox:${attentionEntryKey(inbox.entry)}"]`);
  await goals.waitFor("document.querySelectorAll('[data-frame-block]').length === 3");
  await click('[data-plugin-strip] [data-plugin-id="feed"]');
  await waitFor("document.body.dataset.desktopSurface === 'feed' && !document.querySelector('[data-work-surface=feed]').hidden");
  assert.equal(await evaluate("document.querySelector('[data-work-surface=goals]').hidden"), true);
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals' && document.querySelector('.tab-item[aria-current]')?.dataset.tabKind === 'plugin'");
  await evaluate("document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id=CORE]').click()");
  await waitFor("document.querySelector('[data-titlebar-tabs] .tab-item[data-plugin=goals][data-item-id=CORE][aria-current]')");
  await goals.waitFor("!document.querySelector('[data-goal-frame-surface]').hidden");
  assert.equal(await goals.evaluate("document.querySelectorAll('[data-frame-block]').length"), 3);
  await goals.evaluate("document.querySelector('[data-frame-block][data-frame-block-kind=feed] > p').click()");
  const feedPreview = await readPreview('.frame-reading .feed-rich-content', '.mw-detail-actions, [data-open-source-record], [data-feed-action]');
  assert.match(feedPreview.text, /只验证引用/);
  assert.equal(feedPreview.hasForbidden, false);
  assert.equal(feedPreview.surface, "goals");
  assert.equal(feedPreview.expanded, 1);
  // FCS-02: observe real GETs and hold the actual first response; no body or loaded marker is supplied by the test.
  await evaluate(`(() => {
    window.t403Artifact={reads:[]};const fetch=window.fetch;
    window.fetch=(input,...args)=>{const url=String(input?.url||input);if(url.includes('/artifacts/frame-note/versions/'))t403Artifact.reads.push({url,method:args[0]?.method||input?.method||'GET'});return fetch.call(window,input,...args);};
  })()`);
  const firstArtifact = await sendBarrier(browser,[{urlPattern:"*/artifacts/frame-note/versions/1*",requestStage:"Response"}]);
  try {
    await goals.evaluate("document.querySelector('[data-frame-block][data-frame-block-kind=artifact]').click()");
    const response = await firstArtifact.next();
    assert.equal(response.responseStatusCode,200,"the real owner produced the initial artifact response");
    assert.match(await goals.evaluate<string>("document.querySelector('[data-frame-block].is-expanded [data-frame-block-body]').textContent"),/正在打开/);
    assert.equal(await goals.evaluate("document.querySelector('[data-frame-block].is-expanded [data-frame-block-body]').dataset.loaded"),undefined);
    assert.equal(await goals.evaluate("document.querySelector('[data-frame-block].is-expanded .artifact-facts')"),null,"the first response must arrive before any artifact facts appear");
  } finally { await firstArtifact.close(); }
  const artifactPreview = await readPreview('.frame-reading .artifact-facts', '.artifact-actions, .artifact-raw');
  assert.match(artifactPreview.text, /example\.note/);
  assert.equal(artifactPreview.hasForbidden, false);
  await goals.waitFor("document.querySelector('[data-frame-block].is-expanded [data-frame-block-body]')?.dataset.loaded==='artifact:frame-note#1'");
  await goals.evaluate("window.t403ArtifactDom={body:document.querySelector('[data-frame-block].is-expanded [data-frame-block-body]'),facts:document.querySelector('[data-frame-block].is-expanded .artifact-facts'),id:document.querySelector('[data-frame-block].is-expanded').dataset.frameBlock}");
  const repeatedArtifact = await sendBarrier(browser,[{urlPattern:"*/artifacts/frame-note/versions/1*",requestStage:"Request"}]);
  try {
    for (const redundant of [false,true]) {
      const receipt = await syncFrameStorage(browser,goals,redundant ? "" : "value.camera.x+=1",redundant);
      const previous = JSON.parse(receipt.oldValue),incoming = JSON.parse(receipt.newValue);
      assert.deepEqual(incoming.blocks,previous.blocks);
      assert.equal(incoming.expanded,previous.expanded);
      assert.equal(await goals.evaluate("t403ArtifactDom.body.isConnected&&t403ArtifactDom.facts.isConnected&&document.querySelector('[data-frame-block].is-expanded [data-frame-block-body]')===t403ArtifactDom.body&&document.querySelector('[data-frame-block].is-expanded .artifact-facts')===t403ArtifactDom.facts"),true,(redundant ? "redundant layout" : "camera-only storage")+" keeps the completed body and facts nodes");
      assert.equal(await goals.evaluate("t403ArtifactDom.body.dataset.loaded"),"artifact:frame-note#1");
      assert.deepEqual(await evaluate("t403Artifact.reads.map(read=>read.method)"),["GET"],"storage does not start a second artifact GET");
    }
  } finally { await repeatedArtifact.close(); }
  const nextArtifact = await sendBarrier(browser,[{urlPattern:"*/artifacts/frame-note/versions/2*",requestStage:"Response"}]);
  try {
    await syncFrameStorage(browser,goals,"value.blocks.find(block=>block.kind==='artifact').itemId='frame-note#2'");
    assert.equal(await goals.evaluate("document.querySelector('[data-frame-block].is-expanded').dataset.frameBlock===t403ArtifactDom.id"),true,"a genuine version change retains the block id and expanded selection");
    assert.equal(await goals.evaluate("t403ArtifactDom.body.isConnected||t403ArtifactDom.facts.isConnected"),false,"a genuine version change discards the old completed body");
    assert.equal((await nextArtifact.next()).responseStatusCode,200);
    assert.equal(await goals.evaluate("document.querySelector('[data-frame-block].is-expanded [data-frame-block-body]').dataset.loaded"),undefined);
    assert.match(await goals.evaluate<string>("document.querySelector('[data-frame-block].is-expanded [data-frame-block-body]').textContent"),/正在打开/);
  } finally { await nextArtifact.close(); }
  await goals.waitFor("document.querySelector('[data-frame-block].is-expanded [data-frame-reading=artifact]')?.dataset.artifactVersion==='2'&&document.querySelector('[data-frame-block].is-expanded [data-frame-block-body]')?.dataset.loaded==='artifact:frame-note#2'");
  assert.match(await goals.evaluate<string>("document.querySelector('[data-frame-block].is-expanded .artifact-facts').textContent"),/Schema 1/);
  assert.deepEqual(await evaluate("t403Artifact.reads.map(read=>({version:new URL(read.url,location.href).pathname.split('/').pop(),method:read.method}))"),[{version:"1",method:"GET"},{version:"2",method:"GET"}]);
  await goals.evaluate("document.querySelector('[data-frame-block][data-frame-block-kind=inbox]').click()");
  const inboxPreview = await readPreview('[data-frame-reading=inbox]', '[data-frame-block-retry]');
  assert.match(inboxPreview.text, /你手动加入/);
  assert.match(inboxPreview.text, /打开原消息处理/);
  await goals.evaluate(`(() => {
    const canvas = document.querySelector("[data-frame-canvas]");
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { getData: (type) => type === "application/x-molis-work-asset" ? JSON.stringify({ kind: "goal", id: "CORE", title: "CORE" }) : "" },
    });
    canvas.dispatchEvent(event);
  })()`);
  await waitFor("document.querySelector('[data-toast]').classList.contains('is-visible') && document.querySelector('[data-toast]').textContent.includes('目标请放在主画布上')");
  assert.equal(await goals.evaluate("document.querySelectorAll('[data-frame-block]').length"), 3);
  await goals.evaluate("document.querySelector('.tree-node[data-select-goal=CORE]').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window,detail:1}));document.querySelector('.tree-node[data-select-goal=CORE]').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window,detail:2}))");
  await waitFor("document.querySelector('.tab-item[data-plugin=goals][data-item-id=CORE][aria-current]')");
  await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE' && !document.querySelector('[data-goal-frame-surface]').hidden");
  assert.equal(await evaluate("document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id=CORE]') != null"), true);
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals' && document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id=CORE]')");
  await evaluate("document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id=CORE] [data-tab-close]').click()");
  await waitFor("!document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id=CORE]')");
  await goals.evaluate("document.querySelector('[data-board-view-tab=canvas]')?.click()");
  await goals.waitFor("document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'canvas' && !document.querySelector('[data-goal-canvas-shell]')?.hidden");
  await goals.evaluate("document.querySelector('[data-graph-node][data-goal-id=\"CORE\"] [data-graph-frame]').click()");
  await goals.waitFor("document.querySelector('[data-frame-block]')");
  const otherId = await evaluate<string>(`(async()=>{const r=await fetch('/api/settings/projects',{method:'POST',headers:globalThis.molisWorkControlHeaders(),body:JSON.stringify({display_name:'Frame 隔离',user_confirmed:true})});if(!r.ok)throw new Error(await r.text());return (await r.json()).project.project_id;})()`);
  await addProjectPlugin(browser.web, otherId, "goals");
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + otherId + "/" }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home'");
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals' && !document.querySelector('.tab-item[data-tab-kind=mother]')");
  assert.equal(await evaluate("document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id=CORE]')"), null);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
  await waitFor("Boolean(document.querySelector('[data-titlebar-tabs] .tab-item, [data-tab-workspace] .tab-item'))");
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals' && document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id=CORE]')");
  await evaluate("document.querySelector('[data-titlebar-tabs] .tab-item[data-item-id=CORE]').click()");
  await goals.waitFor("document.querySelectorAll('[data-frame-block]').length === 3");
  assert.deepEqual(boardSnapshot(store, projectId).goals, before.goals);
  assert.deepEqual(boardSnapshot(store, projectId).runs, before.runs);
});

// SYS-52: the Frame draws itself again whenever its stored state arrives from another window (the `storage` handler) or a block opens, closes
// or moves. A redraw with the same words must leave their Text alone, or a selection the person is making in the title or outcome collapses
// under them; words that did change still show.
test("SYS-52 a Goal Frame drawn again with the same words keeps the title and outcome Text and the person's selection; other words still show", { timeout: 90_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, { projectPlugins: ["goals"] });
  if (!browser) return;
  const { command, sessionId, waitFor, navigate, click, origin, store, projectId, goals: goalsFrame } = browser;
  const sys52App = new GoalProjectApplication(store);
  sys52App.goalEvents.createIntent({ project_id: projectId!, goal_id: "CORE", title: "保留标题与结果文本选区", outcome: "重绘同一内容时不能打断用户正在拖选的文字", actor_id: "web-user", actor_kind: "user", idempotency_key: "sys52-core" });
  sys52App.goalEvents.createIntent({ project_id: projectId!, goal_id: "OTHER", title: "另一条不同文案的目标", outcome: "切换到另一条目标时显示新的标题与预期结果", actor_id: "web-user", actor_kind: "user", idempotency_key: "sys52-other" });
  const goals = boardSnapshot(store, projectId!).goals;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
  await waitFor("document.body.dataset.desktopSurface === 'home'");
  await click('[data-plugin-strip] [data-plugin-id="goals"]');
  await waitFor("document.body.dataset.desktopSurface === 'goals'");
  await goalsFrame.waitFor("document.querySelector('[data-goal-momentum]')?.dataset.loaded === 'true'");
  await goalsFrame.evaluate("document.querySelector('[data-board-view-tab=canvas]')?.click()");
  await goalsFrame.waitFor("document.querySelector('[data-goal-canvas-shell]')?.dataset.boardView === 'canvas' && Boolean(document.querySelector('[data-graph-node][data-goal-id=CORE] [data-graph-frame]'))");
  await goalsFrame.evaluate("document.querySelector('[data-graph-node][data-goal-id=\"CORE\"] [data-graph-frame]').click()");
  await goalsFrame.waitFor("document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === 'CORE' && !document.querySelector('[data-goal-frame-surface]').hidden");
  const core = goals.find(goal => goal.goal_id === "CORE")!;
  assert.equal(await goalsFrame.evaluate("document.querySelector('[data-frame-goal-title]').textContent"), core.title);
  assert.equal(await goalsFrame.evaluate("document.querySelector('[data-frame-goal-outcome]').textContent"), core.outcome);
  const key = "molis-work-frame-container:" + projectId + ":goal:CORE";
  // FCS-04: changing expanded still takes the redraw path even when the Goal words stay the same. The marker proves the draw ran;
  // the Text the person selected in is the one still in the page, and so is the selection.
  const redrawKeeps = async (field: "title" | "outcome") => {
    const kept = await goalsFrame.evaluate<{ drawn: boolean; connected: boolean; same: boolean; anchored: boolean; selected: string; expected: string }>(`(() => {
      const line = document.querySelector('[data-frame-goal-${field}]'), text = line.firstChild;
      const range = document.createRange(); range.setStart(text, 1); range.setEnd(text, Math.min(9, text.length));
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      const expected = selection.toString();
      const marker = document.createElement('i'); document.querySelector('[data-frame-world]').append(marker);
      const value = JSON.parse(localStorage.getItem(${JSON.stringify(key)}) || JSON.stringify({ camera: { x: 0, y: 0, z: 1 }, blocks: [], expanded: "" }));
      value.expanded = 'sys52-${field}';
      window.dispatchEvent(new StorageEvent('storage', { key: ${JSON.stringify(key)}, newValue: JSON.stringify(value) }));
      return { drawn: !marker.isConnected, connected: text.isConnected, same: line.firstChild === text, anchored: getSelection().anchorNode === text,
        selected: getSelection().toString(), expected };
    })()`);
    assert.equal(kept.drawn, true, `the Frame drew itself again (${field})`);
    assert.ok(kept.expected.length > 0, `something of the ${field} was selected`);
    assert.equal(kept.connected && kept.same, true, `the ${field} keeps its Text when its words are the same`);
    assert.equal(kept.anchored, true, `the selection stays in the ${field}`);
    assert.equal(kept.selected, kept.expected, `the selected words of the ${field} stay selected`);
  };
  await redrawKeeps("title");
  await redrawKeeps("outcome");
  // Other words do show: the same Frame drawn for another Goal says that Goal's title and outcome.
  const otherId = await goalsFrame.evaluate<string>("[...document.querySelectorAll('.tree-node[data-select-goal]')].map(node => node.dataset.selectGoal).find(id => id !== 'CORE')");
  const other = goals.find(goal => goal.goal_id === otherId)!;
  assert.ok(other && other.title !== core.title, "another Goal with other words");
  await goalsFrame.evaluate("window.__sys52Title = document.querySelector('[data-frame-goal-title]').firstChild");
  await goalsFrame.evaluate(`(() => { const node = document.querySelector('.tree-node[data-select-goal=${JSON.stringify(otherId)}]');
    node.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window,detail:1}));
    node.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window,detail:2})); })()`);
  await goalsFrame.waitFor(`document.querySelector('[data-goal-frame-surface]')?.dataset.frameGoal === ${JSON.stringify(otherId)} && !document.querySelector('[data-goal-frame-surface]').hidden`);
  assert.equal(await goalsFrame.evaluate("document.querySelector('[data-frame-goal-title]').textContent"), other.title);
  assert.equal(await goalsFrame.evaluate("document.querySelector('[data-frame-goal-outcome]').textContent"), other.outcome || "还没有写明预期结果，可在工作区补充。");
  assert.equal(await goalsFrame.evaluate("window.__sys52Title.isConnected"), false, "changed words replace the Text");
});
