import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, createHmac } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createMcpResidentStarter, runtimeContextHostFromEnvironment } from "@molis-ai/molis-work-app-local-host";
import { changeMcpClientCredential, NATIVE_SESSION_FILE } from "@molis-ai/molis-work-app-local-host/testing";
import { MolisWorkServer } from "@molis-ai/molis-work-app-desktop";

test("RAC-629-E1: spawned resident receives only OS settings and trusted startup context, not client configuration", async t => {
  const f = await fixture(t, () => { assert.fail("the reserved listener was closed"); });
  await new Promise<void>(resolve => f.server.close(() => resolve()));
  await mkdir(join(f.home, "bin"));
  const snapshot = join(f.home, "spawned-environment.json");
  const denied = ["NODE_OPTIONS", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
    "OPENAI_API_KEY", "CLIENT_SECRET", "MOLIS_WORK_UNKNOWN_SETTING", "MOLIS_WORK_TEST_C5_WEB_ENV", "MOLIS_WORK_RUNTIME_ID",
    "MOLIS_WORK_SESSION_ID", "MOLIS_WORK_WORK_CONTEXT_ID", "MOLIS_WORK_MCP_AUDIENCE", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID"];
  const allowed = { PATH: process.env.PATH!, HOME: f.home, LANG: "en_US.UTF-8", LC_ALL: "C", LC_NUMERIC: "C", TMPDIR: f.home, TZ: "UTC" };
  const fields = [...Object.keys(allowed), ...denied, "MOLIS_WORK_HOME", "MOLIS_WORK_WEB_URL", "PWD", "MOLIS_WORK_MCP_WEB_STARTUP"];
  await writeFile(join(f.home, "bin/molis-work-web"), `#!${process.execPath}
const fs = require('node:fs'), http = require('node:http'), crypto = require('node:crypto');
fs.writeFileSync(${JSON.stringify(snapshot)}, JSON.stringify({ pid: process.pid, cwd: process.cwd(), keys: Object.keys(process.env),
  values: Object.fromEntries(${JSON.stringify(fields)}.map(key => [key, process.env[key] ?? null])) }));
const token = fs.readFileSync(${JSON.stringify(join(f.home, "config/web-control-token"))}, 'utf8').trim();
http.createServer((request, response) => {
  const challenge = new URL(request.url, 'http://localhost').searchParams.get('challenge');
  const body = JSON.stringify({ status: 'ok', desktop_tui: true });
  const proof = crypto.createHmac('sha256', token).update(challenge + '\\n' + body).digest('base64url');
  response.writeHead(200, { 'content-length': Buffer.byteLength(body), 'x-molis-work-proof': proof }); response.end(body);
}).listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1');
`, { mode: 0o755 });
  const saved = new Map(fields.map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, allowed);
    for (const key of denied) process.env[key] = "client-only";
    process.env.NODE_OPTIONS = "--no-warnings";
    process.env.MOLIS_WORK_HOME = "/client-selected-home"; process.env.MOLIS_WORK_WEB_URL = "http://127.0.0.1:9";
    process.env.PWD = "/client-directory"; process.env.MOLIS_WORK_MCP_WEB_STARTUP = "client-only";
    await f.starter.ensure(f.home, f.origin, t.signal);
    const captured = JSON.parse(await readFile(snapshot, "utf8")) as { cwd: string; keys: string[]; values: Record<string, string | null> };
    for (const [key, value] of Object.entries(allowed)) assert.equal(captured.values[key], value, key);
    for (const key of denied) assert.equal(captured.values[key], null, key);
    assert.equal(captured.values.MOLIS_WORK_HOME, f.home); assert.equal(captured.values.MOLIS_WORK_WEB_URL, f.origin);
    assert.equal(captured.values.PWD, f.home); assert.equal(captured.cwd, await realpath(f.home)); assert.equal(captured.values.MOLIS_WORK_MCP_WEB_STARTUP, "1");
    // macOS adds its own locale metadata even to an explicitly empty environment; it was not copied from the client.
    const intrinsicKeys = JSON.parse(execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(Object.keys(process.env)))"],
      { env: {}, encoding: "utf8" })) as string[];
    assert.deepEqual(captured.keys.filter(key => !Object.hasOwn(allowed, key) && !key.startsWith("LC_")
      && !["MOLIS_WORK_HOME", "MOLIS_WORK_WEB_URL", "PWD", "MOLIS_WORK_MCP_WEB_STARTUP"].includes(key)).sort(), intrinsicKeys.sort());
  } finally {
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    try {
      const { pid } = JSON.parse(await readFile(snapshot, "utf8")) as { pid: number };
      process.kill(pid, "SIGTERM");
      const deadline = performance.now() + 5000; let exited = false;
      while (performance.now() < deadline) {
        try { process.kill(pid, 0); } catch { exited = true; break; }
        await delay(20);
      }
      assert.ok(exited, "the owned environment probe did not exit");
    } catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
  }
});

