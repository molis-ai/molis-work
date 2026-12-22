// S-browser-connection (115-2): only the Host drives the side panel's browser. A command the AI runs may use this Mac's ports, and a DevTools port asks for no password.
import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BrowserHost } from "@molis-ai/molis-work-service-browser";
import { locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";

const chrome = locateTestChrome(), locate = () => chrome ? { path: chrome, name: "Chrome" } : null;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** The TCP ports a process and the processes it started listen on. */
function listening(pid: number): string[] {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map(row => row.trim().split(/\s+/u).map(Number));
  const family = new Set([pid]);
  for (let size = 0; size !== family.size;) { size = family.size; for (const [child, parent] of rows) if (family.has(parent!)) family.add(child!); }
  if (process.platform === "darwin") {
    // lsof ends with 1 when it found nothing, and also when one of the processes is gone by now: only what it printed counts.
    const found = spawnSync("lsof", ["-nP", "-a", "-p", [...family].join(), "-iTCP", "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" });
    if (found.error) throw found.error;
    return found.stdout.split("\n").filter(line => line.startsWith("n"));
  }
  const inodes = new Set([...family].flatMap(id => { try { return readdirSync(`/proc/${id}/fd`).flatMap(fd => { try { return /^socket:\[(\d+)\]$/u.exec(readlinkSync(`/proc/${id}/fd/${fd}`))?.[1] ?? []; } catch { return []; } }); } catch { return []; } }));
  return ["tcp", "tcp6"].flatMap(name => readFileSync(`/proc/net/${name}`, "utf8").trim().split("\n").slice(1).map(row => row.trim().split(/\s+/u)).filter(row => row[3] === "0A" && inodes.has(row[9]!)).map(row => row[1]!));
}

test("the side panel's browser listens on no port of this computer", { timeout: 60_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "browser-connection-")), host = new BrowserHost({ homeDirectory: home, locate });
  t.after(async () => { await host.close(); rmSync(home, { recursive: true, force: true }); });
  const { child, cdp } = await host.browser();
  assert.match(String((await cdp.send("Browser.getVersion")).product), /Chrome/u);
  assert.deepEqual(listening(child.pid!), []);
  assert.equal(existsSync(join(home, "browser", "profile", "DevToolsActivePort")), false);
  // The same look finds a port that is open, so an empty answer means there is none.
  const server = createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try { assert.equal(listening(process.pid).length > 0, true); } finally { server.close(); }
});

test("a browser whose Host was killed quits by itself, and the next one on its profile keeps the person's sign-ins", { timeout: 90_000, skip: process.platform === "win32" }, async t => {
  const home = mkdtempSync(join(tmpdir(), "browser-orphan-"));
  const site = createServer((_request, response) => { response.setHeader("set-cookie", "signed-in=yes; Max-Age=3600; Path=/"); response.end("ok"); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  const script = `const { BrowserHost } = await import(${JSON.stringify(import.meta.resolve("@molis-ai/molis-work-service-browser"))});
    const host = new BrowserHost({ homeDirectory: ${JSON.stringify(home)}, locate: () => (${JSON.stringify(locate())}) });
    const { child, cdp } = await host.browser();
    const { targetId } = await cdp.send("Target.createTarget", { url: ${JSON.stringify(url)} });
    for (;;) { const { cookies } = await cdp.send("Storage.getCookies"); if (cookies.length) break; await new Promise(resolve => setTimeout(resolve, 50)); }
    process.stdout.write(String(child.pid)); setInterval(() => targetId, 1000);`;
  const owner = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  const pid = Number(await new Promise<string>((resolve, reject) => { owner.stdout.once("data", bytes => resolve(String(bytes))); owner.once("exit", code => reject(new Error(`the owner ended with ${code}`))); }));
  t.after(() => { for (const id of [owner.pid!, pid]) try { process.kill(id, "SIGKILL"); } catch { /* gone */ } site.close(); rmSync(home, { recursive: true, force: true }); });
  assert.equal(alive(pid), true);
  owner.kill("SIGKILL");
  for (const until = Date.now() + 10_000; alive(pid) && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(alive(pid), false, "nobody has to signal it");
  const next = new BrowserHost({ homeDirectory: home, locate });
  try {
    const { cookies } = await (await next.browser()).cdp.send("Storage.getCookies") as { cookies: { name: string }[] };
    assert.deepEqual(cookies.map(cookie => cookie.name), ["signed-in"]);
  } finally { await next.close(); }
});
