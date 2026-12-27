import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { readMaterialLocalPage, readOriginalFile, readOriginalRange, registerOriginalFile, releaseOriginalFile } from "@molis-ai/molis-work-service-materials";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import { ORIGINAL_RANGE_MAX_BYTES } from "@molis-ai/molis-work-service-materials/testing";
import { trackHostPort } from "@molis-ai/molis-work-host-base/testing";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { createPluginMaterialsClient, type PluginMaterialsPort } from "@molis-ai/molis-work-plugin-runtime";
import { codePackageServices, SERVICES_PLUGIN_ID, serviceAction, servicesCode } from "./fixtures/code-package-services.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
// S-65 for `services.materials`, the two reads that reach outside the plugin's own bytes (PG-017 P2d): a page on this machine (`fetch_local`) and the
// file the person handed the Host's entry (`original`). An installed code package's own code, in its ExtensionHost worker, gets no socket, no address
// and no path: it names an address as data and the Host decides and fetches (its loopback rule, its own ports, every redirect), and only extracted
// text comes back; it names a file by its own key and the Host's registry holds the path, and the bytes come back in parts, each part a Host read
// with all of its checks. Two gates in series: the Host's client (the Manifest's permission, the grant, the running concurrent action and, for a
// claim, the file the Host's entry offered to this installation) and the Host's readers (the address, the registered file). The client and the
// readers here are the Host's own, over a temporary Home and a local server. RAC-360 to RAC-369 are this slice's.

const PART = 256 * 1024;
const PERMISSIONS = ["storage:private", "materials:read", "materials:fetch_local", "materials:original"];
const manifest = { plugin_uuid: SERVICES_PLUGIN_ID, name: "Local and original probe",
  permissions: PERMISSIONS.map(permission => ({ permission, reason: "probe" })) };
const ACTION = serviceAction("example.sbx.local", { permissions: ["materials:fetch_local", "materials:original"] });

// The plugin's code: each method of the client, with the arguments the test gives; a missing revision is left out, as the SDK leaves it.
const CODE = servicesCode({
  "example.sbx.local": `
    const m = services.materials, [a, b, c, d] = input.args;
    switch (input.method) {
      case "readLocalPage": return m.readLocalPage(a);
      case "claimOriginal": await m.claimOriginal(a, b); return null;
      case "readOriginalRange": return m.readOriginalRange(a, { offset: b, length: c, ...(d === null || d === undefined ? {} : { revision: d }) });
      case "releaseOriginal": await m.releaseOriginal(a); return null;
    }
    throw new Error("no such method");`,
});

type Method = "readLocalPage" | "claimOriginal" | "readOriginalRange" | "releaseOriginal";
type Part = { bytes: Uint8Array; size: number; revision: string };
type Outcome = { ok: unknown } | { error: string };
interface Server_ { readonly origin: string; readonly port: number; readonly hits: string[]; readonly server: Server }

/** A page on this machine: an ordinary one and a redirect to a private address. */
async function pageServer(t: TestContext): Promise<Server_> {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(`${request.method} ${request.url} cookie=${request.headers.cookie ?? ""} auth=${request.headers.authorization ?? ""}`);
    if (request.url === "/redirect") { response.writeHead(302, { location: "http://10.0.0.1/inside", connection: "close" }); response.end(); return; }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": "secret=1", connection: "close" });
    response.end("<html><head><title>本机页面</title></head><body><p>local page 正文</p></body></html>");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = (server.address() as { port: number }).port;
  return { origin: `http://127.0.0.1:${port}`, port, hits, server };
}

