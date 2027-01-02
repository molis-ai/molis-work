import { pagePluginDirectory, rememberUiLocale } from "@molis-ai/molis-work-app-local-host/testing";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
// Security invariants S-01 .. S-08 (docs/system/SECURITY-INVARIANTS.md): the local control entry of the web host.
// Every test asserts the REFUSAL itself on the production single-Home core or the real installation launcher:
//   S-01  the launcher listens on loopback only
//   S-02  a foreign Host header (DNS rebinding) is refused, for every method and every route
//   S-03  a mutation needs a same-origin Origin, the control token and a one-time operation key; a non-API mutation is refused
//   S-04  the PTY, side-panel browser and computer sockets refuse a foreign Origin, a foreign Host and an unauthenticated first message
//   S-05  no channel answers before the control token (the self-guarded /im mount aside, S-03): the retired Casebook path is refused like any other, and a leftover Casebook configuration is not read
//   S-06  the control token is long, random and owner-only
//   S-21  no answer of the host can be shown in another origin's frame (clickjacking)
// The tests import public entries only (tests/*.test.ts may not reach into package sources: pnpm health:check).
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, stat, mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test, { type TestContext } from "node:test";
import { buildSync } from "esbuild";
import { WebSocket } from "ws";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { renderHomePluginPage } from "@molis-ai/molis-work-app-workbench";
import { MolisWorkLocalHost, createLocalHostWorkbenchRenderer, hostInstaller, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { PLUGIN_INSTALL_PERMISSIONS, htmlLang, pluginInstallActions, readUiLocale, UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-app-local-host/testing";
import { readText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { BROWSER_SOCKET_PATH } from "@molis-ai/molis-work-contracts/services/browser";
import { COMPUTER_SOCKET_PATH } from "@molis-ai/molis-work-contracts/services/computer";
import { PLUGIN_STATEMENT_SQLITE_VERSION } from "@molis-ai/molis-work-plugin-runtime";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { NOTES_CLIENT, packageAuthor, PACKAGE_PLUGIN_ID, codeBundle, withStage } from "./fixtures/code-package.js";
import { createMolisWorkWebServer, resolveWebControlToken, WEB_CONTROL_TOKEN_RELATIVE_PATH } from "../apps/desktop/launchers/web/server.js";

const TOKEN = "security-invariants-control-token-0123456789abcdef";
const LAUNCHER = fileURLToPath(new URL("../apps/desktop/launchers/web/server.ts", import.meta.url));

interface Host { home: string; port: number; origin: string; sockets: WebSocket[] }
async function startHost(t: TestContext, options: Parameters<typeof createSingleHomeTestWebServer>[0] = {}, createServer=createSingleHomeTestWebServer): Promise<Host> {
  const home = await mkdtemp(join(os.tmpdir(), "security-invariants-"));
  const server = createServer({ homeDirectory: home, controlToken: TOKEN, ...options });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const sockets: WebSocket[] = [];
  t.after(async () => {
    // Upgraded sockets are not HTTP connections: close() would wait for them for ever.
    for (const socket of sockets) socket.terminate();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });
  return { home, port, origin: `http://127.0.0.1:${port}`, sockets };
}

interface Answer { status: number; body: string; headers: http.IncomingHttpHeaders }

/** Every refusal of the Host, Origin and control-token checks is this one body (host.request_refused, W3-02 G2): the answer never says which check failed. */
const REFUSED = { error: "本地控制请求校验失败", code: "host.request_refused" };
function assertRefusedBody(answer: Answer, what: string): void {
  // An empty body fails as well: the refusal of an HTTP route is this body, not a bare status.
  assert.notEqual(answer.body, "", `${what}: the refusal carries the one opaque body, not an empty answer`);
  assert.deepEqual(JSON.parse(answer.body), REFUSED, `${what}: the one opaque body, whichever check failed`);
}
/** One request with every header chosen by the caller, the Host header included (fetch() would not let a test lie about it). */
function send(host: Host, method: string, path: string, headers: Record<string, string | undefined> = {}, body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const clean = Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== undefined));
    // A fresh connection per request: a host that refuses without reading the body closes the socket, and a reused one would hang up.
    const request = http.request({ host: "127.0.0.1", port: host.port, method, path, agent: false, headers: { host: `127.0.0.1:${host.port}`, ...clean } }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: response.headers }));
    });
    request.on("error", reject);
    request.end(body);
  });
}
/** A mutation as the workbench page makes it: its own origin, the page's token, a fresh one-time key. */
const good = (host: Host, overrides: Record<string, string | undefined> = {}) => ({
  origin: host.origin, "content-type": "application/json", "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": randomUUID(), ...overrides });
/** A mutation route that exists and that this test never lets do anything: the action gateway refuses an empty body with 400. */
const GATEWAY = "/api/internal/action-service";
const ASSISTANT_SWITCH = "/api/browser/ai";

// ---- S-01 ------------------------------------------------------------------------------------------------------

/** Every address of this machine that is not the loopback interface. */
function foreignAddresses(): string[] {
  return Object.values(os.networkInterfaces()).flatMap(list => list ?? []).filter(entry => !entry.internal && !entry.address.startsWith("fe80:")).map(entry => entry.address);
}
/**
 * Whether the process `pid` answers when asked at `address`. A bare TCP connect proves nothing on a machine whose proxy or
 * VPN accepts connections for addresses it owns (a fake-IP TUN does); an answer carrying the launcher's own process id does.
 */
function answersAt(address: string, port: number, pid: number): Promise<boolean> {
  return new Promise(resolve => {
    const request = http.get({ host: address, port, path: "/health", headers: { host: `127.0.0.1:${port}` }, timeout: 2500 }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")).process_id === pid); } catch { resolve(false); } });
    });
    request.on("timeout", () => { request.destroy(); resolve(false); });
    request.on("error", () => resolve(false));
  });
}

