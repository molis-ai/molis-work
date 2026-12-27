import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  RUNTIME_MCP_TOOLS,
  createMcpRuntimeContextHandlers,
  handleMcpMessage,
  serveMcpStdio,
  validateMolisWorkMcpLauncher,
} from "@molis-ai/molis-work-app-mcp";
import { MolisWorkServer, openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { changeMcpClientCredential, createMcpClientProof, dispatchCli, readCliJsonPayload, requireMcpRuntimeContextHost, withCliText } from "@molis-ai/molis-work-app-local-host/testing";
import { withImCache } from "../apps/local-host/dist/cloud-im-client.js";
import { actionGatewayHomeId } from "../apps/local-host/dist/action-gateway.js";
import { serveRuntimeContext } from "../apps/local-host/dist/mcp-context-gateway.js";
import { hostInstaller } from "../apps/local-host/dist/host-installer.js";
import { runLocalServiceCli } from "../apps/local-host/dist/cli-host.js";
import { EventEmitter } from "node:events";

test("P1-47 / 3C #16: binding_scope enum is unified on workspace_default and rejects legacy/invalid values without unbinding another project", async () => {
  const bindTool = RUNTIME_MCP_TOOLS.find(tool => tool.name === "molis_work_v1_context_bind");
  const createTool = RUNTIME_MCP_TOOLS.find(tool => tool.name === "molis_work_v1_context_create_and_bind");
  const unbindTool = RUNTIME_MCP_TOOLS.find(tool => tool.name === "molis_work_v1_context_unbind");
  assert.ok(bindTool && createTool && unbindTool);
  for (const tool of [bindTool, createTool, unbindTool]) {
    const scope = (tool.inputSchema.properties as Record<string, { enum?: string[] }>).binding_scope;
    assert.deepEqual(scope?.enum, ["session", "workspace_default"], tool.name);
  }

  const root = mkdtempSync(path.join(tmpdir(), "molis-pr37-binding-scope-"));
  const home = path.join(root, "home");
  const workspace = path.join(root, "repo");
  try {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const projA = await catalog.createProject({ display_name: "Alpha", actor_id: "user" });
    const projB = await catalog.createProject({ display_name: "Beta", actor_id: "user" });
    const host = {
      homeDirectory: home,
      webBaseUrl: "http://127.0.0.1:4173",
      runtimeContext: {
        runtime_id: "codex",
        stable_work_context_id: "sess-b",
        host_declares_stable: true,
        workspace: { canonical_path: workspace, realpath_verified: false },
      },
    };
    const context = { runtimeSessionId: "sess-b", runtimeSessionIdSource: "sessionId" as const };
    catalog.bindRuntimeContext({
      context: host.runtimeContext,
      project_id: projB.project_id,
      actor_id: "runtime:codex",
      binding_scope: "session",
    });
    catalog.close();

    // Direct handler path (embedded / non-preflight).
    const handlers = createMcpRuntimeContextHandlers({
      catalogs: {
        withCatalog: async (homeDirectory, operation) => {
          const opened = await openMolisWorkProjectCatalog({ homeDirectory });
          try { return await operation(opened); } finally { opened.close(); }
        },
      },
      connection: { connection: null, explicit: false, observe: () => "current", clear() {}, accept() {} },
      createError: (code, message) => new ActionError(code, message, { text_key: "common.error.invalid" }),
      requireHost: () => host,
      actorFor: () => "runtime:codex",
      authorizeBinding() {},
      deleteProject: async () => { throw new Error("unused"); },
      presentResolution: async (resolution) => JSON.stringify(resolution),
    });

    for (const badScope of ["workspace", "everywhere", "", 123, null]) {
      await assert.rejects(
        () => handlers.molis_work_v1_context_unbind({ project_id: projA.project_id, binding_scope: badScope }, context),
        (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
      );
      await assert.rejects(
        () => handlers.molis_work_v1_context_bind({ project_id: projA.project_id, binding_scope: badScope }, context),
        (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
      );
      await assert.rejects(
        () => handlers.molis_work_v1_context_create_and_bind({
          display_name: "Gamma",
          idempotency_key: "k-bad",
          binding_scope: badScope,
        }, context),
        (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
      );
    }

    // Embedded MolisWorkServer path must also reject legacy "workspace" without unbinding projB.
    const embedded = new MolisWorkServer("runtime", null, host);
    try {
      const reply = await embedded.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "molis_work_v1_context_unbind",
          arguments: { project_id: projA.project_id, binding_scope: "workspace" },
          _meta: { sessionId: "sess-b" },
        },
      }) as { result: { isError: boolean; content: Array<{ text: string }> } };
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.content[0]?.text ?? "", /"code":"actions\.input_invalid"/);
    } finally {
      await embedded.close();
    }

    const reopened = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      assert.equal(reopened.resolveRuntimeContext(host.runtimeContext).project?.project_id, projB.project_id);
    } finally {
      reopened.close();
    }

    // Resident gateway path must reject invalid binding_scope before opening any catalog.
    changeMcpClientCredential(home, "runtime:codex", "connect");
    let catalogOpens = 0;
    const req = Object.assign(new EventEmitter(), { headers: { "x-molis-work-client-proof": createMcpClientProof(home, "runtime:codex", home, "inst-1") }, method: "POST" });
    const chunks: Buffer[] = [];
    let statusCode = 0;
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      headersSent: false,
      writeHead(code: number) { statusCode = code; this.headersSent = true; return this; },
      end(this: EventEmitter, chunk?: string | Buffer) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        this.emit("finish");
        return this;
      },
      setHeader() {},
      getHeader() {},
    });
    await serveRuntimeContext(req as never, res as never, {
      operation: "context.tool",
      home_id: actionGatewayHomeId(home),
      instance_id: "inst-1",
      call_id: "11111111-2222-4333-8444-555555555555",
      metadata: {
        homeDirectory: home,
        webBaseUrl: "http://127.0.0.1:4173",
        runtimeContext: host.runtimeContext,
        molisWorkSessionId: null,
        nativeRuntimeSessionId: "sess-b",
        hostWorkContextId: null,
        panelId: null,
      },
      protocol: context,
      tool: {
        name: "molis_work_v1_context_unbind",
        arguments: { project_id: projA.project_id, binding_scope: "workspace" },
      },
    }, {
      home, credentialHome: home,
      host: { instanceId: "inst-1", lifecycle: () => "running", permissions: {} } as never,
      withCatalog: async () => { catalogOpens += 1; throw new Error("should not open catalog"); },
      deletion: { isPanelAlive: () => false, releaseProject: async () => {} },
    });
    assert.equal(statusCode, 400);
    assert.equal(catalogOpens, 0);
    assert.match(Buffer.concat(chunks).toString("utf8"), /actions\.input_invalid/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P2-27: context_host_missing directs users to Settings -> External AI Tools in en/zh/ja", () => {
  assert.throws(
    () => requireMcpRuntimeContextHost({ runtimeContextHost: null }),
    (error: unknown) =>
      error instanceof ActionError
      && error.code === "mcp.context_host_missing"
      && error.text_key === "workbench.mcp-access.error.context-host-missing"
      && !/\p{Script=Han}/u.test(error.message),
  );
  for (const lang of ["en", "zh", "ja"] as const) {
    const file = path.resolve(`apps/workbench/resources/locales/${lang}.json`);
    const dict = JSON.parse(readFileSync(file, "utf8")) as { messages?: Record<string, string> } & Record<string, string>;
    const value = (dict.messages ?? dict)["workbench.mcp-access.error.context-host-missing"];
    assert.ok(typeof value === "string" && value.length > 10, `${lang} missing context-host-missing copy`);
  }
});

