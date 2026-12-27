import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { createCommandDispatchGuard } from "@molis-ai/molis-work-service-agent-host/testing";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { capability, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { isTerminalAgentPhase, type AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
type NodeHostModule = {
  createNodeHost(options?: { storageRoot?: string; beforeCommandDispatch?: ReturnType<typeof createCommandDispatchGuard> }): {
    declareSandbox(input: { posture: "workspace-write" }): Promise<void>;
    authorizeRoot(input: { path: string }): Promise<{ readonly ref: { readonly kind: "authorized-root"; readonly id: string; readonly revision: number } }>;
    runCommand(input: {
      commandId?: string;
      rootRef: { readonly kind: "authorized-root"; readonly id: string; readonly revision: number };
      executable: string;
      argv: readonly string[];
      cwd: string;
      envAllowlist: readonly string[];
      timeoutMs: number;
    }): Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean; timedOut: boolean; cancelled: boolean }>;
    startBackgroundCommand(input: {
      commandId?: string;
      rootRef: { readonly kind: "authorized-root"; readonly id: string; readonly revision: number };
      executable: string;
      argv: readonly string[];
      cwd: string;
      envAllowlist: readonly string[];
      timeoutMs: number;
    }): Promise<{ commandId: string }>;
    openInteractive(input: {
      commandId?: string;
      rootRef: { readonly kind: "authorized-root"; readonly id: string; readonly revision: number };
      executable: string;
      argv: readonly string[];
      cwd: string;
      envAllowlist: readonly string[];
      timeoutMs: number;
    }): Promise<{ sessionId: string }>;
    closeInteractive(sessionId: string): Promise<void>;
    cancelCommand(commandId: string): Promise<boolean>;
    closeStorage(): Promise<void>;
  };
};
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node")) as NodeHostModule;

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };
async function until<T>(read: () => Promise<T | undefined>, message: string): Promise<T> {
  for (const limit = Date.now() + 12_000; ;) {
    const result = await read(); if (result !== undefined) return result;
    assert.ok(Date.now() < limit, message); await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function fixture(t: TestContext, tool: "run-command" | "start-command", execution: AgentStartExecution) {
  const root = await mkdtemp(join(tmpdir(), "molis-run-dispatch-")), queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project", "project-assistant-c09", "project-c09", "project-tools"] }) });
  let requests = 0;
  const modelEndpoint = await loopbackModel(t, async () => ++requests === 1
    ? cogniaScriptedResponse({ name: tool, input: { executable: "node", argv: ["-e", "require('node:fs').writeFileSync('effect.txt','executed')"] } })
    : cogniaScriptedResponse(undefined, "Finished checking the command receipt."));
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "f71341ff-d63d-4c26-8d1f-0b9b1c5def59", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "fixture", actor_id: "person" }, directory = { canonical_path: root, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, title: "Original dispatch" });
  const started = await adapter.start({ ...owner, session, directory, role_id: "worker", task: "Run the specified command once.", budget: { max_turns: 2 },
    role: { role_id: "worker", execution: "operate", prompts: [], host_tools: [tool] } }, execution);
  const review = await until(async () => queue.list(owner.project_id, "pending")[0], "command did not reach original SDK approval");
  assert.equal(review.kind, "command");
  return { root, queue, adapter, started, review,
    approve: () => queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: owner.actor_id }),
    settled: () => until(async () => { const view = await adapter.read(started.ref); return ["completed", "failed", "cancelled", "stopped"].includes(view.phase) ? view : undefined; }, "original run did not settle"),
  };
}

for (const tool of ["run-command", "start-command"] as const) {
  test(`APR-11: ${tool} retains its original authority across approval and the last dispatch await`, { timeout: 30_000 }, async t => {
    let active = true, armed = false, waiting = false; const release = deferred();
    t.after(() => release.resolve());
    const f = await fixture(t, tool, { assertBeforeDispatch: () => { if (!active) throw new Error("original authority revoked"); },
      beforeDispatch: async () => { if (armed) { waiting = true; await release.promise; } } });
    armed = true; const approval = await f.approve();
    await until(async () => waiting ? true : undefined, "no final dispatch authority check");
    await assert.rejects(readFile(join(f.root, "effect.txt")), { code: "ENOENT" });
    active = false; release.resolve(); await f.settled();
    await assert.rejects(readFile(join(f.root, "effect.txt")), { code: "ENOENT" });
    assert.equal(approval.status, "approved", "the refusal happened after the original human approval");
  });

  test(`APR-11: unchanged ${tool} still performs the approved real command`, { timeout: 30_000 }, async t => {
    const f = await fixture(t, tool, { beforeDispatch: async () => {}, assertBeforeDispatch: () => {} });
    await f.approve();
    // writeFileSync creates the file before it writes, so an empty file is a command still writing, not its result.
    const value = await until(async () => readFile(join(f.root, "effect.txt"), "utf8").then(text => text || undefined).catch(error => { if (error.code === "ENOENT") return undefined; throw error; }), "approved command never wrote its result");
    assert.equal(value, "executed"); await f.settled();
  });
}

