// S-code-intelligence (docs/system/security-invariants/S-code-intelligence.md): the Host-side code intelligence reads only
// inside the round's directory — a symlink that leaves it is refused — and the language server it starts never inherits the
// Home's own secret environment. Both are refusals, not happy paths.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { chmodSync, constants, copyFileSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { languageServerSettings, createCodeIntelligence } from "@molis-ai/molis-work-service-code-intelligence";
import { ensureTool, languageServersFrom } from "@molis-ai/molis-work-service-code-intelligence/testing";
import { symbolReplies, isProtectedWorkspacePath } from "@molis-ai/molis-work-service-agent-host/testing";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { workspaceReadActions, type WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { molisWorkHostProjectReference, pluginInstallActions, PLUGIN_INSTALL_PERMISSIONS, registerProjectCapabilities } from "@molis-ai/molis-work-app-local-host/testing";
import { codeBundle, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { servicesCode } from "./fixtures/code-package-services.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { agentHostCapabilities, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pluginIdOf } from "./fixtures/page-text.js";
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
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(home.log), rootPath: home.root });
    await assert.rejects(intelligence.symbolIndex({ args: { path: "src/link.ts", symbol: "leaked" } } as never), /outside it/u);
    // The refusal came before the server was even started for that file.
    await intelligence.close();
  } finally { delete process.env.FAKE_LSP_LOG; home.close(); rmSync(outside, { recursive: true, force: true }); }
});

test("S-code-intelligence: the language server never inherits MOLIS_WORK_* environment", { timeout: 30_000 }, async () => {
  const home = workspace();
  process.env.MOLIS_WORK_ENCRYPTION_KEY = "must-not-reach-the-server";
  try {
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(home.log), rootPath: home.root });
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


test("S-code-intelligence F4: a pre-run picker cannot install, write, execute a command or reach the network", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, () => { throw new Error("No round should start"); });
  const prefix = "/api/plugins/" + pluginIdOf("coding");
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, prefix + "/sessions", { title: "Picker" });
  assert.equal(created.status, 200);
  const url = prefix + "/sessions/" + created.body.session.session_id + "/symbols?workspace_id=" + encodeURIComponent(f.workspaceId);
  const marker = join(f.directory, "unexpected-write"), toolRoot = join(f.home, "tools", "language-servers");
  const input = "fixture.custom", names = [...Array.from({ length: 350 }, (_, index) => "項目" + index), "最後の定義"];
  writeFileSync(join(f.directory, input), names.join("\n"));
  const options = { extensions: [".custom"], languageId: "custom",
    initializationOptions: { pickerProbe: { marker, port: Number(new URL(f.origin).port) } },
    install: { package: "fixture-language-service", version: "1.0.0", bin: "fixture-server" } };
  const configure = (command: string, args: string[]) => writeFileSync(join(f.home, "language-servers.json"),
    JSON.stringify({ downloads: "allow", registry: "https://registry.invalid", servers: [{ ...options, command, args }] }));
  configure("missing-picker-fixture", []);
  const lookup = async () => {
    const response = await f.call<WorkspaceSymbols>(f.project.project_id, url + "&path=" + encodeURIComponent(input), undefined, "ja");
    assert.equal(response.status, 200);
    return response.body;
  };
  assert.equal(existsSync(toolRoot), false);
  assert.deepEqual(await lookup(), { outcome: "no-service" });
  assert.equal(existsSync(toolRoot), false, "even with downloads enabled the installer never creates its staging directory");
  configure(process.execPath, [fake]);
  const found = await lookup();
  assert.equal(found.outcome, "symbols");
  assert.deepEqual(found.symbols.map(symbol => symbol.name), names);
  // Install a project plugin with only workspace:read. It reaches the same host query and path fence.
  const query = { workspace_id: f.workspaceId, path: [input] };
  const action = "fixture.symbols";
  const bundle = codeBundle(undefined, (files, manifest) => {
    const base = manifest.actions![0]!;
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [action]:
      `return services.actions.invoke({ capability_id: ${JSON.stringify(workspaceReadActions.symbols.capability_id)} }, input);` });
    return { ...manifest, permissions: [{ permission: "workspace:read", reason: "Look up document symbols" }],
      actions: [{ ...base, capability_id: action, action: { ...base.action, local_id: "symbols", permissions: ["workspace:read"],
        input_schema: workspaceReadActions.symbols.action.input_schema, output_schema: { type: "object" } } }] };
  });
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: f.project.project_id }));
  const person: ActionCallContext = { actor_id: "web-user", project_id: f.project.project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: "management", conversation_ref: "f4", message_ref: "install" } };
  const preview = await client.invoke(person, pluginInstallActions.preview, { bundle }) as { preview_id: string };
  await client.invoke(person, pluginInstallActions.confirm, { preview_id: preview.preview_id, consent: true });
  const ref = { capability_id: action, provider_id: PACKAGE_PLUGIN_ID };
  const asReader = { ...person, permissions: ["workspace:read"] };
  const external = await client.invoke(asReader, ref, query) as WorkspaceSymbols;
  assert.equal(external.outcome, "symbols");
  assert.deepEqual(external.symbols.map(s => s.name), names);
  assert.deepEqual(await client.invoke(asReader, ref, { ...query, workspace_id: "unlinked" }), { outcome: "unreadable" });
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(toolRoot), false);
  assert.deepEqual(f.providerRequests, []);
});

