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
  assert.equal(chosen.length, 1, "nothing reaches the page for the refused upload");
});
