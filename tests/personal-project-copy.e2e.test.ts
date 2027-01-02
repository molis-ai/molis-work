import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { openTestHome } from "./fixtures/test-home.js";

test("PCSYNC-OPT-15 project copy shows the scope before sending only the projects in the confirmed preview", {timeout: 90_000}, async t => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  t.after(() => browser.close());
  const page = await browser.page();
  const dialog = "[data-sync-dialog][open]:last-of-type";
  const click = async (selector: string) => {
    await page.wait(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`);
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"center"})`);
    await page.click(selector);
  };
  const projects = [
    { project_id: "first", display_name: "同名  <A> 📝" },
    { project_id: "second", display_name: "同名  <B> 📝" },
    { project_id: "other", display_name: "Outside" },
    { project_id: "same", display_name: "同名  <B> 📝" },
  ];
  await page.viewport(390, 830);
  await page.command("Emulation.setEmulatedMedia", { features:[{ name:"prefers-reduced-motion", value:"reduce" }] });
  for (const locale of ["zh", "en", "ja"] as const) {
    const text = pageText(locale);
    await page.command("Page.navigate", { url:home.origin+"/locale?lang="+locale+"&next=%2Fsettings%2Fsync" });
    await page.wait(`document.readyState==="complete" && document.documentElement.lang.split("-")[0]==="${locale}" && typeof t==="function" && document.querySelector("[data-sync-settings]") && performance.getEntriesByName(new URL("/assets/molis-work-settings-sync.js",location.href).href).length`);
    await page.evaluate(`(() => {
      const original = document.querySelector("[data-sync-settings]"), root = original.cloneNode(true);
      original.replaceWith(root);
      const fallback = molisWorkRequest, projects = ${JSON.stringify(projects)};
      globalThis.copyCalls = [];
      globalThis.molisWorkRequest = Object.assign(async (path, options) => {
        if (path === "/api/sync") return {available:true,space_kind:"personal",copyAvailable:true,device:{automatic:false},
          policy:{spaceId:"personal",revision:1,selections:[]},progress:{selected:0},unavailable:[],collections:[]};
        if (path === "/api/sync/copy/projects") return {projects};
        if (!path.startsWith("/api/sync")) return fallback(path,options);
        copyCalls.push([path, options.method, options.headers["x-molis-sync-space"], structuredClone(options.body)]);
        if (path === "/api/sync/copy/preview") {
          if (globalThis.deferCopy) await new Promise((resolve,reject) => {
            globalThis.finishPreview = fail => {
              globalThis.deferCopy = false;
              globalThis.finishPreview = undefined;
              if (fail) reject(Error("outdated preview"));
              else resolve();
            };
          });
          return {projects:projects.filter(p=>options.body.projectIds.includes(p.project_id)),preview:{fingerprint:"draft-"+copyCalls.length}};
        }
        if (path === "/api/sync/copy/execute" && globalThis.interruptCopy) {
          globalThis.interruptCopy = false;
          throw Error("response lost");
        }
        if (path === "/api/sync/copy/execute") return {status:"local_ready_pending_sync"};
        throw Error(path);
      },fallback);
      document.dispatchEvent(new CustomEvent("molis-work:settings-embed",{detail:{root}}));
    })()`);
    for (const count of [1, 2]) {
      await click("[data-sync-copy-local]");
      await page.wait(`document.querySelectorAll("${dialog} label").length===${projects.length}`);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("${dialog} label")].map(el=>el.textContent)`),projects.map(p=>p.display_name));
      const projectIds = projects.slice(0,count).map(p=>p.project_id);
      for (const id of projectIds) await click(dialog+" input[value="+id+"]");
      await click(dialog+" footer button:first-child");
      await page.wait(`document.querySelectorAll("[data-sync-dialog]").length===1 && document.querySelector("${dialog} .mw-form__body p.settings-muted")`);
      const summary = text("workbench.settings-sync.copy-summary",{projects:count});
      assert.equal(await page.evaluate(`document.querySelector("${dialog} .mw-form__body p.settings-muted").textContent`),summary);
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("${dialog} li")].map(el=>el.textContent)`),projects.slice(0,count).map(p=>p.display_name));
      assert.equal(await page.evaluate(`document.querySelector("${dialog} footer button").textContent`),text("workbench.settings-sync.copy-confirm"));
      assert.ok(await page.evaluate(`[...document.querySelectorAll("${dialog} footer, ${dialog} .mw-form__body")].every(el=>el.scrollWidth<=el.clientWidth+1)`));
      assert.equal(await page.evaluate("copyCalls.length"),count);
      assert.deepEqual(await page.evaluate("copyCalls.at(-1)"),["/api/sync/copy/preview","POST","personal",{projectIds}]);
      if (count === 2 && process.env.BL_SCREENSHOT_DIR) {
        const {data} = await page.command<{data:string}>("Page.captureScreenshot",{format:"png"});
        await writeFile(join(process.env.BL_SCREENSHOT_DIR,`copy-state-${locale}.png`), Buffer.from(data,"base64"));
      }
      await click(dialog+" footer button:"+(count===1?"last":"first")+"-child");
      await page.wait('!document.querySelector("[data-sync-dialog]")');
      if (count===1) assert.equal(await page.evaluate("copyCalls.length"),1);
      else {
        const operationId = await page.evaluate("copyCalls.at(-1)[3].operationId");
        assert.ok(operationId);
        assert.deepEqual(await page.evaluate("copyCalls.at(-1)"),["/api/sync/copy/execute","POST","personal",{projectIds,fingerprint:"draft-2",operationId}]);
      }
    }

    await click("[data-sync-copy-local]");
    const tick = (id: string) => click(dialog+" input[value="+id+"]");
    const submit = () => click(dialog+" footer button:first-child");
    await tick("first");
    await tick("second");
    const projectIds = ["second","same"];
    for (const back of [false,true]) {
      await page.evaluate("globalThis.deferCopy = true");
      await submit();
      await page.wait("typeof globalThis.finishPreview==='function'");
      await tick(back ? "same" : "first");
      await tick("same");
      await page.evaluate(`finishPreview(${back})`);
      await page.wait(`document.querySelector("${dialog} [role=alert]:not([hidden])")`);
      assert.equal(await page.evaluate(`document.querySelector("${dialog} [role=alert]:not([hidden])").textContent`),text("workbench.settings-sync.copy-selection-changed"));
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("${dialog} input:checked")].map(el=>el.value)`),projectIds);
    }
    assert.deepEqual(await page.evaluate("copyCalls.slice(3)"), [["first","second"],projectIds].map(ids=>["/api/sync/copy/preview","POST","personal",{projectIds:ids}]));
    await submit();
    await page.wait(`document.querySelectorAll("${dialog} li").length===2`);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("${dialog} li")].map(el=>el.textContent)`),["同名  <B> 📝","同名  <B> 📝"]);
    await page.evaluate("globalThis.interruptCopy = true");
    await submit();
    await page.wait(`document.querySelector("${dialog} [role=alert]:not([hidden])")`);
    await submit();
    await page.wait('!document.querySelector("[data-sync-dialog]")');
    const operationId = await page.evaluate("copyCalls.at(-1)[3].operationId");
    assert.ok(operationId);
    const sent = ["/api/sync/copy/execute","POST","personal",{projectIds,fingerprint:"draft-6",operationId}];
    assert.deepEqual(await page.evaluate("copyCalls.slice(5)"), [["/api/sync/copy/preview","POST","personal",{projectIds}],sent,sent]);
  }
});
