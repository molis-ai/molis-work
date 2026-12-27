import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createConnection, createServer, type Server } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HOME_CREDENTIAL_PATHS, installationCredentialFolders } from "@molis-ai/molis-work-app-local-host/testing";
import { openCommandBoundary } from "@molis-ai/molis-work-service-agent-host/testing";

// 65-0 (D-28, C-06): real commands, run through the very parameters the Agent Host gives the Node Host (`commandBoundary`), stay
// inside the system sandbox: macOS Seatbelt here, Linux Bubblewrap in CI. Each case asserts the refusal itself: what was not written,
// read or reached. Linux without Bubblewrap outside CI reports no sandbox and is skipped; everywhere else a missing sandbox fails.
const platformHasSandbox = process.platform === "darwin" || (process.platform === "linux" && Boolean(process.env.CI));
const SECRET = "molis-65-0-secret";

async function boundary(t: test.TestContext, options?: Parameters<typeof openCommandBoundary>[1]) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "command-sandbox-")));
  const project = join(scratch, "project"), outside = join(scratch, "outside"), store = join(scratch, "store");
  for (const dir of [project, outside, store]) mkdirSync(dir);
  const { host, runtime } = await openCommandBoundary(store, options);
  t.after(async () => { await runtime.shutdown(); rmSync(scratch, { recursive: true, force: true }); });
  assert.equal(runtime.capabilities.sandbox, "present", "this platform's system sandbox must be working");
  const root = await runtime.workspace.authorize({ path: project });
  // Every case must actually run: a Host refusal before dispatch would make a "nothing was reached" assertion pass for nothing.
  const run = async (executable: string, argv: readonly string[], extra: { grants?: { network: true } } = {}) => {
    const receipt = await host.runCommand({ rootRef: root.ref, cwd: ".", executable, argv: [...argv], envAllowlist: ["PATH", "HOME"], timeoutMs: 20_000, ...extra });
    assert.equal(typeof receipt.exitCode, "number", `${executable} ran to an exit code`);
    return { exitCode: receipt.exitCode, stdout: receipt.stdout };
  };
  return { project, outside, store, run };
}

/** A listener on this machine that counts who reached it; a command that reaches it has escaped. */
async function listener(t: test.TestContext) {
  let reached = 0;
  const server: Server = createServer(socket => { reached += 1; socket.end("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return { port: (server.address() as { port: number }).port, reached: () => reached };
}

test("a sandboxed command writes its workspace, and nothing outside it or in the Host's store", { skip: !platformHasSandbox && "no system sandbox on this platform" }, async t => {
  const { project, outside, store, run } = await boundary(t);
  const write = (path: string) => ["-e", `require('node:fs').writeFileSync(${JSON.stringify(path)}, 'x')`];
  assert.equal((await run("node", write("inside.txt"))).exitCode, 0);
  assert.ok(existsSync(join(project, "inside.txt")));
  for (const target of [join(outside, "escaped.txt"), join(store, "planted.txt")]) {
    assert.notEqual((await run("node", write(target))).exitCode, 0, target);
    assert.equal(existsSync(target), false, `${target} must not be written`);
  }
});

test("a sandboxed command reads ordinary files but never the Host's store or a real .env", { skip: !platformHasSandbox && "no system sandbox on this platform" }, async t => {
  const { project, store, run } = await boundary(t);
  writeFileSync(join(store, "token.txt"), SECRET);
  writeFileSync(join(project, ".env"), `KEY=${SECRET}\n`);
  writeFileSync(join(project, "notes.md"), "ordinary");
  const read = (path: string) => ["-e", `try { process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(path)}, 'utf8')) } catch {}`];
  assert.equal((await run("node", read("notes.md"))).stdout, "ordinary");
  for (const target of [join(store, "token.txt"), ".env"]) {
    assert.equal((await run("node", read(target))).stdout.includes(SECRET), false, `${target} must not be readable`);
  }
});

test("a sandboxed command has no network unless it names it, and then reaches only package sources through the relay", { skip: !platformHasSandbox && "no system sandbox on this platform" }, async t => {
  const { run } = await boundary(t);
  const local = await listener(t);
  const connect = ["-e", `const s = require('node:net').connect(${local.port}, '127.0.0.1'); s.on('connect', () => { process.stdout.write('reached'); s.end(); }); s.on('error', () => process.exit(3));`];
  assert.equal((await run("node", connect)).stdout, "", "no network by default");
  const network = { grants: { network: true } as const };
  // Named network goes through the Host's CONNECT relay: a direct connection still fails, the relay refuses a loopback target and
  // any host that is not a package source, and nothing reaches this machine's listener.
  assert.equal((await run("node", connect, network)).stdout, "", "a direct connection bypassing the relay");
  assert.notEqual((await run("curl", ["-sS", "-f", "-m", "8", "-o", "/dev/null", `http://127.0.0.1:${local.port}/`], network)).exitCode, 0, "loopback through the relay");
  assert.notEqual((await run("curl", ["-sS", "-f", "-m", "8", "-o", "/dev/null", "https://example.com/"], network)).exitCode, 0, "a host that is not a package source");
  assert.equal(local.reached(), 0, "nothing reached this machine's listener");
});

test("with local ports open a command serves them and still reaches nothing outside; closed, it cannot use this computer's", { skip: !platformHasSandbox && "no system sandbox on this platform" }, async t => {
  let open = true;
  const { run } = await boundary(t, { commandLocalPorts: () => open }), local = await listener(t);
  const serve = ["-e", `const http = require('node:http'); const s = http.createServer((q, r) => r.end('served'));
    s.on('error', e => { process.stdout.write(e.code); });
    s.listen(0, '127.0.0.1', () => http.get({ port: s.address().port }, r => { r.setEncoding('utf8').on('data', d => process.stdout.write(d)); r.on('end', () => s.close()); }));`];
  const connect = (port: number, host: string) => ["-e", `const s = require('node:net').connect(${port}, '${host}'); s.on('connect', () => { process.stdout.write('reached'); s.destroy(); }); s.on('error', () => process.stdout.write('refused')); setTimeout(() => process.exit(0), 3000).unref();`];
  assert.equal((await run("node", serve)).stdout, "served");
  assert.equal((await run("node", connect(443, "192.0.2.1"))).stdout, "refused", "an address outside this computer");
  open = false;
  assert.equal((await run("node", connect(local.port, "127.0.0.1"))).stdout, "refused");
  assert.equal(local.reached(), 0);
  // Linux gives every command a loopback of its own, which is no port of this computer's.
  assert.equal((await run("node", serve)).stdout, process.platform === "darwin" ? "EPERM" : "served");
});

test("no command reads a key, token or sign-in of any Home here, so it cannot call the local service as the person (C-02)", { skip: !platformHasSandbox && "no system sandbox on this platform" }, async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "command-home-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const id = (letter: string) => `space_${letter.repeat(64)}`, account = join(base, "spaces", id("a")), team = join(base, "teams", id("a"), id("b"));
  const files = [base, account, team].flatMap(home => HOME_CREDENTIAL_PATHS.map(path => join(home, path === "browser/profile" ? "browser/profile/Cookies" : path)));
  for (const file of [...files, join(base, "outputs/report.md")]) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, SECRET); }
  // Any of the three Homes' Agent Hosts covers all of them.
  for (const home of [base, account, team]) assert.deepEqual(installationCredentialFolders(home).sort(), installationCredentialFolders(base).sort());
  const { run } = await boundary(t, { privatePaths: () => installationCredentialFolders(account) });
  const read = (path: string) => ["-e", `try { process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(path)}, 'utf8')) } catch {}`];
  assert.equal((await run("node", read(join(base, "outputs/report.md")))).stdout, SECRET, "the rest of the Home is read as before");
  const readable: string[] = [];
  for (const file of files) if ((await run("node", read(file))).stdout) readable.push(file);
  assert.deepEqual(readable, []);
});

