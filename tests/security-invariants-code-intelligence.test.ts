// S-code-intelligence (docs/system/security-invariants/S-code-intelligence.md): the Host-side code intelligence reads only
// inside the round's directory — a symlink that leaves it is refused — and the language server it starts never inherits the
// Home's own secret environment. Both are refusals, not happy paths.

import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createCodeIntelligence, ensureTool, languageServerSettings, languageServersFrom } from "@molis-ai/molis-work-service-agent-host";
import { resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";

/** How the Host finds a program (`agent-host-composition.ts`): absolute `PATH` entries only. */
const findProgram = (name: string): string | null => resolveLocalExecutable(name, process.env.PATH ?? "");

const here = fileURLToPath(new URL(".", import.meta.url));
const fake = join(here, "fixtures/fake-lsp-server.mjs");

function workspace(): { readonly root: string; readonly log: string; close(): void } {
  const root = mkdtempSync(join(tmpdir(), "molis-code-intelligence-invariant-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.ts"), "export function greet(): string {\n  return 'hi';\n}\n");
  const log = join(root, "server.log");
  return { root, log, close: () => rmSync(root, { recursive: true, force: true }) };
}

const servers = (log: string) => {
  process.env.FAKE_LSP_LOG = log;
  return languageServersFrom({ servers: [{ extensions: [".ts"], command: process.execPath, args: [fake], languageId: "typescript" }] });
};

test("S-code-intelligence: a symlink inside the round that points outside it is refused", { timeout: 30_000 }, async () => {
  const home = workspace();
  const outside = mkdtempSync(join(tmpdir(), "molis-code-intelligence-outside-"));
  try {
    writeFileSync(join(outside, "secret.ts"), "export const leaked = 1;\n");
    symlinkSync(join(outside, "secret.ts"), join(home.root, "src/link.ts"));
    const intelligence = createCodeIntelligence({ findProgram, servers: servers(home.log), rootPath: home.root });
    await assert.rejects(intelligence.symbolIndex({ args: { path: "src/link.ts", symbol: "leaked" } } as never), /outside it/u);
    // The refusal came before the server was even started for that file.
    await intelligence.close();
  } finally { delete process.env.FAKE_LSP_LOG; home.close(); rmSync(outside, { recursive: true, force: true }); }
});

test("S-code-intelligence: the language server never inherits MOLIS_WORK_* environment", { timeout: 30_000 }, async () => {
  const home = workspace();
  process.env.MOLIS_WORK_ENCRYPTION_KEY = "must-not-reach-the-server";
  try {
    const intelligence = createCodeIntelligence({ findProgram, servers: servers(home.log), rootPath: home.root });
    await intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never);
    await intelligence.close();
    const log = readFileSync(home.log, "utf8");
    assert.match(log, /started/u);
    // The fake server writes a line when the platform key reached it; the client strips MOLIS_WORK_* before spawn.
    assert.doesNotMatch(log, /leaked-env/u);
  } finally { delete process.env.MOLIS_WORK_ENCRYPTION_KEY; delete process.env.FAKE_LSP_LOG; home.close(); }
});

test("S-code-intelligence: downloads are off by default, and an illegal install declaration is refused", async () => {
  const home = workspace();
  try {
    // No explicit allow: the person has not opted in, so nothing is fetched.
    await assert.rejects(ensureTool({ package: "fake-lsp", version: "1.0.0", bin: "fake-lsp" },
      { findProgram, toolsRoot: join(home.root, "tools"), allow: async () => (await languageServerSettings({ servers: [] })).downloads, install: async () => undefined }),
    /downloads are off/u);
    // An install spec that is not an exact package@version is refused when the file is read, before any round starts.
    assert.throws(() => languageServerSettings({ servers: [{ extensions: [".ts"], command: "x", install: { package: "x", version: "latest", bin: "x" } }] }), /exact version/u);
    // A half-installed package is not usable: the marker is what makes a directory complete.
    const directory = join(home.root, "tools", "fake-lsp", "1.0.0");
    mkdirSync(join(directory, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(directory, "node_modules", ".bin", "fake-lsp"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    let installed = 0;
    await ensureTool({ package: "fake-lsp", version: "1.0.0", bin: "fake-lsp" }, {
      findProgram,
      toolsRoot: join(home.root, "tools"), allow: () => true,
      install: async ({ destination }) => { installed += 1; mkdirSync(join(destination, "node_modules", ".bin"), { recursive: true }); writeFileSync(join(destination, "node_modules", ".bin", "fake-lsp"), "#!/bin/sh\nexit 0\n", { mode: 0o755 }); },
    });
    assert.equal(installed, 1, "a directory without the marker is rebuilt");
  } finally { home.close(); }
});

test("S-code-intelligence cancelling an installing round reaps npm and keeps no installation", async t => {
  const home = workspace();
  const tools = join(home.root, "tools"), npm = join(home.root, "test-npm"), pidFile = join(home.root, "pid");
  const ready = createServer();
  ready.listen(0, "127.0.0.1");
  await once(ready, "listening");
  const address = ready.address();
  assert.ok(address && typeof address !== "string");
  writeFileSync(npm, `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const socket = require("node:net").connect(${address.port}, "127.0.0.1");
socket.on("data", data => socket.write(data));
`, { mode: 0o755 });
  const started = once(ready, "connection");
  const intelligence = createCodeIntelligence({ rootPath: home.root, findProgram: name => name === "npm" ? npm : null,
    tools: { root: tools, allow: () => true, registry: "https://registry.example.test" },
    servers: [{ command: "test-server", extensions: [".ts"], install: { package: "test-server", version: "1.0.0", bin: "test-server" } }] });
  try {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let collect: (() => Promise<string>) | undefined;
    const pending = intelligence.symbolIndex({ args: { path: "src/a.ts" }, afterDispatch: (read: () => Promise<string>) => { collect = read; } } as never).then(() => {
      assert.ok(collect, "the SDK collects the running installation outside the symbol dispatch deadline");
      return collect();
    });
    const earlyExit = pending.then(() => { throw new Error("npm exited before cancellation"); });
    const [socket] = await Promise.race([started, earlyExit]);
    const pid = Number(readFileSync(pidFile, "utf8"));
    t.mock.timers.tick(180_000);
    const alive = once(socket, "data");
    socket.write("still installing");
    const [reply] = await Promise.race([alive, earlyExit]);
    assert.equal(reply.toString(), "still installing");
    const stopped = assert.rejects(pending, /round has ended/);
    await intelligence.close();
    await stopped;
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(existsSync(join(tools, "test-server", "1.0.0")), false);
    assert.deepEqual(readdirSync(join(tools, "test-server")), []);
  } finally { await intelligence.close(); await new Promise<void>(resolve => ready.close(() => resolve())); home.close(); }
});
