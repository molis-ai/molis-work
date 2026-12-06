import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import test, { type TestContext } from "node:test";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { PERMISSION_WORDS, permissionTarget, permissionWords } from "@molis-ai/molis-work-app-workbench";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

// PG-002 and S-94 (install means grant, user decision 2026-11-28): the 插件 page, with the page program the Host really sends (its HTML, inline
// scripts and the shared request client) run in a real browser. It lists what each plugin asked for, with no per-permission switch, and its
// enable buttons send the displayed release. Only the business HTTP answers are stubbed: the Host's side of both doors is in
// security-invariants-plugin-permissions-http.test.ts and security-invariants-plugin-permissions.test.ts.

const viewOf = (name: string, installId: string, permissions: Array<{ permission: string }>) => ({
  install_id: installId, plugin_id: testPluginUuid(`io.molis.work.${name}`), name, version: "1.0.0", trust: "pinned", publisher_label: "example", publisher_signature: "ed25519:sha256:aa",
  state: "running", manifest_available: true, jobs: [], consents: [],
  // A sandboxed installation's row names the installation an uninstall acts on; the page draws its switch and uninstall steps from it.
  uninstall_target: { install_id: installId, installation_generation: "shown-generation", version: "1.0.0", manifest_digest: "a".repeat(64) },
  permissions: permissions.map(item => ({ ...item, reason: `${name} 要用它` })),
});

interface Seen { url: string; body: unknown }