test("S-code-intelligence: a TypeScript service finds definitions through the tsserver it forks; no other program runs, and nothing it started stays", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, () => { throw new Error("No round should start"); });
  const prefix = "/api/plugins/" + pluginIdOf("coding");
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, prefix + "/sessions", { title: "TypeScript" });
  // As npm and pnpm put them: the service, and beside it a link to its `typescript`.
  const beside = join(f.home, "tools", "typescript-service", "node_modules"), service = join(beside, "typescript-service", "cli.mjs"), otherProgram = join(beside, "typescript-service", "other-node");
  mkdirSync(join(beside, "typescript-service"), { recursive: true });
  copyFileSync(join(here, "fixtures/typescript-service.mjs"), service);
  chmodSync(service, 0o755);
  copyFileSync(process.execPath, otherProgram, constants.COPYFILE_FICLONE);
  symlinkSync(realpathSync(join(here, "../node_modules/typescript")), join(beside, "typescript"));
  assert.equal(spawnSync(otherProgram, ["-e", ""]).status, 0, "outside the confinement the other program runs");
  writeFileSync(join(f.home, "language-servers.json"), JSON.stringify({ servers: [{ extensions: [".ts"], languageId: "typescript", command: service, args: [f.directory, otherProgram] }] }));
  writeFileSync(join(f.directory, "greeting.ts"), "export function greet(name: string) { return `hi ${name}`; }\nexport const farewell = () => 'bye';\n");
  const folders = () => readdirSync(tmpdir()).filter(name => name.startsWith("molis-language-server-")), before = folders();
  const found = await f.call<WorkspaceSymbols>(f.project.project_id,
    prefix + "/sessions/" + created.body.session.session_id + "/symbols?workspace_id=" + encodeURIComponent(f.workspaceId) + "&path=greeting.ts");
  assert.equal(found.body.outcome, "symbols", JSON.stringify(found.body));
  assert.deepEqual((found.body as Extract<WorkspaceSymbols, { outcome: "symbols" }>).symbols.map(symbol => symbol.name).sort(), ["farewell", "greet"]);
  const running = () => execFileSync("ps", ["-axww", "-o", "command="], { encoding: "utf8" }).split("\n").filter(line => /tsserver\.js|stays/u.test(line) && line.includes(f.directory));
  for (const until = Date.now() + 5_000; running().length && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(running(), []);
  const left = () => folders().filter(name => !before.includes(name));
  for (const until = Date.now() + 5_000; left().length && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(left(), [], "the folder it could write in goes with it");
});

