import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer } from "node:http";
import { workbenchClientSource, workbenchLanguageResource } from "@molis-ai/molis-work-app-workbench";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { createLocalHostWorkbenchRenderer, installHostUiText, runWithLocale, type buildMolisWorkWebView } from "@molis-ai/molis-work-app-local-host";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import type { MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";

installHostUiText();
const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
const settings = (section: string): MolisWorkSettingsView => ({ section, runtimes: [], projects: [],
  web_service: { provider: "unsupported", state: "unsupported", supported: false, owned: false, running: false,
    label: "", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "" },
  diagnostics: { home_directory: "/tmp", installation_state: "ready", version: null, release_directory: null, project_count: 0, launchers: [] },
});
const project = { project_id: "project/a", display_name: "Session 路由检查" };
const view: ReturnType<typeof buildMolisWorkWebView> = {
  project, projects: [project], route_prefix: "/projects/" + encodeURIComponent(project.project_id), demo: false,
};

// Actual public renderer, browser DOM, binder and request helper; HTTP stays pending at the first read.
// This is routing engineering evidence, not Host/SDK authority or a product journey.
async function browserOpening(t: TestContext) {
  const executable = locateTestChrome(); assert.ok(executable, "Chrome is required for the public Memory renderer routing checks");
  const directory = await mkdtemp(join(tmpdir(), "memory-session-settings-public-"));
  const personalHtml = renderer.renderMolisWorkSettings(settings("memory"));
  const carrierHtml = renderer.renderMolisWorkSettings(settings("appearance"));
  const projectHtml = (partition: typeof project) => renderer.renderMolisWorkProjectSettingsHub(
    { ...view, project: partition, projects: [partition], route_prefix: "/projects/" + encodeURIComponent(partition.project_id) },
    { entries: [], inactive_entries: [], proposals: [], revisions: [], virtual_document: "", runtime_prompt_prefix: "" }, "", undefined, "memory");
  const spaceHtml = projectHtml({ project_id: "personal", display_name: "Personal space" }), embeddedHtml = projectHtml(project);
  let requested: string[] = [], firstRead = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://local");
    if (url.pathname.includes("/api/memory/")) { requested.push(url.pathname + url.search); firstRead.resolve(); return; }
    if (url.pathname.endsWith(".css")) { response.setHeader("content-type", "text/css"); response.end(renderer.renderMolisWorkSettingsStylesheet()); return; }
    // The page reads its words from the language asset (stable keys, #2031); the other scripts stay empty.
    const language = workbenchLanguageResource(url.pathname);
    if (language) { response.setHeader("content-type", "text/javascript; charset=utf-8"); response.end(language.body); return; }
    if (url.pathname.endsWith(".js")) { response.setHeader("content-type", "application/javascript"); response.end(); return; }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(url.pathname === "/embedded" ? carrierHtml : url.pathname === "/project-fragment" ? embeddedHtml : url.pathname === "/space-fragment" ? spaceHtml : personalHtml);
  });
  let browser: ChromeHarness | undefined;
  t.after(async () => { await browser?.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  browser = await ChromeHarness.start(directory, { executable, extraArgs: ["--use-mock-keychain", "--password-store=basic"] });
  const page = await browser.page();
  return {
    async opening(search: string, embedded?: "/project-fragment" | "/space-fragment") {
      requested = []; firstRead = Promise.withResolvers<void>();
      await page.command("Page.navigate", { url: origin + (embedded ? "/embedded?memory_session_kind=forged" : "/" + search) });
      await page.wait("document.readyState === 'complete' && typeof globalThis.molisWorkBindMemorySettings === 'function'");
      if (embedded) await page.evaluate(`(async () => {
        const html=await (await fetch(${JSON.stringify(embedded)})).text(), doc=new DOMParser().parseFromString(html,'text/html');
        const root=document.adoptNode(doc.querySelector('[data-memory-settings]'));document.querySelector('.settings-content').replaceChildren(root);
        globalThis.molisWorkBindMemorySettings(root,{search:${JSON.stringify(search)}});
      })()`);
      await page.wait("document.querySelector('[data-memory-settings]')?.dataset.memoryBound === '1'");
      return {
        requested,
        async pendingRead() {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try { await Promise.race([firstRead.promise, new Promise<void>((_, reject) => { timer=setTimeout(() => reject(new Error('The first pending Memory HTTP read was not received')),14_000); })]); }
          finally { clearTimeout(timer); }
        },
        async error() {
          await page.wait("!document.querySelector('[data-memory-error]').hidden");
          return page.evaluate<{hidden:boolean;textContent:string}>("({hidden:document.querySelector('[data-memory-error]').hidden,textContent:document.querySelector('[data-memory-error]').textContent})");
        },
      };
    },
  };
}

test("A4-M the first Memory request uses the complete protected business selection, including embedded settings", async t => {
  const browser = await browserOpening(t);
  const personal = await browser.opening("?memory_session_kind=assistant&memory_session_id=work%2Fa", "/space-fragment"); await personal.pendingRead();
  assert.deepEqual(personal.requested, ["/projects/personal/api/memory/sessions/assistant/work%2Fa/overview?scope=project"]);
  const embedded = await browser.opening("?memory_session_kind=coding&memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8&memory_session_id=session%2Fb", "/project-fragment"); await embedded.pendingRead();
  assert.deepEqual(embedded.requested, ["/projects/project%2Fa/api/memory/sessions/coding/4195638c-0ef3-4d89-9f95-e97baad5e8c8/session%2Fb/overview?scope=project"]);
  const withProvider = await browser.opening("?memory_session_kind=coding&memory_session_plugin=2d4ab057-9663-436b-8f27-7bb38c50955c&memory_session_provider=plugin%3Acom.example.alt&memory_session_id=session%2Fb", "/project-fragment"); await withProvider.pendingRead();
  assert.deepEqual(withProvider.requested, ["/projects/project%2Fa/api/memory/sessions/coding/2d4ab057-9663-436b-8f27-7bb38c50955c/session%2Fb/overview?scope=project&memory_session_provider=plugin%3Acom.example.alt"]);
});

test("A4-M incomplete, unknown, duplicate and unscoped Coding selections fail before any request", async t => {
  const browser = await browserOpening(t);
  for (const search of ["?memory_session_kind=assistant", "?memory_session_id=a", "?memory_session_kind=other&memory_session_id=a",
    "?memory_session_kind=assistant&memory_session_id=", "?memory_session_kind=assistant&memory_session_id=a&memory_session_id=b",
    "?memory_session_kind=assistant&memory_session_id=a&memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    "?memory_session_kind=assistant&memory_session_id=a&memory_session_provider=p",
    "?memory_session_kind=coding&memory_session_id=a",
    "?memory_session_kind=coding&memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8&memory_session_id=a",
    "?memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8"]) {
    const result = await browser.opening(search), error = await result.error();
    assert.deepEqual(result.requested, [], search); assert.equal(error.hidden, false, search); assert.match(error.textContent, /无效/, search);
  }
  const missingPlugin = await browser.opening("?memory_session_kind=coding&memory_session_id=session%2Fb", "/project-fragment"), missingError = await missingPlugin.error();
  assert.deepEqual(missingPlugin.requested, [], "a project plugin session without memory_session_plugin fails before any request");
  assert.equal(missingError.hidden, false); assert.match(missingError.textContent, /无效/);
});

import { createSettingsAddressHarness } from "./fixtures/settings-address.js";

test("A4-M the existing cover filters global and project memory navigation without dropping the business target", () => {
  const cover = createSettingsAddressHarness();
  assert.equal(cover.open("/projects/p1/settings/memory?memory_session_kind=coding&memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8&memory_session_provider=4195638c-0ef3-4d89-9f95-e97baad5e8c8&memory_session_id=session-1&scope=all&actor=forged&other=1#raw"),
    "/projects/p1/settings/memory?memory_session_kind=coding&memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8&memory_session_provider=4195638c-0ef3-4d89-9f95-e97baad5e8c8&memory_session_id=session-1");
  assert.equal(cover.open("/settings/memory?memory_session_kind=assistant&memory_session_id=work-1&scope=all&actor=forged&other=1#raw"),
    "/settings/memory?memory_session_kind=assistant&memory_session_id=work-1");
  assert.equal(cover.open("/projects/p1/settings/memory?memory_session_id=session-1&other=1"), "/projects/p1/settings/memory?memory_session_id=session-1", "a missing kind still reaches the binder's rejection");
  assert.equal(cover.open("/projects/p1/settings/memory?memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8&other=1"), "/projects/p1/settings/memory?memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8", "a plugin-only partial target still reaches the binder's rejection");
  assert.equal(cover.open("/projects/p1/settings/memory?memory_session_kind=unknown&other=1"), "/projects/p1/settings/memory?memory_session_kind=unknown", "an invalid partial target is never turned into a global scope page");
  assert.equal(cover.open("/projects/other/settings/memory?memory_session_kind=coding&memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8&memory_session_id=session-1"), null, "this project's cover cannot impersonate another project's target");
});

// D-16 (12 assets): memory saves directly; no 7-dropdown class matrix and no confirm on single delete / batch forget / clear / undo-kept.
test("D-16 memory settings: direct save, zero redundant confirms, undo hooks, and no 7-dropdown matrix", () => {
  const memHtml = runWithLocale("zh", () => renderer.renderMolisWorkSettings(settings("memory")));
  assert.doesNotMatch(memHtml, /data-memory-classes|data-memory-class-form/);
  const memScript = workbenchClientSource();
  assert.doesNotMatch(memScript, /confirm-forget-selected|confirm-clear-scope|confirm-clear-session/);
  assert.match(memScript, /allowUndo = \(\) => Promise\.resolve\(true\)/);
});
