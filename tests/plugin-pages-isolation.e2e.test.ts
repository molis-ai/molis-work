import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { BUILDER_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { HOST_FRAMED_SURFACES } from "@molis-ai/molis-work-app-workbench";
import { pluginSurfaceClients } from "@molis-ai/molis-work-app-workbench/testing";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// SYS-15: every registered client must actually open through the common isolated document, the platform's framed surfaces (the studio, 47-1 C) included.
test("SYS-15 every registered plugin opens its isolated registered page", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for plugin-pages-isolation E2E");
  const packs = [...pluginSurfaceClients(), ...PAGE_REGISTRATIONS.filter(entry => entry.workbench.clientFactory).map(entry => ({ id: entry.manifest.plugin_uuid }))].sort((a, b) => Number(a.id === builtinPluginUuid("work-brief")) - Number(b.id === builtinPluginUuid("work-brief")));
  for (const pack of packs) await t.test(`SYS-15 ${pack.id} opens its isolated registered page`, { timeout: 25_000 }, async st => {
    const registration = [...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES].find(entry => entry.manifest.plugin_uuid === pack.id)!;
    // The seeded project leaves Work Brief out (it fills the home, WBR-22); its own page is opened with it added.
    if (pack.id === builtinPluginUuid("work-brief")) await browser.web.post(`/api/settings/projects/${browser.projectId}/plugins`, {
      plugin_id: registration.manifest.plugin_uuid,
      expected_revision: await projectPluginRevision(browser.web, browser.projectId!),
    });
    const child = await pluginFrameBrowser(st, browser, pack.id);
    const setting = registration.manifest.ui?.views?.some(view => view.slot === "settings") && ["characters", BUILDER_PLUGIN_ID].includes(pack.id);
    const side = !registration.manifest.ui?.views?.some(view => ["navigator", "stage"].includes(view.slot)) ? registration.manifest.ui?.views?.find(view => view.slot === "side") : undefined;
    const query = setting ? "settings=" : "openPlugin=";
    await browser.navigate(() => browser.command("Page.navigate", { url: side ? `${browser.origin}/projects/${browser.projectId}/side/${pack.id}/${side.view_id}` : `${browser.origin}/projects/${browser.projectId}/?${query}${pack.id}` }, browser.sessionId));
    try {
      if (side) await browser.waitFor(`document.querySelector('iframe[data-plugin-frame="${pack.id}"]')`);
      else await browser.surfaceReady(pack.id, 5000);
      await child.waitFor("document.querySelector('[data-work-surface]') && globalThis.molisWorkRequest");
    } catch (error) {
      st.diagnostic(JSON.stringify(await browser.evaluate(`({surface:document.querySelector('[data-work-surface=${JSON.stringify(pack.id)}]')?.outerHTML.slice(0,500),toast:document.querySelector('[data-toast]')?.textContent})`)));
      throw error;
    }
    assert.equal(await child.evaluate("(()=>{try{return Boolean(parent.document)}catch(error){return error.name}})()"), "SecurityError");
    assert.equal(await child.evaluate("Boolean(document.querySelector('meta[name=molis-work-page-session]'))"), false);
  });
});
