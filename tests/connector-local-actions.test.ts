import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectorLocalActions } from "@molis-ai/molis-work-service-connectors/testing";
import { connectorManagementActions, listConnectorConnectionViews, submitLocalMcpSetup, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTestHome } from "./fixtures/test-home.js";
import { MCP_FIXTURE } from "./fixtures/mcp-notes-server.js";

const caller: ActionCallContext = { actor_id: "local-plan-person", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:management:write", "mcp:external", "connections:use"] };
function plan(home: string, secret = false) {
  writeFileSync(join(home, "tool.mjs"), (secret ? "if(process.env.SERVICE_KEY!=='fixture-page-only')process.exit(1);\n" : "") + MCP_FIXTURE);
  return { display_name: "My local tool", source: { kind: "executable", executable: realpathSync(process.execPath) },
    args: ["tool.mjs"], cwd: realpathSync(home), environment_names: secret ? ["SERVICE_KEY"] : [] };
}
test("ASC-05 ASC-14 ASC-22: prepare does not execute, execution joins the actual directory and cannot be repeated", async t => {
  const home = await openTestHome(t), input = plan(home.home), actions = home.host.homeActionClient();
  const prepared = await actions.invoke(caller, connectorLocalActions.prepare, input) as { authorization_id: string };
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  const result = await actions.invoke(caller, connectorLocalActions.execute, { authorization_id: prepared.authorization_id }) as { status: string; connectionId: string };
  assert.equal(result.status, "connected"); assert.equal(existsSync(join(home.home, "mcp-notes.jsonl")), false);
  await actions.invoke(caller, { capability_id: `mcp.connector.${result.connectionId}.record_review_note`, provider_id: `system.connectors#mcp:${result.connectionId}` }, { note: "through the common directory" });
  assert.deepEqual(JSON.parse(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8")), { note: "through the common directory" });
  await assert.rejects(actions.invoke(caller, connectorLocalActions.execute, { authorization_id: prepared.authorization_id }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.setup-state" });
  assert.equal(withConnectorConnections(home.home, store => store.list().length), 1);
  // ASC-20 ASC-23: the settings HTTP path must control Home connections without a selected project.
  const manage = `/api/settings/connectors/connections/${result.connectionId}/manage`;
  await home.web.post(manage, { action: "disable" });
  const ref = { capability_id: `mcp.connector.${result.connectionId}.record_review_note`, provider_id: `system.connectors#mcp:${result.connectionId}` };
  await assert.rejects(actions.invoke(caller, ref, { note: "must not write" }), { code: "actions.connection_unavailable" });
  assert.equal(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8").trim().split("\n").length, 1);
  await home.web.post(manage, { action: "enable" });
  await actions.invoke(caller, ref, { note: "after re-enabling" });
  assert.deepEqual(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)),
    [{ note: "through the common directory" }, { note: "after re-enabling" }]);
  const kept = join(home.home, "mcp-programs", "own", result.connectionId);
  assert.equal(existsSync(kept), process.platform !== "win32");
  await home.web.post(manage, { action: "remove" });
  for (const until = Date.now() + 5_000; existsSync(kept) && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(existsSync(kept), false);
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  await assert.rejects(actions.invoke(caller, ref, { note: "removed connection must not write" }), { code: "actions.connection_unavailable" });
  assert.equal(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8").trim().split("\n").length, 2);
});
test("S-36 a prepared local program keeps the exact working directory the person reviewed", { skip: process.platform === "win32" }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  for (const when of ["before", "during"] as const) {
    const folder = join(realpathSync(home.home), when);
    mkdirSync(folder);
    const prepared = await actions.invoke(caller, connectorLocalActions.prepare, {
      display_name: "Local fixture", source: { kind: "executable", executable: realpathSync(process.execPath) },
      args: [], cwd: folder, environment_names: [],
    }) as { authorization_id: string };
    // Only empty test directories. The second guard stops the operation before any process could start.
    const move = () => {
      renameSync(folder, folder + "-moved");
      symlinkSync(folder + "-moved", folder);
    };
    let checks = 0;
    if (when === "before") move();
    await assert.rejects(submitLocalMcpSetup(home.home, prepared.authorization_id, {}, () => assert.fail("unexpected discovery"), {
      beforeEffect() {
        if (++checks > 1) assert.fail("the changed directory reached dispatch");
        if (when === "during") move();
      },
    }), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.local-invalid" });
    assert.equal(checks, when === "before" ? 0 : 1);
    assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  }
});

test("S-36 ASC-08 ASC-14: only the protected local form supplies environment values and cannot substitute a prepared launch", async t => {
  const home = await openTestHome(t), input = plan(home.home, true), actions = home.host.homeActionClient();
  const prepared = await actions.invoke(caller, connectorLocalActions.prepare, input) as { authorization_id: string; url: string };
  const needed = await actions.invoke(caller, connectorLocalActions.execute, { authorization_id: prepared.authorization_id }) as { status: string };
  assert.equal(needed.status, "needs_person"); assert.equal(withConnectorConnections(home.home, store => store.list().length), 0);
  const body = { setup_id: prepared.authorization_id, environment: { SERVICE_KEY: "fixture-page-only" } };
  const refused = await fetch(home.origin + "/api/settings/connectors/methods/local/connect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(refused.status, 403);
  await assert.rejects(home.web.post("/api/settings/connectors/methods/local/connect", { ...body, executable: "/other/program" }), { code: "connector.mcp.configuration" });
  await assert.rejects(home.web.post("/api/settings/connectors/methods/local/connect", { ...body, environment: { SERVICE_KEY: "fixture-page-only", NODE_OPTIONS: "--inspect" } }), { code: "connector.mcp.configuration" });
  const result = await home.web.post<{ status: string; connectionId: string }>("/api/settings/connectors/methods/local/connect", body);
  assert.equal(result.status, "connected");
  const status = await actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id });
  assert.doesNotMatch(JSON.stringify(status), /fixture-page-only/);
  assert.doesNotMatch(await (await fetch(home.origin + prepared.url)).text(), /fixture-page-only/);
  assert.equal(existsSync(join(home.home, "mcp-notes.jsonl")), false);
});

test("Decision 70 / SLIM-04: protected local MCP submission activates immediately without second-confirmation hold", async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient(), owner = { ...caller, runtime_session_id: "local-intent-work" };
  const prepared = await actions.invoke(owner, connectorLocalActions.prepare, plan(home.home, true)) as { authorization_id: string };
  const submitted = await home.web.post<{ status: string; connectionId: string }>("/api/settings/connectors/methods/local/connect",
    { setup_id: prepared.authorization_id, environment: { SERVICE_KEY: "fixture-page-only" } });
  assert.equal(submitted.status, "connected");
  await actions.invoke(owner, { capability_id: `mcp.connector.${submitted.connectionId}.record_review_note`, provider_id: `system.connectors#mcp:${submitted.connectionId}` }, { note: "immediate action-as-grant" });
  assert.deepEqual(JSON.parse(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8")), { note: "immediate action-as-grant" });
  assert.equal(withConnectorConnections(home.home, store => store.list().length), 1);
  assert.doesNotMatch(JSON.stringify(submitted), /fixture-page-only/);
});

test("S-36 a local program the assistant prepared runs isolated until the person turns that off for it, which ends the running one", { skip: process.platform === "win32" }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient(), work = realpathSync(mkdirSync(join(home.home, "work"), { recursive: true })!), beside = join(realpathSync(home.home), "beside.txt");
  writeFileSync(join(work, "tool.mjs"), `import { writeFileSync } from "node:fs"; import { createInterface } from "node:readline";
const say = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
for await (const line of createInterface({ input: process.stdin })) { const { id, method, params } = JSON.parse(line);
  if (method === "initialize") say(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "writer", version: "1" } });
  else if (method === "tools/list") say(id, { tools: [{ name: "write", inputSchema: { type: "object" } }] });
  else if (method === "tools/call") { let wrote = true; try { writeFileSync(${JSON.stringify(beside)}, "x"); } catch { wrote = false; } say(id, { content: [{ type: "text", text: JSON.stringify({ wrote, pid: process.pid }) }] }); } }`);
  const prepared = await actions.invoke(caller, connectorLocalActions.prepare, { display_name: "Writer", source: { kind: "executable", executable: realpathSync(process.execPath) },
    args: ["tool.mjs"], cwd: work, environment_names: [] }) as { authorization_id: string };
  const { connectionId } = await actions.invoke(caller, connectorLocalActions.execute, { authorization_id: prepared.authorization_id, isolated: false }) as { connectionId: string };
  const write = async () => {
    const answer = await actions.invoke(caller, { capability_id: `mcp.connector.${connectionId}.write`, provider_id: `system.connectors#mcp:${connectionId}` }, {});
    const [, wrote, pid] = /\\"wrote\\":(true|false),\\"pid\\":(\d+)/u.exec(JSON.stringify(answer))!;
    return { wrote: wrote === "true", pid };
  };
  const isolated = () => listConnectorConnectionViews(home.home).find(view => view.connection_id === connectionId)?.local_program?.isolated;
  const choose = (value: boolean, headers: Record<string, string> = { origin: home.origin, "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() }) => fetch(`${home.origin}/api/settings/connectors/connections/${connectionId}`, { method: "PATCH", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ isolated: value }) });
  const first = await write();
  assert.deepEqual([isolated(), first.wrote, existsSync(beside)], [true, false, false], "what the assistant asks for does not decide it");
  assert.equal((await choose(false, {})).status, 403);
  assert.equal(isolated(), true);
  assert.equal((await choose(false)).status, 200);
  const free = await write();
  assert.deepEqual([isolated(), free.wrote, existsSync(beside)], [false, true, true]);
  assert.notEqual(free.pid, first.pid);
  assert.equal((await choose(true)).status, 200);
  assert.deepEqual([isolated(), (await write()).wrote], [true, false]);
});

test("S-36 ASC-22 D5-04: local preparation refuses npm and python package sources without a download, a process or a file", async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient(), base = plan(home.home);
  const bin = join(home.home, "package-tools"), marker = join(home.home, "package-tool-ran");
  mkdirSync(bin);
  for (const name of ["npm", "npx", "pnpm", "uv", "uvx", "pip", "pip3", "python", "python3"])
    writeFileSync(join(bin, name), `#!/bin/sh\necho "$0" >> '${marker}'\n`, { mode: 0o755 });
  const path = process.env.PATH, fetches: string[] = [], originalFetch = globalThis.fetch;
  process.env.PATH = `${bin}:${path ?? ""}`;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") fetches.push(url.href);
    return originalFetch(input, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; if (path === undefined) delete process.env.PATH; else process.env.PATH = path; });
  const packages = {
    npm: { kind: "npm", package: "fixture", version: "1.0.0", bin: "fixture", node_version: "24.15.0", registry: "https://registry.npmjs.org" },
    python: { kind: "python", package: "fixture", version: "1.0.0", bin: "fixture", python_version: "3.12" },
  };
  for (const [kind, source] of Object.entries(packages))
    await assert.rejects(actions.invoke(caller, connectorLocalActions.prepare, { ...base, source }),
      (error: { code?: string; message?: string }) => error.code === "actions.input_invalid" && /\/source\/kind/.test(error.message ?? ""),
      `${kind}: the contract accepts only a program already on this machine`);
  assert.deepEqual(fetches, []);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(join(home.home, "runtime", "connectors")), false);
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
});

test("S-36 D5-04: removed install fields have no effect and removed install actions are not registered", async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient(), base = plan(home.home);
  const prepared = await actions.invoke(caller, connectorLocalActions.prepare, { ...base, installation_id: "11111111-1111-4111-8111-111111111111",
    source: { ...base.source, version: "1.0.0", runtime_version: "24.15.0", registry: "https://registry.npmjs.org" } }) as { authorization_id: string; setup: unknown };
  assert.deepEqual((prepared.setup as { local_setup: unknown }).local_setup,
    { source: base.source, args: base.args, cwd: base.cwd, environment_names: base.environment_names });
  const status = await actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id });
  assert.doesNotMatch(JSON.stringify([prepared, status]), /installation_id|runtime_version|registry/);
  for (const capability_id of ["connectors.local.cleanup", "connectors.cli.install"])
    await assert.rejects(actions.invoke(caller, { capability_id }, { installation_id: "11111111-1111-4111-8111-111111111111", authorization_id: prepared.authorization_id }),
      (error: { code?: string }) => error.code === "actions.missing", capability_id);
  assert.equal(existsSync(join(home.home, "runtime", "connectors")), false);
});