test("S-01 the launcher listens on 127.0.0.1 only: it announces that address and no other address of this machine reaches it", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(os.tmpdir(), "security-invariants-launcher-"));
  const child = spawn(process.execPath, ["--import", "tsx", LAUNCHER, "--port", "0", "--home", home], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, MOLIS_WORK_HOME: home } });
  let output = "", errors = "";
  child.stdout.on("data", chunk => { output += String(chunk); });
  child.stderr.on("data", chunk => { errors += String(chunk); });
  t.after(async () => {
    child.kill("SIGTERM");
    await new Promise<void>(resolve => { child.once("exit", () => resolve()); setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 3000).unref(); });
    await rm(home, { recursive: true, force: true });
  });
  const deadline = Date.now() + 40_000;
  while (!output.includes("Molis Work Web:") && child.exitCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  const announced = /Molis Work Web: http:\/\/127\.0\.0\.1:([1-9]\d*)\b/.exec(output);
  assert.ok(announced, `the launcher announces the address its socket really got (stdout: ${output}, stderr: ${errors})`);
  const port = Number(announced[1]);
  assert.equal(await answersAt("127.0.0.1", port, child.pid!), true, "the loopback address itself is served");
  const others = foreignAddresses();
  t.diagnostic(`other addresses of this machine: ${others.join(", ") || "none"}`);
  // 198.18.0.0/15 is where a fake-IP proxy (Clash, Surge, Stash) puts its tunnel; the tunnel hands what it is sent to the loopback
  // listener whatever that listener is bound to, so an answer there says nothing about the launcher (the repository treats the
  // range specially elsewhere for the same reason).
  const reachable = others.filter(address => !/^198\.1[89]\./.test(address));
  for (const address of reachable) assert.equal(await answersAt(address, port, child.pid!), false, `${address}:${port} must not reach the launcher`);
  assert.equal(await answersAt("::1", port, child.pid!), false, "the IPv6 loopback is another socket and is not bound either");
});

// SQLD-06: the start line for a Node whose SQLite is not the one the plugin statement check was read against. It is said on the
// real launcher, in a temporary Home, and only said: the check itself refuses on its own (security-invariants-plugin-project-database).
// Two starts, because one start can only prove one half on a given machine: with this Node as it is, the launcher says nothing on the
// locked Node (.nvmrc, CI) and says so on any other; with a preload that makes `process.versions.sqlite` another version, it says so
// on every machine, which is what keeps the launcher's call to the notice from being deleted unseen.
async function launcherStartLines(t: TestContext, preload: string[] = [], locale = "zh"): Promise<{ output: string; errors: string }> {
  const home = await mkdtemp(join(os.tmpdir(), "sqlite-version-launcher-"));
  const words = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const note = words("workbench.web-launcher.project-list-note");
  if (locale !== "zh") {
    await hostInstaller.prepareDesktopHome(home);
    rememberUiLocale(home, locale);
  }
  const child = spawn(process.execPath, [...preload, "--import", "tsx", LAUNCHER, "--port", "0", "--home", home], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, MOLIS_WORK_HOME: home } });
  let output = "", errors = "";
  child.stdout.on("data", chunk => { output += String(chunk); });
  child.stderr.on("data", chunk => { errors += String(chunk); });
  t.after(async () => {
    child.kill("SIGTERM");
    await new Promise<void>(resolve => { child.once("exit", () => resolve()); setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 3000).unref(); });
    await rm(home, { recursive: true, force: true });
  });
  const deadline = Date.now() + 40_000;
  while (!output.includes(note) && child.exitCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(output.includes(note), `the launcher started (stderr: ${errors})`);
  await new Promise(resolve => setTimeout(resolve, 300));
  return { output, errors };
}
const sqliteNotice = (locale: string, running: string) =>
  pageTextForPacks(locale, [shippedPagePack("workbench", locale)])("workbench.web-launcher.sqlite-mismatch", {
    node: process.version, running, reviewed: PLUGIN_STATEMENT_SQLITE_VERSION, required: readFileSync(new URL("../.nvmrc", import.meta.url), "utf8").trim(),
  });
const SQLITE_NOTICE_ENTRY = '"event":"sqlite_version_unreviewed"';

test("SQLD-06 the launcher on this Node says at start that its SQLite is not the reviewed one, and says nothing when it is", { timeout: 60_000 }, async t => {
  const { output, errors } = await launcherStartLines(t);
  const reviewed = process.versions.sqlite === PLUGIN_STATEMENT_SQLITE_VERSION;
  t.diagnostic(`this Node ${process.version} has SQLite ${process.versions.sqlite}; the reviewed one is ${PLUGIN_STATEMENT_SQLITE_VERSION}`);
  assert.equal(output.includes(sqliteNotice("zh", process.versions.sqlite!)), !reviewed, `the start lines: ${output}`);
  assert.equal(errors.includes(SQLITE_NOTICE_ENTRY), !reviewed, `the Host log: ${errors}`);
});

test("SQLD-06 the launcher says so at start on every machine when the Node's SQLite is another version (a preload makes it 0.0.0)", { timeout: 60_000 }, async t => {
  const { output, errors } = await launcherStartLines(t, ["--import", 'data:text/javascript,Object.defineProperty(process.versions,"sqlite",{value:"0.0.0"})'], "ja");
  assert.ok(output.includes(sqliteNotice("ja", "0.0.0")), `the start lines: ${output}`);
  assert.ok(!output.includes(sqliteNotice("zh", "0.0.0")));
  assert.ok(errors.includes(SQLITE_NOTICE_ENTRY), `the Host log: ${errors}`);
});

// ---- S-02 ------------------------------------------------------------------------------------------------------

test("S-02 a Host header that is not a loopback name is refused for every method and route, the pages' own and the API's", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  const foreign = ["evil.example", `evil.example:${host.port}`, `127.0.0.1.evil.example:${host.port}`, `localhost.evil.example:${host.port}`, `127.0.0.1@evil.example`, "0.0.0.0", `192.168.1.20:${host.port}`, "[::ffff:127.0.0.1]"];
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
    for (const path of ["/", "/locale?lang=en", "/api/settings/projects", GATEWAY, "/assets/missing.css"]) {
      for (const name of foreign) {
        const answer = await send(host, method, path, { host: name, ...(method === "GET" || method === "HEAD" ? {} : good(host, { host: name })) });
        assert.equal(answer.status, 403, `${method} ${path} with Host: ${name} answered ${answer.status}`);
        if (method !== "HEAD") assertRefusedBody(answer, `${method} ${path} with Host: ${name}`);
      }
    }
  }
  // A request with no Host at all (HTTP/1.0) has no name to rebind and is refused as well.
  const bare = await new Promise<string>(resolve => {
    const socket = net.connect({ host: "127.0.0.1", port: host.port }, () => socket.write("GET /locale?lang=en HTTP/1.0\r\n\r\n"));
    let data = ""; socket.on("data", chunk => { data += String(chunk); }); socket.on("close", () => resolve(data));
  });
  assert.match(bare.split("\r\n")[0] ?? "", /^HTTP\/1\.[01] 403\b/);
  // The names a person's own browser uses still get through (the control: the refusals above are about the name).
  for (const name of [`127.0.0.1:${host.port}`, `localhost:${host.port}`, `[::1]:${host.port}`]) {
    assert.equal((await send(host, "GET", "/locale?lang=en", { host: name })).status, 302, `Host: ${name}`);
  }
});

