import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { handleBrowserHttp } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { WebSessions, WEB_PAGE_SESSION_HEADER, withWebSessionRequest } from "@molis-ai/molis-work-host-base";
import { browserTransport } from "./fixtures/surface-transport.js";

/** The side panel browser's file upload (`/api/browser/upload`): the files the person picked reach the page's chooser under their own names. */

async function uploads(t: test.TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "browser-upload-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const chosen: string[][] = [];
  const page = { chooseFiles: async (_chooser: string, files: string[]) => { chosen.push(files); } };
  const browsers = () => ({ uploadsRoot: root, existingPage: () => page }) as never;
  const server = http.createServer(async (request, response) => {
    if (!await handleBrowserHttp(request, response, new URL(request.url ?? "/", "http://localhost"), { browsers, projectExists: async () => true })) { response.writeHead(404); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const upload = (files: { name: string; text: string }[]) => fetch(`${origin}/projects/p/api/browser/upload`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chooser_id: "c", files: files.map(file => ({ name: file.name, data: Buffer.from(file.text).toString("base64") })) }) });
  return { upload, chosen };
}

test("an upload needs the original page session and account through the last file handoff", { timeout: 15_000 }, async t => {
  const f = await browserTransport(t);
  await f.page.ensure();
  await f.chooser();
  const chooser = f.page.snapshot().file_chooser;
  assert.ok(chooser);
  let phase: "reading" | "dispatch" | "valid" = "reading", now = 0, accountCurrent = true;
  const sessions = new WebSessions("browser-upload-test", () => now, 60_000);
  t.after(() => sessions.close());
  const choose = f.page.chooseFiles.bind(f.page);
  t.mock.method(f.page, "chooseFiles", (...args: Parameters<typeof choose>) => {
    if (phase === "dispatch") accountCurrent = false;
    return choose(...args);
  });
  const server = http.createServer((request, response) => {
    sessions.bind(request, "browser-upload-test", response);
    if (request.url === "/") { response.end(sessions.pageToken(request)); return; }
    request.once("end", () => { if (phase === "reading") now += 60_001; });
    void withWebSessionRequest(request, () => handleBrowserHttp(request, response, new URL(request.url ?? "/", "http://localhost"), {
      browsers: () => f.host, projectExists: async () => true,
      assertAccountCurrent: () => {
        if (!accountCurrent) throw new ActionError("actions.forbidden", "Account changed", { text_key: "common.error.forbidden" });
      },
    }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const upload = async () => {
    const page = await fetch(origin);
    const cookie = page.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const proof = await page.text();
    assert.ok(cookie && proof);
    return fetch(`${origin}/projects/project/api/browser/upload`, {
      method: "POST", headers: { "content-type": "application/json", cookie, [WEB_PAGE_SESSION_HEADER]: proof },
      body: JSON.stringify({ chooser_id: chooser.id, files: contract }),
    });
  };
  for (const stage of ["reading", "dispatch"] as const) {
    phase = stage;
    const rejected = await upload();
    assert.equal(rejected.status, 403);
    assert.equal((await rejected.json() as { code: string }).code, "actions.forbidden");
    assert.equal(f.frames.some(frame => frame.method === "DOM.setFileInputFiles"), false);
    assert.deepEqual(f.page.snapshot().file_chooser, chooser);
    assert.deepEqual(existsSync(f.host.uploadsRoot) ? readdirSync(f.host.uploadsRoot) : [], []);
  }
  phase = "valid";
  accountCurrent = true;
  assert.equal((await upload()).status, 200);
  assert.equal(f.frames.filter(frame => frame.method === "DOM.setFileInputFiles").length, 1);
});

test("decision 91: an uploaded file keeps the whole name the person gave it", async t => {
  const { upload, chosen } = await uploads(t);
  // 236 UTF-16 units, 238 bytes in UTF-8: longer than the 200 units the name used to be cut to, and still a name a file system holds.
  const name = `${"a".repeat(230)}🙂.txt`;
  const response = await upload([{ name, text: "内容" }]);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json() as { chosen: string[] }).chosen, [name]);
  assert.equal(path.basename(chosen[0]![0]!), name);
  assert.equal(readFileSync(chosen[0]![0]!, "utf8"), "内容");
});

test("C-03/L5: a separator never becomes a path, and a name longer than a file system holds is refused, not shortened", async t => {
  const { upload, chosen } = await uploads(t);
  const separated = await upload([{ name: "../escape.txt", text: "x" }]);
  assert.equal(separated.status, 200);
  assert.deepEqual((await separated.json() as { chosen: string[] }).chosen, [".._escape.txt"], "the separator is replaced, nothing is cut");
  const refused = await upload([{ name: `${"名".repeat(100)}.txt`, text: "x" }]);
  assert.equal(refused.status, 400, "304 bytes is past what a file system names");
  const body = await refused.json() as { code: string; text_key: string };
  assert.equal(body.code, "browser.invalid");
  assert.equal(body.text_key, "workbench.desktop-shelf.invalid-filename");
  assert.equal(chosen.length, 1, "nothing reaches the page for the refused upload");
});

test("F1: a download that cannot be read, or that the page stops taking, ends that answer and never the Host", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "browser-download-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // What the disk holds for a finished download: a folder in its place fails on the first read; the other is a large file.
  mkdirSync(path.join(root, "unreadable-file"));
  writeFileSync(path.join(root, "large-file"), Buffer.alloc(32 * 1024 * 1024, 1));
  const page = { download: () => ({ state: "completed", filename: "报告.bin" }) };
  const browsers = () => ({ existingPage: () => page, downloadPath: (id: string) => path.join(root, id) }) as never;
  const server = http.createServer((request, response) => {
    void handleBrowserHttp(request, response, new URL(request.url ?? "/", "http://localhost"), { browsers, projectExists: async () => true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const download = (id: string, signal?: AbortSignal) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/projects/p/api/browser/downloads/${id}`, { signal });

  const refused = await download("unreadable-file");
  assert.equal(refused.status, 404);
  assert.equal((await refused.json() as { code: string }).code, "browser.download_missing");

  const leaving = new AbortController(), left = await download("large-file", leaving.signal);
  await left.body!.getReader().read();
  leaving.abort();

  const whole = await download("large-file");
  assert.equal(whole.headers.get("content-disposition"), `attachment; filename*=UTF-8''${encodeURIComponent("报告.bin")}`);
  assert.equal((await whole.arrayBuffer()).byteLength, 32 * 1024 * 1024);
});

test("P2-02: /api/browser/sites and /api/browser/ai preserve 413/400/500 statuses and structured error codes", async t => {
  let failSet: Error | null = null;
  const sites = {
    enabled: true,
    setEnabled() {},
    list: () => [],
    set: () => {
      if (failSet) throw failSet;
      return [];
    },
  };
  const server = http.createServer(async (request, response) => {
    const handled = await handleBrowserHttp(request, response, new URL(request.url ?? "/", "http://localhost"), {
      browsers: () => { throw new Error("unused"); },
      projectExists: async () => true,
      sites: sites as never,
    });
    if (!handled) { response.writeHead(404); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = async (route: string, body: unknown) => {
    const res = await fetch(`${origin}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  // Oversized body (> 10_000 bytes) keeps 413 actions.input_too_large instead of flattening to codeless 400.
  const oversizedSite = await post("/api/browser/sites", { scope: "https://example.com", decision: "allow", pad: "a".repeat(10_500) });
  assert.equal(oversizedSite.status, 413);
  assert.equal(oversizedSite.body.code, "actions.input_too_large");

  // Invalid decision / malformed scope returns structured 400 actions.input_invalid.
  const badDecision = await post("/api/browser/sites", { scope: "https://example.com", decision: "maybe" });
  assert.equal(badDecision.status, 400);
  assert.equal(badDecision.body.code, "actions.input_invalid");
  assert.equal(badDecision.body.text_key, "common.error.invalid");

  const badScope = await post("/api/browser/sites", { scope: "https://example.com/with/path", decision: "allow" });
  assert.equal(badScope.status, 400);
  assert.equal(badScope.body.code, "actions.input_invalid");
  assert.equal(badScope.body.text_key, "workbench.browser.error.site-address");

  // Unexpected internal failure stays 500 with actions.execution_failed and never leaks raw paths.
  failSet = new Error("SQLITE_BUSY: /Users/secret/home.db");
  const failedSite = await post("/api/browser/sites", { scope: "https://example.com", decision: "allow" });
  failSet = null;
  assert.equal(failedSite.status, 500);
  assert.equal(failedSite.body.code, "actions.execution_failed");
  assert.ok(!String(failedSite.body.error).includes("/Users/secret"));

  // /api/browser/ai also preserves 413 actions.input_too_large instead of swallowing body errors into 400.
  const oversizedAssistant = await post("/api/browser/ai", { enabled: true, pad: "b".repeat(1_500) });
  assert.equal(oversizedAssistant.status, 413);
  assert.equal(oversizedAssistant.body.code, "actions.input_too_large");
});

/** The real browser host and page on a protocol peer, and the uploads and downloads of its temporary Home. */
async function privateCopies(t: test.TestContext, onBodyEnd?: () => void) {
  const f = await browserTransport(t), uploads = f.host.uploadsRoot, downloads = path.join(path.dirname(uploads), "downloads");
  const server = http.createServer((request, response) => {
    if (onBodyEnd) request.once("end", onBodyEnd);
    void handleBrowserHttp(request, response, new URL(request.url ?? "/", "http://localhost"), { browsers: () => f.host, projectExists: async () => true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const until = async (done: () => boolean, what: string) => {
    for (const deadline = Date.now() + 5_000; !done();) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  /** The page asks for a file; the id the panel answers with. */
  const ask = async () => {
    await f.page.ensure();
    f.chooser();
    await until(() => f.page.snapshot().file_chooser !== null, "the file chooser");
    return f.page.snapshot().file_chooser!.id;
  };
  const upload = async (chooserId: string, files: { name: string; data: string }[]) => (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/projects/project/api/browser/upload`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chooser_id: chooserId, files }) })).status;
  /** The copy the page was handed. */
  const given = () => (f.frames.filter(frame => frame.method === "DOM.setFileInputFiles").at(-1)!.params.files as string[])[0]!;
  return { ...f, uploads, downloads, until, ask, upload, given };
}
const contract = [{ name: "合同.txt", data: Buffer.from("私人文件").toString("base64") }];

test("the original file choice expires if its page changes as the upload arrives", async t => {
  let changePage = () => {};
  const f = await privateCopies(t, () => changePage());
  const owner = await f.page.ensure();
  const chooser = await f.ask();
  changePage = () => f.page.targetInfo({ targetId: owner.targetId, title: "New page", url: "https://new.example/" });
  assert.equal(await f.upload(chooser, contract), 409);
  assert.equal(f.page.snapshot().file_chooser, null);
  assert.equal(f.frames.some(frame => frame.method === "DOM.setFileInputFiles"), false);
  assert.deepEqual(readdirSync(f.uploads), []);
  assert.equal(await f.upload(await f.ask(), contract), 200, "a new request from the visible page still works");
});

test("F4: a copy the page does not take is removed at once, for a changed chooser and for an upload over the limit", { timeout: 60_000 }, async t => {
  const f = await privateCopies(t), chooser = await f.ask();
  assert.equal(await f.upload("another-chooser", contract), 409);
  assert.deepEqual(readdirSync(f.uploads), []);
  assert.equal(await f.upload(chooser, [...contract, { name: "large.bin", data: Buffer.alloc(64 * 1024 * 1024).toString("base64") }]), 409);
  assert.deepEqual(readdirSync(f.uploads), [], "the files written before the limit was reached are removed too");
  assert.equal(await f.upload(chooser, contract), 200, "the chooser is still open for a smaller choice");
  assert.equal(readFileSync(f.given(), "utf8"), "私人文件");
});

test("multiple uploads preserve each file's bytes and order even when names coincide", async t => {
  const f = await privateCopies(t);
  await f.page.ensure();
  await f.event("Page.fileChooserOpened", { backendNodeId: 9, mode: "selectMultiple" });
  const chooser = f.page.snapshot().file_chooser!;
  const names = ["合同.txt", "合同.txt", "a?.txt", "a_.txt"];
  const files = names.map((name, index) => ({ name, data: Buffer.from("version " + index).toString("base64") }));
  assert.equal(await f.upload("not-current", files), 409);
  assert.deepEqual(readdirSync(f.uploads), [], "all staged copies of a rejected selection are removed");
  assert.equal(await f.upload(chooser.id, files), 200);
  const targets = f.frames.filter(frame => frame.method === "DOM.setFileInputFiles").at(-1)!.params.files as string[];
  assert.deepEqual(targets.map(file => path.basename(file)), ["合同.txt", "合同.txt", "a_.txt", "a_.txt"]);
  assert.deepEqual(targets.map(file => readFileSync(file, "base64")), files.map(file => file.data));
  await f.host.closePage("project");
  assert.deepEqual(readdirSync(f.uploads), [], "closing the page removes each copy");
});

test("F4: a copy the page took lasts as long as that page, and goes with it, with the browser, and with the Host", { timeout: 60_000 }, async t => {
  const f = await privateCopies(t);
  assert.equal(await f.upload(await f.ask(), contract), 200);
  const first = f.given(), owner = (await f.page.ensure()).targetId;
  await f.page.navigate("https://example.com/sent");
  assert.ok(existsSync(first), "a form still sending the file as the page moves on can read it");
  f.event("Target.targetDestroyed", { targetId: "some-other-page" });
  f.event("Target.targetDestroyed", { targetId: owner });
  await f.until(() => !existsSync(first), "the closed page's copy to be removed");

  assert.equal(await f.upload(await f.ask(), contract), 200);
  const second = f.given();
  (await f.host.browser()).child.kill("SIGKILL");
  await f.until(() => !existsSync(second), "the crashed browser's copy to be removed");

  assert.equal(await f.upload(await f.ask(), contract), 200);
  const third = f.given();
  assert.ok(existsSync(third));
  await f.host.close();
  assert.equal(existsSync(third), false);
  assert.deepEqual(readdirSync(f.uploads), []);
});

test("F4: starting the browser clears what an earlier run left, keeps a download that can still be opened, and follows no link out", { timeout: 60_000 }, async t => {
  const f = await privateCopies(t), outside = mkdtempSync(path.join(tmpdir(), "browser-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(path.join(outside, "own.txt"), "the person's own file");
  mkdirSync(path.join(f.uploads, "left-over"), { recursive: true });
  writeFileSync(path.join(f.uploads, "left-over", "合同.txt"), "x");
  symlinkSync(outside, path.join(f.uploads, "link"));
  mkdirSync(f.downloads, { recursive: true });
  writeFileSync(path.join(f.downloads, "earlier-download"), "x");
  symlinkSync(path.join(outside, "own.txt"), path.join(f.downloads, "file-link"));
  const target = (await f.page.ensure()).targetId;
  assert.deepEqual([readdirSync(f.uploads), readdirSync(f.downloads)], [[], []]);
  assert.equal(readFileSync(path.join(outside, "own.txt"), "utf8"), "the person's own file");

  // The browser starts again within the same Host: the page still offers the finished download, and nothing offers the broken-off one.
  for (const guid of ["finished-guid", "broken-off-guid"]) {
    f.event("Browser.downloadWillBegin", { frameId: target, guid, suggestedFilename: "报告.pdf" });
    writeFileSync(path.join(f.downloads, guid), guid);
  }
  f.event("Browser.downloadProgress", { guid: "finished-guid", state: "completed", receivedBytes: 1, totalBytes: 1 });
  await f.until(() => f.page.download("finished-guid")?.state === "completed" && !!f.page.download("broken-off-guid"), "the downloads to be known");
  await f.host.restart();
  await f.page.ensure();
  assert.deepEqual(readdirSync(f.downloads), ["finished-guid"]);
});

test("F4: a temporary directory that is itself a link is left alone, with everything behind it", { timeout: 60_000 }, async t => {
  const f = await privateCopies(t), outside = mkdtempSync(path.join(tmpdir(), "browser-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(path.join(outside, "own.txt"), "the person's own file");
  mkdirSync(path.dirname(f.uploads), { recursive: true });
  for (const directory of [f.uploads, f.downloads]) symlinkSync(outside, directory);
  await f.page.ensure();
  assert.deepEqual(readdirSync(outside), ["own.txt"]);
});
