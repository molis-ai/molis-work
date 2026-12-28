import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { PROJECTS_CONTRACT_ID } from "@molis-ai/molis-work-contracts/modules/projects";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTestHome } from "./fixtures/test-home.js";
import { pageText } from "./fixtures/page-text.js";

const timestamp = Date.UTC(2026, 10, 2, 11, 32);
const state = "1".repeat(64);

// Keep the real settings loader, text packs, dialogs, request failure controls and navigation.
// Only the paired device and cloud responses are synthetic.
function installSyncFixture(project = false) {
  return `(() => {
    const original = document.querySelector("[data-sync-settings]");
    const root = original.cloneNode(true);
    original.replaceWith(root);
    const selection = ${JSON.stringify(project
      ? {plugin_uuid: PROJECTS_CONTRACT_ID, collection_id: "projects", cascade_children: true}
      : {plugin_uuid: "notes", collection_id: "items"})};
    const namespace = JSON.stringify([selection.plugin_uuid, selection.collection_id]);
    const device = {automatic: true};
    const key = "Spring 📝";
    const policy = {spaceId: "personal:fixture-not-for-display", revision: 4, selections:[selection]};
    const conflict = {key, reason:"A / B"};
    const status = () => ({available:true, space_kind:"team", device:{...device}, device_label:"Mac",
      policy, progress:{selected:1, conflicts:1}, unavailable:[], collections:[{
        selection, title:${project ? '"Projects"' : '"Notes"'}, group:${project ? '"platform"' : '"plugin"'}, pending:0, decisionCount:1, waitingCount:0, conflicts:[conflict],
      }]});
    const local = {body: "L".repeat(1999)+"📝"+"M".repeat(17985)+"📝"+"end", note:null, constructor:"own"};
    const row = {id:"1",key,choice:"local_delete",revision:4,hasRemote:false,local,remote:null};
    globalThis.scenario = { device, row, sent:[], reads:[], failDevice:true, failSave:true, failMore:true, failRestore:true };
    const fallback = globalThis.molisWorkRequest;
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path.startsWith("/api/settings/projects/")) {
        const fixture = globalThis.scenario;
        const project = {project_id:"p",display_name:"Review  📝",recycled:false,canChange:true};
        if (path === "/api/settings/projects/recycle" && options.method === "GET") return {items:[project]};
        if (path !== "/api/settings/projects/p/recycle") throw Error("unexpected project path "+path);
        if (options.method === "POST") {
          fixture.sent.push([path,structuredClone(options.body)]);
          if (fixture.sent.length===1) throw Error("receipt missing");
          return {...project,recycled:true,canChange:undefined};
        }
        fixture.reads.push(path);
        if (fixture.failedStatus) throw Error("status interrupted");
        return {items:[{...project,display_name:"Review  📝 新",canChange:false}]};
      }
      if (!path.startsWith("/api/sync")) return fallback(path,options);
      const fixture = globalThis.scenario;
      if (path === "/api/sync") return status();
      const {pathname, searchParams} = new URL(path, location.origin);
      if (options.method !== "GET") {
        const {body} = options;
        fixture.sent.push([pathname,structuredClone(body)]);
        if (fixture.expired) return {available:false, reason:"session expired"};
        if (pathname === "/api/sync/device") {
          if (fixture.failDevice) { fixture.failDevice=false; throw Object.assign(Error("device interrupted"),{recovery:"retry"}); }
          device.automatic=body.automatic;
        }
        if (pathname === "/api/sync/policy" && fixture.failSave) { fixture.failSave=false; throw Error("save interrupted"); }
        if (pathname === "/api/sync/restore-trash" && fixture.failRestore) { fixture.failRestore=false; throw Error("receipt missing"); }
        return status();
      }
      fixture.reads.push(path);
      if (pathname === "/api/sync/recoveries") return {items:[{id:row.id,key,choice:row.choice,revision:row.revision}]};
      if (pathname === "/api/sync/recovery") return structuredClone(row);
      if (pathname === "/api/sync/conflict") return {key,revision:4,state:"${state}",reason:conflict.reason,
        local,remote:{body:"remote",note:"new"},...fixture.sides};
      if (pathname === "/api/sync/history/keys") return {items:[{key}],more:false};
      if (pathname === "/api/sync/history") return {items:[{revision:2,createdAt:${timestamp},current:false}],more:false};
      if (pathname === "/api/sync/history/version") return {key,revision:2,currentRevision:4,value:null,permanentCleanup:fixture.purgeEnabled===true};
      if (pathname === "/api/sync/trash") {
        const next = searchParams.get("before");
        if (next && fixture.failMore) { fixture.failMore=false; throw Error("page interrupted"); }
        return {items:[{namespace,key:next?"Later":key,revision:next?1:4,expiresAt:${timestamp},project:${project}}],
          more:!next,next:next?null:4,permanentCleanup:fixture.purgeEnabled===true};
      }
      throw Error("unexpected path "+path);
    },fallback);
    document.dispatchEvent(new CustomEvent("molis-work:settings-embed",{detail:{root}}));
  })()`;
}

