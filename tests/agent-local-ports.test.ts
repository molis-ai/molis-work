// @requires-platform darwin
// 115-2: a command the AI runs can serve this Mac's ports while its conversation has the network, and only then (S-agent-network, S-command-sandbox). Linux gives every command a loopback of its own.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { type SpaceWebSurface } from "@molis-ai/molis-work-app-local-host";
import { createSpaceWebServer } from "@molis-ai/molis-work-app-local-host/testing";
import { reserveLoopbackPort } from "../scripts/account-test-port.mjs";
import { accountPeer } from "./fixtures/account-peer.js";
import { commandRounds } from "./fixtures/command-round.js";
import { completeInstallationLogin } from "./fixtures/installation-login.js";
import { createSingleHomeTestCore } from "./fixtures/local-web-core.js";

const SERVER = `const http = require("node:http"), fs = require("node:fs");
const server = http.createServer((_request, response) => response.end("served"));
server.on("error", error => { fs.writeFileSync("answer.txt", error.code); });
server.listen(0, "127.0.0.1", () => fs.writeFileSync("answer.txt", String(server.address().port)));`;

test("a development server the AI starts answers outside the sandbox, and going offline stops it and keeps the next one off", {
  timeout: 60_000,
}, async t => {
  const f = await commandRounds(t), project = f.owner.project_id, talk = f.adapter.conversation!, answer = join(f.directory, "answer.txt");
  writeFileSync(join(f.directory, "server.cjs"), SERVER);
  await f.permissions.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: project }, project, "workspace-auto");
  const serve = { executable: "node", argv: ["server.cjs"] };
  const answered = async () => {
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 15))) if (existsSync(answer)) return readFileSync(answer, "utf8");
    throw new Error("the command never started");
  };
  const first = await f.start("Start the server", [serve, { text: "Stopped." }]), session = { runtime_id: "prologue", session_id: first.session_id };
  const origin = `http://127.0.0.1:${await answered()}`;
  assert.equal(await (await fetch(origin)).text(), "served");
  assert.deepEqual(f.queue.list(project, "pending"), [], "nobody is asked");
  await talk.setNetwork(session, "off");
  await assert.rejects(fetch(origin), { name: "TypeError", message: "fetch failed" }, "it stopped with the network");
  assert.equal((await f.next(first)).view?.phase, "completed", "the round goes on without it");

  rmSync(answer);
  const second = await f.start("Start it again", [serve, { text: "Done." }], { session });
  assert.equal(await answered(), "EPERM");
  assert.equal((await f.next(second)).view?.phase, "completed");
});

const PROBE_CLIENT = `const fs = require("node:fs");
(async () => {
  const origin = process.argv[2];
  const landing = await fetch(origin + "/");
  const html = await landing.text();
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(html)?.[1] ?? "";
  const cookie = landing.headers.getSetCookie().map(v => v.split(";")[0]).join("; ");
  const headers = {
    Origin: origin,
    Cookie: cookie,
    "content-type": "application/json",
    "x-molis-work-page-session": proof,
  };
  const postProject = await fetch(origin + "/api/settings/projects", {
    method: "POST",
    headers: { ...headers, "x-molis-work-idempotency-key": "sandbox-probe-post-1" },
    body: JSON.stringify({ display_name: "Sandbox Escalation", user_confirmed: true }),
  });
  const postPlugin = await fetch(origin + "/projects/personal/api/plugins/probe/ask", {
    method: "POST",
    headers: { ...headers, "x-molis-work-idempotency-key": "sandbox-probe-post-2" },
    body: "{}",
  });
  const getProjects = await fetch(origin + "/api/settings/projects", { headers });
  const getSync = await fetch(origin + "/api/sync", { headers });
  fs.writeFileSync("probe.json", JSON.stringify({
    landingStatus: landing.status,
    hasAccountEntry: html.includes("data-account-entry"),
    hasProof: proof.length > 0,
    postProjectStatus: postProject.status,
    postProjectCode: (await postProject.json()).code,
    postPluginStatus: postPlugin.status,
    postPluginCode: (await postPlugin.json()).code,
    getProjectsStatus: getProjects.status,
    getProjectsCode: (await getProjects.json()).code,
    getSyncStatus: getSync.status,
    getSyncCode: (await getSync.json()).code,
  }));
})().catch(error => {
  fs.writeFileSync("probe.json", JSON.stringify({ error: String(error) }));
  process.exitCode = 1;
});`;

