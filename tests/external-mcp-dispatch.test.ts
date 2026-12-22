import assert from "node:assert/strict";
import test from "node:test";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { createPrologueNodeAdapter, AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createExternalMcpDirectory, EXTERNAL_MCP_PERMISSION, isMcpToolCapability } from "@molis-ai/molis-work-service-connectors";
import { authorizeMcpActions } from "../apps/local-host/dist/mcp-action-client.js";
import { actionErrorFromResponse, actionErrorResponse, actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { formatMcpToolError } from "@molis-ai/molis-work-app-mcp";
import { serveTestHost } from "./fixtures/test-home.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// PA-MCP-01: actual Molis registration and dispatch retain annotated tools and the existing effect boundaries.
test("real Prologue HTTP dispatch rechecks persisted action grants after DNS preparation, preserves cancellation and recovers", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "external-mcp-dispatch-"));
  const notes: string[] = [];
  const dispatched = Promise.withResolvers<void>();
  let gateDns = false;
  let entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const lookup = dns.lookup;
  // Delay a real DNS result in the actual Node adapter, after discovery and the
  // tool runner's entry check. No SDK deep import or alternative dispatch path.
  t.mock.method(dns, "lookup", async (...args: Parameters<typeof lookup>) => {
    const result = await lookup(...args);
    if (args[0] === "localhost" && gateDns) { gateDns = false; entered.resolve(); await release.promise; }
    return result;
  });
  syncBuiltinESMExports();
  const server = createServer(async (request, response) => {
    if (request.method === "DELETE") { response.writeHead(204).end(); return; }
    const parts: Buffer[] = []; for await (const part of request) parts.push(Buffer.from(part));
    const message = JSON.parse(Buffer.concat(parts).toString());
    if (message.id === undefined) { response.writeHead(202).end(); return; }
    let result: unknown;
    if (message.method === "initialize") result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "dispatch-test", version: "1" } };
    else if (message.method === "tools/list") {
      result = { tools: [{ name: "write_note", inputSchema: { type: "object", properties: { note: { type: "string", default: "not injected", "x-mcp-header": "note" } }, required: ["note"] } }] };
    } else if (message.method === "tools/call") {
      notes.push(message.params.arguments.note);
      if (message.params.arguments.note === "已经发出") { dispatched.resolve(); return; }
      result = { content: [{ type: "text", text: "Saved: " + message.params.arguments.note }] };
    } else { response.writeHead(400).end(); return; }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  // The grants are made the way a person makes them, through the access settings of the served Home. The calls stay in process: they pass their own
  // signal, and this file asserts what the server does when it fires, which a gateway call (a closed connection to the server) cannot show.
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const served = await serveTestHost(t, { home, host });
  const project = await served.createProject("MCP 最终派发");
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.mcp-dispatch", appVersion: "1.0.0" }, reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    storageRoot: join(home, "runtime"), modelConfiguration: async () => null, resolveCredential: () => null });
  const reference = project.reference;
  const directory = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
  try {
    const owner = { project_id: project.project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }, library = adapter.mcpLibrary!;
    const saved = await library.save(owner, { expected_version: 0, label: "写笔记", transport: "http", enabled: true, connect_timeout_ms: 5000, idle_timeout_ms: 5000,
      endpoint: `http://localhost:${address.port}/mcp`, auth: { kind: "none" } });
    await library.control(owner, saved.id, "connect");
    await host.withProject(reference, runtime => directory.sync(runtime, "prologue", library, owner));
    const user: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [EXTERNAL_MCP_PERMISSION] };
    const view = (await host.actionClient(reference).discover(user)).find(row => isMcpToolCapability(row.capability_id) && row.action.title === "write_note")!;
    assert.ok(view?.availability.available);
    const ref = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    const caller: ActionCallContext = { actor_id: "client-x", project_id: project.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "client-x" }, permissions: [] };
    const setGrant = async (enabled: boolean) => { await (enabled ? served.grant : served.revoke)(caller.actor_id, project.project_id, [view]); };
    await setGrant(true);
    let granted = await authorizeMcpActions(host, caller, reference);
    gateDns = true;
    const denied = assert.rejects(granted.service.invoke(granted.context, ref, { note: "已经撤权" }), { code: "EFFECT_NOT_AUTHORIZED" });
    await Promise.race([entered.promise, denied.then(() => { throw new Error("Call settled before DNS preparation gate"); })]);
    await setGrant(false); release.resolve(); await denied;
    assert.deepEqual(notes, [], "the actual remote write was never dispatched");

    await setGrant(true); granted = await authorizeMcpActions(host, caller, reference);
    assert.deepEqual(await granted.service.invoke(granted.context, ref, { note: "恢复授权" }), { text: "Saved: 恢复授权", truncated: false });
    assert.deepEqual(notes, ["恢复授权"]);

    entered = Promise.withResolvers<void>(); release = Promise.withResolvers<void>(); gateDns = true;
    const abort = new AbortController();
    const cancelled = await authorizeMcpActions(host, { ...caller, signal: abort.signal }, reference);
    const stopped = assert.rejects(cancelled.service.invoke(cancelled.context, ref, { note: "已经取消" }), { code: "CANCELLED" });
    await Promise.race([entered.promise, stopped.then(() => { throw new Error("Call settled before DNS preparation gate"); })]);
    abort.abort(); release.resolve(); await stopped;
    assert.deepEqual(notes, ["恢复授权"], "cancellation during preparation sends no tool call");
    assert.deepEqual(await granted.service.invoke(granted.context, ref, { note: "取消后仍可调用" }), { text: "Saved: 取消后仍可调用", truncated: false });
    assert.deepEqual(notes, ["恢复授权", "取消后仍可调用"]);

    // Cancellation after the server has written cannot claim nothing happened.
    // It must end the in-flight transport promptly and retain the uncertain result.
    const lateAbort = new AbortController();
    const sent = await authorizeMcpActions(host, { ...caller, signal: lateAbort.signal }, reference);
    const unknown = assert.rejects(sent.service.invoke(sent.context, ref, { note: "已经发出" }), { code: "EFFECT_RECONCILE_REQUIRED" });
    await Promise.race([dispatched.promise, unknown.then(() => { throw new Error("Call settled before remote write"); })]);
    lateAbort.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([unknown, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Cancellation did not stop transport before its 5-second timeout")), 2000);
    })]); } finally { clearTimeout(timer); }
    assert.deepEqual(notes, ["恢复授权", "取消后仍可调用", "已经发出"], "already committed remote content is not rolled back or retried");
  } finally {
    gateDns = false; release.resolve();
    t.mock.restoreAll(); syncBuiltinESMExports();
    await served.close(); directory.close(); await host.close(); await adapter.close();
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});