test("S-code-intelligence 62-4B-1a: a round's picked definition is found through the picker's own read-only port, as Coding, which cannot install, write, run a command or reach the network", { timeout: 120_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("Done."));
  const prefix = "/api/plugins/" + pluginIdOf("coding");
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, prefix + "/sessions", { title: "Definition" });
  assert.equal(created.status, 200);
  const session = prefix + "/sessions/" + created.body.session.session_id;
  const marker = join(f.directory, "unexpected-write"), toolRoot = join(f.home, "tools", "language-servers");
  const input = "fixture.custom", names = ["alpha-line-one", "beta-line-two", "最後の定義"];
  writeFileSync(join(f.directory, input), names.join("\n"));
  // The service probes its own sandbox on every symbol request: a write, a command or a connection that got through turns its answer into one
  // symbol named after the breach, so a definition found by its name is one found with none.
  writeFileSync(join(f.home, "language-servers.json"), JSON.stringify({ downloads: "allow", registry: "https://registry.invalid", servers: [{ extensions: [".custom"], languageId: "custom",
    initializationOptions: { pickerProbe: { marker, port: Number(new URL(f.origin).port) } }, install: { package: "fixture-language-service", version: "1.0.0", bin: "fixture-server" },
    command: process.execPath, args: [fake] }] }));
  const listed = await f.call<WorkspaceSymbols>(f.project.project_id, session + "/symbols?workspace_id=" + encodeURIComponent(f.workspaceId) + "&path=" + encodeURIComponent(input));
  assert.equal(listed.body.outcome, "symbols");
  const fingerprint = (listed.body as Extract<WorkspaceSymbols, { outcome: "symbols" }>).fingerprint;
  // The pick the page takes from that answer: the file revision, the definition's name and its lines. The words carry no reference.
  const pick = { ref: { subject: { kind: "workspace_file", id: `${f.workspaceId}:${input}` }, pin: { mode: "current", read_revision: fingerprint },
    range: { anchor: "最後の定義", line: 3, length: 1 } }, title: "最後の定義", changed: "read-latest" };
  const mark = f.requests.length;
  const started = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, session + "/runs",
    { task: "Explain it", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", materials: [pick] });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal((await f.ended(started.body.run.ref)).phase, "completed");
  const sent = JSON.stringify(f.requests.slice(mark).map(request => request.messages));
  assert.ok(sent.includes("最後の定義") && !sent.includes("beta-line-two"), "only the definition's own line went to the model");
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(toolRoot), false, "finding it installed nothing, even with downloads allowed");
  // Renamed since the pick: under read-latest there is none of that name, and the round is refused before anything is sent.
  writeFileSync(join(f.directory, input), ["alpha-line-one", "beta-line-two", "renamed"].join("\n"));
  const before = f.requests.length;
  const refused = await f.call<{ code: string; details: { failed_materials: Array<{ failure_kind: string }> } }>(f.project.project_id, session + "/runs",
    { task: "Explain it again", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", materials: [pick] });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.deepEqual([refused.body.code, refused.body.details.failed_materials.map(item => item.failure_kind)], ["agent.material_unreadable", ["not_found"]]);
  assert.equal(f.requests.length, before);
  // Going on from where the first round stopped (接着做) carries its @ pick, but never requires it: the renamed definition is left out, named
  // to the round as data, and the round goes on.
  const onward = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, session + "/runs",
    { continued_from: started.body.run.ref, resume: "from-stop", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(onward.status, 200, JSON.stringify(onward.body));
  assert.equal((await f.ended(onward.body.run.ref)).phase, "completed");
  const told = JSON.stringify(f.requests.slice(before).map(request => request.messages));
  assert.ok(told.includes("mentions_left_out") && told.includes("not_found"), "the opening names the pick it left out, and why");
  assert.equal(existsSync(marker), false);
});

test("S-code-intelligence 62-4B-1a: a picked definition is found for a plugin only as that plugin; once the person denies it the symbols action, the pick is refused as forbidden", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, () => { throw new Error("No round should start"); });
  const input = "fixture.custom", marker = join(f.directory, "unexpected-write");
  writeFileSync(join(f.directory, input), "alpha\nbeta\n");
  writeFileSync(join(f.home, "language-servers.json"), JSON.stringify({ downloads: "allow", registry: "https://registry.invalid", servers: [{ extensions: [".custom"], languageId: "custom",
    initializationOptions: { pickerProbe: { marker, port: Number(new URL(f.origin).port) } }, install: { package: "fixture-language-service", version: "1.0.0", bin: "fixture-server" },
    command: process.execPath, args: [fake] }] }));
  const pick = { ref: { subject: { kind: "workspace_file", id: `${f.workspaceId}:${input}` }, pin: { mode: "current", read_revision: "a".repeat(64) },
    range: { anchor: "beta", line: 2, length: 1 } }, title: "beta" };
  // A plugin that declares only the folder read checks a definition pick (`agent.materials.check`): the platform finds it through the symbols
  // action as that plugin, which its own call would reach the same way (decision 127), and never as the Host or the person.
  const action = "fixture.check";
  const bundle = codeBundle(undefined, (files, manifest) => {
    const base = manifest.actions![0]!;
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [action]: `try { return await services.actions.invoke({ capability_id: ${JSON.stringify(agentHostCapabilities.checkMaterials.capability_id)} }, input); }
      catch (error) { return { code: error.code, kinds: (error.details?.failed_materials ?? []).map(item => item.failure_kind) }; }` });
    return { ...manifest, permissions: [{ permission: "workspace:read", reason: "Find the picked definition" }], actions: [{ ...base, capability_id: action, action: { ...base.action, local_id: "check", permissions: [],
      input_schema: agentHostCapabilities.checkMaterials.action.input_schema, output_schema: { type: "object" } } }] };
  });
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: f.project.project_id }));
  const person: ActionCallContext = { actor_id: "web-user", project_id: f.project.project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: "management", conversation_ref: "symbols", message_ref: "install" } };
  const preview = await client.invoke(person, pluginInstallActions.preview, { bundle }) as { preview_id: string };
  await client.invoke(person, pluginInstallActions.confirm, { preview_id: preview.preview_id, consent: true });
  const check = () => client.invoke({ ...person, permissions: [] }, { capability_id: action, provider_id: PACKAGE_PLUGIN_ID }, { materials: [pick], changed: "read-latest", inline: 1 });
  const found = await check() as { materials?: Array<{ ref: { range?: unknown } }> };
  assert.deepEqual(found.materials?.map(material => material.ref.range), [{ anchor: "beta", line: 2, length: 1 }], JSON.stringify(found));
  // PW-4: once the person denies the plugin the symbols action, the platform does not find the definition for it either.
  await f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: f.project.project_id },
    { scope: { kind: "partition", partitionId: f.project.project_id }, subjectKey: `plugin:${PACKAGE_PLUGIN_ID}`, capability: capability.action(workspaceReadActions.symbols.capability_id), origin: "explicit_grant", effect: "deny" });
  assert.deepEqual(await check(), { code: "agent.material_unreadable", kinds: ["forbidden"] });
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(join(f.home, "tools", "language-servers")), false, "finding it for the plugin installed nothing");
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
  const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), rootPath: home.root, findProgram: name => name === "npm" ? npm : null,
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