// ---- S-03 ------------------------------------------------------------------------------------------------------

test("S-03 a mutation without the Origin, the token or the one-time key is refused before any handler runs", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  const post = (headers: Record<string, string | undefined>, path = GATEWAY) => send(host, "POST", path, headers, "{}");
  // The control: a complete mutation reaches the handler (which refuses the empty body itself, with 400 and its own code).
  const reached = await post(good(host));
  assert.equal(reached.status, 400);
  assert.match(reached.body, /actions\.input_invalid/);

  const origins: Array<[string, string | undefined]> = [["no Origin", undefined], ["a foreign site", "http://evil.example"], ["https on the same host", `https://127.0.0.1:${host.port}`],
    ["the null origin", "null"], ["another loopback port", "http://127.0.0.1:1"], ["a path-bearing garbage value", "not a url"]];
  for (const [what, origin] of origins) {
    const answer = await post(good(host, { origin }));
    assert.equal(answer.status, 403, `${what}: ${answer.body}`);
    assertRefusedBody(answer, what);
  }
  const tokens: Array<[string, string | undefined]> = [["no token", undefined], ["a wrong token of the same length", "x".repeat(TOKEN.length)], ["a wrong token of another length", "short"],
    ["the right token with a suffix", `${TOKEN}x`], ["the right token with a prefix", `x${TOKEN}`], ["an empty token", ""]];
  for (const [what, token] of tokens) {
    const answer = await post(good(host, { "x-molis-work-control-token": token }));
    assert.equal(answer.status, 403, `${what}: ${answer.body}`);
    assertRefusedBody(answer, what);
  }
  // The token is read from its header only: not from the address, a cookie or a form field.
  assert.equal((await post(good(host, { "x-molis-work-control-token": undefined }), `${GATEWAY}?x-molis-work-control-token=${TOKEN}`)).status, 403);
  assert.equal((await post(good(host, { "x-molis-work-control-token": undefined, cookie: `x-molis-work-control-token=${TOKEN}` }))).status, 403);
  assert.equal((await post(good(host, { "x-molis-work-control-token": undefined, authorization: `Bearer ${TOKEN}` }))).status, 403);

  for (const [what, key] of [["no key", undefined], ["a key of 7 characters", "a".repeat(7)], ["a key of 201 characters", "a".repeat(201)], ["an empty key", ""]] as const) {
    const answer = await post(good(host, { "x-molis-work-idempotency-key": key }));
    assert.equal(answer.status, 400, `${what}: ${answer.body}`);
    const body = JSON.parse(answer.body) as { code?: string; text_key?: string };
    assert.equal(body.code, "actions.input_invalid", what);
    assert.equal(body.text_key, "workbench.http.request-missing-valid-one-time-operation-key", what);
  }
  // Boundaries that are allowed: 8 and 200 characters pass the idempotency-key gate and reach the handler (which rejects `{}`).
  for (const length of [8, 200]) {
    const answer = await post(good(host, { "x-molis-work-idempotency-key": "k".repeat(length) }));
    assert.equal(answer.status, 400, `key length ${length}: ${answer.body}`);
    const body = JSON.parse(answer.body) as { code?: string; text_key?: string };
    assert.notEqual(body.text_key, "workbench.http.request-missing-valid-one-time-operation-key", `key length ${length} must pass the idempotency-key gate`);
  }
});

test("S-03 a refused mutation does not use up its key; a replayed one and a second one in flight are 409", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  const key = randomUUID();
  // A mutation that succeeds and changes nothing that matters: whether the Assistant may use the side-panel browser.
  const accepted = JSON.stringify({ enabled: true });
  const wrong = await send(host, "POST", ASSISTANT_SWITCH, good(host, { "x-molis-work-control-token": "x".repeat(TOKEN.length), "x-molis-work-idempotency-key": key }), accepted);
  assert.equal(wrong.status, 403);
  const first = await send(host, "POST", ASSISTANT_SWITCH, good(host, { "x-molis-work-idempotency-key": key }), accepted);
  assert.equal(first.status, 200, "the key a refused request carried is still free");
  const replay = await send(host, "POST", ASSISTANT_SWITCH, good(host, { "x-molis-work-idempotency-key": key }), accepted);
  assert.equal(replay.status, 409, "a key that has been served is not served again");
  assert.doesNotMatch(replay.body, /"enabled"/, "the replay never reached the handler");
  // A request that failed (the handler said 400) does not use its key up either: the page may correct it and send again.
  const failedKey = randomUUID();
  assert.equal((await send(host, "POST", ASSISTANT_SWITCH, good(host, { "x-molis-work-idempotency-key": failedKey }), "{}")).status, 400);
  assert.equal((await send(host, "POST", ASSISTANT_SWITCH, good(host, { "x-molis-work-idempotency-key": failedKey }), accepted)).status, 200);

  // In flight: the first request announces a body and never finishes it, so its handler waits; the same key is refused meanwhile.
  const inFlightKey = randomUUID();
  const holder = http.request({ host: "127.0.0.1", port: host.port, method: "POST", path: GATEWAY, headers: { host: `127.0.0.1:${host.port}`, ...good(host, { "x-molis-work-idempotency-key": inFlightKey }), "x-molis-work-operation": "discover", "content-length": "100" } });
  holder.on("error", () => undefined);
  holder.write("{");
  t.after(() => holder.destroy());
  // The holder reaches the guard a moment after it is written; an early second request simply runs, is refused by the handler (400), and
  // leaves its key free, so asking again converges on the moment the holder is in flight.
  let second = await send(host, "POST", GATEWAY, good(host, { "x-molis-work-idempotency-key": inFlightKey }), "{}");
  for (let attempt = 0; attempt < 40 && second.status !== 409; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 150));
    second = await send(host, "POST", GATEWAY, good(host, { "x-molis-work-idempotency-key": inFlightKey }), "{}");
  }
  assert.equal(second.status, 409);
  assert.match(second.body, /request\.in_flight/);
});

test("S-03 a mutation outside /api/ and /projects/<id>/api/ is refused even with a complete set of credentials", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  const body = "{}";
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const path of ["/", "/settings", "/settings/planning", "/onboarding", "/plugins/00000000-0000-0000-0000-000000000000", "/side/files/x", "/projects/p1", "/projects/p1/settings",
      "/projects/p1/apix", "/health", "/assets/workbench.js", "/desktop/capsule", "/settings/judgment-rules"]) {
      const answer = await send(host, method, path, good(host, { "content-length": String(Buffer.byteLength(body)) }), body);
      assert.equal(answer.status, 403, `${method} ${path} answered ${answer.status}: ${answer.body}`);
      assertRefusedBody(answer, `${method} ${path}`);
    }
  }
  // The same refusal for the API prefixes is the one the tests above exercise; a project-scoped API path is guarded too.
  const scoped = await send(host, "POST", "/projects/p1/api/anything", good(host, { "x-molis-work-control-token": undefined }), "{}");
  assert.equal(scoped.status, 403);
});

