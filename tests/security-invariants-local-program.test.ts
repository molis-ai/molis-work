// C-09: stopping a local program the Host started stops what that program started too: Git and gh, the read-only commands of outside
// sessions, the Codex app server, language servers, and the npm that installs one. Local MCP servers already did. A grandchild
// that outlives a cancelled run keeps working on the person's files, and one that holds the output pipe kept the Host waiting for it.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { spawn } from "node:child_process";
import { access, chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endProgram, ProgramStopped, runProgram, signalProgram, startProgram } from "@molis-ai/molis-work-host-base";
import { PROGRAM_STOP_GRACE_MS, programRunning } from "@molis-ai/molis-work-host-base/testing";
import { spawnVcsProcess } from "@molis-ai/molis-work-app-local-host/testing";
import { connectLanguageServer } from "@molis-ai/molis-work-service-code-intelligence";
import { ensureTool } from "@molis-ai/molis-work-service-code-intelligence/testing";

const posix = { skip: process.platform === "win32" ? "process groups are POSIX" : false, timeout: 30_000 };
const env = { PATH: "/usr/bin:/bin" };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Linux lists an ended orphan until init collects it, so a process the Host stopped may still be there for a moment. */
async function gone(pid: number): Promise<boolean> {
  for (const deadline = Date.now() + 5_000; alive(pid); await new Promise(resolve => setTimeout(resolve, 20))) if (Date.now() > deadline) return false;
  return true;
}

/** A program that starts a grandchild, which ignores a hang-up and holds the output, writes its pid and waits for it. */
async function nested(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "local-program-"))), pidFile = join(dir, "grandchild");
  let pid = 0;
  t.after(async () => { if (pid && alive(pid)) process.kill(pid, "SIGKILL"); await rm(dir, { recursive: true, force: true }); });
  const script = `sleep 60 & echo $! > ${pidFile}; wait`;
  return {
    dir, script,
    async started(): Promise<number> {
      for (;;) {
        pid = Number(await readFile(pidFile, "utf8").catch(() => ""));
        if (pid) return pid;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    },
  };
}

test("C-09 a cancelled run ends what the program started and is answered at once", posix, async t => {
  const n = await nested(t), stop = new AbortController();
  const run = runProgram({ program: "/bin/sh", argv: ["-c", n.script], cwd: n.dir, env, output_limit: 1024, signal: stop.signal });
  const pid = await n.started(), from = Date.now();
  stop.abort();
  await assert.rejects(run, (error: unknown) => error instanceof ProgramStopped && error.reason === "cancelled");
  assert.ok(Date.now() - from < 5_000, "the grandchild holding the output does not keep the Host waiting");
  assert.ok(await gone(pid));
});

test("C-09 cancelling a version-control run ends what git started", posix, async t => {
  const n = await nested(t), stop = new AbortController();
  const run = spawnVcsProcess({ program: "/bin/sh" as never, argv: ["-c", n.script], cwd: n.dir, env, signal: stop.signal, purpose: "run" });
  const pid = await n.started(), from = Date.now();
  stop.abort();
  await assert.rejects(run, { code: "vcs.cancelled" });
  assert.ok(Date.now() - from < 5_000);
  assert.ok(await gone(pid));
});

test("a program that ignores SIGTERM is killed after its grace, with what it started", posix, async t => {
  const n = await nested(t);
  const child = startProgram("/bin/sh", ["-c", `trap '' TERM; ${n.script}; wait`], { cwd: n.dir, env, stdio: "ignore" });
  const pid = await n.started();
  await endProgram(child, 300);
  assert.deepEqual([await gone(child.pid!), await gone(pid)], [true, true]);
});

test("a run that ends by itself keeps its answer, its exit code and its input; one byte past the limit stops it", posix, async () => {
  const run = (script: string, output_limit: number, stdin?: string) => runProgram({ program: "/bin/sh", argv: ["-c", script], cwd: tmpdir(), env, output_limit, ...(stdin === undefined ? {} : { stdin }) });
  const answered = await run("cat; echo wrong >&2; exit 3", 64, "in");
  assert.deepEqual([answered.exit_code, answered.stdout.toString(), answered.stderr.toString()], [3, "in", "wrong\n"]);
  await assert.rejects(run("printf 12345", 4), (error: unknown) => error instanceof ProgramStopped && error.reason === "output_limit");
  await assert.rejects(runProgram({ program: "/no/such/program", argv: [], cwd: tmpdir(), env, output_limit: 1 }), { code: "ENOENT" });
});

test("C-09 a language server that will not leave is ended with its helpers", posix, async t => {
  const n = await nested(t);
  const child = startProgram("/bin/sh", ["-c", n.script], { cwd: n.dir, env, stdio: ["pipe", "pipe", "pipe"] });
  const client = connectLanguageServer(child), pid = await n.started();
  await client.close();
  assert.ok(await gone(pid));
});