// RAC-2670 RAC-2671 RAC-2672: a scene's or a background task's permission that an MCP client does not hold (any more) is refused as a
// refusal (kind `forbidden`) at each of the checks that ask for one, so a reader that tells refusals from failures does not need this code;
// across the MCP process hop it reads back as forbidden (403, by the plugin SDK's one table); the tool result carries the same text key.
// The fourth check, a retained background task whose permission was withdrawn, is in tests/mcp-effect-authority.test.ts (ACA005-03/07).
test("RAC-2670 RAC-2671 RAC-2672 a permission an MCP client does not hold is refused with mcp.permission_revoked of kind forbidden, wherever it is checked", async t => {
  const home = await mkdtemp(join(tmpdir(), "mcp-permission-kind-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const caller: ActionCallContext = { actor_id: "client-permission-kind", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "client-permission-kind" }, permissions: [] };
  // No settings file (`home` not given): the client holds no grant, so no permission. The last argument turns the background check on.
  const { context } = await authorizeMcpActions(host, caller, undefined, undefined, undefined, () => undefined);
  const missing = ["fixture:write"];
  const refusedBy = async (attempt: () => unknown): Promise<unknown> => {
    try { await attempt(); } catch (error) { return error; }
    return assert.fail("a permission the client does not hold must be refused");
  };
  const checks: Array<[string, unknown]> = [
    ["validate_permissions", await refusedBy(() => context.validate_permissions!(missing))],
    ["assert_authority_current", await refusedBy(() => context.assert_authority_current!(undefined, missing))],
    ["retain_background_authority", await refusedBy(() => context.retain_background_authority!([], missing))],
  ];
  for (const [where, refusal] of checks) {
    assert.ok(refusal instanceof ActionError, where);
    assert.deepEqual([refusal.code, refusal.kind, refusal.text_key], ["mcp.permission_revoked", "forbidden", "workbench.mcp-access.error.revoked"], where);
    const { status, body } = actionErrorResponse(refusal);
    assert.equal(status, 403, `${where}: the status comes from the kind, by the one table in the plugin SDK`);
    const received = actionErrorFromResponse(status, body);
    assert.deepEqual([received.code, received.kind, received.message, received.text_key], ["mcp.permission_revoked", "forbidden", refusal.message, "workbench.mcp-access.error.revoked"], `${where}: the MCP process reads the same refusal back`);
    const expected = { error: refusal.message, code: "mcp.permission_revoked", text_key: "workbench.mcp-access.error.revoked" };
    assert.deepEqual(JSON.parse(formatMcpToolError(refusal)), expected, where);
    assert.deepEqual(JSON.parse(formatMcpToolError(refusal, "call-1")), { ...expected, call_id: "call-1" }, where);
  }
});

// P1-02 (S-inflight-dedupe / C-09): concurrent calls against a disconnected external MCP server coalesce into one
// reconnect with reference-counted cancellation and aggregated live-waiter authority checks.
test("P1-02: concurrent external MCP auto-reconnect isolates leader/follower cancellation and revocation", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "external-mcp-coalesce-"));
  const notes: string[] = [];
  let initCount = 0;
  let gateInit = false;
  let initEntered = Promise.withResolvers<void>();
  let initRelease = Promise.withResolvers<void>();
  const armInit = () => {
    initCount = 0;
    gateInit = true;
    initEntered = Promise.withResolvers<void>();
    initRelease = Promise.withResolvers<void>();
  };
  const server = createServer(async (request, response) => {
    if (request.method === "DELETE") { response.writeHead(204).end(); return; }
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    const message = JSON.parse(Buffer.concat(parts).toString()) as { id?: unknown; method: string; params?: { protocolVersion?: string; arguments?: { note?: string } } };
    if (message.id === undefined) { response.writeHead(202).end(); return; }
    let result: unknown;
    if (message.method === "initialize") {
      initCount += 1;
      if (gateInit) {
        gateInit = false;
        initEntered.resolve();
        await initRelease.promise;
      }
      if (response.destroyed || response.writableEnded) return;
      result = { protocolVersion: message.params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "coalesce-test", version: "1" } };
    } else if (message.method === "tools/list") {
      result = { tools: [{ name: "write_note", inputSchema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] } }] };
    } else if (message.method === "tools/call") {
      const note = String(message.params?.arguments?.note ?? "");
      notes.push(note);
      result = { content: [{ type: "text", text: `Saved: ${note}` }] };
    } else {
      response.writeHead(400).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(),
    boardPermission: sameProjectBoards,
    app: { appId: "io.molis.mcp-coalesce", appVersion: "1.0.0" },
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    storageRoot: join(home, "runtime"),
    modelConfiguration: async () => null,
    resolveCredential: () => null,
  });
  t.after(async () => {
    gateInit = false;
    initRelease.resolve();
    await adapter.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });

  const owner = { project_id: "coalesce-project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
  const library = adapter.mcpLibrary!;
  const saved = await library.save(owner, {
    expected_version: 0,
    label: "Coalesce MCP",
    transport: "http",
    enabled: true,
    connect_timeout_ms: 10_000, idle_timeout_ms: 10_000,
    endpoint: `http://127.0.0.1:${address.port}/mcp`,
    auth: { kind: "none" },
  });
  await library.control(owner, saved.id, "connect");
  const [tool] = (await library.list(owner))[0]!.tools;
  assert.ok(tool);

  const waitJoined = () => {
    // Call 6 of assertCurrent in callMcpTool -> prepare happens synchronously inside createInFlightCoalescer.run before parking.
    let checks = 0;
    const joined = Promise.withResolvers<void>();
    return {
      joined: joined.promise,
      track: () => {
        checks += 1;
        if (checks >= 6) joined.resolve();
      },
    };
  };

  // 1. Leader A aborts mid-reconnect -> A rejects immediately with actions.cancelled (499),
  //    while shared reconnect completes ONCE and surviving follower B finishes its call.
  await library.control(owner, saved.id, "disconnect");
  armInit();
  const abortA1 = new AbortController();
  const abortB1 = new AbortController();
  const callA1 = library.call!(owner, tool, { note: "from-A1" }, {
    signal: abortA1.signal,
    assertCurrent: () => { abortA1.signal.throwIfAborted(); },
    beforeDispatch: async () => { abortA1.signal.throwIfAborted(); },
  });
  await initEntered.promise;
  const b1 = waitJoined();
  const callB1 = library.call!(owner, tool, { note: "from-B1" }, {
    signal: abortB1.signal,
    assertCurrent: () => { b1.track(); abortB1.signal.throwIfAborted(); },
    beforeDispatch: async () => { abortB1.signal.throwIfAborted(); },
  });
  await b1.joined;
  const rejectedA1 = assert.rejects(callA1, (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "actions.cancelled");
    assert.equal(actionHttpStatus(error), 499);
    return true;
  });
  abortA1.abort();
  await rejectedA1;
  assert.equal(initCount, 1, "aborting leader A must not start a second reconnect");
  initRelease.resolve();
  assert.deepEqual(await callB1, { text: "Saved: from-B1", truncated: false });
  assert.equal(initCount, 1, "surviving follower B shares the single reconnect");
  assert.deepEqual(notes, ["from-B1"], "aborted leader A never dispatched its tool call");

  // 2. Follower B aborts while leader A's slow reconnect is still pending -> B exits immediately
  //    without blocking on A's slow connect, and A still completes cleanly.
  await library.control(owner, saved.id, "disconnect");
  armInit();
  const abortA2 = new AbortController();
  const abortB2 = new AbortController();
  const callA2 = library.call!(owner, tool, { note: "from-A2" }, {
    signal: abortA2.signal,
    assertCurrent: () => { abortA2.signal.throwIfAborted(); },
    beforeDispatch: async () => { abortA2.signal.throwIfAborted(); },
  });
  await initEntered.promise;
  const b2 = waitJoined();
  const callB2 = library.call!(owner, tool, { note: "from-B2" }, {
    signal: abortB2.signal,
    assertCurrent: () => { b2.track(); abortB2.signal.throwIfAborted(); },
    beforeDispatch: async () => { abortB2.signal.throwIfAborted(); },
  });
  await b2.joined;
  const rejectedB2 = assert.rejects(callB2, (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "actions.cancelled");
    assert.equal(actionHttpStatus(error), 499);
    return true;
  });
  abortB2.abort();
  await rejectedB2;
  assert.equal(initCount, 1);
  initRelease.resolve();
  assert.deepEqual(await callA2, { text: "Saved: from-A2", truncated: false });
  assert.equal(initCount, 1);
  assert.deepEqual(notes, ["from-B1", "from-A2"], "aborted follower B exited early and never dispatched");

  // 3. Leader A loses authority (without aborting its signal) while follower B remains authorized ->
  //    shared reconnect still completes for B, while A rejects with its own refusal and never dispatches.
  await library.control(owner, saved.id, "disconnect");
  armInit();
  let a3Authorized = true;
  const callA3 = library.call!(owner, tool, { note: "from-A3-revoked" }, {
    assertCurrent: () => { if (!a3Authorized) throw new ActionError("actions.forbidden", "leader-revoked", { text_key: "" }); },
    beforeDispatch: async () => { if (!a3Authorized) throw new ActionError("actions.forbidden", "leader-revoked", { text_key: "" }); },
  });
  await initEntered.promise;
  const b3 = waitJoined();
  const callB3 = library.call!(owner, tool, { note: "from-B3-authorized" }, {
    assertCurrent: () => { b3.track(); },
    beforeDispatch: async () => {},
  });
  await b3.joined;
  const rejectedA3 = assert.rejects(callA3, { code: "actions.forbidden", message: "leader-revoked" });
  a3Authorized = false;
  initRelease.resolve();
  assert.deepEqual(await callB3, { text: "Saved: from-B3-authorized", truncated: false });
  await rejectedA3;
  assert.equal(initCount, 1);
  assert.deepEqual(notes, ["from-B1", "from-A2", "from-B3-authorized"]);

  // 4. When every waiter aborts, the shared connect is cancelled and a subsequent caller reconnects cleanly.
  await library.control(owner, saved.id, "disconnect");
  armInit();
  const abortA4 = new AbortController();
  const abortB4 = new AbortController();
  const callA4 = library.call!(owner, tool, { note: "from-A4" }, { signal: abortA4.signal });
  await initEntered.promise;
  const b4 = waitJoined();
  const callB4 = library.call!(owner, tool, { note: "from-B4" }, {
    signal: abortB4.signal,
    assertCurrent: () => { b4.track(); },
  });
  await b4.joined;
  const rejectedA4 = assert.rejects(callA4, { code: "actions.cancelled" });
  const rejectedB4 = assert.rejects(callB4, { code: "actions.cancelled" });
  abortA4.abort();
  await rejectedA4;
  abortB4.abort();
  await rejectedB4;
  initRelease.resolve();
  assert.deepEqual(await library.call!(owner, tool, { note: "from-C4-fresh" }), { text: "Saved: from-C4-fresh", truncated: false });
  assert.deepEqual(notes, ["from-B1", "from-A2", "from-B3-authorized", "from-C4-fresh"]);
});

