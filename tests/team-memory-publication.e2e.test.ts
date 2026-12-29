import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import "@molis-ai/molis-work-app-local-host";
import { ensureStorageSpace, releaseHeldHomeSqlite, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { handleTeamMemoryHttp } from "../apps/local-host/dist/team-memory-http.js";

test("Memory panel reload checks the original publication after a lost response and only a new confirmation publishes again", {timeout:90_000}, async t=>{
  const executable=locateTestChrome();
  if (!executable) { t.skip("Requires isolated test browser"); return; }
  const dir=await realpath(await mkdtemp(join(tmpdir(),"team-memory-browser-")));
  const home=join(dir,"replica"), guest=join(dir,"second-replica");
  const lease={userId:"alice", applicationId:"work",authOrigin:"https://auth.invalid", signal:new AbortController().signal,
    assertCurrent(){},async accessToken(){return this.userId;}};
  const authority={home,lease,teamId:"team",assertCurrent(){}};
  const receiver={...authority,home:guest,lease:{...lease,userId:"bob"}};
  let current=authority, locale="zh", readOnly=false, canManage=false;
  const prev=process.env.MOLIS_WORK_SYNC_ORIGIN;
  t.after(async()=>{
    if(prev===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=prev;
    releaseHeldHomeSqlite(home);
    releaseHeldHomeSqlite(guest);
    await rm(dir,{recursive:true,force:true});
  });
  for(const replica of [home,guest])ensureStorageSpace(replica,teamStorageSpace(lease.authOrigin,lease.applicationId,"team"));
  process.env.MOLIS_WORK_SYNC_ORIGIN="https://sync.invalid";
  const entries=new Map<string,string>(), sent:string[]=[], removed:string[]=[], edits:string[]=[];
  const fetchReal=globalThis.fetch;
  t.mock.method(globalThis,"fetch",async(url:URL|string,init:RequestInit)=>{
    if(new URL(url).origin!=="https://sync.invalid")return fetchReal(url,init);
    const viewerUserId=new Headers(init.headers).get("authorization")?.slice(7);
    if(!init.body)return Response.json({teamId:"team",viewerUserId,entries:Array.from(entries,([id,text])=>
      ({id,text,publisherUserId:"alice",reviewedBy:null})),removed,cursor:entries.size+removed.length*2,hasMore:false,canManage});
    const body=JSON.parse(String(init.body));
    if(new URL(url).pathname.endsWith("/retract")){
      assert.equal(viewerUserId,"alice");
      assert.ok(entries.delete(body.id));
      removed.push(body.id);
      return Response.json({id:body.id});
    }
    if(new URL(url).pathname.endsWith("/edit")){
      edits.push(body.text);
      entries.set(body.id,body.text);
      return Response.json({id:body.id});
    }
    const {clientId,text,confirmed}=body;
    assert.equal(confirmed,true);
    sent.push(clientId);
    const id=clientId.replaceAll("-","").repeat(2);
    entries.set(id,text);
    if(sent.length===1)throw new Error("receipt lost");
    return Response.json({id});
  });
  const source=new URL("../apps/workbench/src/browser/team-space-switcher.ts",import.meta.url);
  const bundled=await build({stdin:{resolveDir:dirname(fileURLToPath(source)),contents:`
    export {teamMemoryPanel} from "./team-space-switcher.ts";
    export {installTextForTest,t} from "@molis-ai/molis-work-plugin-sdk/ui";
  `},bundle:true,write:false,format:"iife",globalName:"Memory"});
  const packs=new Map<string,Record<string,string>>();
  for(const language of ["zh","en","ja"]){
    const file=new URL("../../resources/locales/"+language+".json",source);
    const messages: Record<string,string>=JSON.parse(await readFile(file,"utf8")).messages;
    packs.set(language,Object.fromEntries(Object.entries(messages).filter(([key])=>
      key.startsWith("workbench.team-memory.")||key==="workbench.settings-memory.edit"||key==="common.control.confirm"||key==="common.control.cancel"||key==="workbench.spaces.unavailable")));
  }
  const server=createServer((req,res)=>{
    const url=new URL(req.url!,"http://localhost");
    if(url.pathname.startsWith("/api/team-memory")){void handleTeamMemoryHttp(req,res,url,current);return;}
    if(url.pathname==="/panel.js"){res.writeHead(200,{"content-type":"text/javascript"});res.end(bundled.outputFiles[0]!.text);return;}
    if(url.pathname!=="/"){res.writeHead(204);res.end();return;}
    res.writeHead(200,{"content-type":"text/html; charset=utf-8"});
    res.end(`<!doctype html><body><script>
      const words=${JSON.stringify(packs.get(locale))}, locale=${JSON.stringify(locale)};
      ${UI_REQUEST_CLIENT_SCRIPT}
      globalThis.molisWorkRequest=Object.assign(async(url,opts)=>{
        const reply=await fetch(url,{...opts,body:JSON.stringify(opts.body)});
        const data=await reply.json();if(!reply.ok)throw data;return data;
      },globalThis.molisWorkRequest);
    </script><script src="/panel.js"></script><script>
      Memory.installTextForTest({locale,packs:[{format_version:1,owner:"workbench",locale,messages:words}]});
      globalThis.t=Memory.t;
      const panel=Memory.teamMemoryPanel("team","测试团队",${readOnly},new AbortController().signal);
      document.body.append(panel);panel.open=true;
    </script>`);
  }).listen(0,"127.0.0.1");
  await once(server,"listening");
  const address=server.address();assert.ok(address&&typeof address!=="string");
  t.after(()=>server.close());
  const browser=await ChromeHarness.start(join(dir,"browser"),{executable});
  try {
    const page=await browser.page();
    const open=async()=>{
      await page.command("Page.navigate",{url:"about:blank"});
      await page.wait("location.href==='about:blank'");
      await page.command("Page.navigate",{url:"http://127.0.0.1:"+address.port+"/"});
      await page.wait(readOnly ? "!!document.querySelector('details li')" : "!!document.querySelector('details>button:not([hidden])')");
    };
    const retry=`document.querySelector('li:first-child button')?.textContent === ${JSON.stringify(packs.get("zh")!["workbench.team-memory.retry"])}`;
    const publish=async()=>{
      await page.fill("details>textarea","只发布一次");
      await page.click("details>button");
      await page.wait("document.querySelector('dialog[open] h2')?.textContent.includes('测试团队')");
      await page.wait("document.querySelector('dialog[open]')?.innerText.includes('只发布一次')");
      await page.wait("document.querySelector('dialog[open]')?.innerText.includes('随时收回')");
      await page.click("dialog button[type=submit]");
    };
    await open();
    await publish();
    await page.wait(retry);
    assert.equal(await page.evaluate("document.querySelector('li small')?.textContent.includes('测试团队')"),true);
    await page.command("Page.navigate",{url:"about:blank"});
    await page.wait("location.href==='about:blank'");
    releaseHeldHomeSqlite(home);
    await open();
    await page.wait(retry);
    assert.equal(await page.evaluate("document.querySelector('li small')?.textContent.includes('测试团队')"),true);
    assert.equal(sent.length,1);
    await page.click("li:first-child button");
    await page.wait(`!(${retry}) && document.querySelectorAll('li').length===1`);
    assert.equal(sent.length,2);
    assert.equal(sent[0],sent[1]);
    assert.equal(entries.size,1);
    await publish();
    await page.wait(`document.querySelectorAll('li').length===2 && !(${retry})`);
    assert.notEqual(sent[1],sent[2]);
    assert.deepEqual([...entries.values()],["只发布一次","只发布一次"]);

    readOnly=true;
    for (const [language,words] of packs) {
      locale=language;
      current=receiver;
      await open();
      assert.equal(await page.evaluate("document.querySelectorAll('li').length"),2);
      assert.equal(await page.evaluate("document.querySelectorAll('details button').length"),0);
      current=authority;
      await open();
      assert.equal(await page.evaluate("document.querySelector('li button')?.textContent"),words["workbench.team-memory.retract"]);
      assert.equal(await page.evaluate("document.querySelector('details>textarea')===null"),true);
    }
    await page.click("li:first-child button");
    await page.wait("document.querySelectorAll('li').length===1");
    assert.equal(removed.length,1);
    current=receiver;
    await open();
    assert.equal(await page.evaluate("document.querySelectorAll('li').length"),1);
    assert.equal(sent.length,3);

    // Editing keeps the lines as they were written, and confirming without a change publishes nothing.
    canManage=true; readOnly=false; locale="zh"; current=authority;
    const written="发版前：\n- 先看日志\n- 再切流量", [id]=entries.keys();
    entries.clear(); entries.set(id!,written);
    releaseHeldHomeSqlite(home);
    await open();
    await page.wait("document.querySelectorAll('li').length===1");
    const edit=async()=>{
      await page.evaluate("[...document.querySelectorAll('li button')].find(button=>button.textContent==='"+packs.get("zh")!["workbench.settings-memory.edit"]+"').click()");
      await page.wait("!!document.querySelector('dialog[open] textarea')");
      assert.equal(await page.evaluate("document.querySelector('dialog[open] textarea').value"),written);
    };
    await edit();
    await page.click("dialog button[type=submit]");
    await page.wait("!document.querySelector('dialog[open]')");
    assert.deepEqual(edits,[]);
    await edit();
    await page.evaluate("document.querySelector('dialog[open] textarea').value+='\\n- 最后通知'");
    await page.click("dialog button[type=submit]");
    await page.wait("document.querySelector('li p')?.textContent.includes('最后通知')");
    assert.deepEqual(edits,[written+"\n- 最后通知"]);
  } finally { await browser.close(); }
});
