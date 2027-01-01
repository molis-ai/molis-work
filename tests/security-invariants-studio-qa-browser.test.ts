import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { BrowserHost, fetchFixedBrowser, type FixedBrowserRelease } from "@molis-ai/molis-work-service-browser";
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
  // Nor is any of them told where the person can watch QA at work: the picture is for the person alone.
  for (const audience of ["agent", "workflow", "mcp"] as const) for (const [action, input] of [["qa.browser.download", {}], ["qa.watch", { build_uuid: draft }]] as const) {
    await assert.rejects(world.call(action, input, { ...world.person, audience, principal: { kind: "system" } }), { code: "actions.forbidden" }, `${audience} ${action}`);
  }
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

/** Minimal fake CDP executable over fd 3/4 so BrowserHost & StudioQaBrowser invariants can be verified deterministically without Chrome. */
function fakeCdpBrowser(t: TestContext, options: { logFile: string; pauseCreateTargetMs?: number }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "molis-fake-cdp-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, "fake-chrome.mjs");
  const code = `#!${process.execPath}
import { appendFileSync, createReadStream, createWriteStream } from "node:fs";
const logFile = ${JSON.stringify(options.logFile)};
const pauseMs = ${Number(options.pauseCreateTargetMs ?? 0)};
const input = createReadStream(null, { fd: 3 });
const output = createWriteStream(null, { fd: 4 });
let buf = Buffer.alloc(0);
let targetSeq = 0;
function send(msg) { output.write(JSON.stringify(msg) + "\\0"); }
function handle(msg) {
  appendFileSync(logFile, JSON.stringify({ method: msg.method, params: msg.params }) + "\\n");
  if (msg.method === "Browser.close") { send({ id: msg.id, result: {} }); setTimeout(() => process.exit(0), 10); return; }
  if (msg.method === "Browser.getVersion") { send({ id: msg.id, result: { product: "Fake/1.0" } }); return; }
  if (msg.method === "Target.createTarget") {
    const reply = () => send({ id: msg.id, result: { targetId: "t-" + (++targetSeq) } });
    if (pauseMs > 0) setTimeout(reply, pauseMs); else reply();
    return;
  }
  if (msg.method === "Target.attachToTarget") { send({ id: msg.id, result: { sessionId: "s-" + targetSeq } }); return; }
  if (msg.method === "Runtime.evaluate") {
    send({ id: msg.id, result: { result: { value: { ready: true, error: "", said: "", told: [] } } } });
    return;
  }
  send({ id: msg.id, result: {} });
}
input.on("data", chunk => {
  buf = Buffer.concat([buf, chunk]);
  for (let i = buf.indexOf(0); i !== -1; i = buf.indexOf(0)) {
    const raw = buf.subarray(0, i).toString("utf8");
    buf = buf.subarray(i + 1);
    if (raw) handle(JSON.parse(raw));
  }
});
input.on("close", () => process.exit(0));
`;
  writeFileSync(script, code, { mode: 0o700 });
  chmodSync(script, 0o700);
  return { name: "Fake", path: script };
}

test("S-studio-qa-browser: BrowserHost denies downloads when onlyOrigins is set, and allows them for normal browsers", { timeout: 30_000, skip: process.platform === "win32" }, async t => {
  for (const confined of [true, false]) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "molis-dl-behavior-")));
    const logFile = join(dir, "cdp.jsonl");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const located = fakeCdpBrowser(t, { logFile });
    const browserHost = new BrowserHost({ homeDirectory: dir, locate: () => located, ...(confined ? { onlyOrigins: () => ["http://127.0.0.1:12345"] } : {}) });
    t.after(() => browserHost.close());
    await browserHost.browser();
    await browserHost.close();
    const calls = readFileSync(logFile, "utf8").trim().split("\n").map(line => JSON.parse(line) as { method: string; params: Record<string, unknown> });
    const dl = calls.find(call => call.method === "Browser.setDownloadBehavior");
    assert.ok(dl, `expected Browser.setDownloadBehavior (confined=${confined})`);
    assert.equal(dl.params.behavior, confined ? "deny" : "allowAndName");
  }
});