async function rig(t: TestContext, options: { install?: string; home?: string; project?: string | null } = {}) {
  const home = options.home ?? realpathSync(mkdtempSync(join(tmpdir(), "sandbox-local-original-")));
  if (!options.home) t.after(() => rmSync(home, { recursive: true, force: true }));
  const files = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-local-original-files-")));
  t.after(() => rmSync(files, { recursive: true, force: true }));
  const install = options.install ?? "install-sbx", project = options.project === undefined ? "p" : options.project;
  const state = { granted: true, active: true, abort: new AbortController(), offered: undefined as string | undefined, audience: "user" as "user" | "agent", offeredFor: install,
    beforeEffect: async () => {} };
  const calls: string[] = [];
  const port: PluginMaterialsPort = {
    async extract() { calls.push("extract"); throw new Error("unused"); },
    async readDocuments() { calls.push("readDocuments"); throw new Error("unused"); },
    async readSource() { calls.push("readSource"); throw new Error("the plugin reached the network reader"); },
    readLocalPage: (url, options) => { calls.push(`readLocalPage ${url}`); return readMaterialLocalPage(url, { signal: options.signal, beforeDispatch: options.beforeEffect }); },
    claimOriginal: (key, offered, options) => { calls.push(`claimOriginal ${key.record_key}`); return registerOriginalFile(home, key, offered, options.beforeEffect); },
    readOriginal: (key, options) => { calls.push(`readOriginal ${key.record_key}`); return readOriginalFile(home, key, { maxBytes: options.maxBytes, signal: options.signal }); },
    readOriginalRange: (key, options) => { calls.push(`readOriginalRange ${key.record_key} ${options.offset}+${options.length}`);
      return readOriginalRange(home, key, { offset: options.offset, length: options.length, revision: options.revision, signal: options.signal }); },
    releaseOriginal: (key, options) => { calls.push(`releaseOriginal ${key.record_key}`); return releaseOriginalFile(home, key, options.beforeEffect); },
  };
  const client = createPluginMaterialsClient(manifest, port, { install_id: install, installation_generation: "g1", project_id: project,
    assertActive: () => { if (!state.active) throw new ActionError("actions.forbidden", "实例已停止", { text_key: "" }); },
    requireGrant: permission => { if (!state.granted) throw new ActionError("actions.forbidden", `没有 ${permission}`, { text_key: "" }); } });
  const { start } = await codePackageServices(t);
  const started = await start(CODE, { materials: client }, { install_id: install, ...(project ? { project_id: project } : {}) });
  const caller = (): Partial<ActionExecutionContext> => ({ permissions: ["materials:fetch_local", "materials:original"], audience: state.audience, principal: simulatedPrincipal(state.audience), signal: state.abort.signal,
    beforeEffect: () => state.beforeEffect(), ...(state.offered ? { original_file: { path: state.offered, install_id: state.offeredFor } } : {}) });
  async function call(method: Method, args: unknown[], settings: { where?: "action" | "outside" } = {}): Promise<Outcome> {
    try {
      return { ok: await started.call("example.sbx.local", { method, args }, { definition: ACTION, caller: caller(), outside: settings.where === "outside" }) };
    } catch (error) { const raw = (error as { code?: unknown }).code; return { error: typeof raw === "string" ? raw : (error as Error).name }; }
  }
  const ok = async (method: Method, args: unknown[]) => {
    const result = await call(method, args);
    assert.ok("ok" in result, `${method} ${JSON.stringify(args).slice(0, 100)} was refused: ${JSON.stringify(result)}`);
    return result.ok;
  };
  const refused = async (what: string, expected: string, method: Method, args: unknown[], settings = {}) =>
    assert.deepEqual(await call(method, args, settings), { error: expected }, what);
  const text = async (key: string) => Buffer.from((await ok("readOriginalRange", [key, 0, 10, null]) as Part).bytes).toString();
  const file = (name: string, content: string | Buffer) => { const target = join(files, name); writeFileSync(target, content); return target; };
  /** The whole file in parts, the way the SDK reads it; the revision of the first part is passed back with every later one. */
  async function readAll(key: string): Promise<{ bytes: Buffer; parts: number }> {
    const chunks: Buffer[] = []; let offset = 0, revision: string | null = null, size = 0, parts = 0;
    do {
      const part = await ok("readOriginalRange", [key, offset, PART, revision]) as Part;
      parts++; size = part.size; revision = part.revision; chunks.push(Buffer.from(part.bytes)); offset += part.bytes.length;
      if (!part.bytes.length) break;
    } while (offset < size);
    return { bytes: Buffer.concat(chunks), parts };
  }
  return { home, files, state, calls, call, ok, refused, text, file, readAll, install };
}