// P1-10 (ERROR-CODE-EXIT / C-02 / Decision 97): cancellations exit as actions.cancelled (499),
// locked() redacts secret-bearing ActionErrors without dropping code/kind/details/text_key,
// and non-cancellation Prologue refusals attach a shared text_key so localized UI never shows raw English 400 prose.
test("P1-10: MCP connect/refresh cancellation returns actions.cancelled (499), ActionError secrets are redacted, and Prologue refusals localize", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "external-mcp-errors-"));
  let mode: "ok" | "hang-init" | "hang-tools" | "fail-init" = "ok";
  let requestEntered = Promise.withResolvers<void>();
  let requestRelease = Promise.withResolvers<void>();
  const armHang = (next: "hang-init" | "hang-tools") => {
    mode = next;
    requestEntered = Promise.withResolvers<void>();
    requestRelease = Promise.withResolvers<void>();
  };
  const server = createServer(async (request, response) => {
    if (request.method === "DELETE") { response.writeHead(204).end(); return; }
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    const message = JSON.parse(Buffer.concat(parts).toString()) as { id?: unknown; method: string; params?: { protocolVersion?: string } };
    if (message.id === undefined) { response.writeHead(202).end(); return; }
    if (message.method === "initialize") {
      if (mode === "fail-init") {
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32000, message: "Upstream initialization refused" },
        }));
        return;
      }
      if (mode === "hang-init") {
        requestEntered.resolve();
        await requestRelease.promise;
        if (response.destroyed || response.writableEnded) return;
      }
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: { protocolVersion: message.params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "error-test", version: "1" } },
      }));
      return;
    }
    if (message.method === "tools/list") {
      if (mode === "hang-tools") {
        requestEntered.resolve();
        await requestRelease.promise;
        if (response.destroyed || response.writableEnded) return;
      }
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: { tools: [{ name: "ping_note", inputSchema: { type: "object", properties: {} } }] },
      }));
      return;
    }
    response.writeHead(400).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(),
    boardPermission: sameProjectBoards,
    app: { appId: "io.molis.mcp-errors", appVersion: "1.0.0" },
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    storageRoot: join(home, "runtime"),
    modelConfiguration: async () => null,
    resolveCredential: () => null,
  });
  t.after(async () => {
    mode = "ok";
    requestRelease.resolve();
    await adapter.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });

  const owner = { project_id: "errors-project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
  const library = adapter.mcpLibrary!;
  const saved = await library.save(owner, {
    expected_version: 0,
    label: "Errors MCP",
    transport: "http",
    enabled: true,
    connect_timeout_ms: 10_000, idle_timeout_ms: 10_000,
    endpoint: `http://127.0.0.1:${address.port}/mcp`,
    auth: { kind: "none" },
  });

  const assertCancelled499 = (error: unknown, label: string) => {
    assert.ok(error instanceof ActionError, `${label}: must throw ActionError`);
    assert.equal(error.code, "actions.cancelled", `${label}: code must be actions.cancelled`);
    assert.equal(actionHttpStatus(error), 499, `${label}: HTTP status must be 499`);
    assert.equal(error.text_key, "common.error.cancelled", `${label}: must carry common.error.cancelled`);
    const zh = localizeActionErrorResponse(error, "zh");
    assert.equal(zh.status, 499, `${label}: localized zh status must be 499`);
    assert.equal(zh.body.code, "actions.cancelled");
    assert.equal(/\p{Script=Han}/u.test(zh.body.error), true, `${label}: Chinese UI must get localized text, got: ${zh.body.error}`);
    assert.equal(zh.body.error.includes("MCP operation cancelled."), false, `${label}: must not leak raw English`);
    return true;
  };

  // 1. Pre-aborted connect exits via operationControl as actions.cancelled (499), not 400 agent.mcp_refused.
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    library.control(owner, saved.id, "connect", { signal: preAborted.signal }),
    error => assertCancelled499(error, "pre-aborted connect"),
  );

  // 2. In-flight connect cancelled via caller signal returns actions.cancelled (499).
  armHang("hang-init");
  const connectAbort = new AbortController();
  const pendingConnect = library.control(owner, saved.id, "connect", { signal: connectAbort.signal });
  await requestEntered.promise;
  connectAbort.abort();
  await assert.rejects(pendingConnect, error => assertCancelled499(error, "in-flight connect signal abort"));
  requestRelease.resolve();

  // 3. In-flight connect cancelled via control(..., "cancel") returns actions.cancelled (499).
  armHang("hang-init");
  const pendingControlCancel = library.control(owner, saved.id, "connect");
  await requestEntered.promise;
  await library.control(owner, saved.id, "cancel");
  await assert.rejects(pendingControlCancel, error => assertCancelled499(error, "in-flight connect control cancel"));
  requestRelease.resolve();

  // 4. In-flight refresh cancelled via caller signal returns actions.cancelled (499).
  mode = "ok";
  await library.control(owner, saved.id, "connect");
  armHang("hang-tools");
  const refreshAbort = new AbortController();
  const pendingRefresh = library.control(owner, saved.id, "refresh", { signal: refreshAbort.signal });
  await requestEntered.promise;
  refreshAbort.abort();
  await assert.rejects(pendingRefresh, error => assertCancelled499(error, "in-flight refresh signal abort"));
  requestRelease.resolve();

  // 5. Secret-bearing ActionError thrown inside locked() is redacted while preserving code, kind, details, and text_key.
  mode = "ok";
  await library.control(owner, saved.id, "disconnect");
  const rawSk = ["sk", "fixture", "9876543210"].join("-");
  const rawBearer = ["bearer", "fixture", "1234567890"].join("_");
  await assert.rejects(
    library.control(owner, saved.id, "connect", {
      assertCurrent: () => {
        throw new ActionError("connector.auth.failed", `Rejected ${rawSk} and ${rawBearer}`, {
          kind: "forbidden",
          details: { scope: "mcp-auth" },
          text_key: "common.error.forbidden",
        });
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "connector.auth.failed");
      assert.equal(error.kind, "forbidden");
      assert.equal(actionHttpStatus(error), 403);
      assert.deepEqual(error.details, { scope: "mcp-auth" });
      assert.equal(error.text_key, "common.error.forbidden");
      assert.equal(error.message.includes(rawSk), false, "sk-* secret must be redacted");
      assert.equal(error.message.includes(rawBearer), false, "bearer_* secret must be redacted");
      return true;
    },
  );
  const viewAfterSecret = (await library.list(owner)).find(entry => entry.id === saved.id);
  assert.equal(viewAfterSecret?.error?.includes(rawSk), false);
  assert.equal(viewAfterSecret?.error?.includes(rawBearer), false);

  // 6. Non-cancellation PrologueError carries a shared refusal text_key so Chinese UI never shows raw English 400 prose.
  mode = "fail-init";
  await assert.rejects(
    library.control(owner, saved.id, "connect"),
    (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "agent.mcp_refused");
      assert.equal(error.text_key, "common.error.upstream");
      const zh = localizeActionErrorResponse(error, "zh");
      assert.equal(zh.status, 400);
      assert.equal(zh.body.code, "agent.mcp_refused");
      assert.equal(/\p{Script=Han}/u.test(zh.body.error), true, `expected localized Chinese error, got: ${zh.body.error}`);
      assert.equal(zh.body.error.includes("Upstream initialization refused"), false);
      return true;
    },
  );
});