test("C-09 stopping a tool install ends npm's own workers", posix, async t => {
  const n = await nested(t), npm = join(n.dir, "npm"), stop = new AbortController();
  await writeFile(npm, `#!/bin/sh\n${n.script}\n`);
  await chmod(npm, 0o755);
  const install = ensureTool({ package: "fake-lsp", version: "1.2.3", bin: "fake-lsp" },
    { findProgram: name => name === "npm" ? npm : null, toolsRoot: join(n.dir, "tools"), allow: () => true, signal: stop.signal });
  const pid = await n.started();
  const stopped = new Error("stopped by the person");
  stop.abort(stopped);
  await assert.rejects(install, error => error === stopped);
  assert.ok(await gone(pid));
});

test("C-09 P2-1c(a) runProgram rejects a pre-aborted signal before spawning any process", posix, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "local-program-preabort-")));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const marker = join(dir, "spawned");
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(
    runProgram({ program: "/bin/sh", argv: ["-c", `echo ran > ${marker}`], cwd: dir, env, output_limit: 1024, signal: stop.signal }),
    (error: unknown) => error instanceof ProgramStopped && error.reason === "cancelled",
  );
  // Also prove spawn is never attempted by passing a missing executable: pre-abort returns ProgramStopped, not ENOENT.
  await assert.rejects(
    runProgram({ program: "/no/such/program", argv: [], cwd: dir, env, output_limit: 1024, signal: stop.signal }),
    (error: unknown) => error instanceof ProgramStopped && error.reason === "cancelled",
  );
  await assert.rejects(access(marker), { code: "ENOENT" });
});

test("C-09 P2-1c(b) runProgram awaits endProgram before settling on close when a grandchild ignores SIGTERM after closing stdio", posix, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "local-program-grace-"))), pidFile = join(dir, "grandchild");
  let pid = 0;
  t.after(async () => { if (pid && alive(pid)) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } await rm(dir, { recursive: true, force: true }); });
  // Direct child dies immediately on SIGTERM (closing pipes so `close` fires at once), while grandchild ignores SIGTERM with closed stdio.
  // The grandchild writes its own pid after `trap`: once the pid is there, SIGTERM is already ignored (`echo $!` outside could come first).
  const script = `/bin/sh -c 'trap "" TERM; echo $$ > ${pidFile}; exec sleep 60' </dev/null >/dev/null 2>&1 & sleep 60`;
  const stop = new AbortController();
  const run = runProgram({ program: "/bin/sh", argv: ["-c", script], cwd: dir, env, output_limit: 1024, signal: stop.signal });
  for (;;) {
    pid = Number(await readFile(pidFile, "utf8").catch(() => ""));
    if (pid) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const from = Date.now();
  stop.abort();
  await assert.rejects(run, (error: unknown) => error instanceof ProgramStopped && error.reason === "cancelled");
  assert.ok(Date.now() - from >= PROGRAM_STOP_GRACE_MS - 100, "runProgram waited for endProgram grace before settling");
  assert.ok(await gone(pid), "stubborn grandchild was killed before runProgram settled");
});

test("C-09 P2-1c(c) drained dead ChildProcess handle never probes or signals a recycled PID", posix, async t => {
  const dead = startProgram("/bin/sh", ["-c", "exit 0"], { cwd: tmpdir(), env, stdio: "ignore" });
  await new Promise<void>(resolve => dead.once("close", () => resolve()));
  assert.equal(programRunning(dead), false, "dead child with empty group is drained");

  const bystander = startProgram("/bin/sh", ["-c", "sleep 60"], { cwd: tmpdir(), env, stdio: "ignore" });
  t.after(async () => { await endProgram(bystander, 100); });
  assert.ok(bystander.pid !== undefined);
  assert.equal(programRunning(bystander), true);

  // Simulate OS PID reuse by assigning the live bystander's PID onto the already-drained handle.
  Object.defineProperty(dead, "pid", { value: bystander.pid, configurable: true });
  assert.equal(programRunning(dead), false, "drained handle must stay false even when its PID is reused");
  signalProgram(dead, "SIGKILL");
  await endProgram(dead, 100);
  assert.equal(programRunning(bystander), true, "unrelated process group with recycled PID must remain alive");
  assert.equal(alive(bystander.pid!), true);

  await endProgram(bystander, 100);
  assert.ok(await gone(bystander.pid!));
});

test("C-09 what the Host started ends with it when the Host itself is killed and has no moment to stop anything", posix, async t => {
  const n = await nested(t), file = join(n.dir, "host.mjs"), run = { program: "/bin/sh", argv: ["-c", n.script], cwd: n.dir, env, output_limit: 1_000 };
  await writeFile(file, `
    const { MolisWorkLocalHost } = await import(${JSON.stringify(import.meta.resolve("@molis-ai/molis-work-app-local-host"))});
    const { runProgram } = await import(${JSON.stringify(import.meta.resolve("@molis-ai/molis-work-host-base"))});
    new MolisWorkLocalHost();
    await runProgram({ ...${JSON.stringify(run)}, argv: ["-c", "exit 0"] });
    void runProgram(${JSON.stringify(run)}).catch(() => undefined);
    setInterval(() => undefined, 1_000);
  `);
  const host = spawn(process.execPath, [file], { stdio: "ignore" });
  t.after(() => { host.kill("SIGKILL"); });
  const pid = await n.started();
  host.kill("SIGKILL");
  assert.deepEqual([await gone(host.pid!), await gone(pid)], [true, true]);
});