test("S-65 RAC-360 a page on this machine is fetched by the Host and only its extracted text comes back: no address, no header, no cookie, no socket for the plugin", { timeout: 60_000 }, async t => {
  const r = await rig(t), page = await pageServer(t);
  const answer = await r.ok("readLocalPage", [`${page.origin}/page`]) as { text: string; title?: string };
  assert.match(answer.text, /local page 正文/u);
  assert.equal(page.hits.length, 1);
  assert.equal(page.hits[0], "GET /page cookie= auth=", "the Host sent no cookie and no credential");
  const wire = JSON.stringify(answer);
  for (const leak of [String(page.port), "127.0.0.1", "secret=1", "set-cookie", "content-type"]) assert.equal(wire.includes(leak), false, `the answer does not carry ${leak}`);
  // The address is the plugin's data; the same page through `localhost` is the Host's own resolution, which the plugin never sees.
  assert.match((await r.ok("readLocalPage", [`http://localhost:${page.port}/page`]) as { text: string }).text, /local page 正文/u);
  assert.deepEqual(r.calls, [`readLocalPage ${page.origin}/page`, `readLocalPage http://localhost:${page.port}/page`]);
});

test("S-65 RAC-361 the Host's address rule decides, and a refused address is never connected to: only a loopback name over plain HTTP, never the Host's own ports, never through a redirect", { timeout: 90_000 }, async t => {
  const r = await rig(t), page = await pageServer(t), own = await pageServer(t), release = trackHostPort(own.port);
  t.after(release);
  const NOT_LOCAL = "material.local_page.not_local";
  const refusals: Array<[string, string]> = [["http://93.184.216.34/", NOT_LOCAL], ["http://10.0.0.1/", NOT_LOCAL], ["http://192.168.1.1/", NOT_LOCAL], ["http://172.16.0.1/", NOT_LOCAL],
    ["http://169.254.169.254/latest/meta-data/", NOT_LOCAL], ["http://198.18.0.5/", NOT_LOCAL], ["http://0.0.0.0/", NOT_LOCAL], ["http://[fe80::1]/", NOT_LOCAL], ["http://[::ffff:10.0.0.1]/", NOT_LOCAL],
    [`https://127.0.0.1:${page.port}/page`, NOT_LOCAL], [`ftp://127.0.0.1:${page.port}/page`, NOT_LOCAL], ["file:///etc/hosts", NOT_LOCAL], [`http://user:pw@127.0.0.1:${page.port}/page`, NOT_LOCAL],
    ["http://localhost.evil.test/", NOT_LOCAL], [`http://127.0.0.1.evil.test:${page.port}/`, NOT_LOCAL], ["http://example.com/", NOT_LOCAL],
    [`${own.origin}/page`, "material.local_page.own_endpoint"], [`http://localhost:${own.port}/page`, "material.local_page.own_endpoint"], [`http://[::1]:${own.port}/page`, "material.local_page.own_endpoint"],
    ["not a url", "material.url"], ["", "material.url"]];
  for (const [url, expected] of refusals) await r.refused(url || "(empty)", expected, "readLocalPage", [url]);
  assert.deepEqual(own.hits, [], "the Host's own port was never connected to");
  assert.equal(page.hits.length, 0, "nor was a page refused by its scheme or its credentials");
  // A redirect is held to the same rule: the page answers with a private address and the Host stops there.
  await r.refused("a redirect to a private address", NOT_LOCAL, "readLocalPage", [`${page.origin}/redirect`]);
  assert.deepEqual(page.hits.map(hit => hit.split(" cookie=")[0]), ["GET /redirect"], "the redirect was fetched once and not followed");
});

