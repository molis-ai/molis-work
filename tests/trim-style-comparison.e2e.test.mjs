import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {ChromeHarness} from "@molis-ai/molis-work-test-kit/browser";
import {installHostUiText} from "@molis-ai/molis-work-app-local-host";
import {runWithLocale} from "@molis-ai/molis-work-host-base";
import {artifactBrowserUiContribution} from "../apps/workbench/dist/artifacts/index.js";
import {renderMolisWorkWorkbenchStylesheet} from "../apps/workbench/dist/page-assets.js";
import {IMMERSIVE_DIRECTORY_STYLES} from "../apps/workbench/dist/styles/immersive-navigation.js";
installHostUiText();
const html=runWithLocale("zh",()=>artifactBrowserUiContribution.render({surface:"directory",model:{view:{versions:[{version:2,version_uuid:"v2",artifact_id:"doc",title:"项目记录与工作笔记 Project file",artifact_type_id:"sample",lifecycle_state:"archived"},{version:3,version_uuid:"v3",artifact_id:"doc",title:"Sample",artifact_type_id:"sample",lifecycle_state:"active"}]},routePrefix:"",primitives:{escape:String,text:String,formatDate:String}}}));
const sheet=renderMolisWorkWorkbenchStylesheet();

const src = execFileSync("git", ["show","ebf63ad5348c46d772945792ff8eee83fd945169:apps/workbench/src/styles/immersive-navigation.ts"],{encoding:"utf8"});
const old = src.split("export const IMMERSIVE_DIRECTORY_STYLES = `")[1].split("`;")[0];
assert.notEqual(old,IMMERSIVE_DIRECTORY_STYLES);
assert.equal(sheet.split(IMMERSIVE_DIRECTORY_STYLES).length,2);
const before = sheet.replace(IMMERSIVE_DIRECTORY_STYLES,()=>old);
assert.equal(before.length-sheet.length,src.split("\n").slice(355,364).join("\n").length+1);

test("workbench artifact directory: computed styles and layout before and after", {timeout:180000}, async()=>{
  const executable=process.env.MOLIS_WORK_TEST_CHROME;
  assert.ok(executable&&process.platform==='linux');
  const dir=await mkdtemp(join(tmpdir(),'trim-styles-'));
  let harness;
  try {
    harness=await ChromeHarness.start(dir,{executable});
    const page=await harness.page();
    await page.command('Runtime.enable');
    await page.evaluate(`document.open(); document.write('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style id="sheet"></style></head><body class="immersive-workbench"><div class="plugin-stage-shell" id="box" style="container:plugin-stage / inline-size"></div></body></html>');document.close();true`);
    await page.evaluate(`document.getElementById('box').innerHTML=${JSON.stringify(html)};document.querySelectorAll('.mw-stage-entry')[1].insertAdjacentHTML('beforeend','<time>10:45</time>');true`);
    const sheets = [before,sheet];
    let count=0;
    for(const touch of [false,true]){
      for(const width of [320,600,759,760,761,1280]){
        await page.viewport(width,848,touch);
        await page.command('Emulation.setTouchEmulationEnabled',touch?{enabled:true,maxTouchPoints:2}:{enabled:false});
        assert.deepEqual(await page.evaluate("[innerWidth,matchMedia('(pointer: coarse)').matches]"),[width,touch]);
        for(const pane of [Math.min(width,490),...(width>560?[Math.min(width,960)]:[])]){
          for(const open of [false,true]){
            await page.evaluate(`document.querySelector('#box').style.width='${pane}px'; document.querySelector('.mw-stage-item').classList.toggle('is-open',${open});document.querySelector('a.mw-stage-entry').focus();true`);
            const snapshots=[];
            for(const css of sheets) {
              await page.evaluate(`document.querySelector('#sheet').textContent=${JSON.stringify(css)};true`);
              snapshots.push(await page.evaluate(`(async()=>{
                await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
                const rows=Array.from(document.querySelectorAll('.mw-stage-entry'));
                return {rowWidths:rows.map(e=>e.offsetWidth), all:Array.from(document.querySelectorAll('.mw-stage-item, .mw-stage-entry, .mw-stage-entry *'),e=>{
                  const s=getComputedStyle(e);
                  return [e.className,e.getBoundingClientRect().toJSON(),e.scrollHeight,e.scrollWidth,Object.fromEntries(Array.from(s,k=>[k,s.getPropertyValue(k)]))];
                })};
              })()`));
            }
            assert.equal(snapshots[0].rowWidths.length,2);
            assert.ok(snapshots[0].rowWidths.every(x=>x>0));
            assert.ok(snapshots[0].all.length>=10);
            assert.deepEqual(snapshots[1],snapshots[0],JSON.stringify({width,touch,pane,open}));
            count++;
          }
        }
      }
    }
    assert.equal(count,44);
  } finally { try{ await harness?.close(); } finally{await rm(dir,{recursive:true,force:true});} }
});