test("APR-11: cancelling an approved background command during dispatch preparation never spawns it", { timeout: 30_000 }, async t => {
  let armed = false, waiting = false; const release = deferred();
  t.after(() => release.resolve());
  const f = await fixture(t, "start-command", { beforeDispatch: async () => { if (armed) { waiting = true; await release.promise; } } });
  armed = true; await f.approve();
  await until(async () => waiting ? true : undefined, "background dispatch did not reach its wait");
  await f.adapter.control(f.started.ref, { kind: "stop" });
  release.resolve(); await f.settled();
  await assert.rejects(readFile(join(f.root, "effect.txt")), { code: "ENOENT" });
});

test("APR-07/08/11: the original command is reused across rounds and restart; changed argv stays pending", { timeout: 65_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-command-permission-")));
  const owner = { project_id: "project", plugin_id: "c98a12f7-caa4-43e3-b535-3de7599dedf7", install_id: "fixture", actor_id: "person" };
  const directory = { canonical_path: root, realpath_verified: true };
  const output = "original-output";
  const longArgument = "Reviewed argument ".repeat(750) + "END";
  const pending = [{ name: "run-command", input: { executable: "node", argv: ["-e", "require('node:fs').appendFileSync('receipt.txt', 'ran\\n')", longArgument] } }];
  let send = true, directoryAvailable = true, waitDispatch = false, waiting = false;
  const barrier = deferred();
  const modelEndpoint = await loopbackModel(t, async () => {
    if (send) { send = false; return cogniaScriptedResponse(pending[0]); }
    return cogniaScriptedResponse(undefined, "Finished checking the command receipt.");
  });
  const check = () => { if (!directoryAvailable) throw new Error("original directory revoked"); };
  const permissionDb = memoryPermissionDatabase();
  const permissions = createPermissionService({ database: permissionDb.database, host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined } });
  await permissions.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: owner.project_id }, owner.project_id, "cautious");
  const make = async () => {
    const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project", "project-assistant-c09", "project-c09", "project-tools"] }) });
    const adapter = await createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards, app: { appId: "c00c6e3a-7b6e-497c-bf8e-97a11a85bd26", appVersion: "1.0.0" },
      storageRoot: join(root, "runtime"), reviewQueue: queue,
      checks: { holdCommandWorkspace: async (project, id, path) => {
        assert.deepEqual([project, id, path], [owner.project_id, output, root]);
        check();
        return { assertCurrent: check, beforeEffect: check };
      } },
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
      resolveCredential: () => "test-only" });
    return { queue, adapter };
  };
  let { adapter, queue } = await make();
  t.after(async () => { barrier.resolve(); await adapter.close(); permissionDb.close(); await rm(root, { recursive: true, force: true }); });
  const session = await adapter.createSession({ ...owner, title: "Original Coding session" });
  const subject = { kind: "work" as const, actor_id: owner.actor_id, project_id: owner.project_id,
    work: { owner_id: owner.plugin_id, id: session.session_id },
    executor: { plugin_id: owner.plugin_id, install_id: owner.install_id, role_id: "worker", installation_generation: "original" } };
  const start = async (beforeDispatch?: () => Promise<void>) => {
    send = true;
    return adapter.start({ ...owner, session, directory, role_id: "worker", task: "Run the specified local fixture.", budget: { max_turns: 2 },
      role: { role_id: "worker", execution: "operate", prompts: [], host_tools: ["run-command"],
        directories: { default: output, read_write: [output], read: [], directories_revision: "original", execution: { kind: "folder", workspace_id: output } } } }, {
      delegation: { subject, session_owner_id: owner.project_id }, beforeDispatch,
    });
  };
  const settle = (run: Awaited<ReturnType<typeof start>>) => until(async () => {
    const view = await adapter.read(run.ref);
    return ["completed", "failed", "cancelled", "stopped"].includes(view.phase) ? view : undefined;
  }, "the original command round did not settle");
  const proposal = (run: Awaited<ReturnType<typeof start>>) => until(async () => queue.list(owner.project_id, "pending").find(row =>
    row.run?.run_id === run.ref.run_id && queue.hasExactPermission(row.review_id)), "no live original command candidate");
  const first = await start(), review = await proposal(first);
  await assert.rejects(readFile(join(root, "receipt.txt")), { code: "ENOENT" });
  const held = queue.exactPermission(review.review_id, review.reference.version)!;
  assert.equal(held.scope.kind, "command-exact");
  assert.deepEqual(JSON.parse(held.scope.input_json).args, pending[0]!.input.argv);
  assert.deepEqual(held.subject, subject);
  const previous = (await adapter.delegations.read(subject))!;
  const control = { assertCurrent: held.assertPending, beforeEffect: held.beforeEffect };
  const selected = await adapter.delegations.grant(subject, { expected_version: previous.storage_version, mode: "automatic",
    scopes: [held.scope], expires_at: null }, control);
  await settle(first);
  await assert.rejects(readFile(join(root, "receipt.txt")), { code: "ENOENT" });

  for (const restart of [false, true]) {
    if (restart) { await adapter.close(); ({ adapter, queue } = await make()); }
    const run = await start();
    await settle(run); await queue.refresh(owner.project_id);
    const actual = queue.list(owner.project_id).find(row => row.run?.run_id === run.ref.run_id);
    assert.ok(actual);
    const receipt = queue.receipt(actual.review_id);
    assert.equal(receipt?.source?.kind, "delegation", JSON.stringify(receipt));
    if (receipt.source?.kind === "delegation") assert.equal(receipt.source.delegation.id, selected.selection_id);
    assert.equal(await readFile(join(root, "receipt.txt"), "utf8"), "ran\n".repeat(restart ? 2 : 1));
  }

  const originalArgs = pending[0]!.input.argv;
  pending[0]!.input.argv = ["-e", "require('node:fs').writeFileSync('different.txt', 'new input')"];
  const different = await start(), differentReview = await proposal(different);
  await assert.rejects(readFile(join(root, "different.txt")), { code: "ENOENT" });
  await queue.respond({ review_id: differentReview.review_id, version: differentReview.reference.version, actor_id: owner.actor_id, decision: "reject" });
  await settle(different);
  pending[0]!.input.argv = originalArgs;
  waitDispatch = true;
  const same = await start(async () => {
    const row = queue.list(owner.project_id).at(-1);
    if (waitDispatch && row && queue.receipt(row.review_id)?.source?.kind === "delegation") {
      waiting = true;
      await barrier.promise;
    }
  });
  await until(async () => waiting ? true : undefined, "authorized command did not reach the dispatch boundary");
  directoryAvailable = false;
  barrier.resolve();
  await settle(same);
  assert.equal(await readFile(join(root, "receipt.txt"), "utf8"), "ran\nran\n", "loss of the exact directory at the final wait prevents a new process");
});