test("S-65 RAC-363 the file the person handed the Host's entry is kept under the plugin's own key and read back in parts; the whole file comes back equal", { timeout: 90_000 }, async t => {
  const r = await rig(t), content = Buffer.alloc(PART * 2 + 12_345); for (let index = 0; index < content.length; index++) content[index] = (index * 7 + 3) & 0xff;
  r.state.offered = r.file("import.bin", content);
  assert.equal(await r.ok("claimOriginal", ["import-1"]), null);
  const first = await r.ok("readOriginalRange", ["import-1", 0, PART, null]) as Part;
  assert.deepEqual([first.bytes.length, first.size, /^[0-9a-f]{32}$/u.test(first.revision)], [PART, content.length, true]);
  const { bytes, parts } = await r.readAll("import-1");
  assert.equal(parts, 3);
  assert.ok(bytes.equals(content), "the parts add up to the file");
  // The end of the file is an answer with no bytes and the size, not an error; a part may start anywhere inside the file.
  const end = await r.ok("readOriginalRange", ["import-1", content.length, 10, first.revision]) as Part;
  assert.deepEqual([end.bytes.length, end.size], [0, content.length]);
  const middle = await r.ok("readOriginalRange", ["import-1", 1000, 5, null]) as Part;
  assert.ok(Buffer.from(middle.bytes).equals(content.subarray(1000, 1005)));
  // Forgetting it: the registration is gone, the file is the person's and stays.
  assert.equal(await r.ok("releaseOriginal", ["import-1"]), null);
  await r.refused("after release", "material.original.not_registered", "readOriginalRange", ["import-1", 0, 10, null]);
  assert.ok(content.equals(readFileSync(r.state.offered!)), "the person's file is untouched");
});

test("S-65 RAC-364 a claim needs a file the Host's entry offered to this installation, in a call of the person's: nothing else registers a file", { timeout: 60_000 }, async t => {
  const r = await rig(t);
  const NOT_OFFERED = "plugin.materials_original_not_offered";
  await r.refused("no file was offered", NOT_OFFERED, "claimOriginal", ["k"]);
  // The plugin's argument is a key and nothing else: a path it adds names nothing.
  await r.refused("a path as a second argument", NOT_OFFERED, "claimOriginal", ["k", "/etc/hosts"]);
  r.state.offered = r.file("a.txt", "a");
  r.state.offeredFor = "install-other";
  await r.refused("a file offered to another installation", NOT_OFFERED, "claimOriginal", ["k"]);
  r.state.offeredFor = r.install; r.state.audience = "agent";
  await r.refused("a call that is not the person's", NOT_OFFERED, "claimOriginal", ["k"]);
  r.state.audience = "user";
  await r.refused("a read of what was never claimed", "material.original.not_registered", "readOriginalRange", ["k", 0, 10, null]);
  for (const key of ["", "k\nk", "k\u0000k", "k".repeat(201), 1]) await r.refused(`key ${JSON.stringify(key).slice(0, 20)}`, "plugin.materials_original_key_invalid", "claimOriginal", [key]);
  assert.deepEqual(r.calls.filter(call => call.startsWith("claimOriginal")), [], "no claim got as far as the Host's registry");
  await r.refused("still not registered", "material.original.not_registered", "readOriginalRange", ["k", 0, 10, null]);
  // A key that looks like a path is only a key: it names nothing on disk.
  await r.refused("a path as a key", "material.original.not_registered", "readOriginalRange", ["/etc/hosts", 0, 10, null]);
});

