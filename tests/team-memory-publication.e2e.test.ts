import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import "@molis-ai/molis-work-app-local-host";
import { ensureStorageSpace, releaseHeldHomeSqlite, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { handleTeamMemoryHttp } from "../apps/local-host/dist/team-memory-http.js";

test("Memory panel reload checks the original publication after a lost response and only a new confirmation publishes again", {timeout:90_000}, async t=>{
  const executable=locateTestChrome();
  if (!executable) { t.skip("Requires isolated test browser"); return; }
  const dir=await realpath(await mkdtemp(join(tmpdir(),"team-memory-browser-")));
  const home=join(dir,"replica");
  const lease={userId:"alice", applicationId:"work",authOrigin:"https://auth.invalid", signal:new AbortController().signal,
    assertCurrent(){},async accessToken(){return "test";}};
  const authority={home,lease,teamId:"team",assertCurrent(){}};
  const prev=process.env.MOLIS_WORK_SYNC_ORIGIN;
  t.after(async()=>{
    if(prev===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=prev;
    releaseHeldHomeSqlite(home);
    await rm(dir,{recursive:true,force:true});
  });
  ensureStorageSpace(home,teamStorageSpace(lease.authOrigin,lease.applicationId,"team"));
  process.env.MOLIS_WORK_SYNC_ORIGIN="https://sync.invalid";
  const entries=new Map<string,string>(), sent:string[]=[];
  const fetchReal=globalThis.fetch;
  t.mock.method(globalThis,"fetch",async(url:URL|string,init:RequestInit)=>{
    if(new URL(url).origin!=="https://sync.invalid")return fetchReal(url,init);
    if(!init.body)return Response.json({teamId:"team",viewerUserId:"alice",entries:Array.from(entries,([id,text])=>
      ({id,text,publisherUserId:"alice",reviewedBy:null})),removed:[],cursor:entries.size,hasMore:false,canManage:false});
    const {clientId,text,confirmed}=JSON.parse(String(init.body));
    assert.equal(confirmed,true);
    sent.push(clientId);
    entries.set(clientId,text);
    if(sent.length===1)throw new Error("receipt lost");
    return Response.json({id:"a".repeat(64)});
  });
  const source=new URL("../apps/workbench/src/browser/team-memory.ts",import.meta.url);
  const bundled=await build({stdin:{resolveDir:dirname(fileURLToPath(source)),contents:`
    export {teamMemoryPanel} from "./team-memory.ts";
    export {installTextForTest,t} from "@molis-ai/molis-work-plugin-sdk/ui";
  `},bundle:true,write:false,format:"iife",globalName:"Memory"});
  const {messages}=JSON.parse(await readFile(new URL("../../resources/locales/zh.json",source),"utf8"));
  const server=createServer((req,res)=>{
    const url=new URL(req.url!,"http://localhost");
    if(url.pathname.startsWith("/api/team-memory")){void handleTeamMemoryHttp(req,res,url,authority);return;}
    if(url.pathname==="/panel.js"){res.writeHead(200,{"content-type":"text/javascript"});res.end(bundled.outputFiles[0]!.text);return;}
    if(url.pathname!=="/"){res.writeHead(204);res.end();return;}
    res.writeHead(200,{"content-type":"text/html; charset=utf-8"});
    res.end(`<!doctype html><body><script>
      const words=${JSON.stringify(Object.fromEntries(Object.entries(messages).filter(([key])=>key.startsWith("workbench.team-memory.")||key==="common.control.cancel")))};
      globalThis.molisWorkRequest=async(url,opts)=>{
        const reply=await fetch(url,{...opts,body:JSON.stringify(opts.body)});
        const data=await reply.json();if(!reply.ok)throw data;return data;
      };
      molisWorkRequest.text=()=>"unavailable";
    </script><script src="/panel.js"></script><script>
      Memory.installTextForTest({locale:"zh",packs:[{format_version:1,owner:"workbench",locale:"zh",messages:words}]});
      globalThis.t=Memory.t;
      const panel=Memory.teamMemoryPanel("team","测试团队",false,new AbortController().signal);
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
      await page.command("Page.navigate",{url:"http://127.0.0.1:"+address.port+"/"});
      await page.wait("!!document.querySelector('details>button:not([hidden])')");
    };
    const publish=async()=>{
      await page.fill("details>textarea","只发布一次");
      await page.click("details>button");
      await page.wait("document.querySelector('dialog[open]')?.innerText.includes('只发布一次')");
      await page.wait("document.querySelector('dialog[open]')?.innerText.includes('随时收回')");
      await page.click("dialog button[type=submit]");
    };
    await open();
    await publish();
    await page.wait("document.body.innerText.includes('核对发布结果')");
    await page.command("Page.navigate",{url:"about:blank"});
    await page.wait("location.href==='about:blank'");
    releaseHeldHomeSqlite(home);
    await open();
    await page.wait("document.body.innerText.includes('核对发布结果')");
    assert.equal(sent.length,1);
    await page.click("li:first-child button");
    await page.wait("!document.body.innerText.includes('核对发布结果') && document.querySelectorAll('li').length===1");
    assert.equal(sent.length,2);
    assert.equal(sent[0],sent[1]);
    assert.equal(entries.size,1);
    await publish();
    await page.wait("document.querySelectorAll('li').length===2 && !document.body.innerText.includes('核对发布结果')");
    assert.notEqual(sent[1],sent[2]);
    assert.deepEqual([...entries.values()],["只发布一次","只发布一次"]);
  } finally { await browser.close(); }
});