test("S-studio-qa-browser: deterministic per-home tmpdir sweeps crash orphans, concurrent clear/open leaks nothing, and preview locales stay isolated per sandbox", { timeout: 30_000, skip: process.platform === "win32" }, async t => {
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  const draftA = await drafts.create("Draft A"), draftB = await drafts.create("Draft B");
  for (const item of [draftA, draftB]) {
    const folders = drafts.folders(item.build_uuid);
    writeFileSync(join(folders.draft, "src/client.ts"), "export default (host: { root: HTMLElement }) => { host.root.textContent = 'ok'; };\n");
    assert.deepEqual((await drafts.build(item.build_uuid)).errors, []);
  }
  const refA = { build_uuid: draftA.build_uuid, plugin_uuid: draftA.plugin_uuid, build: drafts.folders(draftA.build_uuid).build, locale: "zh", conversation: "qa-a" };
  const refB = { build_uuid: draftB.build_uuid, plugin_uuid: draftB.plugin_uuid, build: drafts.folders(draftB.build_uuid).build, locale: "ja", conversation: "qa-b" };
  const previewA = await sandbox.preview(refA);
  const previewB = await sandbox.preview(refB);
  assert.equal(previewA.ok && previewB.ok, true);

  // 1. Deterministic per-home tmpdir lets BrowserHost.stopLeftover() sweep a crash-orphan process.
  const hash = createHash("sha256").update(realpathSync(home)).digest("hex").slice(0, 16);
  const expectedFolder = join(realpathSync(tmpdir()), `molis-work-studio-qa-${hash}`);
  const profileDir = join(expectedFolder, "browser", "profile");
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const orphan = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)", `--user-data-dir=${profileDir}`], { stdio: "ignore" });
  assert.ok(orphan.pid);
  t.after(() => { try { orphan.kill("SIGKILL"); } catch { /* gone */ } rmSync(expectedFolder, { recursive: true, force: true }); });
  writeFileSync(join(expectedFolder, "browser", "browser.pid"), String(orphan.pid), { mode: 0o600 });
  const orphanExited = new Promise<void>(resolve => orphan.once("exit", () => resolve()));

  const logDir = realpathSync(mkdtempSync(join(tmpdir(), "molis-qa-race-")));
  t.after(() => rmSync(logDir, { recursive: true, force: true }));
  const located = fakeCdpBrowser(t, { logFile: join(logDir, "cdp.jsonl"), pauseCreateTargetMs: 250 });
  let origin = "";
  const qa = new StudioQaBrowser(home, { locate: () => located, opened: address => { origin = address; } });
  t.after(() => qa.close());

  // 2. Two concurrent sandboxes with different locales bind their own locale independently.
  const openA = qa.look(refA, previewA.preview_url!, { locale: "zh" }).catch(() => undefined);
  const openB = qa.look(refB, previewB.preview_url!, { locale: "ja" }).catch(() => undefined);
  await orphanExited;
  assert.throws(() => process.kill(orphan.pid!, 0), { code: "ESRCH" }, "crash orphan must be swept by stopLeftover");
  assert.ok(origin);
  const [htmlA, htmlB] = await Promise.all([get(origin + previewA.preview_url!), get(origin + previewB.preview_url!)]);
  assert.equal(htmlA.status, 200);
  assert.equal(htmlB.status, 200);
  assert.match(htmlA.text, /<html lang="zh-CN">/u, "sandbox A keeps zh locale");
  assert.match(htmlB.text, /<html lang="ja">/u, "sandbox B keeps ja locale");

  // 3. Clearing both sandboxes while their opens are in flight leaves zero leaked folders.
  await Promise.all([qa.clear({ build_uuid: draftA.build_uuid }), qa.clear({ build_uuid: draftB.build_uuid })]);
  await Promise.all([openA, openB]);
  assert.equal(existsSync(expectedFolder), false, "deterministic profile dir must be removed once last page clears");
  await qa.close();
});
