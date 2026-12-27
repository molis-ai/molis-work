import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import {
  assertCodeRoots, closePluginStudioSandbox, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch, pluginStudioSandboxFor, StudioQaBrowser,
} from "@molis-ai/molis-work-app-local-host/testing";
import { PLUGIN_STUDIO_HOME_TABLES, StudioDrafts, type StudioSandboxPort } from "@molis-ai/molis-work-plugin-studio";
import { fetchFixedBrowser, type FixedBrowserRelease } from "@molis-ai/molis-work-service-browser";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { act, handTo, openStep, studioWorld } from "./fixtures/studio-world.js";

// S-studio-qa-browser: QA's browser reaches one sandbox preview. What the browser process itself refuses is in tests/studio-qa-browser.e2e.test.ts.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

let home: string, data: string, host: ExtensionHost, sandbox: StudioSandboxPort;
before(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-qa-home-"))); data = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-qa-data-")));
  mkdirSync(join(home, "plugin-packages"));
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  host = new ExtensionHost({ launch: process.platform === "win32" ? { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY } : await extensionHostLaunch(roots), silenceMs: 5_000 });
  sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data });
});
after(async () => {
  await closePluginStudioSandbox(home).catch(() => undefined); await host.stop();
  for (const folder of [home, data]) rmSync(folder, { recursive: true, force: true });
});

const get = (url: string, headers: Record<string, string> = {}, method = "GET", body?: string) => new Promise<{ status: number; text: string }>((resolve, reject) => {
  const sent = request(url, { method, headers }, response => { let text = ""; response.setEncoding("utf8"); response.on("data", chunk => { text += chunk; }); response.on("end", () => resolve({ status: response.statusCode!, text })); });
  sent.on("error", reject); sent.end(body);
});

test("S-studio-qa-browser: the preview listener serves the sandbox's signed addresses and the frame's static files, and nothing of the workbench", { timeout: 30_000 }, async t => {
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal")), draft = await drafts.create("Counter"), folders = drafts.folders(draft.build_uuid);
  writeFileSync(join(folders.draft, "src/client.ts"), "export default (host: { root: HTMLElement }) => { host.root.textContent = 'hello'; };\n");
  assert.deepEqual((await drafts.build(draft.build_uuid)).errors, []);
  const preview = await sandbox.preview({ build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: "en", conversation: "qa" });
  assert.equal(preview.ok, true, JSON.stringify(preview.problems));
  // A browser that cannot start is enough here: the listener is open by then, and its address is what the browser was to be held to.
  let origin = "";
  const qa = new StudioQaBrowser(home, { locate: () => null, opened: address => { origin = address; } });
  t.after(() => qa.close());
  await assert.rejects(qa.look({ build_uuid: draft.build_uuid, conversation: "qa" }, preview.preview_url!, { locale: "en" }), { code: "plugin_builder.qa_browser_missing" });
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/u);

  const page = await get(origin + preview.preview_url!);
  assert.equal(page.status, 200);
  assert.match(page.text, /data-studio-sandbox-frame/u);
  assert.match(page.text, /"token":""/u, "no page session is written into it");
  assert.equal((await get(`${origin}/assets/molis-work-plugin-frame.js`)).status, 200);
  for (const path of ["/", "/projects", "/api/events", "/api/account", "/api/platform/characters", "/health", "/assets/molis-work-workbench.js", "/assets/molis-work-knowledge.js",
    preview.preview_url!.replace(/k=[0-9a-f]+/u, `k=${"0".repeat(64)}`), `/studio-sandbox/${draft.build_uuid}`]) assert.equal((await get(origin + path)).status, 404, path);
  const { host: named } = new URL(origin);
  for (const Host of ["localhost:" + named.split(":")[1], "evil.example", "127.0.0.1"]) assert.equal((await get(origin + preview.preview_url!, { Host })).status, 404, Host);
  const data = `/api/plugin-studio/sandbox-preview/${draft.build_uuid}/invoke${new URL(preview.preview_url!, origin).search}`, body = JSON.stringify({ capability_id: "none" });
  for (const headers of [{}, { origin: "http://127.0.0.1:1" }, { origin: "null" }] as Record<string, string>[]) assert.equal((await get(origin + data, { "content-type": "application/json", ...headers }, "POST", body)).status, 404, JSON.stringify(headers));
  assert.equal((await get(origin + data, { "content-type": "application/json", origin }, "POST", body)).status, 200, "the page's own call reaches the sandbox");
  await sandbox.reset({ build_uuid: draft.build_uuid, conversation: "qa" });
  assert.equal((await get(origin + preview.preview_url!)).status, 404, "the address goes with the sandbox");
  await qa.close();
  await assert.rejects(get(origin + "/assets/molis-work-plugin-frame.js"), ({ code }: { code?: string }) => code === "ECONNREFUSED" || code === "ECONNRESET", "nothing answers there any more");
});

