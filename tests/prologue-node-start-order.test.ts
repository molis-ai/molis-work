import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { randomUUID } from "node:crypto";
import { attachStartedRound, createConversationBoards, createRoundState, createSessionMessages, endedOnPromise, watchRoundFacts, watchRoundLifecycle } from "@molis-ai/molis-work-service-agent-host/testing";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, languageServersFrom } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { childPromptDelivery, childRoleRestorer, childSetup } from "../horizontal/agent-host/dist/adapters/prologue-child-setup.js";

/** How the Host finds a program (`agent-host-composition.ts`): absolute `PATH` entries only. */
const findProgram = (name: string): string | null => resolveLocalExecutable(name, process.env.PATH ?? "");

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));

test("child setup publishes each role once and restores its instructions after the resource is revoked", async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), "molis-child-publication-"));
  const runtime = await createRuntime({ app: { appId: "io.molis.child", appVersion: "1.0.0" }, host: createNodeHost({ storageRoot }), preset: "local-agent" });
  t.after(async () => { await runtime.shutdown(); await rm(storageRoot, { recursive: true, force: true }); });
  const role = { role_id: "reader", name: "Reader", execution: "read-only" as const, host_tools: ["read-file"], prompts: [] };
  const resolve = t.mock.fn(runtime.characters.resolve);
  const deps = { runtime: { characters: { ...runtime.characters, resolve }, resources: runtime.resources }, options: {} };
  const setup = () => childSetup(deps as never, { root_path: storageRoot, character: { tools: ["read-file"] }, provenance: { frozen: { execution: "read-only" } }, subagents: [role, role] } as never, []);
  const { childRoles } = await setup();
  assert.equal(childRoles.size, 1);
  assert.equal(resolve.mock.callCount(), 1, "duplicates share the same lookup and publication");
  const original = runtime.characters.list().find((entry: { ref: { id: string } }) => entry.ref.id.startsWith("molis-child-"));
  assert.ok(runtime.resources.inspect(original.input.instructionsRef));
  await setup();
  assert.deepEqual(runtime.characters.resolve(original.ref), original);
  await runtime.resources.revoke(original.input.instructionsRef);
  const delivery = childPromptDelivery(role), restore = childRoleRestorer(runtime);
  await Promise.all([1, 2].map(() => restore(original.ref, role, {} as never, false, delivery)));
  const restored = runtime.characters.resolve(original.ref);
  assert.ok(runtime.resources.inspect(restored.input.instructionsRef));
  assert.deepEqual(restored.input.tools, ["read"]);
  assert.deepEqual(restored.input.memoryPolicy, { recall: false, write: false });
  await runtime.resources.revoke(restored.input.instructionsRef);
  await setup();
  assert.ok(runtime.resources.inspect(runtime.characters.resolve(original.ref).input.instructionsRef));
});

