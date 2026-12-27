import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { installedLinkKit, readLinkKit, startLinkController } from "@molis-ai/molis-work-app-local-host/testing";
import { isHostEndpointPort } from "@molis-ai/molis-work-host-base";
import { projectBoardCopy } from "../apps/workbench/src/browser/link-kit/project-copy.js";
import { accountRefreshFixture } from "./fixtures/account-refresh.js";
import { createSingleHomeTestCore } from "./fixtures/local-web-core.js";
import { boardPage } from "./fixtures/link-board.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

const archive = new URL("../vendor/link-kit/link-kit.json.gz", import.meta.url);

test("LKT-01 Link requires the adopted archive and keeps the same whiteboard in the installed payload", async () => {
  const bytes = await readFile(archive);
  const adopted = await readLinkKit(bytes);
  const installed = await installedLinkKit();
  assert.equal(installed.assets.size, adopted.assets.size);
  for (const path of adopted.boardAssets) assert.deepEqual(installed.assets.get(path), adopted.assets.get(path));
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(readLinkKit(bytes), { name: "Error", message: "Link Kit does not match the adopted distribution" });
});

test("LKT-02 Work only serves the opted-in board to its sandbox and keeps networking assets and the controller off the Work origin", async t => {
  const host = await serveHomeRuntime(t);
  const open = (tool: string, authorized = true) => host.request("/api/link-kit/" + tool, { method: "POST", body: {}, authorized });
  assert.equal((await open("remote", false)).status, 403);
  assert.equal((await open("bad-tool")).status, 400);
  assert.equal((await open("transfer?target=elsewhere")).status, 400);
  const { entry, frame } = await boardPage(host.origin);
  assert.equal(entry.origin, host.origin);
  assert.equal(entry.searchParams.get("standalone"), "0");
  assert.equal((await fetch(entry)).status, 404);
  const board = await fetch(entry, { headers: frame });
  assert.equal(board.status, 200);
  const rules = board.headers.get("content-security-policy")!.split("; ");
  assert.ok(rules.includes("sandbox allow-scripts allow-downloads") && rules.includes("connect-src 'none'"));
  const module = await fetch(new URL("index.js", entry), { headers: { origin: "null", "sec-fetch-dest": "script" } });
  assert.equal(module.status, 200);
  assert.equal(module.headers.get("access-control-allow-origin"), "null");
  for (const path of ["../../app.html", "../../p2p-worker.js", "../../sdk/index.js", "../../../packages/kit/controller.mjs"]) {
    assert.equal((await fetch(new URL(path, entry))).status, 404);
  }
  const replies = await Promise.all(["remote", "transfer", "meeting"].map(async tool => {
    const answer = await open(tool);
    assert.equal(answer.status, 200);
    const { url } = await answer.json() as { url: string };
    const input = new URL(url);
    assert.equal(input.hostname, "localhost");
    assert.equal(input.searchParams.get("tool"), tool);
    return input;
  }));
  assert.equal(new Set(replies.map(url => url.origin)).size, 1);
  assert.ok(isHostEndpointPort(Number(replies[0].port)));
});

test("LKT-05 a controller without an upstream still reports unavailable and releases its port on repeated close", async t => {
  const running = await startLinkController(await installedLinkKit(), null);
  t.after(() => running.close());
  const port = Number(new URL(running.origin).port);
  assert.ok(isHostEndpointPort(port));
  assert.equal((await fetch(running.origin + "/controller/config")).status, 409);
  for (const tool of ["remote", "transfer", "meeting"]) {
    const reply = await fetch(running.origin + "/controller/app?tool=" + tool);
    assert.match(await reply.text(), /尚未配置连接服务/);
  }
  assert.equal((await fetch(running.origin + "/api/account")).status, 404);
  await Promise.all([running.close(), running.close()]);
  assert.equal(isHostEndpointPort(port), false);
});

test("LKT-05 the local forms stay offline until a connection is requested and use only the selected service", async t => {
  const request = globalThis.fetch;
  const upstream = "https://link.example.test/test";
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    sent.push(String(input));
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    assert.equal(new Headers(init?.headers).has("cookie"), false);
    return Response.json({ pending: true });
  });
  const running = await startLinkController(await installedLinkKit(), upstream);
  t.after(() => running.close());
  const local = running.origin + "/controller";
  for (const tool of ["remote", "transfer", "meeting"]) {
    const response = await request(local + "/app?tool=" + tool);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /name="link-kit-controller"/);
  }
  const config = await request(local + "/config");
  assert.equal((await config.json() as { entry: string }).entry, upstream + "/app");
  assert.deepEqual(sent, []);
  const signal = (origin: string, target = "/p2p/access/start") => request(local + target, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}",
  });
  assert.equal((await signal("http://127.0.0.1")).status, 403);
  assert.equal((await signal(running.origin, "/p2p/access/start?target=elsewhere")).status, 404);
  assert.deepEqual(sent, []);
  const response = await signal(running.origin);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { pending: true });
  assert.deepEqual(sent, [upstream + "/p2p/access/start"]);
});