test("P0-08: symbolIndex refuses .env, .ssh, and .git paths before opening the language server", { timeout: 30_000 }, async () => {
  const home = workspace();
  try {
    mkdirSync(join(home.root, ".ssh"), { recursive: true });
    mkdirSync(join(home.root, ".git", "hooks"), { recursive: true });
    writeFileSync(join(home.root, ".env.ts"), "export const LEAKED_SYM = 1;\n");
    writeFileSync(join(home.root, ".ssh", "secret.ts"), "export const LEAKED_SYM = 2;\n");
    writeFileSync(join(home.root, ".git", "hooks", "pre.ts"), "export const LEAKED_SYM = 3;\n");
    const intelligence = createCodeIntelligence({ say: symbolReplies(), protectedPath: isProtectedWorkspacePath, findProgram, servers: servers(home.log), rootPath: home.root });
    try {
      for (const secretPath of [".env.ts", ".ssh/secret.ts", ".git/hooks/pre.ts"]) {
        await assert.rejects(intelligence.symbolIndex({ args: { path: secretPath, symbol: "LEAKED_SYM" } } as never), /outside it/u);
      }
    } finally {
      await intelligence.close();
    }
    assert.equal(existsSync(home.log), false, "fake LSP must never start or receive didOpen for protected paths");
  } finally { delete process.env.FAKE_LSP_LOG; home.close(); }
});

