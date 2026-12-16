import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { handleBrowserHttp } from "@molis-ai/molis-work-app-local-host";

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

test("P2-02: /api/browser/sites and /api/browser/assistant preserve 413/400/500 statuses and structured error codes", async t => {
  let failSet: Error | null = null;
  const sites = {
    assistantEnabled: true,
    setAssistantEnabled() {},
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

  // /api/browser/assistant also preserves 413 actions.input_too_large instead of swallowing body errors into 400.
  const oversizedAssistant = await post("/api/browser/assistant", { enabled: true, pad: "b".repeat(1_500) });
  assert.equal(oversizedAssistant.status, 413);
  assert.equal(oversizedAssistant.body.code, "actions.input_too_large");
});