test("P2-27: MCP advertises tools.listChanged, emits notifications/tools/list_changed only after initialize, and captures launcher stderr", async () => {
  const init = await handleMcpMessage({
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {} },
  }, {
    serverInfo: { name: "molis-work-mcp", version: "1.0.0" },
    tools: [],
    callTool: async () => "ok",
    formatToolError: () => "err",
  });
  assert.deepEqual((init?.result as { capabilities: { tools: unknown } }).capabilities.tools, { listChanged: true });

  const input = new PassThrough();
  const output = new PassThrough();
  const written: string[] = [];
  output.on("data", chunk => written.push(String(chunk)));
  let notify!: () => void;
  const serving = serveMcpStdio({
    input,
    output,
    onToolsChanged: fn => { notify = fn; },
    handleMessage: async message => message.method === "initialize"
      ? { jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "x", version: "1" } } }
      : { jsonrpc: "2.0", id: message.id, result: {} },
  });
  // Before initialize completes, tools/list_changed is suppressed.
  notify();
  input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }) + "\n");
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 20));
  notify();
  await new Promise(resolve => setTimeout(resolve, 20));
  input.end();
  await serving;
  const lines = written.join("").trim().split("\n").map(line => JSON.parse(line) as { method?: string; id?: number });
  assert.equal(lines[0]?.id, 1);
  assert.deepEqual(lines.slice(1), [{ jsonrpc: "2.0", method: "notifications/tools/list_changed" }]);
  output.destroy();

  const dir = mkdtempSync(path.join(tmpdir(), "molis-pr37-stderr-"));
  try {
    const launcher = path.join(dir, "fail.sh");
    writeFileSync(launcher, "#!/bin/sh\necho 'launcher-boom-detail' >&2\nexit 1\n");
    chmodSync(launcher, 0o755);
    const stderrLines: string[] = [];
    const valid = await validateMolisWorkMcpLauncher({
      runtime_id: "codex",
      launcher_path: launcher,
      home_directory: dir,
      plan_id: "stderr-test",
      onStderr: text => stderrLines.push(text),
    });
    assert.equal(valid, false);
    assert.match(stderrLines.join("\n"), /launcher-boom-detail/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P2-27: CLI reports structured ActionError for bad --json/--file and isolates service status under MOLIS_WORK_HOME", async () => {
  assert.throws(
    () => readCliJsonPayload(["--json", "{broken"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid" && error.text_key === "common.error.invalid",
  );
  assert.throws(
    () => readCliJsonPayload(["--json"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid" && error.text_key === "common.error.invalid",
  );
  assert.throws(
    () => readCliJsonPayload(["--file", "/definitely/missing/pr37.json"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.not_found" && error.text_key === "common.error.not-found",
  );
  assert.throws(
    () => readCliJsonPayload(["--json", "[]"]),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid" && error.text_key === "common.error.invalid",
  );

  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  try {
    const code = await withCliText(
      (key, values) => `DICT:${key}${values ? `(${JSON.stringify(values)})` : ""}`,
      () => dispatchCli(["v1", "review-request"], {
        home: async () => 0,
        plugin: async () => 0,
        install: async () => 0,
        service: async () => 0,
        uninstall: async () => 0,
        v1: async () => { readCliJsonPayload(["--json", "{bad"]); return 0; },
      }),
    );
    assert.equal(code, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /DICT:common\.error\.invalid/);
    assert.doesNotMatch(errors[0]!, /common\.error\.internal/);
  } finally {
    console.error = originalError;
  }

  const isolated = mkdtempSync(path.join(tmpdir(), "molis-pr37-home-"));
  const isolatedHome = path.join(isolated, "work-home");
  const prevHome = process.env.MOLIS_WORK_HOME;
  process.env.MOLIS_WORK_HOME = isolatedHome;
  try {
    assert.equal(hostInstaller.webService().userHomeDirectory, path.resolve(isolated));
    const exitCode = await runLocalServiceCli(["service", "status", "--json"]);
    assert.equal(exitCode, 1);
  } finally {
    if (prevHome === undefined) delete process.env.MOLIS_WORK_HOME;
    else process.env.MOLIS_WORK_HOME = prevHome;
    rmSync(isolated, { recursive: true, force: true });
  }
});

test("P2-29: CloudImCache keeps retracted messages intact when stale non-retracted copy arrives at same seq", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "molis-pr37-im-cache-"));
  try {
    withImCache(dir, cache => {
      cache.bind("proj-1", { id: "room-1", projectId: "remote-1", tenantId: "team-1", title: "Room", lastSequence: 1 });
      const base = {
        id: "m1",
        roomId: "room-1",
        sequence: 1,
        body: "secret text",
        clientId: "c1",
        threadId: null,
        authorUserId: "alice",
        authorDisplayName: "Alice",
        createdAt: 1_800_000_000,
        quoteId: null,
        sharedMessageId: null,
      };
      cache.save("room-1", [base], [], 1);
      cache.save("room-1", [{ ...base, body: "…", retractedAt: 1_800_000_010 }], [], 2);
      // Stale non-retracted copy at the same immutable sequence must never restore deleted text.
      cache.save("room-1", [base], [], 1);
      const stored = cache.message("room-1", "m1");
      assert.equal(stored?.body, "…");
      assert.equal(stored?.sequence, 1);
      assert.equal(stored?.retractedAt, 1_800_000_010);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
