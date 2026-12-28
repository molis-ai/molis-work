import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createAgentConnectorPorts, withConnectorConnections, withConnectorObservations } from "@molis-ai/molis-work-service-connectors";
import { manageProjectMcp } from "@molis-ai/molis-work-service-connectors/testing";
import { createPrologueNodeAdapter, type PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
const input = { label: "Original", expected_version: 0, enabled: true, transport: "http" as const,
  connect_timeout_ms: 5_000, idle_timeout_ms: 5_000, endpoint: "https://mcp.example.test/", auth: { kind: "none" as const } };

async function fixture(t: TestContext, configure?: (home: string) => Partial<PrologueNodeAdapterOptions>) {
  const home = await mkdtemp(join(tmpdir(), "project-mcp-owner-"));
  const adapter = await createPrologueNodeAdapter({ storageRoot: join(home, "runtime"), app: { appId: "molis.mcp.test", appVersion: "1.0.0" },
    permissions: testPermissionService(), boardPermission: sameProjectBoards, modelConfiguration: async () => null, ...configure?.(home) });
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  return { home, library: adapter.mcpLibrary!, lifecycle: adapter.sessionLifecycle!, withEffect: adapter.withEffect, credentials: () => withConnectorConnections(home, store => store.list("mcp-bearer")) };
}

function barrier() {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  return { wait: () => { entered.resolve(); return release.promise; }, release: release.resolve,
    reached: (operation: Promise<unknown>) => Promise.race([entered.promise, operation.then(() => assert.fail("operation finished before its checkpoint"))]) };
}

for (const position of ["before credential", "after credential"] as const) {
  test(`C-09: cancellation ${position} storage leaves no project MCP configuration or credential`, async t => {
    const gate = barrier(), abort = new AbortController();
    const { library, credentials } = await fixture(t, home => {
      const port = createAgentConnectorPorts(home);
      return { saveMcpConnection: async (request, check) => {
        if (position === "before credential") await gate.wait();
        const connection = await port.saveMcpConnection(request, check);
        if (position === "after credential") await gate.wait();
        return connection;
      } };
    });
    const saved = await library.save(owner, input);
    const pending = library.save(owner, { ...input, id: saved.id, expected_version: saved.version, auth: { kind: "replace-secret", secret: "fixture-value" } }, { signal: abort.signal });
    await gate.reached(pending);
    assert.equal(credentials().length, position === "after credential" ? 1 : 0);
    abort.abort(); gate.release();
    await assert.rejects(pending, /cancelled/i);
    const [current] = await library.list(owner);
    assert.equal(current?.version, saved.version);
    assert.equal(current?.credential, "none");
    assert.equal(credentials().length, 0);
  });
}

test("C-11: a project's own MCP servers go with it, and so does what their programs kept; another project's stay", async t => {
  const forgotten: string[] = [];
  let stuck = true;
  const { library, lifecycle } = await fixture(t, () => ({ mcpProgramFolders: { folder: async () => assert.fail("nothing starts"), forget: async name => { if (stuck) { stuck = false; throw new Error("the folder would not go"); } forgotten.push(name); } } }));
  const other = { ...owner, project_id: "another" }, [mine, theirs] = [await library.save(owner, input), await library.save(other, input)];
  await assert.rejects(lifecycle.removeProject(owner.project_id), /would not go/u);
  assert.deepEqual((await library.list(owner)).map(server => server.id), [mine.id], "still there to be removed again");
  await lifecycle.removeProject(owner.project_id);
  assert.deepEqual(await library.list(owner), []);
  assert.deepEqual((await library.list(other)).map(server => server.id), [theirs.id]);
  assert.deepEqual(forgotten, [`project-${mine.id}`]);
});

test("C-09: the MCP store rechecks the enclosing operation after the saving action's last await", async t => {
  const { library, withEffect } = await fixture(t);
  const gate = barrier();
  let current = true, refused = false;
  const pending = withEffect({ beforeEffect() {}, assert_current() { if (!current) { refused = true; throw new Error("enclosing run withdrew"); } } },
    () => library.save(owner, input, { beforeDispatch: gate.wait }));
  await gate.reached(pending);
  current = false; gate.release();
  await assert.rejects(pending, { code: "agent.mcp_refused", message: /STORAGE_UNAVAILABLE/ });
  assert.equal(refused, true, "the collection checked the enclosing run again before commit");
  assert.deepEqual(await library.list(owner), []);
});

test("D6: concurrent ordinary MCP saves commit in order and a stale credential binding creates no secret", async t => {
  const { library, credentials } = await fixture(t, home => ({ saveMcpConnection: createAgentConnectorPorts(home).saveMcpConnection }));
  const initial = await library.save(owner, input);
  const edit = { ...input, id: initial.id, expected_version: initial.version };
  const gate = barrier(), first = library.save(owner, { ...edit, label: "First" }, { beforeDispatch: gate.wait });
  await gate.reached(first);
  const later = library.save(owner, { ...edit, label: "Second" });
  const credential = library.save(owner, { ...edit, auth: { kind: "replace-secret", secret: "fixture-value" } });
  const refused = assert.rejects(credential, { code: "agent.mcp_refused", kind: "invalid", text_key: "workbench.agent-host.error.service-settings-changed" });
  gate.release();
  const [a, b] = await Promise.all([first, later]);
  await refused;
  assert.deepEqual([a.label, b.label, b.version], ["First", "Second", a.version + 1]);
  const [current] = await library.list(owner);
  assert.deepEqual([current?.label, current?.version, current?.credential], ["Second", b.version, "none"]);
  assert.equal(credentials().length, 0);
});

test("C-09: a finished project MCP check cannot record success after the caller withdraws", async t => {
  const { home, library } = await fixture(t);
  const saved = await library.save(owner, input);
  const gate = barrier();
  let inspected = false, current = true;
  t.mock.method(library, "control", async () => { inspected = true; });
  const pending = manageProjectMcp(home, { library: async () => library, refresh: async () => {} }, {
    actor_id: "person", project_id: owner.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [],
    beforeEffect: async () => { if (inspected) await gate.wait(); }, assert_authority_current: () => { assert.ok(current, "caller withdrew"); },
  }, { action: "check", connection_id: saved.id });
  await gate.reached(pending);
  current = false; gate.release();
  await assert.rejects(pending, /caller withdrew/);
  assert.equal(withConnectorObservations(home, store => store.read(saved.id), true)?.check, undefined);
});

test("C-09: changing a project MCP configuration during the final authority check leaves no receipt for the next revision", async t => {
  const { home, library } = await fixture(t);
  const saved = await library.save(owner, input);
  let inspected = false;
  t.mock.method(library, "control", async () => { inspected = true; });
  const pending = manageProjectMcp(home, { library: async () => library, refresh: async () => {} }, {
    actor_id: "person", project_id: owner.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [],
    beforeEffect: async () => {
      if (!inspected) return;
      inspected = false;
      const changed = await library.save(owner, { ...input, id: saved.id, label: "New name", expected_version: saved.version });
      assert.equal(changed.connection_identity, saved.connection_identity, "the same target can have a newer configuration");
      assert.notEqual(changed.version, saved.version);
    },
  }, { action: "check", connection_id: saved.id });
  await assert.rejects(pending, { code: "connector.project_mcp.changed", text_key: "workbench.connectors.error.check-changed" });
  assert.equal(withConnectorObservations(home, store => store.read(saved.id), true)?.check, undefined);
});

test("C-09: withdrawal during MCP account resolution prevents the handshake and withdrawal during disconnect prevents removal", async t => {
  const resolving = barrier(), disconnecting = barrier();
  let holdAccount = false, requests = 0, current = true;
  const transport = createServer(async (req, res) => {
    requests++;
    if (req.method === "DELETE") { await disconnecting.wait(); res.writeHead(204).end(); return; }
    if (req.method === "GET") { res.writeHead(405).end(); return; }
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(Buffer.from(part));
    const msg = JSON.parse(Buffer.concat(parts).toString()) as { method: string; id?: number; params?: { protocolVersion: string } };
    if (msg.id === undefined) { res.writeHead(202).end(); return; }
    res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "fixture-session" }).end(JSON.stringify({
      jsonrpc: "2.0", id: msg.id, result: msg.method === "initialize"
        ? { protocolVersion: msg.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } : { tools: [] },
    }));
  });
  await new Promise<void>(resolve => transport.listen(0, "127.0.0.1", resolve));
  t.after(() => { disconnecting.release(); transport.closeAllConnections(); return new Promise<void>(resolve => transport.close(() => resolve())); });
  const address = transport.address(); assert.ok(address && typeof address === "object");
  const { library } = await fixture(t, () => ({ resolveMcpConnection: async () => {
    if (holdAccount) await resolving.wait();
    return { revision: "1", assertCurrent() {} };
  } }));
  const saved = await library.save(owner, { ...input, endpoint: `http://127.0.0.1:${address.port}/`, auth: { kind: "connection", connection_id: "account" } });
  let refused = false;
  const control = { assertCurrent() { if (!current) { refused = true; throw new Error("caller withdrew"); } } };
  holdAccount = true;
  const connect = library.control(owner, saved.id, "connect", control);
  await resolving.reached(connect);
  current = false; resolving.release();
  await assert.rejects(connect, /caller withdrew/);
  assert.equal(requests, 0);
  current = true; refused = false;
  await library.control(owner, saved.id, "connect", control);
  assert.equal((await library.list(owner))[0]?.health, "connected");
  const remove = library.control(owner, saved.id, "remove", control);
  await disconnecting.reached(remove);
  current = false; disconnecting.release();
  await assert.rejects(remove, { code: "agent.mcp_refused", message: /STORAGE_UNAVAILABLE/ });
  assert.equal(refused, true, "removal checked the caller again after disconnect");
  assert.equal((await library.list(owner))[0]?.version, saved.version);
});