type GuardStore = Parameters<typeof createCommandDispatchGuard>[0];
type GuardControl = NonNullable<ReturnType<GuardStore["getStore"]>>;

async function commandBoundary(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-node-dispatch-")));
  const guards: GuardStore = new AsyncLocalStorage<GuardControl>();
  const host = createNodeHost({ storageRoot: join(root, "runtime"), beforeCommandDispatch: createCommandDispatchGuard(guards, () => {}) });
  await host.declareSandbox({ posture: "workspace-write" });
  const { ref: rootRef } = await host.authorizeRoot({ path: root });
  t.after(async () => {
    await host.closeStorage().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });
  const marker = join(root, "ran.txt");
  const request = {
    commandId: "original-command",
    rootRef,
    executable: "node",
    argv: ["-e", "require('node:fs').appendFileSync('ran.txt','ok\\n')"],
    cwd: ".",
    envAllowlist: ["PATH"] as readonly string[],
    timeoutMs: 5000,
  };
  return { root, marker, guards, host, rootRef, request };
}

test("APR-11: a single command cancelled before it has a pid cannot spawn after preparation", async t => {
  const f = await commandBoundary(t);
  const entered = deferred();
  const release = deferred();
  const roundLive = true;
  const control: GuardControl = {
    assertCurrent() {
      assert.equal(roundLive, true);
    },
    beforeEffect: async () => {
      entered.resolve();
      await release.promise;
    },
  };
  const result = f.guards.run(control, () => f.host.runCommand(f.request));
  const refused = assert.rejects(result, { code: "CANCELLED" });
  await entered.promise;
  assert.equal(await f.host.cancelCommand(f.request.commandId), true, "the real NodeHost cancels the preparing command before spawn");
  assert.equal(roundLive, true, "single-call timeout does not stop the whole Run");
  release.resolve();
  await refused;
  await assert.rejects(readFile(f.marker, "utf8"), { code: "ENOENT" });
  const ok = await f.guards.run(control, () => f.host.runCommand(f.request));
  assert.equal(ok.exitCode, 0);
  assert.equal(await readFile(f.marker, "utf8"), "ok\n", "the completed preparation retains no cancellation entry");
});