async function fixture(t: TestContext, respond: (request: IncomingMessage, response: ServerResponse, token: string) => void) {
  const home = await mkdtemp(join(tmpdir(), "mcp-health-")), token = randomBytes(32).toString("base64url");
  await mkdir(join(home, "config")); await writeFile(join(home, "config/web-control-token"), token);
  const server = createServer((request, response) => respond(request, response, token));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const starter = createMcpResidentStarter();
  t.after(async () => {
    starter.close(); const closed = new Promise<void>(resolve => server.close(() => resolve())); server.closeAllConnections(); await closed;
    await rm(home, { recursive: true, force: true });
  });
  return { home, token, starter, origin: `http://127.0.0.1:${address.port}`, server };
}

function signed(response: ServerResponse, token: string, challenge: string, body: string, status = 200) {
  const proof = createHmac("sha256", token).update(`${challenge}\n${body}`).digest("base64url");
  response.writeHead(status, { "content-length": Buffer.byteLength(body), "x-molis-work-proof": proof }); response.end(body);
}

test("RAC-625 RAC-627: authenticated existing Home is reused without a launcher; probes disclose no token or request body", async t => {
  const challenges = new Set<string>(); let calls = 0;
  const f = await fixture(t, (request, response, token) => {
    assert.equal(request.method, "GET"); assert.equal(request.headers["x-molis-work-control-token"], undefined);
    assert.equal(request.headers.authorization, undefined); assert.equal(request.headers["content-length"], undefined);
    const url = new URL(request.url!, "http://localhost"); assert.equal(url.pathname, "/health");
    const challenge = url.searchParams.get("challenge")!;
    assert.match(challenge, /^[A-Za-z0-9_-]{43}$/); assert.ok(!challenges.has(challenge)); challenges.add(challenge);
    calls++; signed(response, token, challenge, JSON.stringify({ status: calls === 1 ? "starting" : "ok", desktop_tui: true }), calls === 1 ? 503 : 200);
  });
  await f.starter.ensure(f.home, f.origin, t.signal);
  await f.starter.ensure(f.home, f.origin, t.signal);
  assert.equal(calls, 3); await assert.rejects(stat(join(f.home, "bin")), { code: "ENOENT" });
  assert.equal(await readFile(join(f.home, "config/web-control-token"), "utf8"), f.token);
});

for (const variant of ["wrong-home", "old-challenge", "tampered", "oversized", "bad-json", "redirect", "missing-proof", "not-ready", "chunked"] as const) {
  test(`RAC-627: ${variant} health refuses without starting a candidate or sending credentials`, async t => {
    let requests = 0;
    const f = await fixture(t, (request, response, token) => {
      requests++; assert.equal(request.headers["x-molis-work-control-token"], undefined);
      const challenge = new URL(request.url!, "http://localhost").searchParams.get("challenge")!;
      const body = variant === "bad-json" ? "{" : variant === "oversized" ? "x".repeat(4097) : JSON.stringify({ status: "ok", desktop_tui: variant !== "not-ready" });
      if (variant === "redirect") { response.writeHead(302, { location: "/other", "content-length": "0" }); response.end(); }
      else if (variant === "missing-proof") { response.writeHead(200, { "content-length": Buffer.byteLength(body) }); response.end(body); }
      else if (variant === "chunked") { response.writeHead(200, { "x-molis-work-proof": createHmac("sha256", token).update(`${challenge}\n${body}`).digest("base64url") }); response.write(body); response.end(); }
      else if (variant === "tampered") {
        const proof = createHmac("sha256", token).update(`${challenge}\n${body}`).digest("base64url"), changed = body.replace("ok", "no");
        response.writeHead(200, { "content-length": Buffer.byteLength(changed), "x-molis-work-proof": proof }); response.end(changed);
      } else signed(response, variant === "wrong-home" ? "other-home-key".repeat(4) : token, variant === "old-challenge" ? "a".repeat(43) : challenge, body);
    });
    await assert.rejects(f.starter.ensure(f.home, f.origin, t.signal), { code: "actions.transport_invalid" });
    assert.equal(requests, 1); await assert.rejects(stat(join(f.home, "bin")), { code: "ENOENT" });
  });
}