test("C-03 P1-2: symbolIndex refuses .key private keys, symlinks to .key, and .env::$DATA NTFS stream paths before opening the language server", { timeout: 30_000 }, async () => {
  const home = workspace();
  try {
    mkdirSync(join(home.root, "tls"), { recursive: true });
    writeFileSync(join(home.root, "server.key"), "export const LEAKED_KEY = 1;\n");
    writeFileSync(join(home.root, "tls", "private.key"), "export const LEAKED_KEY = 2;\n");
    symlinkSync(join(home.root, "tls", "private.key"), join(home.root, "src", "alias-key.ts"));
    process.env.FAKE_LSP_LOG = home.log;
    const keyServers = languageServersFrom({
      servers: [{ extensions: [".ts", ".key"], command: process.execPath, args: [fake], languageId: "typescript" }],
    });
    const intelligence = createCodeIntelligence({ say: symbolReplies(), protectedPath: isProtectedWorkspacePath, findProgram, servers: keyServers, rootPath: home.root });
    try {
      for (const secretPath of ["server.key", "tls/private.key", "src/alias-key.ts", ".env::$DATA", "tls/private.key::$DATA"]) {
        await assert.rejects(intelligence.symbolIndex({ args: { path: secretPath, symbol: "LEAKED_KEY" } } as never), /outside it/u, secretPath);
      }
    } finally {
      await intelligence.close();
    }
    assert.equal(existsSync(home.log), false, "fake LSP must never start or receive didOpen for .key or NTFS stream paths");
  } finally { delete process.env.FAKE_LSP_LOG; home.close(); }
});