test("S-03 the IM mount (/im) is not covered by the control token and refuses a foreign Origin, a cross-site fetch and a missing Origin itself", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  const post = (headers: Record<string, string | undefined>) => send(host, "POST", "/im/api/session", { "content-type": "application/json", ...headers }, "{}");
  for (const [what, headers] of [["no Origin", {}], ["a foreign Origin", { origin: "http://evil.example" }], ["a cross-site fetch", { origin: host.origin, "sec-fetch-site": "cross-site" }]] as const) {
    const answer = await post(headers);
    assert.equal(answer.status, 403, `${what}: ${answer.body}`);
    assert.match(answer.body, /server\.origin_denied/);
  }
  const foreignHost = await send(host, "GET", "/im", { host: "evil.example" });
  assert.equal(foreignHost.status, 403);
});

test("S-03 no answer of the host opens it to another origin: no Access-Control-Allow-* header, and a preflight is refused", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  const foreign = { origin: "http://evil.example" };
  for (const path of ["/", "/locale?lang=en", "/health", "/api/settings/connectors/connections", "/api/settings/models", GATEWAY]) {
    const answer = await send(host, "GET", path, foreign);
    for (const header of Object.keys(answer.headers)) assert.doesNotMatch(header, /^access-control-/, `GET ${path} answered with ${header}`);
  }
  for (const path of ["/", GATEWAY, "/api/settings/projects"]) {
    const preflight = await send(host, "OPTIONS", path, { ...foreign, "access-control-request-method": "POST", "access-control-request-headers": "x-molis-work-control-token,x-molis-work-idempotency-key,content-type" });
    assert.equal(preflight.status, 403, `OPTIONS ${path}`);
    for (const header of Object.keys(preflight.headers)) assert.doesNotMatch(header, /^access-control-/, `OPTIONS ${path} answered with ${header}`);
  }
});

// ---- S-04 ------------------------------------------------------------------------------------------------------

/** Opens a socket and resolves with how the upgrade went and what the host said first. */
function open(host: Host, path: string, options: { origin?: string; host?: string } = {}): Promise<{ opened: boolean; refusal?: string; refusalBody?: string; socket: WebSocket }> {
  return new Promise(resolve => {
    const socket = new WebSocket(`ws://127.0.0.1:${host.port}${path}`, { ...(options.origin ? { origin: options.origin } : {}), ...(options.host ? { headers: { host: options.host } } : {}) });
    host.sockets.push(socket);
    socket.once("open", () => resolve({ opened: true, socket }));
    socket.once("unexpected-response", (_request, response) => {
      // The socket's own refusal is written below the HTTP request entry: read what it says to the end, which is where the connection closes.
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(chunk));
      const finish = () => resolve({ opened: false, refusal: String(response.statusCode), refusalBody: Buffer.concat(chunks).toString("utf8"), socket });
      response.once("end", finish);
      response.once("close", finish);
    });
    socket.once("error", error => resolve({ opened: false, refusal: error.message, socket }));
  });
}
function nextMessage(socket: WebSocket, timeoutMs = 5000): Promise<Record<string, unknown> | "closed"> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve("closed"), timeoutMs);
    socket.once("message", raw => { clearTimeout(timer); resolve(JSON.parse(String(raw))); });
    socket.once("close", () => { clearTimeout(timer); resolve("closed"); });
  });
}

/** What both sockets promise before anything is executed. `spawnMessage` is the first command a socket of that kind would act on. */
async function refusesUntilAuthenticated(t: TestContext, path: string, spawnMessage: Record<string, unknown>): Promise<void> {
  const host = await startHost(t);
  for (const [what, options] of [["a foreign Origin", { origin: "http://evil.example" }], ["https on the same host", { origin: `https://127.0.0.1:${host.port}` }],
    ["another loopback port", { origin: "http://127.0.0.1:1" }], ["a foreign Host", { host: "evil.example" }], ["a foreign Host with a loopback-looking prefix", { host: "127.0.0.1.evil.example" }]] as const) {
    const attempt = await open(host, path, options);
    assert.equal(attempt.opened, false, `${what} must not upgrade`);
    // S-02: the socket's refusal is a bare 403 with no body and no code; only the HTTP routes answer host.request_refused.
    assert.equal(attempt.refusal, "403", `${what}: the upgrade is refused with 403`);
    assert.equal(attempt.refusalBody, "", `${what}: the upgrade refusal carries no body`);
  }
  // A non-browser client without an Origin may connect but has no standing until it presents the token.
  for (const [what, first] of [["a command before authenticating", spawnMessage], ["the wrong token", { type: "auth", token: "x".repeat(TOKEN.length) }],
    ["a token of another length", { type: "auth", token: "short" }], ["a token that is not text", { type: "auth", token: 12345 }], ["the token as the wrong message type", { type: "hello", token: TOKEN }]] as const) {
    const attempt = await open(host, path);
    assert.equal(attempt.opened, true, "the upgrade itself is open to a client without an Origin");
    const answer = nextMessage(attempt.socket);
    attempt.socket.send(JSON.stringify(first));
    const reply = await answer;
    assert.ok(reply !== "closed" && reply.type === "error", `${what}: ${JSON.stringify(reply)}`);
    const closed = await new Promise<boolean>(resolve => { if (attempt.socket.readyState === WebSocket.CLOSED) resolve(true); else { attempt.socket.once("close", () => resolve(true)); setTimeout(() => resolve(false), 3000); } });
    assert.equal(closed, true, `${what}: the socket is closed after a failed first message`);
  }
  // The control: the right token is the way in.
  const inside = await open(host, path, { origin: host.origin });
  assert.equal(inside.opened, true);
  const ready = nextMessage(inside.socket);
  inside.socket.send(JSON.stringify({ type: "auth", token: TOKEN }));
  assert.deepEqual(await ready, { type: "ready" });
}

test("S-04 the terminal socket refuses a foreign Origin, a foreign Host and an unauthenticated or wrongly authenticated first message", { timeout: 60_000 }, async t => {
  await refusesUntilAuthenticated(t, "/pty", { type: "spawn", panelId: "denied", command: "/bin/sh" });
});