test("APR-11: cancellation belongs to the original command; duplicate and missing ids cannot share preparation", async t => {
  const f = await commandBoundary(t);
  const entered = deferred();
  const release = deferred();
  const control: GuardControl = {
    assertCurrent() {},
    beforeEffect: async () => {
      entered.resolve();
      await release.promise;
    },
  };
  const original = f.guards.run(control, () => f.host.runCommand(f.request));
  await entered.promise;
  await assert.rejects(f.guards.run(control, () => f.host.runCommand(f.request)), { code: "COMMAND_FAILED" });
  await assert.rejects(readFile(f.marker, "utf8"), { code: "ENOENT" });
  await assert.rejects(f.guards.run(control, () => f.host.runCommand({ ...f.request, commandId: undefined })), { code: "agent.review_not_permitted" });
  await f.host.cancelCommand("another-command");
  release.resolve();
  const completed = await original;
  assert.equal(completed.exitCode, 0);
  assert.equal(await readFile(f.marker, "utf8"), "ok\n");
  await assert.rejects(f.host.runCommand({ ...f.request, commandId: "without-control" }), { code: "agent.review_not_permitted" });
  assert.equal(await readFile(f.marker, "utf8"), "ok\n");
});

test("APR-11: replacement async context cannot rescue an old command after its authority changed", async t => {
  const f = await commandBoundary(t);
  const entered = deferred();
  const release = deferred();
  let active = true;
  const old: GuardControl = {
    assertCurrent() {
      if (!active) throw new Error("old authority revoked");
    },
    beforeEffect: async () => {
      entered.resolve();
      await release.promise;
    },
  };
  const result = f.guards.run(old, () => f.host.runCommand(f.request));
  const refused = assert.rejects(result, /old authority revoked/);
  await entered.promise;
  active = false;
  await f.guards.run({ beforeEffect() {}, assertCurrent() {} }, async () => {
    release.resolve();
    await refused;
  });
  await assert.rejects(readFile(f.marker, "utf8"), { code: "ENOENT" });
  const ok = await f.guards.run({ beforeEffect() {}, assertCurrent() {} }, () => f.host.runCommand(f.request));
  assert.equal(ok.exitCode, 0);
  assert.equal(await readFile(f.marker, "utf8"), "ok\n", "authority failure also releases only its own preparation entry");
});

test("APR-11: interactive spawns are fail-closed without control, with revoked non-stdio control, or with revoked stdio transport", async t => {
  const f = await commandBoundary(t);
  const interactiveMarker = join(f.root, "interactive.txt");
  const interactiveRequest = {
    rootRef: f.rootRef,
    executable: "node",
    argv: ["-e", "require('node:fs').appendFileSync('interactive.txt','spawned\\n'); setTimeout(() => {}, 5000);"],
    cwd: ".",
    envAllowlist: ["PATH"] as readonly string[],
    timeoutMs: 5000,
  };

  // 1. Missing control must fail closed (never fall through to open spawn).
  await assert.rejects(f.host.openInteractive(interactiveRequest), { code: "agent.review_not_permitted" });
  await assert.rejects(readFile(interactiveMarker, "utf8"), { code: "ENOENT" });

  // 2. Non-stdio control whose beforeEffect or post-await assertCurrent fails must refuse before spawn.
  let live = true;
  const nonStdioRevoked: GuardControl = {
    assertCurrent() {
      if (!live) throw new Error("non-stdio interactive revoked");
    },
    async beforeEffect() {
      live = false;
    },
  };
  await assert.rejects(f.guards.run(nonStdioRevoked, () => f.host.openInteractive(interactiveRequest)), /non-stdio interactive revoked/);
  await assert.rejects(readFile(interactiveMarker, "utf8"), { code: "ENOENT" });

  // 3. Stdio MCP maintenance control still runs dual synchronous fence and rejects when transport is revoked.
  const stdioRevoked: GuardControl = {
    assertCurrent() {},
    beforeEffect() {},
    mcp: {
      maintenance: {
        kind: "stdio",
        source: "test-mcp",
        connection: "conn-1",
        control: {
          assertCurrent() {
            throw new Error("stdio transport revoked");
          },
          beforeEffect() {},
        },
      },
    },
  };
  await assert.rejects(f.guards.run(stdioRevoked, () => f.host.openInteractive(interactiveRequest)), /stdio transport revoked/);
  await assert.rejects(readFile(interactiveMarker, "utf8"), { code: "ENOENT" });

  // 4. Valid control allows interactive spawn and cleanly closes it.
  let beforeEffectCalls = 0;
  const activeControl: GuardControl = {
    assertCurrent() {},
    beforeEffect() {
      beforeEffectCalls += 1;
    },
  };
  const opened = await f.guards.run(activeControl, () => f.host.openInteractive(interactiveRequest));
  t.after(() => f.host.closeInteractive(opened.sessionId));
  assert.equal(beforeEffectCalls, 1);
  await f.host.closeInteractive(opened.sessionId);
});