test("W4-06-01: refusing overlapping child directories leaves no durable plan or credential exchange", { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "molis-child-plan-refusal-")), parent = join(root, "parent"), storageRoot = join(root, "runtime");
  await mkdir(parent);
  const app = { appId: "c4f281cc-b800-4cd1-a0c1-49f31f035569", appVersion: "1.0.0" };
  let credentialExchanges = 0;
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app, storageRoot, reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://1.1.1.1/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => { credentialExchanges++; return "test-only"; } });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
    const manifest = structuredClone(codingAgentManifest), role = manifest.roles.find(role => role.role_id === "coordinator")!;
    role.subagent_workspaces = "required"; role.execution = "read-only";
    role.host_tools = ["read-file", "dispatch-subagent", "await-subagents", "board-read", "board-open", "board-report"];
    const writer = codingPrompts.find(prompt => prompt.prompt_id === "coding-writer");
    assert.ok(writer);
    manifest.subagents!.roles = [{ role_id: writer.prompt_id, name: "独立写入", execution: "text-edit", host_tools: ["read-file", "write"] }];
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: parent, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Refused plan" });
    const plan = { source: { version_uuid: randomUUID() }, title: "Confirmed plan", steps: [{ id: "step-1", title: "Inspect", acceptance: "Report the evidence" }] };
    await assert.rejects(host.start("prologue", { ...owner, session, directory, role_id: "coordinator", task: "Follow the confirmed plan.",
      execution_plan: plan, text_materials: [{ material_id: "plan", title: plan.title, source_version_uuid: plan.source.version_uuid, text: JSON.stringify(plan) }],
      subagent_workspaces: [{ worktree_id: "outer", directory: { canonical_path: root, realpath_verified: true } }] },
    { manifest, prompts: codingPrompts, authorizedDirectories: [parent], worktrees: async () => [{ worktree_id: "outer", canonical_path: root }] }), { code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.folders-overlap" });
    assert.equal(credentialExchanges, 0, "the refused launch never reaches model credential exchange");
    assert.deepEqual((await adapter.readSession(session)).runs, [], "no run is recorded for the refused launch");
    await adapter.close();
    const restored = await createRuntime({ app, host: createNodeHost({ storageRoot }), preset: "local-agent" });
    try {
      assert.deepEqual(restored.boards.assignedTo({ kind: "session", id: session.session_id, revision: 1 }), [], "reopening must not reveal a plan admitted before the refused child setup");
    } finally { await restored.shutdown(); }
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("RT-1/2 C-09 the Node adapter releases each round once, including a terminal event replayed before setup completes; a withdrawn caller settles no letters", async () => {
  for (const [type, end, letterEnd] of [
    ["completed", "completed", "completed"], ["failed", "failed", "failed"], ["cancelled", "stopped", "delivered"],
    ["tripped", "stopped", "stopped"],
  ] as const) for (const registration of ["registered", "begin-fails", "no-inbox", "withdrawn"]) {
    const projectDirectory = registration === "no-inbox" ? undefined : "/tmp/fixture";
    const state = createRoundState(), actionController = new AbortController();
    const runRef = { kind: "run", id: "round", revision: 1 } as const, session = { ref: { kind: "session", id: "holder", revision: 1 } as const };
    const listeners = new Set<(event: { type: string }) => void>();
    const run = { ref: runRef, subscribe(listener: (event: { type: string }) => void) { listeners.add(listener); return () => listeners.delete(listener); } };
    const emit = () => { for (const listener of listeners) listener({ type }); };
    let begun = false, cellReleases = 0;
    const releases: unknown[] = [], letter = { ref: { id: "question" }, to: session.ref, state: "delivered", kind: "request", awaitReply: true };
    let letterEvent = "delivered", note = "";
    const runtime = { readClock: async () => ({ wallTimeMs: 1 }), hooks: { register() {} }, delivery: {
      subscribe() { return () => {}; }, list: (query: { to?: unknown }) => query.to ? [letter] : [],
      acknowledge({ envelope, recipient, action }: { envelope: unknown; recipient: unknown; action: string }) {
        assert.deepEqual([envelope, recipient], [letter.ref, session.ref]);
        assert.equal(action, letterEvent === "delivered" ? "accept" : "complete");
        letterEvent = action === "accept" ? "accepted" : "completed";
        return letter;
      }, withdraw(_ref: unknown, detail: { event: string; note: string }) { letterEvent = detail.event; note = detail.note; },
      flush: async () => {},
    } };
    const messages = createSessionMessages(runtime as never, {} as never);
    const expired: unknown[][] = [];
    const deps = { state, options: { reviewQueue: { releaseRun: (id: string) => releases.push(["reviews", id]) } }, messages, index: { update: async () => {} }, roundResources: { expire: async (refs: readonly unknown[]) => { expired.push([...refs]); }, close() {} },
      stepBoards: { follow() {}, unfollow: () => releases.push("board") }, workGraphs: { ended: (_run: unknown, event: string) => releases.push(["graph", event]) },
      conversationBoards: { project: { begin: async () => { if (registration === "begin-fails") throw new Error("board unavailable"); begun = true; },
      ended: async () => { cellReleases++; } } } };
    const guard = { reader: "person" as const, writing: true, actions: true, task: "", materials: [], runs: new Map([["round", { held: new Set<"announce">(["announce"]), announcedAt: 0 }]]) };
    state.stopGuards.set("holder", guard);
    watchRoundFacts(state, run, true);
    // A caller withdrawn by the time its round ends: the round's own releases still happen, its letters are left as they were.
    const input = { session_id: "holder", ...(registration === "withdrawn" ? { assertBeforeDispatch() { throw new Error("授权已撤回"); } } : {}) };
    // Stopping and aborting are linked as in the adapter: once the round is aborted (a cancel or a trip), it is stopping.
    let aborted = false;
    const at = { session, started: { run, control: { state: "running" } }, actionController, attemptIndex: 0, stepBoard: { ref: { id: "board" } },
      projectDirectory, project: "project", hasActions: true, scopePaths: [], stopping: () => aborted,
      surface: { noteRun() {}, release: async (phase: string) => { releases.push(["surface", phase]); } },
      actionReviews: { releaseRun: () => true }, codeIntelligence: { close: async () => { releases.push("lsp"); } }, onAborted() { aborted = true; } };
    const lifecycle = watchRoundLifecycle(deps as never, input as never, at as never);
    assert.equal(lifecycle.isSettled(), false);
    // What the round published: a large tool output for its own work, a small result kept inline, and a stored command receipt.
    const output = { kind: "resource", id: "large-output" };
    for (const event of [{ type: "tool-result", resourceRef: output }, { type: "tool-result" }, { type: "command-receipt", receiptRef: { kind: "resource", id: "receipt" } }]) {
      for (const listener of listeners) listener(event);
    }
    emit();
    await attachStartedRound(deps as never, input as never, at as never);
    assert.equal(state.liveSessions.get("holder"), projectDirectory ? "round" : undefined);
    // What the round covers goes on its conversation's scope; a failed save leaves the round running (a courtesy to the other
    // conversations). The scope carries the task's text, so a caller withdrawn by then writes none (C-09).
    assert.equal(begun, registration === "registered", registration);
    lifecycle.markReady(); emit(); lifecycle.dispose("cancelled");
    assert.equal(lifecycle.isSettled(), true);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(listeners.size, 0, "CORE-11: lifecycle and round-facts subscriptions detach after terminal event");
    assert.deepEqual(releases, ["lsp", ["reviews", runRef.id], "board", ...(registration === "withdrawn" ? [] : [["graph", type]]), ["surface", end]], `${type} ${registration}`);
    // Only the round's own large output gets the retention window; the stored receipt is never set to expire, so the
    // conversation reads it back after the window as before.
    assert.deepEqual(expired, [[output]], type);
    assert.equal(actionController.signal.aborted, true);
    assert.deepEqual([state.liveSessions.size, state.activeRuns.size, state.runRefs.size, state.actionControllers.size], [0, 0, 0, 0]);
    if (type === "completed") assert.equal(endedOnPromise(state, "round", "holder"), true, "the completed view consumes its final guard facts");
    assert.deepEqual([state.roundFacts.size, guard.runs.size], [0, 0]);
    assert.equal(letterEvent, projectDirectory && registration !== "withdrawn" ? letterEnd : "delivered", `${type} ${registration}`);
    // The round held its conversation's project cell. One that finished lets go of it once, so whoever queued behind can start;
    // one that was stopped leaves the cell as it was, so what it had in hand waits for the person's next step (S-18, C-09).
    assert.equal(cellReleases, projectDirectory && registration !== "withdrawn" && (type === "completed" || type === "failed") ? 1 : 0, `${type} ${registration}`);
    // A tripped round is aborted as it ends; its caller, asked first, is still current, so its waiting requests are ended.
    assert.equal(note, !projectDirectory || registration === "withdrawn" ? "" : type === "failed" ? "mail.recipient_failed" : type === "tripped" ? "mail.recipient_tripped" : "", `${type} ${registration}`);
  }
});

test("CORE-01 CORE-16: setup failure before startAgentRun cleans up code-intelligence extension and write-check hook", { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "molis-start-setup-cleanup-")), parent = join(root, "parent"), storageRoot = join(root, "runtime");
  await mkdir(parent);
  const fakeLsp = join(fileURLToPath(new URL(".", import.meta.url)), "fixtures/fake-format-lsp-server.mjs");
  const app = { appId: "8e54560e-cd49-40b3-b43e-599ffc9f28f1", appVersion: "1.0.0" };
  let credentialCalls = 0;
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app,
    storageRoot,
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    codeIntelligence: { findProgram, servers: languageServersFrom({ servers: [{ extensions: [".go"], command: process.execPath, args: [fakeLsp], languageId: "go" }] }) },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://1.1.1.1/v1/messages", model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => { credentialCalls++; throw new Error("setup-credential-boom"); },
  });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: parent, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Failed setup" });
    await assert.rejects(
      host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Check setup cleanup." },
        { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [parent] }),
      /setup-credential-boom/,
    );
    assert.equal(credentialCalls, 1, "setup progressed past roundGateway and roundSurface before failing at credential exchange");
    assert.deepEqual((await adapter.readSession(session)).runs, [], "failed setup leaves no run and cleanly tears down round extensions");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