test("LKT-01 even an independently pinned candidate rejects ambiguous paths, extra fields and noncanonical payloads", async () => {
  const body = gunzipSync(await readFile(archive)).toString("utf8");
  const { manifest, files } = JSON.parse(body);
  const { version, source: { commit, modified } } = JSON.parse(manifest);
  const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
  const path = JSON.stringify(Object.keys(files)[0]);
  const candidates = [
    body.replace('"files":{', '"files":{' + path + ':"",'),
    JSON.stringify({ manifest, files, extra: true }),
    JSON.stringify({ manifest: manifest.replace('{', '{"schemaVersion":2,'), files }),
    JSON.stringify({ manifest, files: { ...files, "unexpected.js": "" } }),
    JSON.stringify({ manifest, files: { ...files, [Object.keys(files)[0]!]: "" } }),
    JSON.stringify({ manifest, files: Object.fromEntries(Object.entries(files).slice(1)) }),
  ];
  for (const text of candidates) {
    assert.notEqual(text === body, true);
    const packed = gzipSync(text);
    await assert.rejects(readLinkKit(packed, {
      version, commit, modified, sha256: digest(packed),
      manifestSha256: digest(JSON.parse(text).manifest), uncompressedBytes: Buffer.byteLength(text),
    }), { name: "Error", message: "Link Kit does not match the adopted distribution" });
  }
});

test("LKT-07 installation serves opaque scripts and styles from the issuing page only while its session lives", { timeout: 60_000 }, async t => {
  const host = await accountRefreshFixture(t, (_, options) => createSingleHomeTestCore(options));
  t.after(host.close);
  await host.login("alice");
  const { entry, frame, revoke } = await boardPage(host.origin, host.cookie);
  const frameReply = await fetch(entry, { headers: frame });
  assert.equal(frameReply.status, 200);
  assert.match(frameReply.headers.get("content-security-policy") ?? "", /sandbox allow-scripts/);
  const second = await boardPage(host.origin, host.cookie);
  assert.ok(second.entry.href !== entry.href);
  assert.equal((await fetch(entry, { headers: second.frame })).status, 404);
  assert.equal((await fetch(entry, { headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "iframe" } })).status, 403);
  const file = (path: string, destination: string, origin = "null") => fetch(new URL(path, entry), {
    headers: { origin, "sec-fetch-site": "cross-site", "sec-fetch-dest": destination },
  });
  const kit = await installedLinkKit();
  for (const path of kit.boardAssets) {
    if (path === kit.board) continue;
    const style = path.endsWith(".css");
    const answer = await file("../../../" + path, style ? "style" : "script");
    assert.equal(answer.status, 200, path);
    assert.equal(answer.headers.get("access-control-allow-origin"), "null");
    assert.match(answer.headers.get("content-type") ?? "", style ? /^text\/css/ : /^text\/javascript/);
    assert.ok(Buffer.from(await answer.arrayBuffer()).equals(kit.assets.get(path)!), path);
  }
  assert.equal((await file("index.js", "style")).status, 404);
  assert.equal((await file("local.css", "script")).status, 404);
  assert.equal((await file("index.js", "script", host.origin)).status, 404);
  assert.equal((await file("index.js?other", "script")).status, 404);
  assert.equal((await file("../../sdk/index.js", "script")).status, 404);
  assert.equal((await file("/link-kit/missing/public/kit/whiteboard/index.js", "script")).status, 404);
  assert.equal((await revoke()).status, 200);
  assert.equal((await file("index.js", "script")).status, 404);
  assert.equal((await file("local.css", "style")).status, 404);
  assert.equal((await file(new URL("index.js", second.entry).href, "script")).status, 200);
});

test("LKT-09 project snapshots contain only the shared drawing and its referenced images", () => {
  const page = { id: "p_one", name: "Sketch", kind: "normal", order: 0, elements: [
    { id: "note", type: "note", clock: 1, text: "visible note", authorId: "private", votes: ["private"], voteClocks: { private: 1 } },
    { id: "card", type: "card", clock: 2, widgetId: "core.todo_conclusion", data: {
      todos: [{ id: "todo", text: "visible card", sourceUttId: "private", owner: "Jan", due: "Friday", done: true }],
      conclusions: [{ id: "conclusion", text: "visible conclusion", sourceUttId: "private", atMs: 190000 }],
    }, isAI: true, meta: {
      producerId: "private", aiSuggest: { value: "private" }, sources: [{ uttId: "private", text: "private" }],
    } },
    { id: "image", type: "image", clock: 3, blobHash: "included", mime: "image/png", title: "picture" },
    { id: "edge", type: "edge", clock: 4, from: { id: "note" }, to: { id: "card" }, label: "visible edge" },
  ] };
  const saved = JSON.stringify({
    format: "molis-link-whiteboard", docVersion: 3, activePageId: page.id, pages: [page],
    aiMeta: { producerName: "private" }, transcript: [{ speakerName: "private", text: "private" }],
    blobs: { included: { data: "image-bytes", mime: "image/png" }, omitted: { data: "private" } },
  });
  const copy = projectBoardCopy(saved);
  assert.equal(copy.includes("private"), false);
  const shared = JSON.parse(copy);
  assert.equal(shared.pages[0].elements[0].text, "visible note");
  assert.deepEqual(shared.pages[0].elements[1].data, {
    todos: [{ id: "todo", text: "visible card", owner: "Jan", due: "Friday", done: true }],
    conclusions: [{ id: "conclusion", text: "visible conclusion" }],
  });
  assert.equal(JSON.parse(saved).pages[0].elements[1].data.conclusions[0].atMs, 190000);
  assert.equal(shared.pages[0].elements[3].to.id, "card");
  assert.deepEqual(shared.blobs, { included: { data: "image-bytes", mime: "image/png" } });
  assert.equal(copy, projectBoardCopy(saved), "retries carry the same bytes");
  assert.throws(() => projectBoardCopy(saved.replace('"docVersion":3', '"docVersion":4')), { name: "Error", message: "Unsupported board" });
});