test("S-65 RAC-365 a registration belongs to its installation and its project: another installation or project reads nothing under the same key", { timeout: 60_000 }, async t => {
  const one = await rig(t);
  one.state.offered = one.file("a.txt", "mine");
  await one.ok("claimOriginal", ["shared-key"]);
  assert.equal(await one.text("shared-key"), "mine");
  const otherInstall = await rig(t, { home: one.home, install: "install-other" });
  await otherInstall.refused("another installation", "material.original.not_registered", "readOriginalRange", ["shared-key", 0, 10, null]);
  const otherProject = await rig(t, { home: one.home, project: "q" });
  await otherProject.refused("another project", "material.original.not_registered", "readOriginalRange", ["shared-key", 0, 10, null]);
  await otherInstall.refused("another installation cannot release it either, and it stays", "plugin.materials_original_key_invalid", "releaseOriginal", [""]);
  await otherInstall.ok("releaseOriginal", ["shared-key"]);
  assert.equal(await one.text("shared-key"), "mine", "the release of another's key forgot nothing of ours");
});

test("S-65 RAC-366 the Host re-checks the file on every part: a path that now leads somewhere else, a changed file, a folder, a pipe or a file past 32 MiB is refused", { timeout: 90_000 }, async t => {
  const r = await rig(t), content = Buffer.alloc(PART + 100, 9);
  const claim = async (key: string, path: string) => { r.state.offered = path; await r.ok("claimOriginal", [key]); };
  // The file changes between two parts of one read: the revision of the first part no longer matches.
  const changing = r.file("changing.bin", content);
  await claim("changing", changing);
  const first = await r.ok("readOriginalRange", ["changing", 0, PART, null]) as Part;
  writeFileSync(changing, Buffer.alloc(PART + 101, 8));
  await r.refused("changed between parts", "material.original.path_changed", "readOriginalRange", ["changing", PART, 100, first.revision]);
  // The registered path is replaced by a link to another file, and by another file.
  const swapped = r.file("swapped.bin", content), elsewhere = r.file("elsewhere.bin", "somewhere else");
  await claim("link", swapped);
  rmSync(swapped); symlinkSync(elsewhere, swapped);
  await r.refused("a link put in its place", "material.original.path_changed", "readOriginalRange", ["link", 0, 10, null]);
  const moved = r.file("moved.bin", content);
  await claim("moved", moved);
  renameSync(moved, `${moved}.old`);
  await r.refused("moved away", "material.original.missing", "readOriginalRange", ["moved", 0, 10, null]);
  // A folder or a pipe at the registered path is not a file.
  await claim("folder", r.file("was-file.bin", "x"));
  rmSync(join(r.files, "was-file.bin")); mkdirSync(join(r.files, "was-file.bin"));
  await r.refused("a folder at the path", "material.original.not_file", "readOriginalRange", ["folder", 0, 10, null]);
  const pipe = r.file("was-pipe.bin", "x");
  await claim("pipe", pipe);
  rmSync(pipe); execFileSync("mkfifo", [pipe]);
  await r.refused("a pipe at the path", "material.original.not_file", "readOriginalRange", ["pipe", 0, 10, null]);
  // A file past the Host's cap is not read in parts either.
  const huge = r.file("huge.bin", ""); truncateSync(huge, MATERIAL_FILE_MAX_BYTES + 1);
  await claim("huge", huge);
  await r.refused("past 32 MiB", "material.original.too_large", "readOriginalRange", ["huge", 0, 10, null]);
  // A hard link is the same file: the Host reads what was registered and the registration is by real path.
  const hard = r.file("hard.bin", "hard"); linkSync(hard, join(r.files, "hard-too.bin"));
  await claim("hard", join(r.files, "hard-too.bin"));
  assert.equal(await r.text("hard"), "hard");
});

