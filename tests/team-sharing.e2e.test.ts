import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ensureStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { bindTeamCatalogAuthority } from "../apps/local-host/dist/team-spaces.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";

test("team sharing confirms a takeover and defaults ordinary invitations to view", async t => {
  const executable = locateTestChrome();
  if (!executable) { t.skip("Requires isolated test browser"); return; }
  const dir = await realpath(await mkdtemp(join(tmpdir(), "team-sharing-browser-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = new URL("../apps/workbench/src/browser/project-sharing.ts", import.meta.url);
  const bundled = await build({ stdin: { resolveDir: dirname(fileURLToPath(source)), contents:
    'export {bindProjectSharing,projectInvitations} from "./project-sharing.ts"; ' +
    'export {bindMyWorkbench} from "./team-workbench.ts"; export {teamAiPanel} from "./team-space-switcher.ts"; export {installTextForTest,t} from "@molis-ai/molis-work-plugin-sdk/ui";' },
    bundle: true, write: false, format: "iife", globalName: "Sharing" });
  const calls: Record<string, unknown>[] = [];
  let locale = "zh", taken = false, unanswered = false;
  const packs = new Map<string, Record<string,string>>();
  for (const lang of ["zh", "en", "ja"]) {
    const raw = await readFile(new URL("../../resources/locales/" + lang + ".json", source), "utf8");
    packs.set(lang, JSON.parse(raw).messages);
  }
  const server = createServer(async (req,res) => {
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname === "/api/team-ai") {
      let text = "";
      for await (const chunk of req) text += chunk;
      calls.push(JSON.parse(text));
      if (unanswered) { req.socket.destroy(); return; }
      res.end(JSON.stringify({text:"Visible only here",label:"Team model"}));
      return;
    }
    if (url.pathname === "/api/spaces") {
      res.end(JSON.stringify({current:{teamId:"team"},status:{teamId:"team",role:req.headers["x-role"]},
        teams:[{name:"Studio",space:{teamId:"team"}}]}));
      return;
    }
    if (url.pathname === "/api/team-workbench") {
      res.end(JSON.stringify({rows:[]}));
      return;
    }
    if (url.pathname === "/api/team-projects") {
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const action = JSON.parse(body);
        calls.push(action);
        taken ||= action.action === "takeover";
        res.end(JSON.stringify({ accepted: true }));
      } else if (!url.searchParams.has("projectId")) {
        res.end(JSON.stringify({notices:[],pending:["invite","transfer"].map(kind =>
          ({id:kind,kind,role:"viewer",from:"B",projectId:"p",revision:1}))}));
      } else {
        res.end(JSON.stringify({ revision: taken ? 2 : 1, me:"a", manager:taken, responsible:taken, recover:!taken, vacant:!taken,
          lead:taken ? "a" : "gone", directory:[{ userId:"a", membershipId:"ma", name:"A", role:"OWNER" },
          { userId:"b", membershipId:"mb", name:"B", role:"MEMBER" }], members:[], pending:[] }));
      }
      return;
    }
    if (url.pathname === "/panel.js") { res.setHeader("Content-Type","text/javascript"); res.end(bundled.outputFiles[0]!.text); return; }
    if (url.pathname !== "/") { res.writeHead(204); res.end(); return; }
    res.setHeader("Content-Type","text/html; charset=utf-8");
    res.end(`<!doctype html><style>select,button{max-width:100%}fieldset{min-inline-size:0;overflow-wrap:anywhere}</style>
      <details data-project-sharing="p" data-team="team" data-readonly="false"><summary>Project</summary></details>
      <script src="/panel.js"></script><script>
        const locale=${JSON.stringify(locale)},messages=${JSON.stringify(packs.get(locale))};
        Sharing.installTextForTest({locale,packs:[{format_version:1,owner:"workbench",locale,messages}]});
        globalThis.t=Sharing.t;
        globalThis.molisWorkRequest=Object.assign(async (url,init)=> (await fetch(url,{...init,headers:{"x-role":document.body.dataset.role || "OWNER"},body:JSON.stringify(init.body)})).json(),
          {show(target,error){target.textContent="Shown: "+error.name;}});
        Sharing.bindProjectSharing(document.querySelector("details"));
      </script>`);
  }).listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => { server.close(); });
  const address=server.address();
  assert.ok(address && typeof address!=="string");
  const browser=await ChromeHarness.start(join(dir,"browser"), {executable});
  try {
    const page=await browser.page();
    for (locale of ["zh","en","ja"]) {
      taken=false;
      calls.length=0;
      await page.command("Page.navigate",{url:"about:blank"});
      await page.wait("location.href==='about:blank'");
      await page.command("Page.navigate",{url:"http://127.0.0.1:"+address.port+"/"});
      await page.wait("typeof globalThis.molisWorkRequest==='function'");
      await page.click("summary");
      await page.wait("!!document.querySelector('fieldset > button')");
      assert.equal(await page.evaluate("document.querySelector('fieldset > button').textContent"),packs.get(locale)!["workbench.sharing.takeover"]);
      await page.click("fieldset > button");
      await page.wait("!!document.querySelector('dialog[open]')");
      const dialogText = "document.querySelector('dialog[open] p').textContent";
      const messages = packs.get(locale)!;
      assert.equal(await page.evaluate(dialogText), messages["workbench.sharing.confirm-takeover"]);
      assert.equal(calls.length,0);
      await page.click("dialog button[type=submit]");
      await page.wait("!!document.querySelector('fieldset p select + select')");
      assert.equal(calls[0]?.action,"takeover");
      assert.equal(calls[0]?.confirm,true);
      await page.click("fieldset p select + select + button");
      await page.wait("!!document.querySelector('dialog[open]')");
      await page.click("dialog button[type=submit]");
      await page.wait("!document.querySelector('fieldset').disabled");
      assert.equal(calls[1]?.role,"viewer");
      assert.equal(calls[1]?.membershipId,"mb");
      await page.click("fieldset details summary");
      assert.equal(await page.evaluate("document.querySelector('fieldset details option[value=byok]') === null"), true);
      await page.evaluate("document.querySelector('fieldset textarea').value='Summarize in private'");
      await page.click("fieldset details button");
      await page.wait("document.querySelector('fieldset details [role=status]').textContent.includes('Visible only here')");
      assert.equal(calls[2]?.track,"managed");
      assert.equal(calls[2]?.teamId,"team");
      assert.equal(calls[2]?.projectId,"p");
      assert.equal(calls[2]?.source,"guidance");
      assert.equal(calls[2]?.prompt,"Summarize in private");
      // With no answer the failure says itself, and asking the same again is the same request; another question is another.
      const answered = "document.querySelector('fieldset details [role=status]').textContent";
      unanswered=true;
      await page.click("fieldset details button");
      await page.wait(answered+"==='Shown: TypeError' && !document.querySelector('fieldset details button').disabled");
      unanswered=false;
      const lost=calls.length-1;
      await page.click("fieldset details button");
      await page.wait(answered+".includes('Visible only here')");
      assert.notEqual(calls[lost]?.requestId,calls[2]?.requestId);
      assert.equal(calls.at(-1)?.requestId,calls[lost]?.requestId);
      assert.equal(calls.at(-1)?.source,"guidance");
      const asked=calls.length;

      await page.evaluate(`document.body.replaceChildren(Sharing.projectInvitations("team",false,new AbortController().signal))`);
      await page.click("summary");
      await page.wait("document.querySelectorAll('fieldset > p').length===2");
      for (const [i,expected] of [messages["workbench.sharing.history"],messages["workbench.sharing.lead-history"]].entries()) {
        await page.click("fieldset > p:nth-child("+(i+1)+") button");
        await page.wait("!!document.querySelector('dialog[open]')");
        assert.equal(await page.evaluate(dialogText),expected);
        await page.click("dialog button[type=button]");
        await page.wait("!document.querySelector('dialog[open]') && !document.querySelector('fieldset').disabled");
      }
      assert.equal(calls.length,asked,"cancelling either invitation writes nothing");

      for (const role of ["OWNER","ADMIN","MEMBER"]) {
        await page.evaluate(`(() => {
          window.unbindDesk?.();
          document.body.dataset.role = ${JSON.stringify(role)};
          document.body.dataset.workbenchSpace = "team";
          document.body.innerHTML = '<div data-my-workbench></div>';
          window.unbindDesk = Sharing.bindMyWorkbench(document.body);
        })()`);
        await page.wait("!!document.querySelector('.desk-panel summary')");
        assert.equal(await page.evaluate("document.body.innerText.trim()"),messages["workbench.desk.products"]);
        await page.click(".desk-panel summary");
        await page.wait("!!document.querySelector('.desk-panel .desk-actions button')");
        const visibility = messages["workbench.desk.save-visibility"]!;
        assert.ok(!(await page.evaluate<string>("document.body.innerText")).includes(visibility));
        await page.click(".desk-panel .desk-actions button");
        await page.wait("!!document.querySelector('.desk-panel textarea')");
        const form = await page.evaluate<string>("document.body.innerText");
        assert.ok(form.includes("Studio"));
        assert.equal(form.includes(visibility),role !== "OWNER");
        await page.evaluate(`(() => {
          const status = { teamId:"team", role:document.body.dataset.role };
          document.body.replaceChildren(Sharing.teamAiPanel(new AbortController().signal, status));
          document.querySelector('.team-ai-fields textarea').value='Team request';
        })()`);
        assert.equal(await page.evaluate("document.querySelector('.team-ai-settings select') === null"), true, role);
        const sent: number = calls.length;
        await page.click(".team-ai-settings summary");
        await page.click(".team-ai-fields button");
        await page.wait("document.querySelector('.team-ai-fields textarea:nth-of-type(2)').value === 'Visible only here'");
        assert.equal(calls.length, sent + 1, role);
        assert.equal(calls[sent]?.track, "managed", role);
      }
    }
  } finally { await browser.close(); }
});