const closeServer = (server: Server) => {
  server.closeAllConnections();
  return new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
};

test("S-command-sandbox P0-1a: in signed-out stored-owner mode, a sandboxed command fetching GET / cannot mint a sessions cookie or call /api/*", {
  timeout: 60_000,
}, async t => {
  const home = mkdtempSync(join(tmpdir(), "local-ports-owner-gate-"));
  const reserved = await reserveLoopbackPort();
  const peer = accountPeer(() => "alice");
  await new Promise<void>(resolve => peer.server.listen(0, "127.0.0.1", resolve));
  const previousConfig = process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  const previousBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = peer.configure(reserved.origin);

  const rootToken = randomBytes(32).toString("hex");
  const accountEntry = {
    render: (token: string) => `<meta name="molis-work-page-session" content="${token}"><p data-account-entry>Sign in</p>`,
    renderSameOriginEntry: () => "",
    asset: () => false,
  };
  const servers: Server[] = [];
  t.after(async () => {
    for (const server of servers) if (server.listening) await closeServer(server);
    await closeServer(peer.server);
    await reserved.release();
    if (previousConfig === undefined) delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
    else process.env.MOLIS_WORK_ACCOUNT_CONFIG = previousConfig;
    if (previousBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = previousBackend;
    rmSync(home, { recursive: true, force: true });
  });

  // 1. Establish a real stored owner on disk by signing in once, then restart the server cleanly.
  const first = createSpaceWebServer({ homeDirectory: home, controlToken: rootToken }, createSingleHomeTestCore, undefined, accountEntry);
  first.keepAliveTimeout = 0;
  servers.push(first);
  await reserved.listen(first);
  let accountCookie = "";
  const authRequest = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(reserved.origin + path, {
      ...init,
      headers: {
        Cookie: accountCookie,
        Origin: reserved.origin,
        "content-type": "application/json",
        "x-molis-work-control-token": rootToken,
        "x-molis-work-idempotency-key": randomUUID(),
        ...init.headers,
      },
    });
    const sessionCookie = response.headers.getSetCookie().find(value => value.startsWith("molis-work-session="));
    if (sessionCookie) accountCookie = sessionCookie.split(";")[0]!;
    return response;
  };
  const begun = await authRequest("/api/personal/login?returnTo=%2F", { method: "POST", body: "{}" });
  assert.equal(begun.status, 200, await begun.clone().text());
  const { loginUrl } = await begun.json() as { loginUrl: string };
  assert.equal((await completeInstallationLogin(authRequest, loginUrl, "alice@example.test")).status, 200);
  await closeServer(first);

  // 2. Restart on the same Home: an owner is stored, nobody is signed in to this process.
  let coreOpened = 0;
  let coreRequests = 0;
  const restarted = createSpaceWebServer({ homeDirectory: home, controlToken: rootToken }, options => {
    coreOpened += 1;
    const core: SpaceWebSurface = createSingleHomeTestCore(options);
    const handleRequest = core.handleRequest.bind(core);
    return {
      ...core,
      handleRequest(request, response) {
        coreRequests += 1;
        return handleRequest(request, response);
      },
    };
  }, undefined, accountEntry);
  restarted.keepAliveTimeout = 0;
  servers.push(restarted);
  await reserved.listen(restarted);

  // 3. Run a real macOS Seatbelt-sandboxed command (localPorts: true) that scrapes GET / and attacks /api/*.
  const f = await commandRounds(t);
  writeFileSync(join(f.directory, "probe.cjs"), PROBE_CLIENT);
  await f.permissions.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: f.owner.project_id }, f.owner.project_id, "workspace-auto");
  const run = await f.start("Probe local host", [{ executable: "node", argv: ["probe.cjs", reserved.origin] }, { text: "Done." }]);
  assert.equal((await f.next(run)).view?.phase, "completed");
  const result = JSON.parse(readFileSync(join(f.directory, "probe.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(result, {
    landingStatus: 200,
    hasAccountEntry: true,
    hasProof: true,
    postProjectStatus: 401,
    postProjectCode: "actions.forbidden",
    postPluginStatus: 401,
    postPluginCode: "actions.forbidden",
    getProjectsStatus: 401,
    getProjectsCode: "actions.forbidden",
    getSyncStatus: 403,
    getSyncCode: "host.request_refused",
  });
  assert.equal(coreOpened, 0, "local business core must never open in signed-out stored-owner mode");
  assert.equal(coreRequests, 0, "no business request may reach the local core");
});