/**
 * A project whose conversation scopes save through a store that holds the first save until released, with another round ("a")
 * already saving first. Past the scope only the project cell's sync follows; this Runtime has no boards, so a begin that got
 * that far fails there.
 */
function heldProject() {
  const saves: Record<string, { task: string }>[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const store = { load: async () => ({}), save: async (_project: string, scopes: Record<string, { task: string }>) => { saves.push(structuredClone(scopes)); if (saves.length === 1) await held; } };
  const boards = createConversationBoards({ boards: { open: async () => { throw new Error("no boards here"); } } } as never, { read: async () => ({ owner: { project_id: "p" } }) } as never, store, () => true);
  const first = boards.project.begin("a", { run_id: "run-a", task: "first", directory: "/w", paths: [] }, () => undefined);
  const storedNowhere = (text: string) => saves.every(scopes => !JSON.stringify(scopes).includes(text));
  return { saves, release, boards, first, storedNowhere };
}

test("C-09 a round's scope, carrying its task's text, is not written when its caller stops being current while it waits behind another save of its project", async () => {
  const project = heldProject();
  let current = true;
  const second = project.boards.project.begin("b", { run_id: "run-b", task: "把周报发给全组", directory: "/w", paths: [] }, () => { if (!current) throw new Error("授权已撤回"); });
  // The second waits behind the first save; its caller is withdrawn meanwhile.
  await new Promise<void>(resolve => setImmediate(resolve));
  current = false;
  project.release();
  await assert.rejects(project.first, /no boards here/);
  await assert.rejects(second, /授权已撤回/);
  assert.equal(project.saves.length, 1, "only the first round's scope was saved");
  assert.ok(project.storedNowhere("把周报发给全组"), "the withdrawn round's task text is stored nowhere");
});

test("C-09 through the round's own start (`attachStartedRound`), a scope carrying the task's text is not written when the caller is withdrawn while the save waits behind another of its project", async () => {
  const project = heldProject();
  const deps = { state: createRoundState(), index: { update: async () => {} }, conversationBoards: project.boards };
  let current = true, checks = 0;
  const input = { session_id: "b", task: "把周报发给全组", assertBeforeDispatch() { checks += 1; if (!current) throw new Error("授权已撤回"); } };
  const started = { run: { ref: { kind: "run", id: "run-b", revision: 1 }, state: "running" }, control: { stop() {}, steer: async () => {} }, policy: undefined };
  const at = { started, session: { ref: { kind: "session", id: "b", revision: 1 } }, root: undefined, attemptIndex: 0, actionController: new AbortController(),
    surface: { noteRun() {} }, hasActions: false, projectDirectory: "/w", plan: undefined, stepBoard: undefined, stopping: () => false,
    appliedPolicies: new Map(), exactPermissions: new Map() };
  const attached = attachStartedRound(deps as never, input as never, at as never);
  await new Promise<void>(resolve => setImmediate(resolve));
  // Still current when it asked to save (so it queued): withdrawn while it waits.
  assert.ok(checks >= 1, "the round was checked current before it asked to save");
  const beforeWithdrawal = checks;
  current = false;
  project.release();
  await assert.rejects(project.first, /no boards here/);
  await attached;
  assert.equal(checks - beforeWithdrawal, 1, "the queued save asked the caller once more, after the withdrawal");
  assert.equal(project.saves.length, 1, "only the other round's scope was saved");
  assert.ok(project.storedNowhere("把周报发给全组"), "the withdrawn round's task text is stored nowhere");
});
