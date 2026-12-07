import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { openMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { DEMO_PROJECT_ID } from '@molis-ai/molis-work-app-local-host';
import { openGoalBrowser } from './fixtures/goal-browser.js';
import { REVIEW_EVIDENCE } from "./fixtures/review-evidence.js";
import { GoalProjectApplication } from './fixtures/goal-application.js';
import { pluginFrameBrowser } from './fixtures/plugin-frame-browser.js';

for (const [width,height] of [[1440,900],[1024,400],[390,640]]) {
  test(`Continuous workspace and edge editors at ${width}×${height}`, {timeout:60000}, async t=>{
    const b=await openGoalBrowser(t,true); if(!b)return;
    const {command,sessionId,navigate,origin,projectId,evaluate,click,waitFor,goals}=b;
    const feed=await pluginFrameBrowser(t,b,'feed');
    for(const plugin_id of ['feed']) await addProjectPlugin(b.web, projectId!, plugin_id);

    const app=new GoalProjectApplication(b.store);
    const id=app.goalEvents.createIntent({project_id:DEMO_PROJECT_ID,title:'让项目的下一步清晰可见',outcome:'目标、记录与执行共享一个连续工作区',actor_id:'web-user',actor_kind:'user',idempotency_key:'surface-goal'}).goal.goal_id;
    const before=app.goalEvents.readState(DEMO_PROJECT_ID,id).goal_event_cursor;
    const prefix=`${origin}/projects/${projectId}`;
    await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false},sessionId);
    await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]},sessionId);
    const capture=async(name:string)=>{
      await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
      const dir=process.env.MOLIS_CONTENT_CAPTURE || `${REVIEW_EVIDENCE}/continuous-v11`;await mkdir(dir,{recursive:true});
      const {data}=await command<{data:string}>('Page.captureScreenshot',{format:'png'},sessionId);
      await writeFile(`${dir}/${name}-${width}.png`,Buffer.from(data,'base64'));
    };
    const showDirectory=async()=>{if(width<760&&await evaluate("!document.querySelector('[data-workspace]').classList.contains('is-directory-drawer-open') && Boolean(document.querySelector('[data-directory-show]')?.getClientRects().length)"))await click('[data-directory-show]');};
    const openPlugin=async(plugin:string)=>{await showDirectory();await click(`[data-plugin-id="${plugin}"]`);if(width<760&&await evaluate("document.querySelector('[data-workspace]').classList.contains('is-directory-drawer-open')"))await click('[data-directory-toggle]');};
    /** Creating or picking an item is a centred modal sized to its content, not an edge sheet. */
    const checkEditor=async(selector:string)=>{
      await goals.waitFor(`document.querySelector('${selector}').open`);
      const [frame,r]=await Promise.all([
        evaluate<{left:number;top:number}>(`document.querySelector('iframe[data-plugin-frame="goals"]').getBoundingClientRect().toJSON()`),
        goals.evaluate<any>(`(()=>{const e=document.querySelector('${selector}'),r=e.getBoundingClientRect(),s=getComputedStyle(e);return {top:r.top,left:r.left,right:r.right,bottom:r.bottom,w:r.width,h:r.height,vw:innerWidth,vh:innerHeight,radius:s.borderRadius,shadow:s.boxShadow}})()`),
      ]);
      assert.ok(Math.abs((r.left+r.w/2)-r.vw/2)<2,'horizontally centred');
      assert.ok(Math.abs((r.top+r.h/2)-r.vh/2)<2,'vertically centred');
      assert.ok(r.top>=0&&r.bottom<=r.vh+1&&frame.top+r.bottom<=height+1&&frame.left+r.right<=width+1,'inside the viewport');
      assert.ok(r.h<r.vh,'sized to content, not the full viewport');
      assert.notEqual(r.radius,'0px');assert.notEqual(r.shadow,'none');
    };
    await navigate(()=>command('Page.navigate',{url:prefix+'/goals/'+id},sessionId));
    await goals.clientReady();
    await goals.waitFor(`document.querySelector('[data-goal-frame-surface]:not([hidden])')?.dataset.frameGoal===${JSON.stringify(id)}`);
    await capture('goal-frame');
    await goals.click('[data-frame-empty] [data-frame-add-content]');
    await checkEditor('[data-frame-picker]');await capture('frame-picker');
    await goals.click('[data-frame-picker] footer [data-frame-picker-close]');
    // Creating a Goal starts from the Goals surface: an open Goal pools that directory chrome away.
    await openPlugin('goals');
    await goals.clientReady();
    // Returning from a Goal used to leave data-expanded set with nothing expanded, which hid this
    // whole toolbar; the canvas now asks whether a Goal actually covers it.
    await goals.waitFor("(()=>{const b=document.querySelector('[data-open-create]');return b && getComputedStyle(b).visibility === 'visible' && b.getBoundingClientRect().width > 0})()");
    await goals.click('[data-open-create]');
    await checkEditor('[data-create-dialog]');await capture('goal-create');
    const inner=await goals.evaluate<any>("(()=>{const s=getComputedStyle(document.querySelector('[data-create-form]'));return {radius:s.borderRadius,shadow:s.boxShadow,border:s.borderTopWidth}})()");
    assert.deepEqual(inner,{radius:'0px',shadow:'none',border:'0px'},'the modal carries the frame; its form stays one continuous surface');
    const compactHeight=width>760?400:500;
    await command('Emulation.setDeviceMetricsOverride',{width,height:compactHeight,deviceScaleFactor:1,mobile:false},sessionId);
    await goals.click('[data-create-dialog] .form-disclosure > summary');
    const createLayout=async()=>{
      const [frame,layout]=await Promise.all([
        evaluate<{left:number;top:number}>(`document.querySelector('iframe[data-plugin-frame="goals"]').getBoundingClientRect().toJSON()`),
        goals.evaluate<any>("(()=>{const f=document.querySelector('[data-create-form]'),b=f.querySelector('.dialog-body'),h=f.querySelector('header').getBoundingClientRect(),r=f.querySelector('footer').getBoundingClientRect(),q=b.getBoundingClientRect();return {header:h.bottom,footer:r.top,bottom:r.bottom,x:q.x+20,y:q.y+20,bodyHeight:b.clientHeight,bodyScroll:b.scrollHeight,vh:innerHeight}})()"),
      ]);
      return {...layout,absX:frame.left+layout.x,absY:frame.top+layout.y,absBottom:frame.top+layout.bottom};
    };
    const compact=await createLayout();assert.ok(compact.bodyScroll>compact.bodyHeight&&compact.bodyHeight>60,'compact create-dialog layout: '+JSON.stringify(compact));
    await command('Input.dispatchMouseEvent',{type:'mouseWheel',x:compact.absX,y:compact.absY,deltaX:0,deltaY:420},sessionId);
    await goals.waitFor("document.querySelector('[data-create-dialog] .dialog-body').scrollTop>0");
    const scrolled=await createLayout();assert.equal(scrolled.header,compact.header);assert.equal(scrolled.footer,compact.footer);assert.ok(scrolled.absBottom<=compactHeight+1);
    await capture('goal-create-expanded-low');
    await command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false},sessionId);
    await goals.click('[data-create-dialog] footer [data-close-create]');
    if(width<760&&await evaluate("document.querySelector('[data-workspace]').classList.contains('is-directory-drawer-open')"))await click('[data-directory-toggle]');
    await b.openGoalWork(id);
    const fillsPane=await goals.evaluate<any>(`(()=>{const e=document.querySelector('[data-goal-node-workspace]'),r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect(),s=getComputedStyle(e),list=document.querySelector('[data-goal-stage-list]'),listBox=list?.getBoundingClientRect(),listShown=${width}>=761 && getComputedStyle(list||document.body).display==='block' && listBox && listBox.width>0;return {gap:[r.top-p.top,p.bottom-r.bottom,r.left-p.left,p.right-r.right],radius:s.borderRadius,shadow:s.boxShadow,listWidth:listShown?Math.round(listBox.width):0}})()`);
    if (width >= 761) {
      assert.ok(Math.abs(fillsPane.gap[0]) < 1 && Math.abs(fillsPane.gap[1]) < 1 && Math.abs(fillsPane.gap[3]) < 1);
      assert.ok(Math.abs(fillsPane.gap[2] - fillsPane.listWidth) <= 2, "Workspace sits beside the list rail " + JSON.stringify(fillsPane));
      const toolbar = await goals.evaluate<{bottom:number;listTop:number;right:number;railRight:number}>("(() => { const t=document.querySelector('[data-goal-stage-chrome]').getBoundingClientRect(),l=document.querySelector('.goal-stage-list').getBoundingClientRect(); return {bottom:t.bottom,listTop:l.top,right:t.right,railRight:l.right}; })()");
      assert.ok(toolbar.bottom <= toolbar.listTop && toolbar.right <= toolbar.railRight, 'Toolbar remains above its list and inside its rail: ' + JSON.stringify(toolbar));
    } else {
      assert.deepEqual(fillsPane.gap,[0,0,0,0]);
    }
    assert.equal(fillsPane.radius,'0px');assert.equal(fillsPane.shadow,'none');
    await goals.click('[data-record-menu] > summary');await goals.click('[data-record-menu] [data-event-form-open=note]');
    await goals.waitFor("document.activeElement?.name==='note'");
    await goals.frameCommand('Input.insertText',{text:'让内容接上工作区，阅读和操作留在原处。'});
    await capture('goal-note');
    await evaluate("localStorage.setItem('molis-work:theme','dark');dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:'dark'}))");
    await goals.waitFor("document.documentElement.dataset.resolvedTheme==='dark'");
    await capture('goal-note-dark');
    await goals.click('[data-event-form=note] footer [data-event-back]');
    await goals.click('[data-goal-collapse]');
    await goals.waitFor("document.querySelector('[data-goal-frame-surface]')?.hidden===false");
    assert.ok(await evaluate<number>("document.querySelector('[data-titlebar-tabs]').getBoundingClientRect().height")>0);
    await evaluate("localStorage.setItem('molis-work:theme','light');dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:'light'}))");
    await openPlugin('feed');await feed.waitFor("document.querySelector('[data-feed-workbench]')");await capture('feed');
    await feed.click('[data-feed-source-header] [data-feed-add-toggle]');
    // Adding a source opens in the Feed work surface beside its source rail (specs/archive/feed-source-workbench), not as a centred modal.
    await feed.waitFor("!document.querySelector('[data-feed-sources-dialog]').hidden");
    const setup=await feed.evaluate<any>("(()=>{const p=document.querySelector('[data-feed-sources-dialog]').getBoundingClientRect(),rail=document.querySelector('[data-feed-source-rail]'),r=rail&&rail.getClientRects().length?rail.getBoundingClientRect():null;return {left:p.left,right:p.right,top:p.top,bottom:p.bottom,w:p.width,railRight:r?r.right:null,viewportWidth:innerWidth,viewportHeight:innerHeight}})()");
    const feedFrame=await evaluate<{left:number;top:number}>("document.querySelector('[data-work-surface=feed] iframe[data-plugin-frame=feed]').getBoundingClientRect().toJSON()");
    assert.ok(setup.top>=0&&setup.bottom<=setup.viewportHeight&&setup.right<=setup.viewportWidth+1&&setup.w>0&&feedFrame.top+setup.bottom<=height&&feedFrame.left+setup.right<=width+1,'setup stays inside the viewport: '+JSON.stringify({setup,feedFrame}));
    if(setup.railRight!==null)assert.ok(setup.left>=setup.railRight-1,'setup sits beside the source rail, not under it: '+JSON.stringify(setup));
    await feed.click('[data-feed-choose-kind=custom_rss]');await capture('feed-editor');
    const focusEvidence=[];
    for(const theme of ['light','dark']){
      await evaluate(`localStorage.setItem('molis-work:theme','${theme}');dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:'${theme}'}))`);
      await feed.waitFor(`document.documentElement.dataset.resolvedTheme==='${theme}'`);
      await feed.evaluate("document.querySelector('[data-feed-source-value=custom_rss]').focus()", undefined, "person");
      for(const kind of ['input','select']){
        if(kind==='select'){
          await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9},sessionId);
          await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9},sessionId);
        }
        const focus=await feed.evaluate<any>(`(()=>{const e=document.activeElement,s=getComputedStyle(e),bg=getComputedStyle(e.closest('[data-feed-sources-dialog]')).backgroundColor,c=document.createElement('canvas');c.width=c.height=1;const x=c.getContext('2d');x.fillStyle=bg;x.fillRect(0,0,1,1);const a=[...x.getImageData(0,0,1,1).data];x.fillStyle=s.outlineStyle!=='none'?s.outlineColor:s.borderTopColor;x.fillRect(0,0,1,1);const b=[...x.getImageData(0,0,1,1).data];const lum=v=>v.slice(0,3).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4).reduce((t,n,i)=>t+n*[.2126,.7152,.0722][i],0),l=lum(a),m=lum(b);return {tag:e.tagName,visible:e.matches(':focus-visible'),outline:s.outline,outlineStyle:s.outlineStyle,shadow:s.boxShadow,contrast:(Math.max(l,m)+.05)/(Math.min(l,m)+.05)}})()`);
        assert.equal(focus.tag,kind==='select'?'BUTTON':'INPUT');assert.equal(focus.visible,true);
        // Soft Workbench focus (DESIGN.md → Focus): a plain field or control takes a 2px copper stroke; a field-styled
        // control (`mw-input`, the `mw-select` trigger) takes a copper edge with a soft halo instead. Either way exactly one
        // indicator, at 3:1 or better.
        const stroke=focus.outlineStyle!=='none';
        if(stroke){assert.match(focus.outline,/solid 2px/,JSON.stringify(focus));assert.equal(focus.shadow,'none',JSON.stringify(focus));}
        else assert.match(focus.shadow,/ 3px$/,JSON.stringify(focus));
        assert.ok(focus.contrast>=3,JSON.stringify(focus));
        if(kind==='select') assert.equal(await feed.evaluate("document.activeElement.matches('[data-mw-select-trigger]')"),true);
        focusEvidence.push({theme,kind,...focus});
      }
      await feed.evaluate("document.querySelector('[data-feed-source-value=custom_rss]').focus()", undefined, "person");
      if(theme==='dark')await capture('feed-editor-dark');
    }
    await writeFile(`${process.env.MOLIS_CONTENT_CAPTURE || `${REVIEW_EVIDENCE}/continuous-v11`}/feed-focus-${width}.json`,JSON.stringify(focusEvidence,null,2));
    await evaluate("localStorage.setItem('molis-work:theme','light');dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:'light'}))");
    await feed.click('[data-feed-sources-dialog] footer [data-feed-sources-close]');
    await feed.waitFor("document.querySelector('[data-feed-sources-dialog]').hidden");
    await navigate(()=>command('Page.navigate',{url:prefix+'/settings/general'},sessionId));await capture('settings');
    assert.equal(await evaluate('document.scrollingElement.scrollHeight<=innerHeight+1'),true);
    assert.equal(app.goalEvents.readState(DEMO_PROJECT_ID,id).goal_event_cursor,before,'cancelled note is not written');
  });
}