test("RAC-628: one cancelled waiter cannot cancel another waiter for the same Home", async t => {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; }), barrier = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(t, (request, response, token) => {
    enter(); void barrier.then(() => signed(response, token, new URL(request.url!, "http://localhost").searchParams.get("challenge")!, '{"status":"ok","desktop_tui":true}'));
  });
  const first = new AbortController();
  const a = f.starter.ensure(f.home, f.origin, first.signal), b = f.starter.ensure(f.home, f.origin, t.signal);
  const refused = assert.rejects(a, /first stopped/); await entered; first.abort(new Error("first stopped")); await refused;
  release(); await b;
});

test("RAC-628: a stalled probe is bounded to one second but readiness can recover inside the total budget", async t => {
  let probes = 0;
  const f = await fixture(t, (request, response, token) => {
    if (++probes === 1) return;
    signed(response, token, new URL(request.url!, "http://localhost").searchParams.get("challenge")!, '{"status":"ok","desktop_tui":true}');
  });
  const start = performance.now(); await f.starter.ensure(f.home, f.origin, t.signal);
  assert.ok(performance.now() - start >= 1000); assert.equal(probes, 2);
  await assert.rejects(stat(join(f.home, "bin")), { code: "ENOENT" });
});

test("RAC-627 RAC-628: an unresponsive listener never authorizes spawn and expires the single total budget", { timeout: 30_000 }, async t => {
  let probes = 0;
  const f = await fixture(t, (request, _response) => { probes++; assert.equal(request.method, "GET"); assert.equal(request.headers["x-molis-work-control-token"], undefined); });
  const start = performance.now();
  await assert.rejects(f.starter.ensure(f.home, f.origin, t.signal), { code: "actions.service_unavailable" });
  assert.ok(performance.now() - start >= 19_500 && performance.now() - start < 25_000);
  assert.ok(probes > 1); await assert.rejects(stat(join(f.home, "bin")), { code: "ENOENT" });
});

test("RAC-625 RAC-627: port zero, a relative Home and a pre-cancelled request refuse before probing", async t => {
  let requests = 0;
  const f = await fixture(t, (_request, response) => { requests++; response.end(); });
  await assert.rejects(f.starter.ensure(f.home, "http://127.0.0.1:0", t.signal), { code: "actions.transport_invalid" });
  await assert.rejects(f.starter.ensure("relative", f.origin, t.signal), { code: "actions.home_required" });
  await assert.rejects(f.starter.ensure(f.home, f.origin, AbortSignal.abort(new Error("already stopped"))), /already stopped/);
  assert.equal(requests, 0);
});

test("RAC-625 RAC-627: only the same Home entry executes, with spaces and shell metacharacters preserved; PATH is unused", async t => {
  const f = await fixture(t, () => { assert.fail("the reserved listener was closed"); });
  await new Promise<void>(resolve => f.server.close(() => resolve()));
  const home = join(f.home, "trusted home;space"), other = join(f.home, "other-install"), correct = join(f.home, "correct"), wrong = join(f.home, "wrong");
  const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
  await mkdir(join(home, "bin"), { recursive: true }); await mkdir(other);
  await writeFile(join(home, "bin/molis-work-web"), `#!/bin/sh\nprintf started > ${quote(correct)}\nexit 1\n`, { mode: 0o755 });
  await writeFile(join(other, "molis-work-web"), `#!/bin/sh\nprintf wrong > ${quote(wrong)}\nexit 1\n`, { mode: 0o755 });
  const original = process.env.PATH; process.env.PATH = `${other}:${original ?? ""}`;
  try { await assert.rejects(f.starter.ensure(home, f.origin, t.signal), { code: "mcp.startup_failed" }); }
  finally { process.env.PATH = original; }
  assert.equal(await readFile(correct, "utf8"), "started"); await assert.rejects(stat(wrong), { code: "ENOENT" });
});