test("sync settings keep the scope, retained copies, real deletion choices and trash receipts distinct in all three languages", {timeout: 120_000}, async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Emulation.setEmulatedMedia", { features:[{name:"prefers-reduced-motion",value:"reduce"}] });
  const click = async (selector: string) => {
    await page.wait(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`);
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"center"})`);
    await page.click(selector);
  };
  const dialogs = (n: number) => page.wait(`document.querySelectorAll("[data-sync-dialog]").length === ${n} && document.querySelectorAll("[data-sync-dialog][open]").length === ${n}`);
  const close = async (count: number) => {
    await click("[data-sync-dialog][open]:last-of-type footer button:last-child");
    await dialogs(count);
  };
  const choices = async () => {
    const actions = "[data-sync-dialog][open]:last-of-type footer button";
    const clipped = await page.evaluate(`[...document.querySelectorAll("${actions}")].filter(el => {
      const r = el.getBoundingClientRect(), d = el.closest("dialog").getBoundingClientRect();
      return r.left < d.left || r.right > d.right || r.top < d.top || r.bottom > d.bottom || el.scrollWidth > el.clientWidth + 1;
    }).map(el => el.textContent)`);
    assert.deepEqual(clipped, []);
    return page.evaluate(`[...document.querySelectorAll("${actions}")].map(el=>el.textContent)`);
  };
  for (const [locale, width, theme] of [["zh",390,"light"],["en",390,"dark"],["ja",1024,"light"]] as const) {
    const text = pageText(locale);
    await page.viewport(width, 830);
    await page.command("Page.navigate",{url:home.origin+"/locale?lang="+locale+"&next=%2Fsettings%2Fsync"});
    await page.wait(`document.readyState==="complete" && document.documentElement.lang.split("-")[0]==="${locale}" && typeof t==="function" && document.querySelector("[data-sync-settings]") && performance.getEntriesByName(new URL("/assets/molis-work-settings-sync.js",location.href).href).length`);
    await page.evaluate(`localStorage.setItem("molis-work:theme","${theme}"); molisWorkPreferences.sync()`);
    await page.wait(`document.documentElement.dataset.resolvedTheme==="${theme}"`);
    await page.evaluate(installSyncFixture());
    await page.wait("document.querySelector('[data-sync-fields] input')?.checked");
    const identity = String(await page.evaluate("document.querySelector('[data-sync-identity]').textContent"));
    assert.ok(identity.includes(text("workbench.spaces.team")) && identity.includes("Mac") && !identity.includes("fixture-not-for-display"));
    const capture = async (label: string) => {
      await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      assert.ok(await page.evaluate(`[...document.querySelectorAll("[data-sync-dialog][open]:last-of-type footer, [data-sync-dialog][open]:last-of-type .mw-form__body")].every(el=>el.scrollWidth<=el.clientWidth+1)`));
      if (!process.env.BL_SCREENSHOT_DIR) return;
      const {data} = await page.command<{data:string}>("Page.captureScreenshot",{format:"png"});
      await writeFile(join(process.env.BL_SCREENSHOT_DIR,`sync-settings-${locale}-${label}.png`), Buffer.from(data,"base64"));
    };
    await click("[data-sync-fields] input");
    await click("[data-sync-automatic]");
    await page.wait("document.querySelector('[data-sync-error] [data-molis-failure-step=retry]')");
    assert.equal(await page.evaluate("document.querySelector('[data-sync-status]').textContent"),text("workbench.settings-sync.disable-unconfirmed"));
    await click("[data-sync-error] [data-molis-failure-step=retry]");
    await page.wait("scenario.sent.length===2 && !scenario.device.automatic && !document.querySelector('[data-sync-automatic]').disabled");
    assert.deepEqual(await page.evaluate("scenario.sent"),Array.from({length:2},()=>["/api/sync/device",{automatic:false}]));
    assert.equal(await page.evaluate("document.querySelector('[data-sync-fields] input').checked"),false);
    await click("[data-sync-form] button[type=submit]");
    await page.wait("!document.querySelector('[data-sync-retry]').hidden");
    await click("[data-sync-fields] input");
    assert.equal(await page.evaluate("document.querySelector('[data-sync-retry]').hidden"),true);
    assert.equal(await page.evaluate("document.querySelector('[data-sync-error]').textContent"),text("workbench.settings-sync.selection-changed"));
    assert.equal(await page.evaluate("scenario.sent.length"),3);

    const body = "[data-sync-dialog][open]:last-of-type .mw-form__body";
    await click("[data-sync-fields] input");
    await click("[data-sync-conflicts] button");
    await dialogs(1);
    await click("[data-sync-dialog][open]:last-of-type footer button:first-child");
    await page.wait(`document.querySelector("${body} > [role=alert]")?.checkVisibility() || scenario.sent.length > 3`);
    assert.equal(await page.evaluate("scenario.sent.length"),3);
    assert.equal(await page.evaluate(`document.querySelector("${body} > [role=alert]").textContent`),text("workbench.settings-sync.save-before-syncing"));
    await close(0);
    await click("[data-sync-reload]");
    await page.wait("document.querySelector('[data-sync-fields] input')?.checked");
    await click("[data-sync-conflicts] button");
    await dialogs(1);
    const archive = text("workbench.settings-sync-comparison.archive-local");
    const localHistory = text("workbench.settings-sync-comparison.keep-local-only");
    const comparisonText = async () => String(await page.evaluate(`document.querySelector("${body}").textContent`));
    assert.ok((await comparisonText()).includes(archive));
    assert.ok(!(await comparisonText()).includes(localHistory));
    await capture("archive");
    const before = await page.evaluate(`[...document.querySelectorAll("${body} tr")].map(row=>[...row.children].map(cell=>cell.textContent))`) as string[][];
    assert.ok(before.some(row=>row.includes(text("workbench.settings-sync-comparison.empty-value"))));
    assert.ok(before.some(row=>row.includes("constructor") && row.includes("own") && row.includes(text("workbench.settings-sync-comparison.not-present"))));
    assert.ok(before.flat().every(value=>value.isWellFormed()));
    await click(body+" td button");
    assert.equal(await page.evaluate(`document.querySelector("${body} td pre").textContent===scenario.row.local.body`),true);
    assert.equal(await page.evaluate(`document.querySelectorAll("${body} td button").length`),0);
    await click(body+" details summary");
    const exportTitle = text("workbench.settings-sync-comparison.export-complete-version");
    const exported = await page.evaluate(`(async () => {
      const create = URL.createObjectURL;
      const click = HTMLAnchorElement.prototype.click;
      let file, name;
      try {
        URL.createObjectURL = blob => { file = blob; return create.call(URL, blob); };
        HTMLAnchorElement.prototype.click = function() { name = this.download; };
        const buttons = [...document.querySelectorAll("${body} details button")];
        buttons.find(button=>button.textContent===${JSON.stringify(exportTitle)}).click();
        return [name,file.type,JSON.stringify(JSON.parse(await file.text()))===JSON.stringify(scenario.row.local)];
      } finally {
        URL.createObjectURL = create;
        HTMLAnchorElement.prototype.click = click;
      }
    })()`);
    assert.deepEqual(exported,["sync-local-4.json","application/json",true]);
    await close(0);
    await page.evaluate(`(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 12;
      const ctx = canvas.getContext("2d");
      const images = ["red","blue"].map(id=>{
        ctx.fillStyle = id;
        ctx.fillRect(0,0,12,12);
        return {id,mime_type:"image/png",data_base64:canvas.toDataURL().split(",")[1]};
      });
      scenario.sides = {local:{images},remote:{images:images.toReversed()}};
    })()`);
    await click("[data-sync-conflicts] button");
    await dialogs(1);
    const images = await page.evaluate(`[...document.querySelectorAll("${body} tr")].slice(1).map(row=>[
      row.querySelector("th").textContent,
      ...[...row.querySelectorAll("img")].map(img=>scenario.sides.local.images.find(x=>img.src.endsWith(x.data_base64))?.id),
    ])`);
    const position = (n:number)=>text("workbench.settings-sync-comparison.images")+" › "+text("workbench.settings-sync-comparison.image-at",{position:n});
    assert.deepEqual(images,[[position(1),"red","blue"],[position(2),"blue","red"]]);
    assert.ok((await comparisonText()).includes(text("workbench.settings-sync-comparison.changed-fields",{count:2})));
    await capture("images");
    await close(0);
    await page.evaluate("scenario.sides.remote.images = scenario.sides.local.images.slice(1)");
    await click("[data-sync-conflicts] button");
    await dialogs(1);
    assert.equal(await page.evaluate(`document.querySelectorAll("${body} td img").length`),1);
    assert.ok((await comparisonText()).includes(text("workbench.settings-sync-comparison.changed-fields",{count:1})));
    assert.ok((await comparisonText()).includes(text("workbench.settings-sync-comparison.not-present")));
    await close(0);
    await page.evaluate("scenario.sides={local_unsendable:true}");
    await click("[data-sync-conflicts] button");
    await dialogs(1);
    assert.ok((await comparisonText()).includes(localHistory));
    assert.ok(!(await comparisonText()).includes(archive));
    await capture("unsendable");
    await close(0);
    for (const [sides,localChoice,cloudChoice] of [
      [{local:null},"workbench.settings-sync.leave-out","workbench.settings-sync.use-cloud-version"],
      [{local:null,local_deletion:true},"workbench.settings-sync.sync-local-deletion","workbench.settings-sync.use-cloud-version"],
      [{remote:null},"workbench.settings-sync.keep-local-version","workbench.settings-sync.apply-cloud-deletion"],
    ] as const) {
      await page.evaluate(`scenario.sides=${JSON.stringify(sides)}`);
      await click("[data-sync-conflicts] button");
      await dialogs(1);
      assert.deepEqual(await choices(),[text(localChoice),text(cloudChoice),text("common.control.cancel")]);
      assert.equal((await comparisonText()).includes(archive),"remote" in sides);
      assert.ok(!(await comparisonText()).includes(localHistory));
      await close(0);
    }
    await click("[data-sync-history] summary");
    await click("[data-sync-history] .sync-row button:last-child");
    await dialogs(1);
    await click(body+" button");
    await dialogs(2);
    assert.deepEqual(await choices(),[text("workbench.settings-sync.restore-local"),text("common.control.cancel")]);
    assert.equal(await page.evaluate(`document.querySelectorAll("${body} table").length`),0);
    assert.ok((await page.evaluate(`document.querySelector("${body} pre").textContent`) as string).isWellFormed());
    assert.ok(String(await page.evaluate(`document.querySelector("${body}").textContent`)).includes(text("workbench.settings-sync-comparison.local-only")));
    await capture("local");
    await close(1);
    await page.evaluate("Object.assign(scenario.row,{hasRemote:true,choice:'local',local:{body:'保留  原文 📝'}})");
    await click(body+" button");
    await dialogs(2);
    assert.deepEqual(await choices(),[text("workbench.settings-sync.restore-local"),text("workbench.settings-sync.restore-cloud-deletion"),text("common.control.cancel")]);
    assert.ok(String(await page.evaluate(`document.querySelector("${body}").textContent`)).includes(text("workbench.settings-sync-comparison.restore-cloud-deletion")));
    assert.ok(!(await comparisonText()).includes(archive) && !(await comparisonText()).includes(localHistory));
    assert.equal(await page.evaluate("scenario.sent.length"),3);
    await capture("delete");
    await click("[data-sync-dialog][open]:last-of-type footer button:nth-child(2)");
    await dialogs(1);
    assert.deepEqual(await page.evaluate("scenario.sent.at(-1)"),["/api/sync/restore-recovery",{namespace:'["notes","items"]',key:"Spring 📝",id:"1",choice:"remote",revision:4}]);
    await close(0);

    await click("[data-sync-history] .sync-row button:first-of-type");
    await page.wait(`document.querySelector("${body} .sync-row button")`);
    await click(body+" .sync-row button");
    await dialogs(2);
    const time = {kind:"date",at:new Date(timestamp).toISOString(),style:"datetime-with-seconds"} as const;
    await page.wait(`document.querySelector("${body} .sync-row span")`);
    assert.equal(await page.evaluate(`document.querySelector("${body} .sync-row span").textContent`),text("workbench.settings-sync-history.version-at",{revision:2,date:time}));
    await click(body+" .sync-row button");
    await dialogs(3);
    assert.deepEqual(await choices(),[text("workbench.settings-sync-history.restore-deletion"),text("common.control.cancel")]);
    assert.ok(String(await page.evaluate(`document.querySelector("${body}").textContent`)).includes(text("workbench.settings-sync-history.restore-deletion-warning")));
    await close(2);
    const purgeConfirmation = async (warning: string) => {
      assert.equal(await page.evaluate(`document.querySelector("${body} code").textContent`),"Spring 📝");
      assert.equal(await page.evaluate(`document.querySelector("${body} p").textContent`),warning);
      assert.deepEqual(await choices(),[text("workbench.settings-sync.confirm-cleanup"),text("common.control.cancel")]);
    };
    const writes = await page.evaluate("scenario.sent.length");
    await page.evaluate("scenario.purgeEnabled=true");
    await click(body+" .sync-row button");
    await dialogs(3);
    await click("[data-sync-dialog][open]:last-of-type footer button:nth-child(2)");
    await dialogs(4);
    await purgeConfirmation(text("workbench.settings-sync.confirm-history-cleanup",{revision:2}));
    await close(3); await close(2); await close(1); await close(0);
    await click("[data-sync-trash]");
    await dialogs(1);
    await click(body+" section button:last-of-type");
    await dialogs(2);
    await purgeConfirmation(text("workbench.settings-sync.confirm-permanent-cleanup"));
    await close(1); await close(0);
    assert.equal(await page.evaluate("scenario.sent.length"),writes);
    await page.evaluate("scenario.purgeEnabled=false");
    await click("[data-sync-trash]");
    await page.wait(`document.querySelector("${body} section")`);
    assert.equal(await page.evaluate(`document.querySelector("${body} section p").textContent`),text("workbench.settings-sync.keep-until",{time}));
    await click(body+" div > button:last-child");
    await page.wait(`document.querySelector("${body} [data-sync-history-problem]").textContent.includes("page interrupted")`);
    await click(body+" div > button:last-child");
    await page.wait(`document.querySelectorAll("${body} section").length===2`);
    await click(body+" section button");
    await page.wait(`document.querySelector("${body} section [role=alert]").textContent.includes("receipt missing")`);
    await click(body+" section button");
    await page.wait(`document.querySelectorAll("${body} section").length===1`);
    assert.ok(await page.evaluate("scenario.sent.at(-1)[1].operationId && scenario.sent.at(-1)[1].operationId===scenario.sent.at(-2)[1].operationId"));
    assert.deepEqual(await page.evaluate("scenario.reads.filter(path=>path.includes('before='))"),["/api/sync/trash?before=4","/api/sync/trash?before=4"]);
    await page.evaluate("scenario.expired=true");
    await click(body+" section button");
    await dialogs(0);
    assert.deepEqual(await page.evaluate(`[document.querySelector("[data-sync-status]").textContent, document.querySelector("[data-sync-status]").dataset.syncComplete,document.querySelector("[data-sync-form]").hidden]`),["session expired","false",true]);
    await page.evaluate(installSyncFixture(true));
    await page.wait("document.querySelector('[data-sync-fields] input')?.checked");
    await page.evaluate("scenario.sides={remote:null}");
    await click("[data-sync-conflicts] button");
    await dialogs(1);
    assert.deepEqual(await choices(),[text("workbench.settings-sync.keep-local-version"),text("workbench.settings-sync-projects.move-trash"),text("common.control.cancel")]);
    assert.ok(String(await page.evaluate(`document.querySelector("${body}").textContent`)).includes(text("workbench.settings-sync-projects.apply-recycled")));
    await close(0);
    assert.equal(await page.evaluate("scenario.sent.length"),0);

    // An old receipt must not put an already restored project back in the trash on screen.
    const row = body+" section";
    await click("[data-sync-projects]");
    await dialogs(1);
    await click(row+" button");
    await page.wait(`document.querySelector("${row} [role=alert]").textContent.includes("receipt missing")`);
    await click(row+" button");
    await page.wait(`scenario.sent.length===2 && document.querySelector("${row} h3").textContent==="Review  📝 新"`);
    const attempts = await page.evaluate("scenario.sent") as [string,{operation_id:string,recycled:boolean}][];
    assert.deepEqual(attempts[0],attempts[1]);
    assert.ok(attempts[0][1].operation_id && attempts[0][1].recycled);
    assert.equal(await page.evaluate(`document.querySelector("${row} p").textContent`),text("workbench.settings-sync-projects.ok"));
    assert.equal(await page.evaluate(`document.querySelector("${row} button").disabled`),true);
    await capture("project");
    await close(0);
    await page.evaluate("scenario.failedStatus=true");
    await click("[data-sync-projects]");
    await dialogs(1);
    await click(row+" button");
    await page.wait(`document.querySelector("${row} [role=alert]")?.checkVisibility()`);
    assert.equal(await page.evaluate(`document.querySelector("${row} [role=alert]").textContent`),text("workbench.settings-sync-projects.status-unknown"));
    assert.equal(await page.evaluate(`document.querySelectorAll("${row} button").length`),0);
    assert.equal(await page.evaluate("scenario.sent.length"),3);
    assert.equal(await page.evaluate("scenario.reads.filter(path=>path==='/api/settings/projects/p/recycle').length"),2);
    await close(0);
    await page.evaluate("scenario.purgeEnabled=true");
    await click("[data-sync-trash]");
    await dialogs(1);
    await click(body+" section button:last-of-type");
    await dialogs(2);
    await purgeConfirmation(text("workbench.settings-sync.confirm-project-cleanup"));
    await capture("purge-project");
    assert.equal(await page.evaluate("scenario.sent.length"),3);
    // Only the synthetic paired device receives the confirmed request.
    await click("[data-sync-dialog][open]:last-of-type footer button:first-child");
    await dialogs(1);
    assert.deepEqual(await page.evaluate("scenario.sent.at(-1)"),["/api/sync/purge-trash",{
      namespace:JSON.stringify([PROJECTS_CONTRACT_ID,"projects"]),key:"Spring 📝",revision:4,confirm:true,
    }]);
    await close(0);
  }
});