test("helper sockets that close while the sandbox starts do not fail the command, and one that stays is still out of reach (C-02)", { skip: !platformHasSandbox ? "no system sandbox on this platform" : process.platform !== "linux" && "only Linux hides each socket by its path" }, async t => {
  const listen = async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "molis-computer-")));
    let reached = 0;
    const server = createServer(socket => { reached += 1; socket.destroy(); });
    await new Promise<void>(resolve => server.listen(join(folder, "helper.sock"), resolve));
    t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(folder, { recursive: true, force: true }); });
    return { folder, reached: () => reached };
  };
  const staying = await listen(), closing: string[] = [];
  for (let index = 0; index < 10; index += 1) closing.push((await listen()).folder);
  // The fence runs before every launch, after its list was taken: ten launches in a row each lose one folder.
  let launches = 0;
  const { project, run } = await boundary(t, { beforeCommandDispatch: () => () => {
    const folder = closing[launches++];
    if (folder) rmSync(folder, { recursive: true });
  } });
  const connect = `require('node:fs').appendFileSync('runs', 'x');
    require('node:net').connect(${JSON.stringify(join(staying.folder, "helper.sock"))}).on('connect', () => { process.stdout.write('reached'); process.exit(); }).on('error', () => process.stdout.write('refused'));`;
  assert.deepEqual(await run("node", ["-e", connect]), { exitCode: 0, stdout: "refused" });
  // Each of the first ten lost a folder from its own list. Another program's socket closing meanwhile may add a launch of its own.
  assert.ok(launches >= 11, `launched ${launches} times`);
  assert.equal(readFileSync(join(project, "runs"), "utf8"), "x", "the command itself ran once");
  assert.equal(staying.reached(), 0);
  // Outside the sandbox the same socket answers, so it was the sandbox that refused the command.
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(join(staying.folder, "helper.sock"), () => { socket.destroy(); resolve(); }).on("error", reject);
  });
});

test("a command installs a package into its own workspace, and into no other", { skip: !platformHasSandbox && "no system sandbox on this platform" }, async t => {
  const { project, outside, run } = await boundary(t);
  mkdirSync(join(project, "package")); mkdirSync(join(outside, "node_modules"));
  writeFileSync(join(project, "package/package.json"), JSON.stringify({ name: "fixture-dependency", version: "1.0.0" }));
  writeFileSync(join(project, "package/index.js"), "module.exports = 'installed';");
  execFileSync("tar", ["-czf", "fixture.tgz", "package"], { cwd: project });
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }));
  const install = await run("npm", ["install", "--offline", "--no-audit", "--no-fund", "--cache", ".npm-cache", "./fixture.tgz"]);
  assert.equal(install.exitCode, 0, install.stdout);
  assert.equal(readFileSync(join(project, "node_modules/fixture-dependency/index.js"), "utf8"), "module.exports = 'installed';");
  assert.equal((await run("node", ["-p", "require('fixture-dependency')"])).stdout.trim(), "installed");
  assert.notEqual((await run("node", ["-e", `require('node:fs').writeFileSync(${JSON.stringify(join(outside, "node_modules/planted.js"))}, 'x')`])).exitCode, 0);
  // Reinstalling starts by deleting it.
  assert.equal((await run("rm", ["-rf", "node_modules"])).exitCode, 0);
  assert.equal(existsSync(join(project, "node_modules")), false);
});