test("RAC-625 RAC-628: tool-supplied command, Home, port, actor and invalid payload never reach the startup service", async t => {
  const f = await fixture(t, () => { assert.fail("preflight must not probe or send anything"); });
  const host = runtimeContextHostFromEnvironment({ MOLIS_WORK_RUNTIME_ID: "codex", MOLIS_WORK_HOME: f.home }, f.home); assert.ok(host);
  const server = new MolisWorkServer("runtime", undefined, host, undefined, f.origin, f.starter.ensure);
  t.after(() => server.close());
  for (const input of [{ command: "/bin/echo" }, { home: "/another-home" }, { port: 0 }, { actor_id: "forged" }]) {
    await assert.rejects(server.callTool("molis_work_v1_context_resolve", input), { code: "mcp.unexpected_field" });
  }
  await assert.rejects(server.callTool("molis_work_v1_context_bind", { project_id: "x", binding_scope: "everywhere" }), { code: "actions.input_invalid" });
  await assert.rejects(stat(join(f.home, "projects")), { code: "ENOENT" });
});

for (const changed of ["runtime", "connection"] as const) {
  test(`RAC-628: ${changed} change aborts readiness before any context POST or local catalog open`, async t => {
    let enter!: () => void, posts = 0;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const f = await fixture(t, (request, _response) => { if (request.method === "POST") posts++; enter(); });
    const host = runtimeContextHostFromEnvironment({ MOLIS_WORK_RUNTIME_ID: "codex", MOLIS_WORK_HOME: f.home,
      MOLIS_WORK_WORK_CONTEXT_ID: "before-change", MOLIS_WORK_WORK_CONTEXT_STABLE: "true" }, f.home);
    assert.ok(host);
    const server = new MolisWorkServer("runtime", undefined, host, undefined, f.origin, f.starter.ensure);
    t.after(() => server.close());
    const result = server.callTool("molis_work_v1_context_resolve", {});
    const rejected = assert.rejects(result, { code: changed === "runtime" ? "mcp.context_changed" : "actions.conflict", text_key: "workbench.mcp-access.error.rediscover" });
    await entered;
    if (changed === "runtime") server.runtimeContextHost = { ...host, homeDirectory: join(f.home, "another-home") };
    else server.runtimeConnection = { projectId: "changed-project", databasePath: join(f.home, "never-open.sqlite"), webBaseUrl: f.origin };
    await rejected; assert.equal(posts, 0);
    await assert.rejects(stat(join(f.home, "projects")), { code: "ENOENT" });
    await assert.rejects(stat(join(f.home, "agent-runtime")), { code: "ENOENT" });
  });
}