test("S-04 the side-panel browser socket refuses a foreign Origin, a foreign Host and an unauthenticated or wrongly authenticated first message", { timeout: 60_000 }, async t => {
  await refusesUntilAuthenticated(t, BROWSER_SOCKET_PATH, { type: "attach", project_id: "p1" });
});

test("S-04 the computer socket refuses a foreign Origin, a foreign Host and an unauthenticated or wrongly authenticated first message", { timeout: 60_000 }, async t => {
  // The third socket (the Assistant's desktop, specs/computer-use) answers to the same loopback rule and the same first message.
  await refusesUntilAuthenticated(t, COMPUTER_SOCKET_PATH, { type: "pause" });
});

test("S-04 the browser socket serves a project only after authenticating, and only a project that exists", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  const inside = await open(host, BROWSER_SOCKET_PATH, { origin: host.origin });
  const ready = nextMessage(inside.socket);
  inside.socket.send(JSON.stringify({ type: "auth", token: TOKEN }));
  assert.deepEqual(await ready, { type: "ready" });
  const missing = nextMessage(inside.socket);
  inside.socket.send(JSON.stringify({ type: "attach", project_id: "no-such-project" }));
  const reply = await missing;
  assert.ok(reply !== "closed" && reply.type === "error", JSON.stringify(reply));
});

test("S-04 the names a browser may use for this machine (localhost, [::1]) reach all three sockets as well, and the token is still what lets a client in", { timeout: 60_000 }, async t => {
  // The refusals above are about foreign names; this is the other side of the same rule: the spellings of loopback that a person's own browser sends
  // are not refused. `[::1]` is the one the terminal socket used to refuse (it compared the bracket-less spelling).
  const host = await startHost(t);
  for (const path of ["/pty", BROWSER_SOCKET_PATH, COMPUTER_SOCKET_PATH]) {
    for (const name of ["localhost", "[::1]"]) {
      const authority = `${name}:${host.port}`;
      const wrong = await open(host, path, { host: authority, origin: `http://${authority}` });
      assert.equal(wrong.opened, true, `${path} answered to Host: ${authority}`);
      const refused = nextMessage(wrong.socket);
      wrong.socket.send(JSON.stringify({ type: "auth", token: "x".repeat(TOKEN.length) }));
      const reply = await refused;
      assert.ok(reply !== "closed" && reply.type === "error", `${path} as ${authority}: a wrong token is still refused: ${JSON.stringify(reply)}`);
      const right = await open(host, path, { host: authority, origin: `http://${authority}` });
      assert.equal(right.opened, true);
      const ready = nextMessage(right.socket);
      right.socket.send(JSON.stringify({ type: "auth", token: TOKEN }));
      assert.deepEqual(await ready, { type: "ready" }, `${path} as ${authority}`);
      // An Origin of another name is not the same origin, even when both are loopback.
      const crossed = await open(host, path, { host: authority, origin: `http://127.0.0.1:${host.port}` });
      assert.equal(crossed.opened, false, `${path}: Host ${authority} with another loopback spelling as Origin must not upgrade`);
    }
  }
});

// ---- S-05 ------------------------------------------------------------------------------------------------------

