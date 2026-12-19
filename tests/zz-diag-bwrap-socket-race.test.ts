// DIAGNOSTIC ONLY (never merged): why `external-mcp-actions.test.ts` sometimes fails on Linux CI with "MCP operation cancelled."
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const linux = process.platform === "linux";
const lines: string[] = [];
const log = (...a: unknown[]) => { const l = a.map(String).join(" "); lines.push(l); console.error(l); };
test.after(() => { assert.fail("DIAGNOSTIC SUMMARY\n" + lines.join("\n")); });
const sdk = realpathSync(join(import.meta.dirname, "../horizontal/agent-host/node_modules/@prologue/sdk"));

const listen = (path: string) => new Promise<Server>((resolve, reject) => { const s = createServer(); s.once("error", reject); s.listen(path, () => resolve(s)); });
const close = (s: Server) => new Promise<void>(resolve => s.close(() => resolve()));

async function runBwrap(launch: { executable: string; argv: string[]; seccomp: Buffer }) {
  const child = spawn(launch.executable, launch.argv, { stdio: ["ignore", "pipe", "pipe", "pipe"] });
  (child.stdio[3] as NodeJS.WritableStream).end(launch.seccomp);
  let stderr = "";
  child.stderr!.on("data", c => { stderr += c; });
  const code = await new Promise<number | null>(resolve => child.once("close", resolve));
  return { code, stderr: stderr.trim() };
}

test("A: the SDK's Linux launch masks a host socket by path; if that socket goes away before bwrap mounts, bwrap exits at once", { skip: !linux }, async () => {
  const { linuxLaunch } = await import(pathToFileURL(join(sdk, "dist/host/plugin/node-isolation-linux.js")).href);
  const root = mkdtempSync(join(tmpdir(), "diag-root-"));
  const store = mkdtempSync(join(tmpdir(), "diag-store-"));
  const other = mkdtempSync(join(tmpdir(), "diag-other-test-"));
  writeFileSync(join(root, "server.mjs"), "process.stdout.write('started\\n')");
  const server = await listen(join(other, "host.sock"));
  const launch = await linuxLaunch(root, root, store, { executable: process.execPath, argv: ["server.mjs"] }, new AbortController().signal);
  const at = launch.argv.indexOf(join(other, "host.sock"));
  log("DIAG-A mask args:", JSON.stringify(launch.argv.slice(at - 2, at + 1)));
  const alive = await runBwrap(launch);
  log("DIAG-A socket still there -> exit", alive.code, JSON.stringify(alive.stderr));
  await close(server); // another test closes its server: the socket file is unlinked
  const gone = await runBwrap(launch);
  log("DIAG-A socket gone -> exit", gone.code, JSON.stringify(gone.stderr));
  rmSync(other, { recursive: true, force: true });
  const dirGone = await runBwrap(launch);
  log("DIAG-A socket dir gone -> exit", dirGone.code, JSON.stringify(dirGone.stderr));
  assert.equal(alive.code, 0);
  assert.notEqual(gone.code, 0);
});

async function churn(stop: AbortSignal) {
  const base = mkdtempSync(join(tmpdir(), "diag-churn-"));
  let n = 0;
  const lane = async () => {
    while (!stop.aborted) {
      const dir = join(base, `d${n++}`);
      mkdirSync(dir);
      const s = await listen(join(dir, "s.sock"));
      await new Promise(r => setTimeout(r, 2));
      await close(s);
      rmSync(dir, { recursive: true, force: true });
    }
  };
  await Promise.all(Array.from({ length: 8 }, lane));
  rmSync(base, { recursive: true, force: true });
  return n;
}

async function runRealTest() {
  const child = spawn(process.execPath, ["scripts/run-tests.mjs", "tests/external-mcp-actions.test.ts", "--test-name-pattern=one directory action"],
    { cwd: join(import.meta.dirname, ".."), env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout!.on("data", c => { out += c; });
  child.stderr!.on("data", c => { out += c; });
  const status = await new Promise<number | null>(resolve => child.once("close", resolve));
  return { ok: status === 0, cancelled: out.includes("MCP operation cancelled"), tail: out.split("\n").filter(l => /✖|Error|cancelled|code:/.test(l)).slice(0, 8).join("\n") };
}

for (const withChurn of [false, true]) {
  test(`B: the real test, 6 runs, ${withChurn ? "WITH" : "without"} other processes creating and removing Unix sockets`, { skip: !linux, timeout: 900_000 }, async () => {
    const stop = new AbortController();
    const churning = withChurn ? churn(stop.signal) : Promise.resolve(0);
    const results = [];
    for (let i = 0; i < 6; i++) {
      const r = await runRealTest();
      results.push(r);
      log(`DIAG-B churn=${withChurn} run ${i + 1}: ${r.ok ? "pass" : "FAIL"}${r.cancelled ? " (MCP operation cancelled)" : ""}`);
      if (!r.ok) log(r.tail);
      await new Promise(r => setImmediate(r));
    }
    stop.abort();
    log(`DIAG-B churn=${withChurn}: ${results.filter(r => !r.ok).length}/6 failed, sockets churned: ${await churning}`);
  });
}