test("P1-33 localhost-07 S-inflight-dedupe: cancelling caller A during shared connectedResident never aborts caller B, and cancelling all waiters aborts the underlying connect", async t => {
  let connectCount = 0;
  let connectAborted = false;
  let connectEntered!: () => void;
  let releaseConnect!: () => void;
  let entered = new Promise<void>(resolve => { connectEntered = resolve; });
  let barrier = new Promise<void>(resolve => { releaseConnect = resolve; });

  const f = await fixture(t, (request, response, token) => {
    const url = new URL(request.url!, "http://localhost");
    if (request.method === "GET" && url.pathname === "/health") {
      signed(response, token, url.searchParams.get("challenge")!, '{"status":"ok","desktop_tui":true}');
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk as Buffer));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { operation?: string; call_id?: string };
      if (body.operation === "account.connect") {
        connectCount += 1;
        const currentBarrier = barrier;
        response.on("close", () => { if (!response.writableEnded) connectAborted = true; });
        connectEntered();
        void currentBarrier.then(() => {
          if (response.destroyed || response.writableEnded) return;
          const payload = JSON.stringify({ homeDirectory: f.home, controlToken: token });
          response.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
          response.end(payload);
        });
        return;
      }
      const reply = body.operation === "context.describe"
        ? { instance_id: "inst-1" }
        : { instance_id: "inst-1", call_id: body.call_id, result: JSON.stringify({ projects: [{ project_id: "proj-b" }] }) };
      const payload = JSON.stringify(reply);
      response.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
      response.end(payload);
    });
  });

  await writeFile(join(f.home, NATIVE_SESSION_FILE), randomBytes(32).toString("base64url"), { mode: 0o600 });
  changeMcpClientCredential(f.home, "runtime:codex", "connect");
  const host = runtimeContextHostFromEnvironment({ MOLIS_WORK_RUNTIME_ID: "codex", MOLIS_WORK_HOME: f.home }, f.home);
  assert.ok(host);
  const server = new MolisWorkServer("runtime", undefined, host, undefined, f.origin);
  t.after(() => server.close());

  const message = (id: number) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "molis_work_v1_context_list_projects", arguments: {} },
  });

  // Part 1: Two concurrent callers share one in-flight `account.connect`; cancelling caller A fails only A, while caller B succeeds.
  const abortA = new AbortController();
  const abortB = new AbortController();
  const reqA = server.handleMessage(message(1), abortA.signal);
  const reqB = server.handleMessage(message(2), abortB.signal);
  await entered;
  assert.equal(connectCount, 1, "concurrent callers coalesce onto one in-flight account.connect");

  abortA.abort(new ActionError("actions.cancelled", "caller A cancelled", { text_key: "" }));
  const resA = await reqA as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
  assert.equal(resA?.result?.isError, true, "caller A returns an error result immediately when cancelled");
  assert.match(resA?.result?.content?.[0]?.text ?? "", /actions\.cancelled/);
  assert.doesNotMatch(resA?.result?.content?.[0]?.text ?? "", /caller A cancelled/, "Decision 97: developer message is never sent to MCP clients");
  assert.equal(connectAborted, false, "cancelling caller A must not abort shared account.connect while caller B waits");

  releaseConnect();
  const resB = await reqB as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
  assert.notEqual(resB?.result?.isError, true, "caller B completes cleanly after caller A cancelled");
  assert.match(resB?.result?.content?.[0]?.text ?? "", /proj-b/);
  assert.equal(connectCount, 1, "caller B reused the single coalesced connection");

  // Part 2: Reset host context so a fresh in-flight attempt starts; cancelling the ONLY waiter aborts the underlying connect,
  // and a subsequent request starts a fresh connect and succeeds cleanly.
  connectAborted = false;
  entered = new Promise<void>(resolve => { connectEntered = resolve; });
  barrier = new Promise<void>(resolve => { releaseConnect = resolve; });
  server.runtimeContextHost = { ...host };

  const abortSolo = new AbortController();
  const reqSolo = server.handleMessage(message(3), abortSolo.signal);
  await entered;
  assert.equal(connectCount, 2, "new context starts a fresh account.connect");

  abortSolo.abort(new ActionError("actions.cancelled", "solo cancelled", { text_key: "" }));
  const resSolo = await reqSolo as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
  assert.equal(resSolo?.result?.isError, true, "solo caller returns an error result when cancelled");
  assert.match(resSolo?.result?.content?.[0]?.text ?? "", /actions\.cancelled/);
  assert.doesNotMatch(resSolo?.result?.content?.[0]?.text ?? "", /solo cancelled/, "Decision 97: developer message is never sent to MCP clients");
  // Wait briefly for the aborted socket close event to reach the test listener.
  for (let i = 0; i < 40 && !connectAborted; i++) await delay(10);
  assert.equal(connectAborted, true, "cancelling the last waiter aborts the underlying in-flight account.connect");

  entered = new Promise<void>(resolve => { connectEntered = resolve; });
  barrier = Promise.resolve();
  const resRecovered = await server.handleMessage(message(4), t.signal) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
  assert.notEqual(resRecovered?.result?.isError, true, "subsequent request recovers with a fresh connection");
  assert.equal(connectCount, 3, "aborted attempt was cleared so the next request connects cleanly");
});