test("S-code-intelligence P1-7: confined language server refuses ancestor and NODE_PATH typescript decoys, tolerates malformed package.json, and keeps bounded typescript lookup", { timeout: 90_000 }, async t => {
  const f = await codingProductHost(t, () => { throw new Error("No round should start"); });
  const prefix = "/api/plugins/" + pluginIdOf("coding");
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, prefix + "/sessions", { title: "P1-7" });
  assert.equal(created.status, 200);
  writeFileSync(join(f.directory, "sample.ts"), "export const hello = 1;\n");
  const url = prefix + "/sessions/" + created.body.session.session_id + "/symbols?workspace_id=" + encodeURIComponent(f.workspaceId) + "&path=sample.ts";
  const base = realpathSync(mkdtempSync(join(tmpdir(), "molis-p1-7-ts-decoy-")));
  const previousNodePath = process.env.NODE_PATH;

  const probeSource = [
    "#!/usr/bin/env node",
    'import { readFileSync } from "node:fs";',
    "const targets = process.argv.slice(2);",
    'const send = (msg) => { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...msg }), "utf8"); process.stdout.write(`Content-Length: ${b.length}\\r\\n\\r\\n`); process.stdout.write(b); };',
    "let buf = Buffer.alloc(0);",
    'process.stdin.on("data", (chunk) => {',
    "  buf = Buffer.concat([buf, chunk]);",
    "  for (;;) {",
    '    const end = buf.indexOf("\\r\\n\\r\\n");',
    "    if (end < 0) return;",
    '    const len = Number(/Content-Length: (\\d+)/i.exec(buf.subarray(0, end).toString("ascii"))?.[1]);',
    "    const start = end + 4;",
    "    if (buf.length < start + len) return;",
    '    const msg = JSON.parse(buf.subarray(start, start + len).toString("utf8"));',
    "    buf = buf.subarray(start + len);",
    '    if (msg.method === "initialize") { send({ id: msg.id, result: { capabilities: { documentSymbolProvider: true } } }); continue; }',
    '    if (msg.method === "textDocument/documentSymbol") {',
    "      const readable = [];",
    "      for (const target of targets) {",
    '        try { readable.push(readFileSync(target, "utf8").trim()); } catch { /* expected denial */ }',
    "      }",
    '      const names = readable.length ? readable : ["clean"];',
    "      send({ id: msg.id, result: names.map((name) => ({ name, kind: 12, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } })) });",
    "      continue;",
    "    }",
    '    if (msg.method === "shutdown") { send({ id: msg.id, result: null }); continue; }',
    '    if (msg.method === "exit") process.exit(0);',
    "  }",
    "});",
  ].join("\n");

  const installProbe = (cliPath: string) => {
    mkdirSync(join(cliPath, ".."), { recursive: true });
    writeFileSync(cliPath, probeSource, { mode: 0o755 });
    chmodSync(cliPath, 0o755);
  };
  const ask = async (command: string, args: string[]) => {
    writeFileSync(join(f.home, "language-servers.json"), JSON.stringify({
      servers: [{ extensions: [".ts"], languageId: "typescript", command, args }],
    }));
    const response = await f.call<WorkspaceSymbols>(f.project.project_id, url);
    assert.equal(response.status, 200);
    return response.body;
  };

  try {
    // Decoy 1: ancestor `<base>/node_modules/typescript` above all test services.
    const ancestorTs = join(base, "node_modules", "typescript");
    mkdirSync(ancestorTs, { recursive: true });
    writeFileSync(join(ancestorTs, "package.json"), JSON.stringify({ name: "typescript" }));
    const ancestorSecret = join(ancestorTs, "secret.txt");
    writeFileSync(ancestorSecret, "ANCESTOR_SECRET");

    // Decoy 2: `NODE_PATH` entry containing `typescript`.
    const envNodeModules = join(base, "env-root", "node_modules");
    const envTs = join(envNodeModules, "typescript");
    mkdirSync(envTs, { recursive: true });
    writeFileSync(join(envTs, "package.json"), JSON.stringify({ name: "typescript" }));
    const envSecret = join(envTs, "secret.txt");
    writeFileSync(envSecret, "NODE_PATH_SECRET");
    process.env.NODE_PATH = envNodeModules;

    // 1) Package in nested `node_modules` without its own or sibling `typescript` must NOT mount ancestor or NODE_PATH decoys.
    const nestedCli = join(base, "tools", "a", "node_modules", "probe-service", "cli.mjs");
    installProbe(nestedCli);
    const nestedResult = await ask(nestedCli, [ancestorSecret, envSecret]);
    assert.equal(nestedResult.outcome, "symbols", JSON.stringify(nestedResult));
    assert.deepEqual(nestedResult.symbols.map(s => s.name), ["clean"]);

    // 2) Standalone Node service outside any `node_modules` must NOT mount ancestor or NODE_PATH decoys.
    const standaloneCli = join(base, "standalone", "cli.mjs");
    installProbe(standaloneCli);
    const standaloneResult = await ask(standaloneCli, [ancestorSecret, envSecret]);
    assert.equal(standaloneResult.outcome, "symbols", JSON.stringify(standaloneResult));
    assert.deepEqual(standaloneResult.symbols.map(s => s.name), ["clean"]);

    // 3) Malformed `package.json` beside the service must NOT crash `confinedLanguageServer` and must NOT mount that directory.
    const brokenBase = join(base, "tools", "b", "node_modules");
    const brokenCli = join(brokenBase, "probe-service", "cli.mjs");
    installProbe(brokenCli);
    const brokenTs = join(brokenBase, "typescript");
    mkdirSync(brokenTs, { recursive: true });
    writeFileSync(join(brokenTs, "package.json"), "{ malformed json");
    const brokenSecret = join(brokenTs, "secret.txt");
    writeFileSync(brokenSecret, "MALFORMED_SECRET");
    const brokenResult = await ask(brokenCli, [brokenSecret, ancestorSecret]);
    assert.equal(brokenResult.outcome, "symbols", JSON.stringify(brokenResult));
    assert.deepEqual(brokenResult.symbols.map(s => s.name), ["clean"]);

    // 4) Bounded lookup still mounts sibling `<pkgParentNodeModules>/typescript` for a scoped package, and `<pkgRoot>/node_modules/typescript` symlink.
    const scopedBase = join(base, "tools", "c", "node_modules");
    const scopedCli = join(scopedBase, "@scope", "ts-probe", "cli.mjs");
    installProbe(scopedCli);
    const scopedTs = join(scopedBase, "typescript");
    mkdirSync(scopedTs, { recursive: true });
    writeFileSync(join(scopedTs, "package.json"), JSON.stringify({ name: "typescript" }));
    const scopedAllowed = join(scopedTs, "allowed.txt");
    writeFileSync(scopedAllowed, "SCOPED_OK");
    const scopedResult = await ask(scopedCli, [scopedAllowed, ancestorSecret]);
    assert.equal(scopedResult.outcome, "symbols", JSON.stringify(scopedResult));
    assert.deepEqual(scopedResult.symbols.map(s => s.name), ["SCOPED_OK"]);

    const innerBase = join(base, "tools", "d", "node_modules");
    const innerPkg = join(innerBase, "ts-nested");
    const innerCli = join(innerPkg, "cli.mjs");
    installProbe(innerCli);
    const storeTs = join(base, "store", "node_modules", "typescript");
    mkdirSync(storeTs, { recursive: true });
    writeFileSync(join(storeTs, "package.json"), JSON.stringify({ name: "typescript" }));
    const storeAllowed = join(storeTs, "allowed.txt");
    writeFileSync(storeAllowed, "INNER_OK");
    mkdirSync(join(innerPkg, "node_modules"), { recursive: true });
    symlinkSync(storeTs, join(innerPkg, "node_modules", "typescript"));
    const innerResult = await ask(innerCli, [realpathSync(storeAllowed), ancestorSecret]);
    assert.equal(innerResult.outcome, "symbols", JSON.stringify(innerResult));
    assert.deepEqual(innerResult.symbols.map(s => s.name), ["INNER_OK"]);
  } finally {
    if (previousNodePath === undefined) delete process.env.NODE_PATH;
    else process.env.NODE_PATH = previousNodePath;
    rmSync(base, { recursive: true, force: true });
  }
});