test("the project's own General settings expose sharing and reserve renaming for managers", async t => {
  const executable = locateTestChrome();
  if (!executable) { t.skip("Requires isolated test browser"); return; }
  const dir = await realpath(await mkdtemp(join(tmpdir(), "team-settings-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const teamHome = join(dir, "team"), teamId = "review";
  ensureStorageSpace(teamHome, teamStorageSpace("https://auth.example.test", "work", teamId));
  const assertTeamCurrent = () => {};
  const projectAccess: import("@molis-ai/molis-work-contracts/platform/storage").TeamProjectAccess[] = [];
  const currentStatus = () => ({ teamId, role: "OWNER", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
        limitBytes: 0, usedBytes: 0, planCode: null, creditBalance: null,
        membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess, abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } } as const);
  t.after(bindTeamCatalogAuthority(teamHome, {
    assertCurrent: assertTeamCurrent, currentStatus, readStatus: async () => currentStatus(),
  }));

  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: teamHome });
  try {
    for (const role of ["manager", "viewer"] as const) {
      const { project_id: projectId } = await catalog.createProject({ display_name: role, actor_id: "teammate" });
      projectAccess.push({ projectId, role, explicitRole: role, responsible: 0, deleted: 0, epoch: 0, revision: 1 });
    }
  } finally { catalog.close(); }
  const host = await serveTestHost(null, { home: teamHome, assertAccountCurrent: assertTeamCurrent });
  t.after(() => host.close());
  const browser = await ChromeHarness.start(join(dir, "browser"), { executable });
  try {
    for (const grant of projectAccess) {
      const page = await browser.page();
      await page.command("Page.navigate", { url: host.origin + "/projects/" + grant.projectId + "/" });
      const root = '[data-settings-panel="general"] [data-project-sharing]';
      await page.wait(`!!document.querySelector('${root} fieldset')`);
      assert.deepEqual(await page.evaluate(`(() => {
        const sharing = document.querySelector('${root}');
        return [sharing.dataset.team, sharing.dataset.projectSharing, !!sharing.closest('[data-settings-panel]').querySelector('[data-project-rename]')];
      })()`), [teamId, grant.projectId, grant.role === "manager"]);
    }
  } finally { await browser.close(); }
});
test("member saves a draft, owner inspects only after confirmation and loses the view offline", async t => {
  const executable=locateTestChrome();
  if(!executable){t.skip("Requires isolated test browser");return;}
  const dir=await realpath(await mkdtemp(join(tmpdir(),"workbench-browser-")));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=new URL("../apps/workbench/src/browser/team-workbench.ts",import.meta.url);
  const bundle=await build({stdin:{resolveDir:dirname(fileURLToPath(source)),contents:
    'export {bindMyWorkbench,teamWorkbenchManagement} from "./team-workbench.ts";export {installTextForTest,t} from "@molis-ai/molis-work-plugin-sdk/ui";'},
    bundle:true,write:false,format:"iife",globalName:"Desk"});
  const messages=JSON.parse(await readFile(new URL("../../resources/locales/zh.json",source),"utf8")).messages;
  const calls:string[]=[];
  let saved:Record<string, unknown>|undefined, pendingMode:"doc"|"att"|"none"="doc";
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url!,"http://localhost");
    if(url.pathname==="/panel.js"){res.setHeader("Content-Type","text/javascript");res.end(bundle.outputFiles[0]!.text);return;}
    if(url.pathname==="/"){
      res.setHeader("Content-Type","text/html;charset=utf-8");
      res.end(`<!doctype html><body data-workbench-space="team"><div data-my-workbench></div><aside></aside>
        <script src="/panel.js"></script><script>
        Desk.installTextForTest({locale:"zh",packs:[{format_version:1,owner:"workbench",locale:"zh",messages:${JSON.stringify(messages)}}]});
        globalThis.t=Desk.t;globalThis.format={date:s=>s,number:String};
        let lists=0, saves=0, spaces=0, failList;
        globalThis.molisWorkRequest=async(url,init)=>{
          if(url.includes("view=teams") && ++spaces===1)throw new Error("teams offline");
          if(init.body?.action==="save")saves++;
          if(url.includes("action=list") && ++lists<=2){
            if(lists===1)await new Promise(resolve=>{failList=resolve;});
            throw new Error("list offline");
          }
          return (await fetch(url,{...init,body:JSON.stringify(init.body)})).json();
        };
        molisWorkRequest.show=(target,error,fallback,steps)=>{target.textContent=error?.message||fallback;if(!steps?.read_again)return;const again=document.createElement("button");again.textContent=Desk.t.text("common.control.retry");again.onclick=steps.read_again;target.append(again);};
        Desk.bindMyWorkbench(document.body);
        document.querySelector("aside").append(Desk.teamWorkbenchManagement("team",{teamId:"team",role:"OWNER",membershipId:"boss",workbenchEpoch:0},new AbortController().signal));
        </script></body>`);return;
    }
    if(url.pathname==="/api/spaces"){
      res.end(JSON.stringify({current:{teamId:"team"},status:{membershipId:"member",workbenchEpoch:7,teamId:"team",role:"MEMBER"},teams:[{name:"青禾",space:{teamId:"team"}}]}));
      return;
    }
    if(url.pathname!=="/api/team-workbench"){res.writeHead(204);res.end();return;}
    if(req.method==="POST"){
      let body="";for await(const chunk of req)body+=chunk;
      saved=JSON.parse(body);
      if(saved?.replaces)pendingMode="att";
      if(saved?.action==="discard"){pendingMode="none";res.end(JSON.stringify({discarded:true}));return;}
      res.end(JSON.stringify({accepted:true}));return;
    }
    const action=url.searchParams.get("action");
    if(url.searchParams.get("desk"))calls.push(action!);
    const rows=action==="pending"?(pendingMode==="att"?[{item:"att-1",operationId:"op-att",title:"Pending file",kind:"attachment",revision:0,content:JSON.stringify({type:"text/plain",bytes:"cmF3"})}]:pendingMode==="doc"?[{item:"local",operationId:"unsent",title:"Pending draft",kind:"document",revision:0,content:"unsent"}]:[]):
      saved&&saved.action!=="discard"?[{...saved,revision:1,updated:10000}]:[];
    res.end(JSON.stringify(action==="index"?{member:"boss",owner:true,desks:[{id:"desk",name:"林晓",total:1,updated:10000}],recipients:[],pending:[],notices:[]}: {rows}));
  }).listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.close();});
  const address=server.address();assert.ok(address&&typeof address!=="string");
  const browser=await ChromeHarness.start(join(dir,"browser"),{executable});
  try{
    const page=await browser.page();
    await page.command("Page.navigate",{url:"http://127.0.0.1:"+address.port+"/"});
    // Not read at first: the page says why beside the retry, and both are gone once it is.
    await page.wait("document.querySelector('[data-my-workbench] [role=alert]')?.textContent.startsWith('teams offline')");
    await page.click("[data-my-workbench] button");
    await page.wait("!!document.querySelector('[data-my-workbench] summary')");
    assert.equal(await page.evaluate("document.querySelector('[data-my-workbench] [role=alert]')"),null);
    assert.equal(await page.evaluate("document.querySelector('[data-my-workbench]').innerText.trim()"),messages["workbench.desk.products"]);
    await page.click("[data-my-workbench] summary");
    await page.wait("!!document.querySelector('[data-my-workbench] .desk-actions button')");
    await page.click("[data-my-workbench] .desk-panel > div > button");
    await page.wait("!!document.querySelector('textarea')");
    await page.evaluate("document.querySelector('textarea').value='changed';document.querySelector('textarea').dispatchEvent(new Event('input'))");
    await page.evaluate("failList()");
    const retry=`[...document.querySelectorAll('[data-my-workbench] button')].find(b=>b.textContent===t.text('common.control.retry'))`;
    assert.equal(await page.evaluate(`!!${retry}`),false);
    assert.equal(await page.evaluate("document.querySelector('.desk-actions button:nth-child(2)').disabled"),true);
    await page.click("[data-my-workbench] button.mw-btn--primary");
    await page.wait(`!!${retry}`);
    const status=await page.evaluate<string>("document.querySelector('[data-my-workbench] [role=status]').textContent");
    assert.ok(status.includes(messages["workbench.desk.saved"]) && status.includes(messages["workbench.desk.failed"]));
    await page.evaluate(`${retry}.click()`);
    await page.wait("!!document.querySelector('[data-my-workbench] .desk-entry')");
    assert.equal(await page.evaluate("saves"),1);
    assert.equal(saved?.content,"changed");
    assert.deepEqual(saved?.replaces,{item:"local",operationId:"unsent"});
    await page.click("[data-my-workbench] .desk-actions button");
    await page.wait("!!document.querySelector('textarea')");
    const newDocument=await page.evaluate<string>("document.querySelector('[data-my-workbench]').innerText");
    assert.ok(newDocument.includes("青禾"));
    assert.ok(newDocument.includes(messages["workbench.desk.save-visibility"]));
    await page.evaluate("document.querySelector('input').value='规划';document.querySelector('textarea').value='团队草稿'");
    await page.click("[data-my-workbench] button.mw-btn--primary");
    await page.wait("document.querySelector('[data-my-workbench] .desk-entry button')?.textContent==='规划'");
    assert.equal(saved?.member,"member");assert.equal(saved?.workbenchEpoch,7);assert.equal(saved?.content,"团队草稿");
    await page.click("aside summary");
    await page.wait("!!document.querySelector('aside button')");
    await page.click("aside button");
    await page.wait("!!document.querySelector('dialog[open]')");
    assert.equal(calls.length,0);
    assert.equal(await page.evaluate("document.querySelector('dialog[open] p').textContent"),
      messages["workbench.desk.inspect-confirm"].replace("{name}","林晓"));
    await page.click("dialog button[type=submit]");
    await page.wait("!!document.querySelector('aside .desk-entry button')");
    await page.click("aside .desk-entry button");
    await page.wait("document.querySelector('aside .desk-body')?.textContent==='团队草稿'");
    assert.deepEqual(calls,["list","read"]);
    assert.equal(await page.evaluate("document.querySelector('aside textarea')===null"),true);
    // P2-4①: offline-queued pending attachment offers Discard alongside Retry.
    await page.wait("[...document.querySelectorAll('[data-my-workbench] .desk-panel > div > button')].some(b=>b.textContent==='Pending file')");
    await page.evaluate("[...document.querySelectorAll('[data-my-workbench] .desk-panel > div > button')].find(b=>b.textContent==='Pending file').click()");
    await page.wait("document.querySelectorAll('[data-my-workbench] .desk-actions button').length===2");
    assert.deepEqual(
      await page.evaluate("[...document.querySelectorAll('[data-my-workbench] .desk-actions button')].map(b=>b.textContent)"),
      [messages["workbench.desk.retry"], messages["common.control.delete"]],
    );
    await page.click("[data-my-workbench] .desk-actions button:nth-child(2)");
    await page.wait("!!document.querySelector('dialog[open]')");
    await page.click("dialog button[type=submit]");
    await page.wait("!document.querySelector('dialog[open]') && ![...document.querySelectorAll('[data-my-workbench] button')].some(b=>b.textContent==='Pending file')");
    assert.equal(saved?.action, "discard");
    assert.equal(saved?.item, "att-1");
    assert.equal(saved?.operationId, "op-att");

    await page.evaluate("window.dispatchEvent(new Event('offline'))");
    await page.wait("!document.querySelector('aside .desk-body')");
  }finally{await browser.close();}
});
