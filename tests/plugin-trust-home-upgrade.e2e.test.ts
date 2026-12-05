// @requires-platform darwin
import { shouldSaveReviewScreenshots } from './fixtures/review-evidence.js';
import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { homeIntegrationRegistry, pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { integrationCode, integrationPackage } from "./fixtures/home-upgrade-source.js";
import { newPublisher, signedPackage } from "./fixtures/code-package.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

test("RAC-2619 S-95 C7 real signed File previews show exact origins for initial installation and Home upgrade; cancel writes nothing; the confirmed upgrade's own origins take effect", { skip: process.platform !== "darwin", timeout: 150_000 }, async t => {
  const executable = requiredHeadlessTestBrowser();
  const directory = await mkdtemp(join(tmpdir(), "t141-browser-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  const f = await serveHomeRuntime(t, { completeText: null }), project = await f.project("Home upgrade");
  browser = await ChromeHarness.start(directory, { executable });
  const page = await browser.page();
  await page.command("Runtime.enable");
  await page.command("Page.enable");
  await Promise.all([browser.event("Page.domContentEventFired"), page.command("Page.navigate", { url: f.origin + `/projects/${project.project_id}/settings/plugins` })]);
  await page.wait("!!document.querySelector('[data-plugin-trust-pick]')");
  const publisher = newPublisher(), first = integrationPackage(publisher), pluginId = first.payload.manifest.plugin_uuid;
  const next = integrationPackage(publisher, { version: "1.1.0", title: "New feed <b>plain</b>", origins: ["https://new.example.com", "https://second.example.com", "https://a-long-regional-subdomain-for-wrapping-checks.api.example.com"],
    code: integrationCode(pluginId, "1.1.0", "v2") });
  const select = async (bundle: typeof first, name: string) => {
    const file = join(directory, name + ".json"); await writeFile(file, JSON.stringify(bundle));
    const doc = await page.command<{ root: { nodeId: number } }>("DOM.getDocument");
    const input = await page.command<{ nodeId: number }>("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "[data-plugin-trust-pick]" });
    await page.command("DOM.setFileInputFiles", { nodeId: input.nodeId, files: [file] });
    await page.wait("document.querySelector('[data-plugin-trust-preview]')?.hidden === false", { describe: "document.querySelector('[data-plugin-trust-error]')?.innerText" });
  };
  const text = () => page.evaluate<string>("document.querySelector('[data-plugin-trust-preview]').innerText");
  // The service id is for the platform, not the person: no element of the form shows it on its own.
  const showsServiceId = () => page.evaluate<boolean>("[...document.querySelectorAll('[data-plugin-trust-preview] *')].some(node => node.textContent.trim() === 'example-feed')");
  // Every address sits in its service's box, one per line, in monospace, and marked new only when the installed version lacks it.
  const addresses = () => page.evaluate<Array<{ service: string; origin: string; added: boolean; mono: boolean; inside: boolean }>>("[...document.querySelectorAll('[data-plugin-trust-preview] .plugin-trust-services > li')].flatMap(box => [...box.querySelectorAll('.plugin-trust-origins > li')].map(line => { const code = line.querySelector('code'), outer = box.getBoundingClientRect(), inner = code.getBoundingClientRect(); return { service: box.querySelector('.plugin-trust-service-name').textContent, origin: code.textContent, added: Boolean(line.querySelector('[data-origin-added]')), mono: /mono/i.test(getComputedStyle(code).fontFamily), inside: inner.left >= outer.left && inner.right <= outer.right }; }))");
  const written = async () => ({ packages: await readdir(join(f.home, "plugin-packages")).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; }),
    record: f.host.homePlugins!.installation(pluginId),
    services: (await homeIntegrationRegistry(f.home)).connectionServices().filter(entry => entry.owner === pluginId) });
  const cancel = async () => { await page.click("[data-plugin-trust-preview] .mw-btn--secondary"); await page.wait("document.querySelector('[data-plugin-trust-preview]').hidden"); };
  const confirm = async () => {
    await page.click("[data-plugin-trust-preview] .mw-btn--primary");
    await page.wait("document.querySelector('[data-plugin-trust-preview]').hidden", { describe: "document.querySelector('[data-plugin-trust-error]')?.innerText" });
  };
  const before = await written();
  await select(first, "first-cancel");
  assert.match(await text(), /Feed probe/); assert.match(await text(), /Example feed/); assert.equal(await showsServiceId(), false, "the service id is not shown");
  assert.ok((await text()).includes("https://api.example-feed.com"));
  await cancel(); assert.deepEqual(await written(), before);
  await select(first, "first-install"); await confirm();
  const installed = await written(); assert.equal(installed.record!.version, "1.0.0");
  await select(next, "upgrade-cancel");
  const shown = await text();
  assert.match(shown, /1\.0\.0/); assert.match(shown, /1\.1\.0/);
  for (const value of ["New feed <b>plain</b>", "https://new.example.com", "https://second.example.com", "https://a-long-regional-subdomain-for-wrapping-checks.api.example.com"]) assert.ok(shown.includes(value), value);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-plugin-trust-preview] b').length"), 0, "service titles are text, never markup");
  await cancel(); assert.deepEqual(await written(), installed);
  const screenshots = join(process.cwd(), ".impeccable/qa/review/t141"); if (shouldSaveReviewScreenshots()) { await mkdir(screenshots, { recursive: true }); await rm(join(screenshots, "fit.txt"), { force: true }); }
  for (const locale of ["zh", "en"] as const) {
    await Promise.all([browser.event("Page.domContentEventFired"), page.command("Page.navigate", { url: f.origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(`/projects/${project.project_id}/settings/plugins`) })]);
    await page.wait("document.querySelector('[data-plugin-trust-list]')?.innerText.includes('1.0.0')");
    await select(next, "upgrade-" + locale);
    assert.match(await text(), /1\.1\.0/);
    assert.ok((await text()).includes(locale === "zh" ? "会带着你连接的账号访问这些地址" : "Addresses it reaches with your connected account"), "the group says the person's account goes along");
    assert.equal(await showsServiceId(), false, "the service id is not shown");
    assert.deepEqual((await addresses()).map(({ service, origin, added, mono }) => ({ service, origin, added, mono })),
      ["https://new.example.com", "https://second.example.com", "https://a-long-regional-subdomain-for-wrapping-checks.api.example.com"].map(origin => ({ service: "New feed <b>plain</b>", origin, added: true, mono: true })), "an origin the installed version lacks is marked new");
    assert.ok(!(await text()).includes("https://api.example-feed.com"), "the upgrade's own list is shown, not the installed one's");
    for (const width of [1440, 1024, 390]) {
      await page.viewport(width, 1000, width === 390);
      for (const theme of ["light", "dark"]) {
        await page.evaluate(`document.documentElement.dataset.theme = '${theme}'; document.documentElement.dataset.resolvedTheme = '${theme}'`);
        assert.equal(await page.evaluate("document.querySelector('[data-plugin-trust-preview]').getBoundingClientRect().width > 0"), true);
        assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "preview does not cause horizontal overflow");
        assert.ok((await addresses()).every(entry => entry.inside), "a long address breaks inside its service's box");
        assert.equal(await page.evaluate("(() => { const panel = document.querySelector('[data-plugin-trust-preview]').getBoundingClientRect(); return [...document.querySelectorAll('[data-plugin-trust-preview] button')].every(button => { const box = button.getBoundingClientRect(); return box.left >= panel.left && box.right <= panel.right; }); })()"), true, "both confirmation controls fit inside the visible preview");
        if (shouldSaveReviewScreenshots()) {
          // Shot from the top of the form, so the reviewer sees whether it fits one screen; one that does not is noted beside the shots.
          const fits = await page.evaluate<boolean>("(() => { const form = document.querySelector('[data-plugin-trust-preview]'); for (let node = form; node; node = node.parentElement) node.scrollTop = 0; form.scrollIntoView({ block: 'start' }); const box = form.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight && form.scrollHeight <= form.clientHeight; })()");
          await page.screenshot(join(screenshots, `${locale}-${width}-${theme}.png`));
          await appendFile(join(screenshots, "fit.txt"), `${locale}-${width}x1000-${theme}: ${fits ? "fits one screen" : "does not fit one screen"}\n`);
        }
      }
    }
    await cancel(); assert.deepEqual(await written(), installed);
  }
  await page.viewport(1440, 1000);
  await select(next, "upgrade-confirm"); await confirm();
  await page.wait("document.querySelector('[data-plugin-trust-list]').innerText.includes('1.1.0')");
  assert.equal(f.host.homePlugins!.installation(pluginId)!.install_id, installed.record!.install_id);
  const registry = await homeIntegrationRegistry(f.home);
  assert.deepEqual(registry.connectionServices().find(entry => entry.owner === pluginId)!.declaration.origins, ["https://new.example.com", "https://second.example.com", "https://a-long-regional-subdomain-for-wrapping-checks.api.example.com"]);
  const bound = await registry.bind("example-feed", "source", { source_id: "browser-source", connection_id: null, credential_ref: null, config: {} });
  const pulled = await bound.connector_driver.poll({ cursor: null }, connectorControl());
  assert.equal(pulled.ok, true); if (pulled.ok) assert.equal(pulled.events[0]!.payload.summary, "v2");
  await Promise.all([browser.event("Page.domContentEventFired"), page.command("Page.reload")]);
  await page.wait("document.querySelector('[data-plugin-trust-list]')?.innerText.includes('1.1.0')");
  // The same real picker continues to compare project packages against the project's list.
  const projectPublisher = newPublisher(), projectBundle = signedPackage(projectPublisher);
  const client = f.host.actionClient(project.reference);
  const preview = await client.invoke(person(project.project_id), ref(pluginInstallActions.preview), { bundle: projectBundle }) as { preview_id: string };
  await client.invoke(person(project.project_id), ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  await Promise.all([browser.event("Page.domContentEventFired"), page.command("Page.reload")]);
  await page.wait("document.querySelector('[data-plugin-trust-list]')?.innerText.includes('1.0.0')");
  await select(signedPackage(projectPublisher, (_files, manifest) => { manifest.upgrade_compatibility = { compatible_from_versions: ["1.0.0"] }; }, { version: "1.1.0" }), "project-upgrade");
  assert.match(await text(), /1\.0\.0/); assert.match(await text(), /1\.1\.0/);
  assert.ok(!(await text()).includes("Addresses it reaches with your connected account"), "an app with no origins has no empty service group"); await cancel();
});