test("S-65 RAC-367 a part is bounded: a length inside the Host's cap, a start inside the Host's cap, a revision only the Host gave", { timeout: 60_000 }, async t => {
  const r = await rig(t);
  r.state.offered = r.file("secret-place.bin", "bytes");
  await r.ok("claimOriginal", ["k"]);
  const INVALID = "material.original.invalid_range";
  const part = (...args: unknown[]) => r.refused(JSON.stringify(args).slice(0, 60), INVALID, "readOriginalRange", args);
  await part("k"); await part("k", 0); await part("k", -1, 10, null); await part("k", 1.5, 10, null); await part("k", "0", 10, null);
  await part("k", MATERIAL_FILE_MAX_BYTES + 1, 10, null); await part("k", 0, 0, null); await part("k", 0, ORIGINAL_RANGE_MAX_BYTES + 1, null); await part("k", 0, 1.5, null); await part("k", 0, "10", null);
  await part("k", 0, 10, ""); await part("k", 0, 10, "not-a-revision"); await part("k", 0, 10, "A".repeat(32)); await part("k", 0, 10, 7);
  for (const key of [7, ""]) await r.refused(`key ${JSON.stringify(key)}`, "plugin.materials_original_key_invalid", "readOriginalRange", [key, 0, 10, null]);
  // The longest part crosses.
  r.state.offered = r.file("long.bin", Buffer.alloc(ORIGINAL_RANGE_MAX_BYTES * 2, 1)); await r.ok("claimOriginal", ["long"]);
  const longest = await r.ok("readOriginalRange", ["long", 0, ORIGINAL_RANGE_MAX_BYTES, null]) as Part;
  assert.equal(longest.bytes.length, ORIGINAL_RANGE_MAX_BYTES);
});

test("S-65 RAC-369 the Host's own client refuses a read outside the plugin's concurrent action", { timeout: 60_000 }, async t => {
  const r = await rig(t), page = await pageServer(t);
  r.state.offered = r.file("a.txt", "a");
  await r.refused("a page outside any action", "plugin.materials_action_required", "readLocalPage", [`${page.origin}/page`], { where: "outside" });
  await r.refused("a claim outside any action", "plugin.materials_action_required", "claimOriginal", ["k"], { where: "outside" });
  await r.refused("a part outside any action", "plugin.materials_action_required", "readOriginalRange", ["k", 0, 1, null], { where: "outside" });
  await r.refused("a release outside any action", "plugin.materials_action_required", "releaseOriginal", ["k"], { where: "outside" });
  assert.deepEqual(page.hits, [], "nothing was fetched");
  assert.deepEqual(r.calls, [], "nothing reached the Host's readers");
});

test("S-65 RAC-369 a stopped installation, a taken-back grant, a cancelled call and a refused guard fetch nothing and register nothing", { timeout: 60_000 }, async t => {
  const r = await rig(t), page = await pageServer(t);
  r.state.offered = r.file("a.txt", "a");
  await r.ok("claimOriginal", ["kept"]);
  const asks = (): Array<[Method, unknown[]]> => [["readLocalPage", [`${page.origin}/page`]], ["claimOriginal", ["new"]], ["readOriginalRange", ["kept", 0, 1, null]], ["releaseOriginal", ["kept"]]];
  r.state.granted = false;
  for (const [method, args] of asks()) await r.refused(`${method}: grant taken back`, "actions.forbidden", method, args);
  r.state.granted = true; r.state.active = false;
  for (const [method, args] of asks()) await r.refused(`${method}: stopped`, "actions.forbidden", method, args);
  r.state.active = true;
  r.state.beforeEffect = async () => { throw new ActionError("actions.forbidden", "这次调用已被撤销", { text_key: "" }); };
  for (const [method, args] of asks()) await r.refused(`${method}: the call no longer allows it`, "actions.forbidden", method, args);
  r.state.beforeEffect = async () => {};
  assert.deepEqual(page.hits, [], "nothing was fetched");
  r.state.abort.abort();
  for (const [method, args] of asks()) assert.equal("error" in await r.call(method, args), true, `${method}: cancelled`);
  assert.deepEqual(page.hits, []);
  // After all of that: the key that was kept is still there, nothing was released, and the one refused as new was never registered.
  const again = await rig(t, { home: r.home });
  assert.equal(await again.text("kept"), "a");
  await again.refused("never registered", "material.original.not_registered", "readOriginalRange", ["new", 0, 10, null]);
});
