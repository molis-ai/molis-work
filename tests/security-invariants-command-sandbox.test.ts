import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type Server } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCommandBoundary } from "@molis-ai/molis-work-service-agent-host/testing";

// 65-0 (D-28, C-06): real commands, run through the very parameters the Agent Host gives the Node Host (`commandBoundary`), stay
// inside the system sandbox: macOS Seatbelt here, Linux Bubblewrap in CI. Each case asserts the refusal itself: what was not written,
// read or reached. Linux without Bubblewrap outside CI reports no sandbox and is skipped; everywhere else a missing sandbox fails.
const platformHasSandbox = process.platform === "darwin" || (process.platform === "linux" && Boolean(process.env.CI));
const SECRET = "molis-65-0-secret";

async function boundary(t: test.TestContext) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "command-sandbox-")));
  const project = join(scratch, "project"), outside = join(scratch, "outside"), store = join(scratch, "store");
  for (const dir of [project, outside, store]) mkdirSync(dir);
  const { host, runtime } = await openCommandBoundary(store);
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