test("S-studio-qa-browser: only QA looks and acts, only on its own draft, and only the person may download a browser", { timeout: 60_000 }, async t => {
  let draft = "", other = "";
  const told: string[] = [], keep = (next: () => ReturnType<typeof act> | string) => (body: { messages: ReadonlyArray<{ content: unknown }> }) => { told.push(JSON.stringify(body.messages.at(-1)!.content)); return next(); };
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.qa.browser.look", { build_uuid: draft }, false), keep(() => openStep("check")), () => handTo("qa", "Look at it"), () => "Handed out."],
    qa: [() => act("plugin_builder.qa.browser.look", { build_uuid: other }, false), keep(() => act("plugin_builder.qa.browser.download", {})), keep(() => "Done.")],
  });
  draft = (await world.draft("Mine")).build_uuid; other = (await world.draft("Theirs")).build_uuid;
  await world.send(draft, "Make it");
  await world.until(() => told.length === 3, 30_000);
  assert.match(told[0]!, /actions\.missing/u);
  assert.match(told[1]!, /draft_missing/u);
  assert.match(told[2]!, /actions\.missing/u);
  for (const audience of ["agent", "workflow", "mcp"] as const) await assert.rejects(world.call("qa.browser.download", {}, { ...world.person, audience, principal: { kind: "system" } }), { code: "actions.forbidden" }, audience);
});

/** A publisher on this computer: one archive with a program in it. */
async function publisher(t: TestContext, name = "browser-dir/program") {
  const { zipSync } = createRequire(new URL("../horizontal/materials/package.json", import.meta.url))("fflate") as { zipSync(entries: Record<string, Uint8Array>): Uint8Array };
  const bytes = zipSync({ [name]: Buffer.from("#!/bin/sh\necho hi\n") });
  let served = 0;
  const server = createServer((_request, response) => { served++; response.writeHead(200, { "content-length": bytes.length }); response.end(bytes); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), "molis-fixed-browser-"))), "programs");
  t.after(() => rmSync(join(root, ".."), { recursive: true, force: true }));
  const release = (more: object = {}): FixedBrowserRelease => ({ name: "Fixed", version: "1.2.3.4", archives: { [`${process.platform}-${process.arch}`]:
    { url: `${loopbackOrigin((server.address() as { port: number }).port)}/browser.zip`, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, executable: name, ...more } } });
  return { root, release, get served() { return served; } };
}

test("S-studio-qa-browser: what differs from the published checksum is never kept, and what was fetched once is not fetched again", { timeout: 30_000, skip: process.platform === "win32" }, async t => {
  const from = await publisher(t);
  for (const wrong of [{ sha256: "0".repeat(64) }, { bytes: 10 }, { bytes: 10_000 }, { executable: "elsewhere/program" }]) {
    await assert.rejects(fetchFixedBrowser(from.root, from.release(wrong)), { code: "browser.fetch_failed" }, JSON.stringify(wrong));
    assert.deepEqual(readdirSync(from.root), [], "nothing is left of it");
  }
  const stopped = new AbortController(); stopped.abort();
  await assert.rejects(fetchFixedBrowser(from.root, from.release(), { signal: stopped.signal }), { name: "AbortError" });
  assert.deepEqual(readdirSync(from.root), []);
  const { path } = await fetchFixedBrowser(from.root, from.release()), served = from.served;
  assert.ok(existsSync(path) && path.endsWith("1.2.3.4/browser-dir/program"));
  assert.equal((await fetchFixedBrowser(from.root, from.release())).path, path);
  assert.equal(from.served, served);
});