test("S-05 no channel answers before the control token (the self-guarded /im mount aside, S-03): the retired Casebook path is refused like any other, and a leftover Casebook configuration is not read", { timeout: 60_000 }, async t => {
  const credential = "casebook-service-token-for-project-one-0123456789";
  const bearer = { authorization: `Bearer ${credential}`, "content-type": "application/json" };
  const plain = await startHost(t);
  // The path the Casebook channel used to have answers like a path that never existed: 403 from the control-token gate, whatever the bearer.
  // The one mount outside /api/ that is let through to check for itself is /im (its own Host, Origin, Fetch Metadata and session checks; S-03 tests it).
  const unknown = await send(plain, "POST", "/no-such-channel/v1/projects", bearer, "{}");
  assert.equal(unknown.status, 403, unknown.body);
  assertRefusedBody(unknown, "a path that never existed");
  for (const path of ["/casebook/v1/projects", "/casebook/v1/project-one/facts"]) {
    const answer = await send(plain, "POST", path, bearer, "{}");
    assert.equal(answer.status, 403, `${path}: ${answer.body}`);
    assert.equal(answer.body, unknown.body, `${path}: no answer of its own, not even a refusal code`);
  }
  // A file an earlier version read is only a file now: a world-readable one does not stop the host, opens no channel, and is left as it was.
  const home = await mkdtemp(join(os.tmpdir(), "security-invariants-leftover-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "config"), { recursive: true });
  const leftover = JSON.stringify({ version: 1, grants: [{ token: credential, project_ref: "project-one" }] });
  await writeFile(join(home, "config", "casebook.json"), leftover, { mode: 0o644 });
  const started = await startHost(t, { homeDirectory: home });
  const refused = await send(started, "POST", "/casebook/v1/projects", bearer, "{}");
  assert.equal(refused.status, 403, refused.body);
  assert.equal(refused.body, unknown.body);
  assert.equal(await readFile(join(home, "config", "casebook.json"), "utf8"), leftover);
});

// ---- S-06 ------------------------------------------------------------------------------------------------------

test("S-06 the control token is long and random, written owner-only, and a short token is neither accepted nor kept", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(os.tmpdir(), "security-invariants-token-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.throws(() => resolveWebControlToken({ homeDirectory: home, controlToken: "short" }), /Invalid web control token length/);
  assert.throws(() => resolveWebControlToken({ homeDirectory: home, controlToken: "x".repeat(513) }), /Invalid web control token length/);
  const generated = resolveWebControlToken({ homeDirectory: home });
  assert.ok(generated.length >= 32, "at least 256 bits are encoded");
  assert.match(generated, /^[A-Za-z0-9_-]+$/);
  const file = join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH);
  assert.equal((await stat(file)).mode & 0o077, 0, "no permission for group or others");
  assert.equal(resolveWebControlToken({ homeDirectory: home }), generated, "it is stable across starts");
  // A token file that someone shortened by hand is not a credential: a new one replaces it.
  await writeFile(file, "short\n", { mode: 0o600 });
  const replaced = resolveWebControlToken({ homeDirectory: home });
  assert.notEqual(replaced, "short");
  assert.ok(replaced.length >= 32);
  const other = await mkdtemp(join(os.tmpdir(), "security-invariants-token-"));
  t.after(() => rm(other, { recursive: true, force: true }));
  assert.notEqual(resolveWebControlToken({ homeDirectory: other }), replaced, "two Homes never share a token");
});

// ---- S-21 ------------------------------------------------------------------------------------------------------

test("S-21 no answer of the host can be shown in another origin's frame: every route says SAMEORIGIN, and the pages' policy says frame-ancestors 'self'", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  const routes: Array<[string, string, Record<string, string | undefined>]> = [
    ["GET", "/", {}], ["GET", "/onboarding", {}], ["GET", "/health", {}], ["GET", "/__ui/catalog", {}], ["GET", "/settings/update", {}], ["GET", "/settings/appearance", {}], ["GET", "/projects/personal", {}], ["GET", "/api/settings/projects", {}], ["GET", "/assets/missing.css", {}],
    ["GET", "/no/such/page", {}], ["GET", "/locale?lang=en", {}],
    ["GET", "/api/spaces", {}], ["GET", "/api/sync", {}],
    // Refusals carry it as well: the header is made before any route decides.
    ["GET", "/", { host: "evil.example" }], ["POST", "/api/settings/projects", {}],
  ];
  let pages = 0;
  for (const [method, path, headers] of routes) {
    const answer = await send(host, method, path, headers);
    assert.equal(answer.headers["x-frame-options"], "SAMEORIGIN", `${method} ${path} (${answer.status}) can be framed by another site`);
    if (String(answer.headers["content-type"] ?? "").startsWith("text/html")) {
      pages++;
      const policy = String(answer.headers["content-security-policy"] ?? "");
      assert.ok(policy.length > 0, `${method} ${path} (${answer.status}): every HTML response must carry a Content-Security-Policy header`);
      assert.match(policy, /(?:^|;\s*)frame-ancestors 'self'(?:;|$)/, `${method} ${path}: the page's policy lets another site frame it`);
      // FRAME-WEBKIT-01: WebKit does not match 'self' inside a sandboxed srcdoc plugin frame, so the page also names its own origin.
      if (policy.includes("script-src 'self'") && !headers.host) {
        const images = policy.split(";").map(part => part.trim()).find(part => part.startsWith("img-src "));
        assert.ok(images, "the workbench page declares its image policy");
        const sources = images.split(/\s+/).slice(1);
        assert.ok(sources.includes("https://*.googleusercontent.com"));
        assert.ok(sources.includes("https://avatars.githubusercontent.com"));
        const allowed = new Set(["'self'", "data:", "blob:", `http://127.0.0.1:${host.port}`, "https://*.googleusercontent.com", "https://avatars.githubusercontent.com"]);
        assert.ok(sources.every(source => allowed.has(source)), "image policy must reject arbitrary external origins, wildcard schemes and data-exfiltration hosts");
        const origin = `http://127.0.0.1:${host.port}`.replaceAll(".", "\\.");
        assert.match(policy, new RegExp(`script-src 'self' ${origin}`), `${method} ${path}: plugin frame scripts stay blocked in WebKit`);
        assert.match(policy, new RegExp(`style-src 'self' ${origin}`), `${method} ${path}: plugin frame styles stay blocked in WebKit`);
        assert.match(policy, new RegExp(`font-src 'self' ${origin}`), `${method} ${path}: plugin frame fonts stay blocked in WebKit`);
      }
    }
  }
  // Account entry belongs to the installation owner; the selected business core does not manufacture account responses.
  const installation=await startHost(t,{},createMolisWorkWebServer);
  const account = await send(installation, "GET", "/api/personal/status");
  assert.equal(account.headers["x-frame-options"], "DENY", "account responses retain their stricter no-framing policy");
  const accountEntryHtml = await send(installation, "GET", "/", { "sec-fetch-site": "cross-site", "sec-fetch-dest": "document" });
  assert.equal(accountEntryHtml.status, 200);
  assert.equal(accountEntryHtml.headers["x-frame-options"], "DENY");
  assert.match(String(accountEntryHtml.headers["content-security-policy"] ?? ""), /(?:^|;\s*)frame-ancestors 'none'(?:;|$)/, "space-web-server HTML responses carry strict CSP");
  assert.ok(pages >= 3, `the sweep looked at pages with a policy (${pages})`);
});

test("S-21 F-hc-03 installed plugin hosting page route serves strict Content-Security-Policy", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Installed Plugin CSP");
  const publisher = packageAuthor();
  const person: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id: project.project_id,
    permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: "management", conversation_ref: "cli:csp", message_ref: "install" },
  };
  const client = f.host.actionClient(project.reference);
  const preview = await client.invoke(person, pluginInstallActions.preview, { bundle: codeBundle(publisher, (files, manifest) => {
    withStage(files, manifest); files[PLUGIN_PACKAGE_FILES.client] = NOTES_CLIENT;
  }) }) as { preview_id: string };
  await client.invoke(person, pluginInstallActions.confirm, { preview_id: preview.preview_id, consent: true });
  const response = await f.request(`/projects/${project.project_id}/plugins/${PACKAGE_PLUGIN_ID}?frame=workbench`);
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/u);
  assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("content-security-policy") ?? "", /(?:^|;\s*)frame-ancestors 'self'(?:;|$)/, "installed plugin hosting page carries frame-ancestors 'self' CSP");
});

