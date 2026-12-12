import { ISSUES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-issues";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { withFirstScreenHost } from "../scripts/first-screen/host.mjs";
import { auditFirstScreen } from "../scripts/first-screen/audit.mjs";
import { requestKey, SSE_FIRST_EVENT } from "../scripts/first-screen/manifest.mjs";

const fixtureProof = "first-screen-artifact.test-scope.test-channel";
const fixtureCookie = "molis-work-web-report=first-screen-artifact-cookie";
const fixtureDocument = `<meta name="molis-work-page-session" content="${fixtureProof}"><link href="/assets/linked.css"><script data-proof="${fixtureProof}">0</script>`;

function fixture(t, mode) {
  const root = mkdtempSync(join(tmpdir(), "molis-first-screen-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, contents) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  put("dist/web/server.js", "");
  put("tooling/gates/first-screen.json", JSON.stringify(mode === "authorized-sse" ? [
    { page: "arrival-empty", locale: "both", entry: "/events", owner: "appearance", response: SSE_FIRST_EVENT },
  ] : []));
  put("apps/desktop/dist/index.js", `
export async function openMolisWorkProjectCatalog() {
  return {
    createProject: input => ({ project_id: input.project_id ?? "molis-work-v1-demo", ...input }),
    addProjectPlugin() {},
    close() {},
  };
}
`);
  put("apps/local-host/dist/index.js", "export const BUILTIN_PLUGIN_IDS = [];");
  put("scripts/visual/selected-home-server.mjs", `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
const [home, port] = process.argv.slice(2);
const mode = ${JSON.stringify(mode)};
writeFileSync("host.json", JSON.stringify({ home, pid: process.pid }));
if (mode === "startup-signal") process.kill(process.pid, "SIGTERM");
else {
  const server = createServer((request, response) => {
    if (request.url === "/health") { response.end("ok"); return; }
    if (request.url === "/onboarding") {
      if (mode === "authorized-sse") {
        response.writeHead(200, { "content-type": "text/html", "set-cookie": ${JSON.stringify(`${fixtureCookie}; Path=/; HttpOnly`)} });
        response.end(${JSON.stringify(fixtureDocument)});
        return;
      }
      if (request.headers.cookie.endsWith("=en")) {
        if (mode === "mid-run-signal") { process.kill(process.pid, "SIGTERM"); return; }
        if (mode === "cancel") { writeFileSync("waiting", ""); return; }
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end('<link href="/assets/linked.css" rel="stylesheet">');
    } else if (mode === "authorized-sse" && request.url === "/events") {
      if (request.headers["x-molis-work-page-session"] !== ${JSON.stringify(fixtureProof)} || !request.headers.cookie.includes(${JSON.stringify(fixtureCookie)})) {
        response.writeHead(403); response.end(); return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: 0\\n\\n");
    } else {
      if (mode === "missing-link") response.writeHead(404);
      response.end("asset body");
    }
  });
  server.listen(Number(port), "127.0.0.1");
}
`);
  cpSync("scripts/first-screen-report.mjs", join(root, "scripts/first-screen-report.mjs"));
  cpSync("scripts/first-screen", join(root, "scripts/first-screen"), { recursive: true });
  symlinkSync(join(process.cwd(), "node_modules"), join(root, "node_modules"), "dir");
  const out = join(root, "result");
  const child = spawn(process.execPath, ["scripts/first-screen-report.mjs", "--pages", "arrival-empty", "--http-only", "--out", out], {
    cwd: root, stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const result = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => resolve({ code, stdout, stderr }));
  });
  return {
    child, result, out, root,
    host: () => JSON.parse(readFileSync(join(root, "host.json"), "utf8")),
    waiting: () => existsSync(join(root, "waiting")),
  };
}

function assertClean(run) {
  const { home, pid } = run.host();
  assert.equal(existsSync(home), false, "isolated Home is removed");
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, "owned Host is gone");
}

for (const [mode, failure] of [
  ["startup-signal", /Host exited with SIGTERM/],
  ["mid-run-signal", /Host exited with SIGTERM|arrival-empty\/en GET \/onboarding: (socket hang up|aborted)/],
  ["missing-link", /linked.css: HTTP 404/],
]) {
  test(`FSS-BG-03 ${mode} fails the real reporter and publishes no partial run`, { timeout: 8_000 }, async t => {
    const run = fixture(t, mode);
    const result = await run.result;
    assert.notEqual(result.code, 0, result.stdout);
    assert.match(result.stderr, failure);
    assert.equal(existsSync(run.out), false);
    assertClean(run);
  });
}

test("FSS-BG-03 cancelling the reporter stops the blocked request and cleans the Home", { timeout: 8_000 }, async t => {
  const run = fixture(t, "cancel");
  for (let attempt = 0; attempt < 50 && !run.waiting(); attempt += 1) await delay(100);
  assert.ok(run.waiting(), "one locale completed and the next request is in flight");
  run.child.kill("SIGINT");
  const result = await run.result;
  assert.equal(result.code, 130);
  assert.equal(existsSync(run.out), false);
  assertClean(run);
});

test("FSS-BG-03 a complete run publishes both locales and cleans the Home", { timeout: 8_000 }, async t => {
  const run = fixture(t, "complete");
  mkdirSync(run.out, { recursive: true });
  writeFileSync(join(run.out, "browser.json"), "{}");
  const result = await run.result;
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(readFileSync(join(run.out, "http.json"), "utf8"));
  const summary = spawnSync(process.execPath, ["scripts/first-screen-report.mjs", "--summarize", run.out], { encoding: "utf8" });
  assert.notEqual(summary.status, 0);
  assert.match(summary.stderr, /No browser samples/);
  assert.equal(readFileSync(join(run.out, "browser.json"), "utf8"), "{}");
  assert.equal(report["arrival-empty/zh"].assets["/assets/linked.css"].raw, Buffer.byteLength("asset body"));
  assert.equal(report["arrival-empty/en"].html.raw, Buffer.byteLength('<link href="/assets/linked.css" rel="stylesheet">'));
  assertClean(run);
});

test("FSS-BG-03 saved HTML and summaries omit credentials while reporting the actual response bytes", { timeout: 8_000 }, async t => {
  const run = fixture(t, "authorized-sse");
  const result = await run.result;
  assert.equal(result.code, 0, result.stderr);
  const json = readFileSync(join(run.out, "http.json"), "utf8");
  const report = JSON.parse(json);
  assert.ok(!json.includes(fixtureProof) && !json.includes(fixtureCookie));
  for (const locale of ["zh", "en"]) {
    const html = readFileSync(join(run.out, `arrival-empty.${locale}.html`), "utf8");
    const page = report[`arrival-empty/${locale}`];
    assert.ok(!html.includes(fixtureProof) && !html.includes(fixtureCookie));
    assert.equal(html.match(/\[redacted\]/g).length, 2);
    assert.deepEqual(page.html, { raw: Buffer.byteLength(fixtureDocument), gzip: gzipSync(fixtureDocument, { level: 9 }).length });
    const measured = page.responses[requestKey("/events", "/onboarding", SSE_FIRST_EVENT)];
    assert.equal(measured.document, "/onboarding");
    assert.equal(measured.response, SSE_FIRST_EVENT);
    assert.ok(measured.cold > 100 && measured.warm === measured.cold);
  }
  assertClean(run);
});

test("FSS-BG-04 browser audit reports missed GETs and non-GETs without failing for an omission", () => {
  const key = "chooser/en";
  const observed = (method, url, status) => ({ method, url, status, same_origin: true });
  const http = { [key]: { responses: { "/": {}, "/known.js": {}, "/old.js": {} } } };
  const requests = [observed("GET", "/", 200), observed("GET", "/known.js", 304), observed("GET", "/api/bootstrap", 200),
    observed("GET", "/favicon.ico", 404), observed("POST", "/api/host/plugin-pages", 201)];
  const browser = { [key]: [{ cold: { requests }, warm: { requests } }] };
  const audit = auditFirstScreen(http, browser)[key];
  assert.deepEqual(audit.unregistered, [
    { method: "GET", path: "/api/bootstrap", visits: ["cold", "warm"], outcomes: [200] },
    { method: "GET", path: "/favicon.ico", visits: ["cold", "warm"], outcomes: [404] },
  ]);
  assert.deepEqual(audit.excluded, [{ method: "POST", path: "/api/host/plugin-pages", visits: ["cold", "warm"], outcomes: [201] }]);
  assert.deepEqual(audit.registered_not_observed, ["/old.js"]);
  requests[1].status = 500;
  assert.throws(() => auditFirstScreen(http, browser), /chooser\/en cold GET \/known.js: browser returned HTTP 500/);
});

test("FSS-BG-04 browser audit retains document identity for same-path streams and rejects an unsuccessful one", () => {
  const key = "chooser/en";
  const path = "/events";
  const hidden = `/side/${ISSUES_PLUGIN_ID}/capture`;
  const observed = (document, frame_id) => ({ url: path, document, frame_id, method: "GET", status: 200, same_origin: true, stream: true, requested_stream: true });
  const coverage = document => [requestKey(path, document, SSE_FIRST_EVENT), { path, document, response: SSE_FIRST_EVENT }];
  const http = { [key]: { responses: Object.fromEntries([coverage("/"), coverage(hidden)]) } };
  const requests = [observed("/", "root"), observed(hidden, "issues"), observed("/other", "another")];
  const browser = { [key]: [{ cold: { requests }, warm: { requests } }] };
  assert.deepEqual(auditFirstScreen(http, browser)[key], {
    unregistered: [{ method: "GET", path, document: "/other", frames: ["another"], visits: ["cold", "warm"], outcomes: [200] }],
    excluded: [], registered_not_observed: [],
  });
  requests[1].stream = false;
  assert.throws(() => auditFirstScreen(http, browser), new RegExp(String.raw`from ${hidden}\]: browser returned an unexpected response type`));
  requests[1].status = 403;
  assert.throws(() => auditFirstScreen(http, browser), new RegExp(String.raw`from ${hidden}\]: browser returned HTTP 403`));
  requests.splice(1, 1);
  assert.deepEqual(auditFirstScreen(http, browser)[key].registered_not_observed, [requestKey(path, hidden, SSE_FIRST_EVENT)]);
});


test("FSS-BG-01 two checkout seeds isolate process-wide providers and preserve every page", { timeout: 12_000 }, async t => {
  const runs = [fixture(t, "complete"), fixture(t, "complete")];
  for (const run of runs) {
    assert.equal((await run.result).code, 0);
    const entry = join(run.root, "apps/desktop/dist/index.js");
    writeFileSync(entry, `
const slot = Symbol.for("first-screen-test.provider");
if (globalThis[slot]) throw new Error("provider conflict");
globalThis[slot] = import.meta.url;
` + readFileSync(entry, "utf8"));
  }
  const pages = [];
  for (const run of runs) {
    await withFirstScreenHost(run.root, { signal: new AbortController().signal }, async host => {
      pages.push(host.pages);
      assert.equal((await fetch(host.origin + "/health")).status, 200);
    });
    assertClean(run);
  }
  assert.deepEqual(pages[0], pages[1]);
  assert.equal(pages[0].length, 7);
  assert.equal(globalThis[Symbol.for("first-screen-test.provider")], undefined);
});

test("FSS-BG-03 seed failure refuses measurement and removes its Home", { timeout: 8_000 }, async t => {
  const run = fixture(t, "complete");
  assert.equal((await run.result).code, 0);
  writeFileSync(join(run.root, "apps/desktop/dist/index.js"), `
import { writeFileSync } from "node:fs";
export function openMolisWorkProjectCatalog({homeDirectory}) {
  writeFileSync("seed.json", JSON.stringify({ home: homeDirectory, pid: process.pid }));
  throw new Error("seed deliberately refused");
}`);
  const key = Symbol.for("molis.work.ui-text.v1"), installed = globalThis[key];
  const provider = installed ?? {};
  if (!installed) {
    globalThis[key] = provider;
    t.after(() => Reflect.deleteProperty(globalThis, key));
  }
  await assert.rejects(withFirstScreenHost(run.root, { signal: new AbortController().signal }, () => assert.fail("must not measure")), /seed deliberately refused/);
  assert.equal(globalThis[key], provider);
  const { home, pid } = JSON.parse(readFileSync(join(run.root, "seed.json"), "utf8"));
  assert.equal(existsSync(home), false);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("FSS-BG-03 cancellation waits for a blocked seed to exit before removing its Home", { timeout: 8_000 }, async t => {
  const run = fixture(t, "complete");
  assert.equal((await run.result).code, 0);
  writeFileSync(join(run.root, "apps/desktop/dist/index.js"), `
import { writeFileSync } from "node:fs";
export async function openMolisWorkProjectCatalog({homeDirectory}) {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
  writeFileSync("seed.json", JSON.stringify({ home: homeDirectory, pid: process.pid }));
  return new Promise(() => {});
}`);
  const stop = new AbortController();
  const result = assert.rejects(withFirstScreenHost(run.root, { signal: stop.signal }, () => assert.fail("must not measure")), /seed cancelled/);
  const marker = join(run.root, "seed.json");
  try {
    for (let n = 0; n < 50 && !existsSync(marker); n++) await delay(50);
    assert.ok(existsSync(marker));
  } finally { stop.abort(new Error("seed cancelled")); }
  await result;
  const { home, pid } = JSON.parse(readFileSync(marker, "utf8"));
  assert.equal(existsSync(home), false);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("first screen summary averages the middle pair and counts missing paints separately", t => {
  const out = mkdtempSync(join(tmpdir(), "first-screen-summary-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const samples = [10, 40].map(ms => {
    const visit = { timing: { dcl: ms, fcp: ms === 40 ? null : ms, load: ms }, load_average: 1,
      requests: [{ url: "/assets/demo.js", kind: "js", wire: ms }] };
    return { cold: visit, warm: visit };
  });
  writeFileSync(join(out, "browser.json"), JSON.stringify({ "demo/zh": samples }));
  const summary = spawnSync(process.execPath, ["scripts/first-screen-report.mjs", "--summarize", out], { encoding: "utf8" });
  assert.equal(summary.status, 0, summary.stderr);
  assert.ok(summary.stdout.includes("total 25/1"));
  assert.ok(summary.stdout.includes("dcl 25 fcp 10 (1/2) load 25"));
});