async function openPluginPage(t: TestContext, fixture: "permissions" | "enable" = "permissions") {
  const executable = locateTestChrome();
  if (!executable) { t.skip("Chrome is required for the plugin settings page"); return null; }
  if (process.platform === "darwin") {
    assert.equal(executable, process.env.MOLIS_WORK_TEST_CHROME, "macOS uses the explicitly configured test browser");
    assert.ok(isAbsolute(executable), "the dedicated test browser has an absolute path");
    assert.doesNotMatch(normalize(executable), /^\/Applications\/Google Chrome\.app(?:\/|$)/u, "daily Chrome is not a test browser");
  }
  const host = await serveHomeRuntime(t), project = await host.project("权限开关页面");
  const prefix = `/projects/${project.project_id}`;
  const html = await (await host.request(`${prefix}/settings/plugins`)).text();
  assert.match(html, /molisWorkBindPluginTrustSettings/, "the Host sends the plugin settings program");
  const projectPlugin = { ...viewOf("项目里的插件", "project-install", [
    { permission: "storage:private" }, { permission: "model:read" }, { permission: "network:api.example.com" },
  ]), installation_generation: "shown-generation", manifest_digest: "a".repeat(64) };
  const homePlugin = viewOf("个人空间的插件", "home-install", [{ permission: "surface:browser" }, { permission: "owner-files:write" }]);
  if (fixture === "enable") projectPlugin.state = homePlugin.state = "disabled";
  const seen: Seen[] = [];
  const server = createServer(async (request, response) => {
    const url = request.url ?? "";
    if (request.method === "GET" && url.startsWith("/assets/")) {
      try {
        const asset = await host.request(url, { authorized: false, headers: { "accept-encoding": "identity" } });
        const bytes = Buffer.from(await asset.arrayBuffer());
        response.writeHead(asset.status, Object.fromEntries(asset.headers));
        response.end(bytes);
      } catch (error) {
        response.destroy(error instanceof Error ? error : undefined);
      }
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString();
      const json = (status: number, value: unknown) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
      if (request.method === "GET" && url.startsWith(`${prefix}/settings/plugins`)) { response.writeHead(200, { "content-type": "text/html; charset=utf-8" }); response.end(html); return; }
      if (url === `${prefix}/api/plugin-trust/overview`) { json(200, { plugins: [projectPlugin] }); return; }
      if (url === "/api/settings/plugin-permissions/list") { json(200, { plugins: [homePlugin] }); return; }
      if (url === `${prefix}/api/settings/plugin-project-reach/list`) { json(200, { project_name: "权限开关页面", plugins: [], capabilities: [] }); return; }
      if (url.endsWith("/permissions/set") || url.endsWith("/plugin-permissions/set")) { seen.push({ url, body: JSON.parse(text) }); json(404, { code: "actions.not_found", error: "stub" }); return; }
      if (fixture === "enable" && url === `${prefix}/api/plugin-trust/installed/enable`) {
        seen.push({ url, body: JSON.parse(text) });
        json(409, { code: "actions.provider_replaced", error: "原项目插件安装已变化，请重新查看" });
        return;
      }
      json(404, { code: "actions.not_found", error: "stub" });
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const directory = await mkdtemp(join(tmpdir(), "molis-plugin-settings-"));
  let harness: ChromeHarness | undefined;
  t.after(async () => {
    try { await harness?.close(); }
    finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
  harness = await ChromeHarness.start(directory, { executable });
  const page = await harness.page();
  const scriptErrors: string[] = [];
  t.after(harness.on("Runtime.exceptionThrown", params => {
    const error = params.exceptionDetails as { text?: string; exception?: { description?: string } };
    scriptErrors.push(error.exception?.description?.split("\n")[0] ?? error.text ?? "");
  }));
  await page.command("Runtime.enable");
  await page.command("Page.navigate", { url: `http://127.0.0.1:${address.port}${prefix}/settings/plugins` });
  try {
    await page.wait(`document.querySelectorAll('[data-plugin-trust-list] details.plugin-trust-item').length === 1 && document.querySelectorAll('[data-plugin-trust-home] details.plugin-trust-item').length === 1`,
      { describe: "JSON.stringify({error:document.querySelector('[data-plugin-trust-error]')?.textContent, words:typeof globalThis.t, bound:document.querySelector('[data-plugin-trust-settings]')?.dataset.pluginTrustBound})" });
  } catch (error) {
    t.diagnostic(JSON.stringify(scriptErrors));
    throw error;
  }
  await page.evaluate("document.querySelectorAll('details.plugin-trust-item').forEach(item => { item.open = true; })");
  const requests = async (count: number) => {
    const until = Date.now() + 8_000;
    while (seen.length < count && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 40));
    return seen;
  };
  return { page, seen, requests, prefix, projectPlugin };
}

test("RAC-959 S-94 the 插件 page, run in a browser, lists every permission a plugin asked for with no switch", { timeout: 120_000 }, async t => {
  const browser = await openPluginPage(t); if (!browser) return;
  const { page, seen } = browser;
  assert.equal(await page.evaluate<number>("document.querySelectorAll('[data-plugin-trust-settings] input[role=switch]').length"), 0, "no permission has a switch");
  // Each permission is listed by the platform's own name for it and what it lets a plugin do, in the page's language (zh here), with the site
  // a network permission names; one the platform has no name for (`owner-files:write`) reads as the plugin's own, its reason as the plugin's
  // words. What it should read is the workbench's own table and text, so the test never restates the wording. The raw id is never shown.
  const zh = (JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;
  const fill = (key: string, values: Record<string, string>) => Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), zh[key]!);
  const shown = (permission: string, reason: string) => {
    const words = permissionWords(PERMISSION_WORDS, permission);
    return [zh[words.name]!, ...(words.meaning ? [fill(words.meaning, { target: permissionTarget(permission), permission })] : []),
      ...(words.own ? [fill("workbench.permission-words.it-says", { said: reason })] : [])];
  };
  const project = await page.evaluate<string>("document.querySelector('[data-plugin-trust-list]').innerText");
  for (const permission of ["storage:private", "model:read", "network:api.example.com"]) {
    for (const text of shown(permission, "")) assert.ok(text && project.includes(text), `the project plugin lists ${permission} as 「${text}」`);
  }
  const home = await page.evaluate<string>("document.querySelector('[data-plugin-trust-home]').innerText");
  for (const permission of ["surface:browser", "owner-files:write"]) {
    for (const text of shown(permission, "个人空间的插件 要用它")) assert.ok(text && home.includes(text), `the Home plugin lists ${permission} as 「${text}」`);
  }
  for (const permission of ["storage:private", "model:read", "network:", "surface:browser", "owner-files:write"]) {
    assert.ok(!project.includes(permission) && !home.includes(permission), `the raw id ${permission} is not on the page`);
  }
  assert.deepEqual(seen, [], "showing the permissions sends nothing");
});

test("SCS-08 settings enable sends the displayed project release; a Home row has no enable step", { timeout: 120_000 }, async t => {
  const browser = await openPluginPage(t, "enable"); if (!browser) return;
  const { page, prefix, projectPlugin, requests, seen } = browser;
  const project = "[data-plugin-trust-list] .plugin-trust-actions button:first-child";
  assert.equal(await page.evaluate(`document.querySelector('${project}').textContent`), "启用");
  // A signed package is switched on in the partition it is installed in (batch 109-3): the Home's own row draws no such button.
  assert.equal(await page.evaluate("document.querySelector('[data-plugin-trust-home] .plugin-trust-actions button')"), null);
  projectPlugin.installation_generation = "new-generation";
  projectPlugin.manifest_digest = "b".repeat(64);
  await page.click(project);
  await requests(1);
  await page.wait("document.querySelector('[data-plugin-trust-error]')?.hidden === false");
  assert.deepEqual(seen, [{ url: prefix + "/api/plugin-trust/installed/enable", body: {
    plugin_id: projectPlugin.plugin_id, expected_installation: { scope: "project", install_id: "project-install",
      installation_generation: "shown-generation", version: "1.0.0", manifest_digest: "a".repeat(64) },
  } }], "the refused request cannot read a newer row and retry");
});