test("F-hc2-01 malformed request URLs return 400 and never crash single-Home or installation web servers", { timeout: 60_000 }, async t => {
  const rawRequest = (port: number, payload: string): Promise<string> => new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const chunks: Buffer[] = [];
    socket.on("data", chunk => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.write(payload);
  });

  for (const [label, host] of [
    ["single-home web-server", await startHost(t)],
    ["installation space-web-server", await startHost(t, {}, createMolisWorkWebServer)],
  ] as const) {
    // Listening precedes catalog readiness. Establish a healthy baseline before the exercise.
    // The health check afterwards must still pass on its first request.
    let initial = await send(host, "GET", "/health");
    while (initial.status === 503 && !t.signal.aborted) {
      assert.equal(JSON.parse(initial.body).status, "starting", label);
      await new Promise(resolve => setTimeout(resolve, 25));
      initial = await send(host, "GET", "/health");
    }
    assert.equal(initial.status, 200, `${label}: host is ready before the exercise`);
    for (const target of ["//[", "//[::1", "http://[", "http://127.0.0.1:99999/x"]) {
      const response = await rawRequest(host.port, `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${host.port}\r\nConnection: close\r\n\r\n`);
      assert.match(response, /^HTTP\/1\.1 400 /u, `${label} ${target}: returns HTTP 400 instead of crashing`);
    }
    const upgradeResponse = await rawRequest(
      host.port,
      `GET //[::1 HTTP/1.1\r\nHost: 127.0.0.1:${host.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
    assert.ok(upgradeResponse.length === 0 || /^HTTP\/1\.1 (?:400|403) /u.test(upgradeResponse), `${label}: malformed upgrade does not crash host`);
    const health = await send(host, "GET", "/health");
    assert.equal(health.status, 200, `${label}: host remains healthy after malformed URL requests`);
  }
});

// ---- P0-04 / P0-05 / P0-06 (F-wb-01, F-wb-02, F-wb2-01) --------------------------------------------------------

test("P0-04 F-wb-01 inline script JSON in Home plugin pages and side views escapes </script> payloads", () => {
  installHostUiText();
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const entry = PAGE_REGISTRATIONS.find(candidate => candidate.manifest.plugin_uuid === builtinPluginUuid("todo"));
  assert.ok(entry, "todo is registered as a Home plugin");
  const xssName = "</script><script>window.__xss=1</script>&\u2028\u2029";
  const escapedName = "\\u003c/script\\u003e\\u003cscript\\u003ewindow.__xss=1\\u003c/script\\u003e\\u0026\\u2028\\u2029";
  const xssProjectId = "p</script><script>window.__xss=2</script>";
  const escapedProjectId = "p\\u003c/script\\u003e\\u003cscript\\u003ewindow.__xss=2\\u003c/script\\u003e";

  const { homeHtml, homeSideHtml, sideHtml } = runWithLocale("zh", () => ({
    homeHtml: renderHomePluginPage(entry, "<section data-work-surface></section>", null, TOKEN, { readText, htmlLang }, false, undefined, {
      project_id: "proj-xss",
      display_name: xssName,
    }),
    homeSideHtml: renderHomePluginPage(entry, "<section data-work-surface></section>", null, TOKEN, { readText, htmlLang }, false, "side", {
      project_id: "proj-xss",
      display_name: xssName,
    }),
    sideHtml: renderer.renderSideViewDocument({
      projectPluginId: builtinPluginUuid("lingguang"),
      viewId: "side",
      projectId: xssProjectId,
      routePrefix: `/projects/${xssProjectId}`,
      enabled: [builtinPluginUuid("lingguang")], directory: pagePluginDirectory(),
      resolve: view => ({ projection: "/projects/p1/plugins/" + view.plugin_id + "?side=side",
        mount: { contribution_id: view.contribution_id, surface: "side", target_slot_id: "workbench.side" } }),
      controlToken: TOKEN,
    }),
  }));

  for (const [label, html] of [["home plugin page", homeHtml], ["home plugin side view", homeSideHtml]] as const) {
    assert.equal(html.includes("</script><script>window.__xss=1"), false, `${label}: raw </script> breakout must not appear`);
    assert.equal(html.includes("window.__xss=1</script>"), false, `${label}: raw injected script closing tag must not appear`);
    assert.equal(html.includes(escapedName), true, `${label}: project display_name is safely escaped inside inline script JSON`);
  }
  assert.ok(sideHtml, "side view document rendered");
  assert.equal(sideHtml.includes("</script><script>window.__xss=2"), false, "side view: raw </script> breakout must not appear");
  assert.equal(sideHtml.includes(escapedProjectId), true, "side view: projectId and routePrefix are safely escaped inside inline script JSON");
});

test("P0-05 F-wb-02 settings page escapes third-party manifest.name in <title> and section attributes", () => {
  installHostUiText();
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const webService = {
    provider: "macos-launchagent" as const,
    state: "absent" as const,
    supported: true,
    owned: false,
    running: false,
    label: "Web",
    plist_path: "",
    command: [] as string[],
    stdout_log: "",
    stderr_log: "",
    message: "",
  };
  const diagnostics = {
    home_directory: "/tmp",
    installation_state: "ready" as const,
    version: "0.2.0",
    release_directory: "/tmp",
    project_count: 1,
    launchers: [],
  };
  const maliciousName = "</title><script>window.__xss=1</script>";
  const maliciousSection = '83deed22-88ca-4d9f-85c4-c45fe10d7668" onmouseover="window.__xss=2"><script>window.__xss=3</script>';

  const pluginSettingsHtml = runWithLocale("zh", () => renderer.renderMolisWorkSettings({
    section: "83deed22-88ca-4d9f-85c4-c45fe10d7668",
    dynamic_plugin_settings: [{ section_id: "83deed22-88ca-4d9f-85c4-c45fe10d7668", plugin_id: "83deed22-88ca-4d9f-85c4-c45fe10d7668", label: maliciousName }],
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
  }, TOKEN));
  assert.equal(pluginSettingsHtml.includes("</title><script>window.__xss=1</script>"), false, "/settings/<plugin_id> must not emit raw </title><script>");
  assert.match(pluginSettingsHtml, /<title>&lt;\/title&gt;&lt;script&gt;window\.__xss=1&lt;\/script&gt; · /u, "third-party manifest.name is HTML-escaped inside <title>");

  const rawSectionHtml = runWithLocale("zh", () => renderer.renderMolisWorkSettings({
    section: maliciousSection,
    runtimes: [],
    projects: [],
    web_service: webService,
    diagnostics,
  }, TOKEN));
  assert.equal(rawSectionHtml.includes("<script>window.__xss=3</script>"), false, "view.section must not inject raw <script>");
  assert.equal(rawSectionHtml.includes('onmouseover="window.__xss=2"'), false, "view.section must not break out of data-settings-section attribute");
  assert.ok(
    rawSectionHtml.includes('data-settings-section="83deed22-88ca-4d9f-85c4-c45fe10d7668&quot; onmouseover=&quot;window.__xss=2&quot;&gt;&lt;script&gt;window.__xss=3&lt;/script&gt;"'),
    "view.section is HTML-escaped in data-settings-section",
  );
});

test("P0-06 F-wb2-01 /locale refuses iframe, object, embed and non-navigation Fetch Metadata without writing config/ui-locale.json", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  const blockedCases: Array<[string, Record<string, string>]> = [
    ["same-origin iframe navigation (<meta refresh>)", { "sec-fetch-site": "same-origin", "sec-fetch-dest": "iframe", "sec-fetch-mode": "navigate" }],
    ["same-origin object load", { "sec-fetch-site": "same-origin", "sec-fetch-dest": "object", "sec-fetch-mode": "navigate" }],
    ["same-origin embed load", { "sec-fetch-site": "same-origin", "sec-fetch-dest": "embed", "sec-fetch-mode": "navigate" }],
    ["same-origin fetch (empty/cors)", { "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" }],
    ["non-navigation mode on document dest", { "sec-fetch-site": "same-origin", "sec-fetch-dest": "document", "sec-fetch-mode": "no-cors" }],
    ["plugin page header on /locale", { "sec-fetch-site": "same-origin", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", "x-molis-plugin-page": "page-1" }],
  ];
  for (const [what, headers] of blockedCases) {
    const answer = await send(host, "GET", "/locale?lang=en&next=%2Fhealth", headers);
    assert.equal(answer.status, 403, `${what}: /locale must be refused with 403`);
    assertRefusedBody(answer, what);
    assert.equal(answer.headers["set-cookie"], undefined, `${what}: refused /locale must not emit Set-Cookie`);
    assert.equal(readUiLocale(host.home), null, `${what}: refused /locale must not write remembered locale`);
    assert.equal(existsSync(join(host.home, UI_LOCALE_RELATIVE_PATH)), false, `${what}: config/ui-locale.json must not exist`);
  }

  // Control: legitimate top-level same-origin document navigation still switches and remembers locale.
  const topLevel = await send(host, "GET", "/locale?lang=en&next=%2F", {
    "sec-fetch-site": "same-origin",
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
  });
  assert.equal(topLevel.status, 302, "legitimate top-level navigation to /locale succeeds");
  assert.equal(readUiLocale(host.home), "en", "legitimate top-level navigation persists remembered locale");

  // Subsequent iframe request cannot overwrite the persisted locale.
  const afterIframe = await send(host, "GET", "/locale?lang=zh&next=%2F", {
    "sec-fetch-site": "same-origin",
    "sec-fetch-dest": "iframe",
    "sec-fetch-mode": "navigate",
  });
  assert.equal(afterIframe.status, 403, "subsequent iframe /locale attempt is refused");
  assert.equal(readUiLocale(host.home), "en", "persisted locale remains untouched after refused iframe attempt");
});

test("P0-06 F-wb2-01 print document sanitizer strips <meta http-equiv=refresh> and embedding tags and destroys navigated frames", () => {
  const bundle = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/links.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "Files",
    platform: "browser",
    target: "es2022",
  }).outputFiles[0]!.text;

  const createdFrames: Array<{
    attrs: Record<string, string>;
    style: { cssText: string };
    srcdoc: string;
    isConnected: boolean;
    removed: boolean;
    onload: (() => void) | null;
    contentWindow: { location: { href: string }; printCalls: number; focusCalls: number; addEventListener(): void; removeEventListener(): void; focus(): void; print(): void };
    setAttribute(name: string, value: string): void;
    remove(): void;
  }> = [];

  const context = vm.createContext({
    URL,
    Blob,
    setTimeout,
    clearTimeout,
    window: { addEventListener() {}, removeEventListener() {} },
    document: {
      createElement(tag: string) {
        assert.equal(tag, "iframe");
        const contentWindow = {
          location: { href: "about:srcdoc" },
          printCalls: 0,
          focusCalls: 0,
          addEventListener() {},
          removeEventListener() {},
          focus() { this.focusCalls += 1; },
          print() { this.printCalls += 1; },
        };
        const frame = {
          attrs: {} as Record<string, string>,
          style: { cssText: "" },
          srcdoc: "",
          isConnected: true,
          removed: false,
          onload: null as (() => void) | null,
          contentWindow,
          setAttribute(name: string, value: string) { this.attrs[name] = value; },
          remove() { this.removed = true; this.isConnected = false; },
        };
        createdFrames.push(frame);
        return frame;
      },
      body: { append() {} },
    },
  });
  vm.runInContext(bundle, context);
  const files = vm.runInContext("Files", context) as {
    PRINT_DOCUMENT_CSP: string;
    sanitizePrintHtml(html: string): string;
    printPageDocument(html: string, scope: { assertCurrent(): void; own(fn: () => void): void }): void;
  };

  const maliciousPrintHtml = `<h1>Invoice</h1>
    <meta http-equiv="refresh" content="0;url=/locale?lang=en&next=/health">
    <META HTTP-EQUIV="Refresh" CONTENT="0; URL=/locale?lang=ja">
    <base href="http://127.0.0.1:4173/">
    <iframe src="/locale?lang=en"></iframe>
    <object data="/locale?lang=en"></object>
    <embed src="/locale?lang=en">
    <noscript><meta http-equiv="refresh" content="0;url=/locale?lang=en"></noscript>
    <template><meta http-equiv="refresh" content="0;url=/locale?lang=en"></template>
    <script>window.__xss=1</script>
    <p onclick="evil()">Printable content</p>`;

  const sanitized = files.sanitizePrintHtml(maliciousPrintHtml);
  assert.ok(sanitized.includes(files.PRINT_DOCUMENT_CSP), "sanitized print HTML carries the restrictive CSP");
  assert.ok(files.PRINT_DOCUMENT_CSP.includes("navigate-to 'none'"), "CSP blocks navigation");
  assert.ok(files.PRINT_DOCUMENT_CSP.includes("base-uri 'none'"), "CSP blocks base URI override");
  assert.ok(sanitized.includes("Invoice") && sanitized.includes("Printable content"), "legitimate printable text is retained");
  assert.doesNotMatch(sanitized, /http-equiv\s*=\s*["']?refresh/iu, "meta refresh is stripped");
  assert.equal(sanitized.includes("/locale"), false, "no /locale refresh target survives sanitization");
  assert.doesNotMatch(sanitized, /<(?:base|iframe|object|embed|script|noscript|template)\b/iu, "embedding and scripting tags are stripped");
  assert.doesNotMatch(sanitized, /\bonclick\s*=/iu, "inline event handlers are stripped");

  const cleanups: Array<() => void> = [];
  const scope = { assertCurrent() {}, own(fn: () => void) { cleanups.push(fn); } };
  files.printPageDocument(maliciousPrintHtml, scope);
  assert.equal(createdFrames.length, 1);
  const frame = createdFrames[0]!;
  assert.equal(frame.attrs.sandbox, "allow-same-origin allow-modals");
  assert.equal(frame.attrs.referrerpolicy, "no-referrer");
  assert.equal(frame.srcdoc, sanitized);

  // First load on about:srcdoc prints; a second load event (unexpected navigation) immediately destroys the frame.
  frame.onload?.();
  assert.equal(frame.contentWindow.printCalls, 1);
  assert.equal(frame.removed, false);
  frame.onload?.();
  assert.equal(frame.removed, true, "second load event immediately tears down print frame");

  // Navigating away before first load is also rejected without printing.
  files.printPageDocument("<p>Safe</p>", scope);
  const navigated = createdFrames[1]!;
  navigated.contentWindow.location.href = "http://127.0.0.1:4173/locale?lang=en";
  navigated.onload?.();
  assert.equal(navigated.contentWindow.printCalls, 0, "navigated print frame must not call print()");
  assert.equal(navigated.removed, true, "navigated print frame is immediately destroyed");
  for (const cleanup of cleanups) cleanup();
});