test("APR-11: an async final Run fence is refused before a model request", { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-run-sync-fence-")); let requests = 0;
  const modelEndpoint = await loopbackModel(t, async () => { requests++; return cogniaScriptedResponse(); });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService({ cautious: ["project", "project-assistant-c09", "project-c09", "project-tools"] }), boardPermission: sameProjectBoards, app: { appId: "856a8af6-3d90-409b-ab28-ce0a93f7131b", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "fixture", actor_id: "person" };
  const session = await adapter.createSession({ ...owner, role_id: "reader", title: "Bad final fence" });
  const handle = await adapter.start({ ...owner, session, role_id: "reader", task: "Say done", role: {
    role_id: "reader", execution: "read-only", prompts: [], host_tools: [] } }, { assertBeforeDispatch: async () => {} });
  const failed = await until(async () => { const view = await adapter.read(handle.ref); return view.phase === "failed" ? view : undefined; }, "asynchronous authority was not refused");
  assert.match(failed.stop_reason ?? "", /EFFECT_NOT_AUTHORIZED/);
  assert.equal(requests, 0);
});

test("P1-15 ai-05 C-09: plugin disable and caller revocation stop the live SDK run via revocationSignal, never report succeeded on the work graph, and parent work does not continue", { timeout: 30_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-run-c09-workgraph-")));
  const permissionDb = memoryPermissionDatabase();
  const permissions = createPermissionService({ database: permissionDb.database, host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined } });
  const pluginId = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const owner = { project_id: "project-c09", plugin_id: pluginId, install_id: "inst-c09", actor_id: "person" };
  const human = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: owner.project_id };
  await permissions.patchToggle(human, {
    scope: { kind: "partition", partitionId: owner.project_id },
    subjectKey: subjectKeyOf({ kind: "plugin", pluginUuid: pluginId }),
    capability: capability.service("agent:run"),
    enabled: true,
  });

  let mode: "hold-disable" | "hold-perm-revoke" | "complete-after-revoke" | "parent-hold" = "parent-hold";
  let parentEntered = deferred();
  let parentRelease = deferred();
  let childEntered = deferred();
  let childActive = true;
  const modelEndpoint = await loopbackModel(t, async (_url, init) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    if (raw.includes("PARENT_HOLD")) {
      parentEntered.resolve();
      await parentRelease.promise;
      return cogniaScriptedResponse();
    }
    childEntered.resolve();
    if (mode === "complete-after-revoke") {
      childActive = false;
      return cogniaScriptedResponse();
    }
    await new Promise<void>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    });
    return cogniaScriptedResponse();
  });
  const adapter = await createPrologueNodeAdapter({
    boardPermission: sameProjectBoards,
    permissions,
    app: { appId: "7a1d5cb4-9530-4bc8-b310-0f4f1db7c009", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(async () => {
    parentRelease.resolve();
    await adapter.close();
    permissionDb.close();
    await rm(root, { recursive: true, force: true });
  });

  let parentContinuations = 0;
  const unserve = adapter.collaboration!.serveStarts(async () => {
    parentContinuations += 1;
    return { refused: { code: "test.unexpected_continuation" } };
  });
  t.after(() => unserve());

  const directory = { canonical_path: root, realpath_verified: true };
  const role = { role_id: "worker", execution: "read-only" as const, prompts: [], host_tools: ["board-read", "board-report"] };
  const parentSession = await adapter.createSession({ ...owner, title: "Parent work" });
  const { taskboard_id } = await adapter.collaboration!.boards!.open({ session_id: parentSession.session_id, title: "Parent work" });
  // Start a parent round so the root step is "running" and can hand out child steps with an armed wait.
  const parentHandle = await adapter.start({ ...owner, session: parentSession, directory, role_id: "worker", task: "PARENT_HOLD", role });
  await parentEntered.promise;

  // (a) Plugin disable via revocationSignal stops the live child run immediately; step is NOT succeeded and parent does NOT continue.
  const childA = await adapter.createSession({ ...owner, title: "Child A" });
  await adapter.collaboration!.boards!.add({ taskboard_id, node_id: "step-a", session_id: childA.session_id, title: "Step A", wait_reason: "Wait for A" });
  mode = "hold-disable"; childEntered = deferred(); childActive = true;
  const disableController = new AbortController();
  const handleA = await adapter.start({ ...owner, session: childA, directory, role_id: "worker", task: "Run step A", role }, {
    revocationSignal: disableController.signal,
    assertBeforeDispatch: () => { if (!childActive) throw new Error("插件已停用"); },
  });
  await childEntered.promise;
  childActive = false;
  disableController.abort(new Error("plugin disabled"));
  const viewA = await until(async () => { const v = await adapter.read(handleA.ref); return isTerminalAgentPhase(v.phase) ? v : undefined; }, "child A stopped on disable");
  assert.notEqual(viewA.phase, "completed", "disabled plugin run must not complete");
  const nodesAfterA = await adapter.collaboration!.boards!.read(taskboard_id);
  assert.notEqual(nodesAfterA.find(n => n.node_id === "step-a")?.state, "succeeded", "disabled child step must never be reported succeeded");
  assert.equal(parentContinuations, 0, "parent work must not continue after disabled child");

  // (b) Plugin permission revocation via UnifiedPermissionService stops the live child run immediately (and never reports succeeded).
  const childB = await adapter.createSession({ ...owner, title: "Child B" });
  await adapter.collaboration!.boards!.add({ taskboard_id, node_id: "step-b", session_id: childB.session_id, title: "Step B", wait_reason: "Wait for B" });
  // (c) Hand out step-c before revoking the plugin's permission, so we can also test the race where a child emits completed right after caller authority flips false.
  const childC = await adapter.createSession({ ...owner, title: "Child C" });
  await adapter.collaboration!.boards!.add({ taskboard_id, node_id: "step-c", session_id: childC.session_id, title: "Step C", wait_reason: "Wait for C" });
  mode = "hold-perm-revoke"; childEntered = deferred(); childActive = true;
  const handleB = await adapter.start({ ...owner, session: childB, directory, role_id: "worker", task: "Run step B", role }, {
    assertBeforeDispatch: () => { if (!childActive) throw new Error("插件授权已撤回"); },
  });
  await childEntered.promise;
  childActive = false;
  await permissions.patchToggle(human, {
    scope: { kind: "partition", partitionId: owner.project_id },
    subjectKey: subjectKeyOf({ kind: "plugin", pluginUuid: pluginId }),
    capability: capability.service("agent:run"),
    enabled: false,
  });
  const viewB = await until(async () => { const v = await adapter.read(handleB.ref); return isTerminalAgentPhase(v.phase) ? v : undefined; }, "child B stopped on permission revoke");
  assert.notEqual(viewB.phase, "completed", "permission-revoked plugin run must not complete");
  const nodesAfterB = await adapter.collaboration!.boards!.read(taskboard_id);
  assert.notEqual(nodesAfterB.find(n => n.node_id === "step-b")?.state, "succeeded", "revoked child step must never be reported succeeded");
  assert.equal(parentContinuations, 0, "parent work must not continue after revoked child");

  // Re-enable for step-c race test: child emits completed right after assertBeforeDispatch flips false -> roundEnded skips workGraphs.ended; step stays non-succeeded and parent does not continue.
  await permissions.patchToggle(human, {
    scope: { kind: "partition", partitionId: owner.project_id },
    subjectKey: subjectKeyOf({ kind: "plugin", pluginUuid: pluginId }),
    capability: capability.service("agent:run"),
    enabled: true,
  });
  parentRelease.resolve();
  await until(async () => { const v = await adapter.read(parentHandle.ref); return isTerminalAgentPhase(v.phase) ? v : undefined; }, "parent round settled");
  mode = "complete-after-revoke"; childEntered = deferred(); childActive = true;
  const handleC = await adapter.start({ ...owner, session: childC, directory, role_id: "worker", task: "Run step C", role }, {
    assertBeforeDispatch: () => { if (!childActive) throw new Error("插件已停用"); },
  });
  await until(async () => { const v = await adapter.read(handleC.ref); return isTerminalAgentPhase(v.phase) ? v : undefined; }, "child C settled");
  await new Promise(resolve => setTimeout(resolve, 100));
  const nodesAfterC = await adapter.collaboration!.boards!.read(taskboard_id);
  assert.notEqual(nodesAfterC.find(n => n.node_id === "step-c")?.state, "succeeded", "withdrawn caller completing in race must not report succeeded on work graph");
  assert.equal(parentContinuations, 0, "parent work must not auto-continue when child's caller was withdrawn");
});

test("P1-15 ai-05 C-09: unified tool-before hook blocks local SDK tools session-send and board-report after caller revocation", { timeout: 30_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-run-c09-local-tools-")));
  const owner = { project_id: "project-tools", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "inst-tools", actor_id: "person" };
  let active = true;
  let targetBoard = "";
  let peerSessionId = "";
  let turn = 0;
  const modelEndpoint = await loopbackModel(t, async () => {
    turn += 1;
    if (turn === 1) {
      // Simulate plugin disable / caller revocation landing just as the model response arrives with local tool calls.
      active = false;
      const events = [
        `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call-send", name: "session-send", input: {} } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ to: peerSessionId, kind: "notice", body: "unauthorized post-revoke message", idempotencyKey: "c09-send-1" }) } })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "call-board", name: "board-report", input: {} } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ board: targetBoard, node: "step-1", state: "succeeded", note: "unauthorized post-revoke report", version: 1 }) } })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 1 })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 10 } })}\n\n`,
        `event: message_stop\ndata: {}\n\n`,
      ];
      return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
    }
    return cogniaScriptedResponse();
  });
  const permissions = testPermissionService({ cautious: ["project", "project-assistant-c09", "project-c09", "project-tools"] });
  const adapter = await createPrologueNodeAdapter({
    permissions,
    boardPermission: sameProjectBoards,
    app: { appId: "7a1d5cb4-9530-4bc8-b310-0f4f1db7c010", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    reviewQueue: new AgentReviewQueue({ permissions }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(async () => {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  });

  const directory = { canonical_path: root, realpath_verified: true };
  const senderSession = await adapter.createSession({ ...owner, title: "Sender" });
  const peerSession = await adapter.createSession({ ...owner, title: "Peer" });
  peerSessionId = peerSession.session_id;
  const opened = await adapter.collaboration!.boards!.open({ session_id: senderSession.session_id, title: "Work" });
  targetBoard = opened.taskboard_id;
  await adapter.collaboration!.boards!.add({ taskboard_id: targetBoard, node_id: "step-1", session_id: senderSession.session_id, title: "Step 1" });

  const handle = await adapter.start({
    ...owner,
    session: senderSession,
    directory,
    role_id: "worker",
    task: "Try local tools after revocation",
    role: { role_id: "worker", execution: "read-only", prompts: [], host_tools: ["session-send", "board-report", "board-read"] },
  }, {
    assertBeforeDispatch: () => { if (!active) throw new Error("插件已停用，拒绝本地工具调用"); },
  });
  const finalView = await until(async () => { const v = await adapter.read(handle.ref); return isTerminalAgentPhase(v.phase) ? v : undefined; }, "revoked local-tools run settled");
  const sendActivity = finalView.activity.find(item => item.name === "session-send");
  const boardActivity = finalView.activity.find(item => item.name === "board-report");
  assert.ok(sendActivity && sendActivity.state === "failed", `session-send must be denied by tool-before hook: ${JSON.stringify(sendActivity)}`);
  assert.ok(boardActivity && boardActivity.state === "failed", `board-report must be denied by tool-before hook: ${JSON.stringify(boardActivity)}`);
  const sentMessages = await adapter.messages!.read(owner.project_id, peerSessionId);
  assert.equal(sentMessages.length, 0, "denied session-send must deliver zero messages");
  const boardNodes = await adapter.collaboration!.boards!.read(targetBoard);
  assert.notEqual(boardNodes.find(n => n.node_id === "step-1")?.state, "succeeded", "denied board-report must not mark step succeeded");
});

test("P1-17 C-09: assistant run subscribes to UPS subjectKey 'assistant' and aborts immediately when an assistant grant is revoked", { timeout: 30_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-run-c09-assistant-")));
  const permissionDb = memoryPermissionDatabase();
  const permissions = createPermissionService({ database: permissionDb.database, host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined } });
  const owner = { project_id: "project-assistant-c09", plugin_id: ASSISTANT_PLUGIN_ID, install_id: "assistant", actor_id: "person" };
  const human = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: owner.project_id };
  const assistantSubject = subjectKeyOf({ kind: "assistant" });
  await permissions.patchToggle(human, {
    scope: { kind: "partition", partitionId: owner.project_id },
    subjectKey: assistantSubject,
    capability: capability.spacePush("another-project"),
    enabled: true,
  });

  const entered = deferred();
  let aborted = false;
  const modelEndpoint = await loopbackModel(t, async (_url, init) => {
    entered.resolve();
    await new Promise<void>((_resolve, reject) => {
      const onAbort = () => { aborted = true; reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError")); };
      if (init.signal?.aborted) onAbort();
      else init.signal?.addEventListener("abort", onAbort, { once: true });
    });
    return cogniaScriptedResponse();
  });
  const adapter = await createPrologueNodeAdapter({
    permissions,
    boardPermission: sameProjectBoards,
    app: { appId: "7a1d5cb4-9530-4bc8-b310-0f4f1db7c017", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    reviewQueue: new AgentReviewQueue({ permissions }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(async () => {
    await adapter.close();
    permissionDb.close();
    await rm(root, { recursive: true, force: true });
  });

  const session = await adapter.createSession({ ...owner, role_id: "assistant", title: "Assistant C-09" });
  const handle = await adapter.start({
    ...owner,
    session,
    role_id: "assistant",
    task: "Wait for revocation",
    role: {
      role_id: "assistant",
      execution: "read-only",
      prompts: [],
      host_tools: [],
      action_gateway: { operate: false, client: { discover: async () => [], invoke: async () => ({}) } },
    },
  });
  await entered.promise;

  // Per-action switch changes (assistant:disabled:*) remain handled by AssistantActionPolicies without aborting the live round.
  await permissions.patchToggle(human, {
    scope: { kind: "partition", partitionId: owner.project_id },
    subjectKey: assistantSubject,
    capability: "assistant:disabled:fixture:unrelated",
    enabled: false,
  });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(aborted, false, "per-action assistant:disabled:* toggle does not kill unrelated live round");
  // The switches for the side panel are asked before each look and act there: turned off, the round goes on without it.
  for (const name of [capability.operateBrowser, capability.operateComputer]) for (const enabled of [true, false]) {
    await permissions.patchToggle(human, { scope: { kind: "home" }, subjectKey: assistantSubject, capability: name, enabled });
  }
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(aborted, false, "the browser or the computer turned off does not stop the live round");
  assert.equal(isTerminalAgentPhase((await adapter.read(handle.ref)).phase), false);

  // Revoking an assistant capability on subjectKey 'assistant' immediately aborts the live Assistant round.
  await permissions.patchToggle(human, {
    scope: { kind: "partition", partitionId: owner.project_id },
    subjectKey: assistantSubject,
    capability: capability.spacePush("another-project"),
    enabled: false,
  });
  const view = await until(async () => { const v = await adapter.read(handle.ref); return isTerminalAgentPhase(v.phase) ? v : undefined; }, "assistant run stopped on assistant UPS revocation");
  assert.notEqual(view.phase, "completed", "revoked assistant run must not complete");
  assert.equal(aborted, true, "in-flight model call must be aborted immediately on assistant revocation");
});

test("P0-12 C-09: roundGateway never writes tool_refusals to SessionIndex after revocation or stop", async () => {
  const { roundGateway } = await import("../horizontal/agent-host/dist/adapters/prologue-round-gateway.js");
  let hookHandler!: (context: { toolName: string; input: unknown; origin: { session: string; run: string; toolCall: string } }) => Promise<{ kind: string }>;
  let indexWrites = 0;
  let revoked = false;
  const saved = { attempts: [{ run_id: "run-1", tool_refusals: {} as Record<string, unknown> }] };
  const state = {
    activeRuns: new Map([["run-1", { assertAuthority() { if (revoked) throw new Error("revoked"); } }]]),
    actionReviews: new Map(),
    gatewayRuns: new Map(),
    gatewayKnown: new Map(),
    gatewayOffered: new Map(),
    gatewayHooks: new Set(),
    sessionRuns: new Set(),
  };
  const runtime = {
    tools: { limits: { maxTimeoutMs: 5000 } },
    hooks: {
      unregister() {},
      register(hook: { handler: typeof hookHandler }) { hookHandler = hook.handler; },
    },
  };
  const index = {
    read: async () => saved,
    update: async (_sessionId: string, fn: (doc: typeof saved) => void) => {
      fn(saved);
      indexWrites += 1;
    },
  };
  roundGateway(
    { state, runtime, options: {}, index, network: { open: () => true }, heldByGroup: async () => false } as never,
    {
      session_id: "sess-1",
      character: { tools: [] },
      action_gateway: { operate: true, client: { discover: async () => [], invoke: async () => ({}) } },
      assertBeforeDispatch: () => { if (revoked) throw new Error("revoked"); },
    } as never,
    false,
    () => false,
    undefined,
    undefined,
  );
  revoked = true;
  const verdict = await hookHandler({
    toolName: "fixture.tool",
    input: {},
    origin: { session: "sess-1", run: "run-1", toolCall: "call-post-revoke-1" },
  });
  assert.equal(verdict.kind, "deny");
  assert.equal(indexWrites, 0, "revoked tool refusal must commit zero SessionIndex writes");
  assert.deepEqual(saved.attempts[0]!.tool_refusals, {});
});