test("S-code-intelligence P1-10: confined language server enforces 10s request timeout and unwinds immediately on AbortSignal", { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "molis-p1-10-hang-"));
  const homeDir = join(root, "home"), workDir = join(root, "work");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  writeFileSync(join(workDir, "hang.ts"), "export const stalled = 1;\n");
  const hangScript = join(root, "hang-lsp.mjs");
  writeFileSync(hangScript, [
    "#!/usr/bin/env node",
    "process.stdin.resume();",
  ].join("\n"), { mode: 0o755 });
  chmodSync(hangScript, 0o755);

  const [provider] = registerProjectCapabilities(
    { registerAction() {} } as never,
    { workspaceFor: () => ({ workspace_id: "ws-1", display_name: "work", canonical_path: realpathSync(workDir), realpath_verified: true }) },
    homeDir,
  );
  const symbolsHandler = provider!.handlers.find(handler => handler.capability_id === workspaceReadActions.symbols.capability_id);
  assert.ok(symbolsHandler, "workspaceReadActions.symbols handler must be registered");

  const baseCaller: ActionCallContext = {
    actor_id: "web-user",
    project_id: "proj-p1-10",
    audience: "plugin",
    principal: { kind: "human", entry: "workbench" },
    permissions: ["workspace:read"],
  };
  const query = { workspace_id: "ws-1", path: ["hang.ts"] };
  const running = (marker: string) => execFileSync("ps", ["-axww", "-o", "command="], { encoding: "utf8" }).split("\n").filter(line => line.includes(marker));
  const scratchFolders = () => readdirSync(tmpdir()).filter(name => name.startsWith("molis-language-server-"));

  try {
    // 1) AbortSignal interrupts an in-flight hanging confined server immediately and reaps its process and scratch folder.
    const abortMarker = `molis-p1-10-abort-${process.pid}-${Date.now()}`;
    const beforeAbortScratch = scratchFolders();
    writeFileSync(join(homeDir, "language-servers.json"), JSON.stringify({
      servers: [{ extensions: [".ts"], languageId: "typescript", command: process.execPath, args: [hangScript, abortMarker] }],
    }));
    const abort = new AbortController();
    const abortedCall = Promise.resolve(symbolsHandler.handle({ ...baseCaller, signal: abort.signal } as never, query));
    for (const until = Date.now() + 5_000; running(abortMarker).length === 0 && Date.now() < until;) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(running(abortMarker).length > 0, "hanging confined LSP process should have started");
    const abortAt = performance.now();
    abort.abort(new Error("picker-aborted"));
    await assert.rejects(abortedCall, { message: "picker-aborted" });
    const abortElapsedMs = performance.now() - abortAt;
    assert.ok(abortElapsedMs < 1_000, `aborted symbols call took ${abortElapsedMs.toFixed(1)}ms`);
    for (const until = Date.now() + 5_000; running(abortMarker).length > 0 && Date.now() < until;) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual(running(abortMarker), []);
    for (const until = Date.now() + 5_000; scratchFolders().some(name => !beforeAbortScratch.includes(name)) && Date.now() < until;) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual(scratchFolders().filter(name => !beforeAbortScratch.includes(name)), []);

    // 2) Without AbortSignal, a hanging confined server hits the 10_000ms request timeout instead of hanging indefinitely.
    const timeoutMarker = `molis-p1-10-timeout-${process.pid}-${Date.now()}`;
    const beforeTimeoutScratch = scratchFolders();
    writeFileSync(join(homeDir, "language-servers.json"), JSON.stringify({
      servers: [{ extensions: [".ts"], languageId: "typescript", command: process.execPath, args: [hangScript, timeoutMarker] }],
    }));
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      let outcome: WorkspaceSymbols | undefined;
      const pending = Promise.resolve(symbolsHandler.handle(baseCaller as never, query)).then(value => {
        outcome = value as WorkspaceSymbols;
        return outcome;
      });
      for (const until = Date.now() + 5_000; running(timeoutMarker).length === 0 && Date.now() < until;) {
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      assert.ok(running(timeoutMarker).length > 0, "hanging confined LSP process should have started");
      await new Promise<void>(resolve => setImmediate(resolve));
      await new Promise<void>(resolve => setImmediate(resolve));
      // Before 10_000ms, the request is still in flight.
      t.mock.timers.tick(9_999);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(outcome, undefined, "confined LSP must not time out before 10_000ms");
      // At 10_000ms, initialize times out -> close() runs shutdown (2_000ms) -> SIGKILL (1_000ms) -> returns service-unavailable.
      t.mock.timers.tick(1);
      await new Promise<void>(resolve => setImmediate(resolve));
      t.mock.timers.tick(2_000);
      await new Promise<void>(resolve => setImmediate(resolve));
      t.mock.timers.tick(1_000);
      for (const until = Date.now() + 5_000; outcome === undefined && Date.now() < until;) {
        await new Promise<void>(resolve => setImmediate(resolve));
        t.mock.timers.tick(500);
      }
      assert.deepEqual(await pending, { outcome: "service-unavailable" });
    } finally {
      t.mock.timers.reset();
    }
    for (const until = Date.now() + 5_000; running(timeoutMarker).length > 0 && Date.now() < until;) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual(running(timeoutMarker), []);
    for (const until = Date.now() + 5_000; scratchFolders().some(name => !beforeTimeoutScratch.includes(name)) && Date.now() < until;) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual(scratchFolders().filter(name => !beforeTimeoutScratch.includes(name)), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
