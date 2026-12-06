import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openPptStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { slideContent } from "@molis-ai/molis-work-plugin-ppt/contract";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { PPT_PLUGIN_ID, PPT_ACTION_PERMISSIONS, pptActions } from "@molis-ai/molis-work-plugin-ppt";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";

// SYS-15-V1: record restoration reaches the existing row-based client inside its isolated document.

for(const width of [1440,390])test(`PPT ${width}px: slides, colors, download, save conflicts and publication recovery`,{timeout:100_000},async t=>{
  const browser=await openGoalBrowser(t,true,undefined,null);if(!browser)return;
  const { command, sessionId, navigate, reloadPage, origin, projectId, homeDirectory } = browser;
  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, browser, "ppt");
  const read=()=>{const store=openPptStore(homeDirectory, projectId!);try{return store.list();}finally{store.close();}};
  const idle=()=>waitFor("document.querySelector('[data-ppt=workbench]').getAttribute('aria-busy') === 'false'");
  const saved=()=>waitFor("document.querySelector('[data-ppt-editor-status]').textContent.endsWith('已保存')");
  const input=async(selector:string,value:string)=>evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const open=async()=>{
    await browser.waitFor("document.querySelector('[data-plugin-id=ppt]')");
    if(await browser.evaluate('document.body.dataset.desktopSurface')!=='ppt'){
      await browser.click('[data-plugin-strip] [data-plugin-id=ppt]');
    }
    await browser.waitFor("document.body.dataset.desktopSurface === 'ppt'");
  };
  const output=reviewEvidenceUrl("action-service/");await mkdir(output,{recursive:true});
  const screenshot=async(name:string)=>{
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    await writeFile(new URL(`ppt-${name}-${width}.png`,output),Buffer.from((await command<{data:string}>('Page.captureScreenshot',{format:'png'},sessionId)).data,'base64'));
  };
  await command('Emulation.setDeviceMetricsOverride',{width,height:width===390?844:950,deviceScaleFactor:1,mobile:width===390},sessionId);
  await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]},sessionId);
  await navigate(()=>command('Page.navigate',{url:`${origin}/projects/${projectId}/?openPlugin=ppt`},sessionId));await open();
  await click('[data-ppt-new]');await idle();const id=read()[0]!.id;
  await input('[data-ppt-title]','季度回顾');
  await input('[data-ppt-slide-title]','第一阶段');await input('[data-ppt-slide-bullets]','完成业务迁移\n验证真实路径');await input('[data-ppt-slide-notes]','放慢讲解\n回答提问');await saved();
  const firstId=read()[0]!.slides[0]!.id;
  await click('[data-ppt-add-slide]');await idle();await input('[data-ppt-slide-title]','接下来的工作');await input('[data-ppt-slide-bullets]','接通所有消费场景');await saved();
  const secondId=read()[0]!.slides[1]!.id;
  // Reordering a non-current slide must not copy the current slide fields into it.
  await click(`[data-slide-id="${firstId}"] [data-slide-select]`);await idle();
  await click(`[data-slide-id="${secondId}"] [data-slide-move="-1"]`);await idle();await saved();
  assert.deepEqual(read()[0]!.slides.map(s=>s.title),['接下来的工作','第一阶段']);
  assert.equal(await evaluate("document.querySelector('[data-ppt-slide-title]').value"),'接下来的工作');
  assert.equal(read()[0]!.slides[1]!.notes,'放慢讲解\n回答提问');
  const color=await evaluate<string>("document.querySelector('[data-ppt-color-primary] [data-ppt-swatch]:last-child').dataset.pptSwatch");
  await click('[data-ppt-color-primary] [data-ppt-swatch]:last-child');await idle();await saved();assert.equal(read()[0]!.color_primary,color.toLowerCase());
  await click('[data-ppt-add-slide]');await idle();await saved();assert.equal(read()[0]!.slides.length,3);
  await click('[data-ppt-slide-list] .ppt-slide-row:last-child [data-slide-remove]');await idle();await saved();assert.equal(read()[0]!.slides.length,2);
  // A delayed real save response cannot erase edits made while it is in flight.
  await evaluate(`(()=>{const original=window.molisWorkRequest;window.pptSaveRequests=0;window.molisWorkRequest=Object.assign(async(url,init)=>{
    const response=await original(url,init);if(init?.method==='POST'&&new URL(url,${JSON.stringify(origin)}).pathname.endsWith('/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt/${id}')){
      window.pptSaveRequests++;if(window.pptSaveRequests===1)await new Promise(resolve=>window.releasePptSave=resolve);
    }return response;},original);window.restorePptFetch=()=>{window.molisWorkRequest=original;};})()`);
  await input('[data-ppt-title]','第一次编辑');await waitFor("typeof window.releasePptSave === 'function'");
  await input('[data-ppt-title]','季度回顾');await input('[data-ppt-slide-notes]','新的备注\n第二行');
  await evaluate('window.releasePptSave()');await saved();assert.equal(read()[0]!.title,'季度回顾');assert.equal(read()[0]!.slides[0]!.notes,'新的备注\n第二行');
  assert.equal(await evaluate('window.pptSaveRequests'),2);await evaluate('window.restorePptFetch()');
  await evaluate("document.querySelector('.ppt-workspace').scrollTop=0");await screenshot('editor');
  const downloads=join(homeDirectory,'exports'), downloadEvents: unknown[]=[];await mkdir(downloads);
  t.after(browser.on('Browser.downloadWillBegin',event=>downloadEvents.push(event)));
  await command('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads,eventsEnabled:true});
  const moreClick = async (selector: string) => {
    if (!await evaluate("document.querySelector('[data-ppt-stage-workspace] .plugin-stage-more:not(.ppt-export-menu)').open")) await click('[data-ppt-stage-workspace] .plugin-stage-more:not(.ppt-export-menu) > summary');
    await click(selector);
  };
  // Export has its own menu: a PowerPoint file first, the raw data last and named as data.
  const exportClick = async (format: string) => {
    if (!await evaluate("document.querySelector('[data-ppt-stage-workspace] .ppt-export-menu').open")) await click('[data-ppt-stage-workspace] .ppt-export-menu > summary');
    await click(`[data-ppt-export="${format}"]`);
  };
  await exportClick('pptx');await idle();
  const pptxDeadline=Date.now()+4000;let pptx:Buffer|null=null;
  // Chrome creates the file before it writes it: a download is there once it has bytes and no partial file is left.
  while(!pptx){try{pptx=await readFile(join(downloads,'季度回顾.pptx'));if(!pptx.length||existsSync(join(downloads,'季度回顾.pptx.crdownload')))pptx=null;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    if(!pptx){if(Date.now()>pptxDeadline)throw new Error('PPT PowerPoint download missing: '+JSON.stringify({files:await readdir(downloads),downloadEvents,note:await evaluate("document.querySelector('[data-ppt-note]').textContent")}));await new Promise(resolve=>setTimeout(resolve,50));}}
  assert.equal(pptx.subarray(0,2).toString('latin1'),'PK','a PowerPoint file is a zip package');
  assert.ok(pptx.includes(Buffer.from('ppt/slides/slide1.xml')),'it carries slide parts');
  await exportClick('json');await idle();
  const deadline=Date.now()+4000;let exported='';
  while(!exported){try{exported=await readFile(join(downloads,'季度回顾.json'),'utf8');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    if(!exported){if(Date.now()>deadline)throw new Error('PPT JSON download missing');await new Promise(resolve=>setTimeout(resolve,50));}}
  // The export holds the slides without the store's stamps.
  const stored=read()[0]!;assert.deepEqual(JSON.parse(exported),{...stored,slides:stored.slides.map(slideContent)});
  // A stale editor's save lands on the latest deck (decision 70): another writer's description and added slide stay, the
  // person's title stays, and a slide both changed is kept twice, the other writer's marked as changed elsewhere.
  const [first,second]=stored.slides;
  await click(`[data-slide-id="${first!.id}"] [data-slide-select]`);await idle();
  const other=openPptStore(homeDirectory, projectId!);
  try{other.update(id,{description:'远端修改',read_version:stored.version,edited:[first!.id,'remote-added'],
    slides:[{...first!,title:'远端改的页'},second!,{id:'remote-added',title:'远端加的页',bullets:[],notes:''}]});}finally{other.close();}
  // Both edits before the save goes out, so the save carries both against the version the page read.
  await evaluate(`(()=>{for(const [selector,value] of [['[data-ppt-title]','本地标题'],['[data-ppt-slide-title]','本人改的页']]){
    const node=document.querySelector(selector);node.value=value;node.dispatchEvent(new Event('input',{bubbles:true}));}})()`);
  await saved();
  const merged=read()[0]!;
  assert.equal(merged.title,'本地标题');assert.equal(merged.description,'远端修改');
  assert.deepEqual(merged.slides.map(s=>[s.title,s.copy_of??null]),[['本人改的页',null],['远端改的页',first!.id],[second!.title,null],['远端加的页',null]]);
  await waitFor("document.querySelector('[data-ppt-description]').value === '远端修改'");
  assert.equal(await evaluate("document.querySelector('[data-ppt-title]').value"),'本地标题');
  assert.equal(await evaluate("document.querySelector('[data-ppt-slide-title]').value"),'本人改的页');
  assert.equal(await evaluate("document.querySelectorAll('[data-ppt-slide-list] .ppt-slide-row').length"),4);
  assert.equal(await evaluate(`document.querySelector('[data-ppt-slide-list] .ppt-slide-row:nth-child(2) .ppt-slide-copy').textContent`),'另一处的修改');
  assert.equal(await evaluate("document.querySelector('[data-ppt-note].is-error:not([hidden])')"),null);
  await screenshot('editor-merged');
  // Editing the copy makes it the person's own slide: the mark goes, on the page and in the store.
  const copyId=merged.slides[1]!.id;
  await click(`[data-slide-id="${copyId}"] [data-slide-select]`);await idle();await input('[data-ppt-slide-title]','两处合在一起');await saved();
  assert.equal(await evaluate("document.querySelector('.ppt-slide-copy')"),null);
  assert.equal(read()[0]!.slides.filter(s=>s.copy_of).length,0);assert.equal(read()[0]!.slides[1]!.title,'两处合在一起');
  // A save the store refuses blocks publication/export/navigation and retains the local draft.
  const refusal=openPartitionLibraryDatabase(homeDirectory,projectId!, PPT_PLUGIN_ID);
  try{refusal.exec("CREATE TRIGGER fail_ppt_save BEFORE UPDATE OF title ON presentations WHEN NEW.title = '不能丢失的本地标题' BEGIN SELECT RAISE(ABORT, 'fixture save failed'); END");}finally{refusal.close();}
  const remoteVersion=read()[0]!.version;
  await input('[data-ppt-title]','不能丢失的本地标题');await waitFor("document.querySelector('[data-ppt-editor-status]').textContent.endsWith('保存失败')");
  for(const selector of ['[data-ppt-artifact-bar]','[data-ppt-export]','[data-ppt-back]']){if(selector==='[data-ppt-export]') await exportClick('pptx'); else await click(selector);await idle();}
  assert.equal(read()[0]!.version,remoteVersion);assert.equal(read()[0]!.artifact_version,0);
  assert.equal(await evaluate("document.querySelector('[data-ppt-title]').value"),'不能丢失的本地标题');
  assert.equal(await evaluate("document.querySelector('[data-ppt-stage-workspace]').hidden"),false);await screenshot('conflict');
  await moreClick('[data-ppt-reload]');await waitFor("document.querySelector('[data-ppt-confirm]').open");
  await evaluate("document.querySelector('[data-ppt-confirm]').close('cancel')");await idle();assert.equal(await evaluate("document.querySelector('[data-ppt-title]').value"),'不能丢失的本地标题');
  const lifted=openPartitionLibraryDatabase(homeDirectory,projectId!, PPT_PLUGIN_ID);try{lifted.exec('DROP TRIGGER fail_ppt_save');}finally{lifted.close();}
  await moreClick('[data-ppt-reload]');await waitFor("document.querySelector('[data-ppt-confirm]').open");await click('[data-ppt-confirm] [data-confirm-ok]');await idle();
  assert.equal(await evaluate("document.querySelector('[data-ppt-title]').value"),'本地标题');
  // The root-program guard refuses this trigger before either write. This exercises the failure UI and explicit retry.
  const db=openPartitionLibraryDatabase(homeDirectory,projectId!, PPT_PLUGIN_ID);
  try{db.exec("CREATE TRIGGER fail_ppt_ui BEFORE UPDATE OF artifact_version ON presentations WHEN NEW.artifact_version > OLD.artifact_version BEGIN SELECT RAISE(ABORT, 'fixture association failed'); END");
    await click('[data-ppt-artifact-bar]');await idle();assert.equal(read()[0]!.publication_pending,undefined);assert.equal(read()[0]!.artifact_version,0);db.exec('DROP TRIGGER fail_ppt_ui');
  }finally{db.close();}
  await input('[data-ppt-description]','继续编辑保留');await saved();assert.equal(await evaluate("document.querySelector('[data-ppt-artifact-bar]').textContent"),'存为固定版本');await screenshot('recovery');
  // The presentation being edited comes back by itself (specs/archive/page-interaction-flow: a plugin's page reopens the record that was open in it after a reload).
  await reloadPage();await open();await waitFor("document.querySelector('[data-ppt-title]')?.getClientRects().length > 0");await idle();
  await click('[data-ppt-artifact-bar]');await idle();assert.equal(read()[0]!.artifact_version,1);assert.equal(read()[0]!.publication_pending,undefined);assert.equal(read()[0]!.description,'继续编辑保留');
  const denied=await evaluate<number>(`fetch('/projects/${projectId}/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt?project_id=${projectId}',{method:'POST',headers:molisWorkControlHeaders(),body:JSON.stringify({project_id:'wrong',title:'denied'})}).then(r=>r.status)`);
  assert.equal(denied,403);assert.equal(read().length,1);
  assert.equal(await evaluate("document.querySelector('[data-ppt-stage-workspace]').scrollLeft"),0);
  assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'));
  await moreClick('[data-ppt-delete]');await waitFor("document.querySelector('[data-ppt-confirm]').open");await click('[data-ppt-confirm] [data-confirm-ok]');await idle();assert.equal(read().length,0);
});

test("F-plugins-rest-w2-13: a delayed PPT autosave after placement move does not resurrect the moved presentation", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null); if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, browser, "ppt");
  const store = openPptStore(homeDirectory, projectId!);
  const deckA = store.create({ title: "演示 A" });
  const deckB = store.create({ title: "演示 B" });
  store.close();
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=ppt` }, sessionId));
  await browser.waitFor("document.querySelector('[data-plugin-id=ppt]')");
  if (await browser.evaluate("document.body.dataset.desktopSurface") !== "ppt") await browser.click("[data-plugin-strip] [data-plugin-id=ppt]");
  await click(`[data-ppt-id="${deckA.id}"]`);
  await waitFor("document.querySelector('[data-ppt=workbench]').getAttribute('aria-busy') === 'false'");
  await evaluate(`(() => {
    const original = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const response = await original(url, init);
      const path = new URL(url, ${JSON.stringify(origin)}).pathname;
      if (init?.method === "POST" && path.endsWith("/ppt/${deckA.id}") && !window.heldPptSave) {
        window.heldPptSave = true;
        await new Promise(resolve => { window.releasePptMoveSave = resolve; });
      }
      return response;
    }, original);
  })()`);
  await evaluate(`(() => { const el = document.querySelector('[data-ppt-title]'); el.value = '移走前标题'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor("typeof window.releasePptMoveSave === 'function'");
  const reference = molisWorkHostProjectReference({ projectId: projectId!, databasePath: browser.databasePath });
  assert.ok(browser.localHost);
  const caller = { actor_id: "owner", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS } as const;
  const client = bindActionClient(browser.localHost.actionClient(reference), () => caller);
  const subject = { kind: "presentation", id: deckA.id };
  const carried = await client.invoke(pptActions.placementExport, { subject });
  await client.invoke(pptActions.placementRemove, { subject, revision: carried.revision });
  await waitFor(`!document.querySelector('[data-ppt-id="${deckA.id}"]')`);
  await evaluate("window.releasePptMoveSave()");
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await evaluate("document.querySelector('[data-ppt-stage-workspace]').hidden"), true);
  assert.equal(await evaluate(`document.querySelector('[data-ppt-id="${deckA.id}"]')?.classList.contains('is-selected') ?? false`), false);
  await click(`[data-ppt-id="${deckB.id}"]`);
  await waitFor("document.querySelector('[data-ppt=workbench]').getAttribute('aria-busy') === 'false'");
  assert.equal(await evaluate("document.querySelector('[data-ppt-title]').value"), "演示 B");
});
