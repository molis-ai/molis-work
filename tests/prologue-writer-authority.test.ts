import { finishSteps } from "./fixtures/board-report.js";
import { homePrompts } from "@molis-ai/molis-work-app-local-host";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { withObservedSdk } from "./fixtures/observed-prologue-sdk.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { collectRun, createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));

function toolResponse(name?: string, input?: unknown, suffix = "") {
  const frames = [
    { type: "message_start", message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
    ...(name ? [{ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `fixture-${name}${suffix}`, name, input } }]
      : [{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Fixture run ended; inspect actual operation receipts." } }]),
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: name ? "tool_use" : "end_turn" }, usage: { output_tokens: 10 } },
    { type: "message_stop" },
  ];
  return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

test("PG035-WRITER-03 directory checks allow a held text inference but still refuse a live writer", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-writer-inference-")), project = join(root, "project");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(project);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const endpoint = await loopbackModel(t, async () => {
    entered.resolve();
    await release.promise;
    return toolResponse();
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) });
  const model = { protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" };
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "molis.writer.inference", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => model, resolveCredential: () => "test-only" });
  const background = adapter.inference.completeText({ ...model, resolveCredential: () => "test-only", prompt: "Review a catalog entry", max_output_tokens: 256 });
  try {
    assert.equal(await Promise.race([entered.promise, background]), undefined, "the model request must still be held");
    await adapter.assertDirectoriesIdle([project]);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
    const prompts = await registeredCodingPrompts(root, owner.plugin_id), host = new AgentHost({ prompts, reviews: queue });
    host.register(adapter);
    const directory = { canonical_path: project, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Held writer" });
    const writer = await host.start("prologue", { ...owner, session, directory, role_id: "writer", task: "Update the README" },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [project] });
    await assert.rejects(adapter.assertDirectoriesIdle([project]), { code: "agent.directory_busy", text_key: "workbench.prologue.error.folder-busy", text_args: { title: "Held writer" } });
    await adapter.control(writer.ref, { kind: "cancel" });
  } finally {
    release.resolve();
    try { await background; } finally { await adapter.close(); }
  }
});

test("PG035-WRITER-03 an unindexed SDK run needs proof even in an ephemeral session", t => withObservedSdk(t, import.meta.url, async sdk => {
  const root = await mkdtemp(join(tmpdir(), "molis-writer-unknown-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService({ cautious: ["b"] }), boardPermission: sameProjectBoards,
    app: { appId: "molis.writer.unknown", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), modelConfiguration: async () => null });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const endpoint = await loopbackModel(t, async () => { entered.resolve(); await release.promise; return toolResponse(); });
  try {
    const unknown = await sdk().sessions.create({ ephemeral: true });
    const run = await unknown.startRun({ protocol: "anthropic-compatible", endpoint, model: "fixture",
      messages: [{ role: "user", text: "Hold" }] });
    const finished = collectRun(run, { signal: t.signal, maxTextChars: 1024, maxEvents: 100 });
    assert.equal(await Promise.race([entered.promise, finished]), undefined, "the unindexed request reached the provider and is still held");
    assert.ok((await sdk().listOpenWork()).items.some(item => item.kind === "run" && item.id === run.ref.id && item.origin.session === unknown.ref.id));
    await assert.rejects(adapter.assertDirectoriesIdle([root]), { code: "agent.directory_busy", text_key: "workbench.prologue.error.folder-unknown" });
  } finally { release.resolve(); await adapter.close(); }
}));

test("PG035-WRITER-03 an inference that starts and finishes inside the scan excuses only that exact run", t => withObservedSdk(t, import.meta.url, async sdk => {
  const root = await mkdtemp(join(tmpdir(), "molis-writer-scan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const endpoint = await loopbackModel(t, async () => { entered.resolve(); await release.promise; return toolResponse(); });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService({ cautious: ["b"] }), boardPermission: sameProjectBoards,
    app: { appId: "molis.writer.scan", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), modelConfiguration: async () => null });
  try {
    const runtime = sdk(), list = runtime.listOpenWork.bind(runtime);
    // The SDK collects runs first. Return that real snapshot only after the reply has been collected and archived.
    const snapshot = Promise.withResolvers<Awaited<ReturnType<typeof list>>>();
    const scan = t.mock.method(runtime, "listOpenWork", list);
    scan.mock.mockImplementationOnce(() => snapshot.promise);
    const checking = adapter.assertDirectoriesIdle([root]);
    const reply = adapter.inference.completeText({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture",
      resolveCredential: () => "test-only", prompt: "Read the entry", max_output_tokens: 256,
      text_materials: [{ material_id: "entry", title: "Entry", text: "Catalog material", delivery: "on-demand" }] });
    await Promise.race([entered.promise, reply]);
    const open = await list(), run = open.items.find(item => item.kind === "run");
    assert.ok(run?.origin.session);
    // Neither the same session nor the same id is enough. Waits and unknown outcomes are separate work.
    for (const item of [{ ...run, id: "other" }, { ...run, origin: { ...run.origin, session: "other" } }, { ...run, origin: { ...run.origin, session: undefined } },
      { ...run, kind: "pending" as const }, { ...run, kind: "effect" as const }]) {
      scan.mock.mockImplementationOnce(async () => ({ ...open, items: [item] }));
      await assert.rejects(adapter.assertDirectoriesIdle([root]), { code: "agent.directory_busy", text_key: "workbench.prologue.error.folder-unknown" });
    }
    scan.mock.mockImplementationOnce(async () => ({ ...open, unavailable: [{ kind: "effect" as const, why: "unreadable" }] }));
    await assert.rejects(adapter.assertDirectoriesIdle([root]), { code: "agent.directory_busy", text_key: "workbench.prologue.error.work-unreadable" });
    release.resolve(); await reply;
    assert.deepEqual((await list()).items, []);
    snapshot.resolve(open);
    await checking;
    scan.mock.mockImplementationOnce(async () => open);
    await assert.rejects(adapter.assertDirectoriesIdle([root]), { code: "agent.directory_busy", text_key: "workbench.prologue.error.folder-unknown" }, "a later scan has no stale exemption");
  } finally { release.resolve(); await adapter.close(); }
}));

test("packed SDK read-only coordinator cannot invoke the write tools reserved for delegation", { timeout: 15_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-writer-authority-")), project = join(root, "parent");
  await mkdir(project); await writeFile(join(project, "sample.txt"), "ORIGINAL PARENT\n");
  const requests: any[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    return toolResponse("write", { path: "sample.txt", text: "UNAUTHORIZED PARENT WRITE\n" });
  });
  const runtime = await createRuntime({ app: { appId: "411e1e9f-484e-494d-b0ab-180f425b4187", appVersion: "1.0.0" },
    host: createNodeHost({ storageRoot: join(root, "runtime"), network: { model: true } }), network: { model: true, loopback: true },
    preset: "local-agent", posture: { sandbox: "workspace-write" },
    rules: [{ source: "user", effect: "allow", match: { what: "tool" } }],
  });
  try {
    const credential = await runtime.credentials.write({ label: "fixture", secret: { plaintext: new TextEncoder().encode("test-only") } });
    const authorized = await runtime.workspace.authorize({ path: project });
    const character = runtime.characters.create({ id: "readonly-coordinator", name: "Coordinator", tools: ["read", "dispatch-subagent", "await-subagents"] });
    const started = await runtime.startAgentRun({ session: await runtime.sessions.create(), rootRef: authorized.ref,
      start: { protocol: "anthropic-compatible", endpoint: endpoint, model: "fixture", credentialRef: credential.ref,
        messages: [{ role: "user", text: "Delegate changes. Do not write the parent workspace." }], budget: { maxTurns: 1 } },
      agent: { idempotencyKey: "parent-authority", mode: "build", characterRef: character.ref,
        toolNames: ["read", "write", "dispatch-subagent", "await-subagents"] },
    });
    const events: any[] = [];
    await new Promise<void>(resolve => started.run.subscribe((event: any) => {
      events.push(event); if (["completed", "failed", "cancelled"].includes(event.type)) resolve();
    }));
    assert.ok(requests.length >= 1);
    assert.ok(requests.every(request => !request.tools.some((tool: any) => tool.name === "write")));
    assert.equal(await readFile(join(project, "sample.txt"), "utf8"), "ORIGINAL PARENT\n");
    assert.equal(events.some(event => event.type === "tool-result" && event.name === "write" && event.outcome !== "failed"), false);
    assert.match(JSON.stringify(events), /MODEL_TOOL_NOT_DECLARED|TOOL_NOT_ALLOWED/u);
  } finally { await runtime.shutdown(); await rm(root, { recursive: true, force: true }); }
});

for (const decision of ["approve", "reject", "reject-bare", "stop", "bridge-failure", "escape", "escape-sibling", "restart-pending", "command"] as const) test(`parallel child ${decision}: original Host review targets only its authorized directory and survives restart`, { timeout: 100_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-child-writer-"));
  const parent = join(root, "parent"), childPath = join(root, "child"), sibling = join(root, "sibling");
  await mkdir(parent); await mkdir(childPath); await mkdir(sibling);
  await writeFile(join(parent, "sample.txt"), "PARENT\n"); await writeFile(join(childPath, "sample.txt"), "CHILD ORIGINAL\n");
  await writeFile(join(sibling, "sample.txt"), "SIBLING\n");
  let parentCalls = 0, childCalls = 0, calls = 0;
  const note = "Keep this file unchanged. Writer feedback 127-2";
  const recipients: string[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    calls++;
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const isChild = body.messages.some((message: any) => message.role === "user" && (typeof message.content === "string"
      ? message.content.startsWith("CHILD_WRITE") : message.content.some((block: any) => block.type === "text" && block.text.startsWith("CHILD_WRITE"))));
    if (JSON.stringify(body.messages).includes("review-rejected")) recipients.push(isChild ? "child" : "parent");
    if (isChild) {
      childCalls++;
      if (decision === "command") return childCalls === 1 ? toolResponse("run-command", { executable: "pwd", argv: [] }) : toolResponse();
      // A child writes only in its own tree: not the main workspace, and not a sibling's tree.
      const target = decision === "escape" ? "../parent/sample.txt" : decision === "escape-sibling" ? "../sibling/sample.txt" : "sample.txt";
      if (childCalls === 1) return toolResponse("read", { path: target });
      return childCalls === 2 ? toolResponse("write", { path: target, text: "CHILD APPROVED\n" }) : toolResponse();
    }
    parentCalls++;
    if (parentCalls > 1) return toolResponse();
    const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)?.[0]; assert.ok(character);
    return toolResponse("dispatch-subagent", { instruction: "CHILD_WRITE: update sample.txt in your own root only.",
      tools: ["read", "write", ...(decision === "command" ? ["run-command"] : [])], workspace: "writer-a", character, idempotencyKey: "writer-a", maxTurns: 3 });
  });
  let queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) });
  if (decision === "bridge-failure") {
    const original = queue.request.bind(queue);
    t.mock.method(queue, "request", (input: Parameters<typeof original>[0]) => {
      if (input.kind === "text-edit") throw new Error("fixture review surface unavailable");
      return original(input);
    });
  }
  const make = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "81c82c0f-475f-4080-950c-cbd8409867bb", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  let adapter = await make();
  try {
    const manifest = structuredClone(codingAgentManifest), role = manifest.roles.find(role => role.role_id === "builder")!;
    // The parent holds what it hands out; its own directory is read-only in the runtime (the production writers test asserts the refusals).
    role.subagent_workspaces = "required"; role.execution = "read-only"; role.host_tools = ["read-file", "dispatch-subagent", "await-subagents", "write", ...(decision === "command" ? ["run-command"] : [])];
    const writer = codingPrompts.find(prompt => prompt.prompt_id === "coding-writer");
    assert.ok(writer);
    manifest.subagents = { parent_role_ids: ["builder"], roles: [{ role_id: writer.prompt_id, name: "独立写入", execution: decision === "command" ? "operate" : "text-edit", host_tools: ["read-file", "write", ...(decision === "command" ? ["run-command"] : [])] }] };
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: parent, realpath_verified: true };
    const prompts = await registeredCodingPrompts(root, owner.plugin_id), host = new AgentHost({ prompts, reviews: queue });
    host.register(adapter);
    const session = await adapter.createSession({ ...owner, title: "Parent" });
    const request = { ...owner, session, directory, role_id: "builder", task: "Delegate an isolated write.",
      subagent_workspaces: [{ worktree_id: "writer-a", directory: { canonical_path: childPath, realpath_verified: true } }] };
    // A child works only in a worktree the Host made of the output (plan A): a directory that is not one, even a linked one, is refused.
    await assert.rejects(host.start("prologue", request, { manifest, prompts: codingPrompts, authorizedDirectories: [parent] }), { code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.subtask-folder-invalid" });
    await assert.rejects(host.start("prologue", request, { manifest, prompts: codingPrompts, authorizedDirectories: [parent, childPath], worktrees: async () => [] }), { code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.subtask-folder-invalid" });
    await assert.rejects(host.start("prologue", request, { manifest, prompts: codingPrompts, authorizedDirectories: [parent],
      worktrees: async () => [{ worktree_id: "writer-b", canonical_path: childPath }] }), { code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.subtask-folder-invalid" }, "the worktree's own id, not just its path");
    const worktrees = async () => [{ worktree_id: "writer-a", canonical_path: childPath }, { worktree_id: "parent", canonical_path: parent }, { worktree_id: "outer", canonical_path: root }, { worktree_id: "sibling", canonical_path: sibling }];
    if (decision === "approve") {
      const authority = { manifest, prompts: codingPrompts, authorizedDirectories: [parent], worktrees };
      await assert.rejects(host.start("prologue", { ...request, subagent_workspaces: [] }, authority), { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.subtask-folder-required" });
      await assert.rejects(host.start("prologue", { ...request, subagent_workspaces: [{ worktree_id: "parent", directory }] }, authority), { code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.subtask-folder-invalid" });
      await assert.rejects(host.start("prologue", { ...request, subagent_workspaces: [...request.subagent_workspaces, ...request.subagent_workspaces] }, authority), { code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.subtask-folder-invalid" });
      await assert.rejects(host.start("prologue", { ...request, subagent_workspaces: [{ worktree_id: "outer", directory: { canonical_path: root, realpath_verified: true } }] }, authority), { code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.folders-overlap" });
    }
    assert.equal(calls, 0);
    const handle = await host.start("prologue", request, { manifest, prompts: codingPrompts, authorizedDirectories: [parent], worktrees });
    let writeReview: string | undefined;
    const decided = new Set<string>(), deadline = Date.now() + 90_000;
    polling: for (;;) {
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) { assert.equal(view.phase, "completed", JSON.stringify(view)); break; }
      if (Date.now() > deadline) throw new Error("Timed out: " + JSON.stringify({ view, reviews: queue.list("b"), childCalls }));
      for (const review of queue.list("b", "pending")) if (!decided.has(review.review_id)) {
        decided.add(review.review_id);
        // Dispatching is not reviewed (upstream #168: orchestration tools are reads); what the child does in its tree is.
        assert.notEqual(review.kind, "tool-operation", "dispatching a child opens no review");
        // APR-13: a child's write or command waits for the person with no expiry; the child is not stopped meanwhile (the Run completes below).
        assert.equal(await readFile(join(parent, "sample.txt"), "utf8"), "PARENT\n");
        assert.equal(await readFile(join(childPath, "sample.txt"), "utf8"), "CHILD ORIGINAL\n", "approval is required before writing");
        if (decision === "command") {
          assert.equal(review.document.kind, "command");
          if (review.document.kind !== "command") throw new Error("wrong command review");
          assert.equal(review.document.command, "pwd");
          assert.equal(review.document.workspace_path, childPath); assert.equal(review.document.cwd, ".");
          writeReview = review.review_id;
          const result = await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
          assert.equal(result.delivery_error, undefined);
        } else {
          assert.equal(review.document.kind, "text-edit");
          if (review.document.kind !== "text-edit") throw new Error("wrong review");
          assert.equal(review.document.workspace_path, childPath); assert.equal(review.document.before_text, "CHILD ORIGINAL\n");
          assert.equal(review.document.after_text, "CHILD APPROVED\n"); assert.notEqual(review.run?.run_id, handle.ref.run_id);
          writeReview = review.review_id;
          if (decision === "restart-pending") {
            const count = calls;
            await adapter.close(); queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) }); adapter = await make();
            await queue.refresh("b");
            assert.equal(calls, count, "restart at pending cannot call the provider");
            await assert.rejects(queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }), { code: "agent.review_already_decided" });
            break polling;
          } else if (decision === "stop") { const [child] = await adapter.subagents!.list(handle.ref); await adapter.subagents!.command!(handle.ref, child!.subagent_id, { kind: "stop", request_id: "stop-writer", child_run: child!.child_run! }, { actor_id: "user", execution: {} }); }
          else if (decision === "approve" || decision === "reject" || decision === "reject-bare") {
            if (decision === "approve") {
              await new Promise(resolve => setTimeout(resolve, 65_000));
              assert.equal(parentCalls, 1, "a synchronous parent must still wait for the original child after both its own tool deadline and the Host dispatch permit window");
              await queue.refresh("b");
              assert.deepEqual(queue.list("b").map(item => item.review_id), [review.review_id], "the child's write is the only review: dispatching opened none");
              assert.equal(queue.receipt(review.review_id)?.status, "pending");
              assert.equal(await readFile(join(childPath, "sample.txt"), "utf8"), "CHILD ORIGINAL\n");
              assert.equal((await adapter.subagents!.list(handle.ref)).length, 1);
            }
            const result = await queue.respond({ review_id: review.review_id, version: review.reference.version,
              decision: decision === "reject-bare" ? "reject" : decision, actor_id: "user", ...(decision === "reject" ? { note } : {}) });
            assert.equal(result.delivery_error, undefined);
          }
          else throw new Error("A rejected path or failed bridge must not create an actionable write review");
        }
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const escaped = decision === "escape" || decision === "escape-sibling";
    if (decision !== "bridge-failure" && !escaped) assert.ok(writeReview, JSON.stringify({ parent: await adapter.read(handle.ref), children: await adapter.subagents!.list(handle.ref), reviews: queue.list("b"), parentCalls, childCalls }));
    else assert.equal(writeReview, undefined);
    assert.equal(await readFile(join(parent, "sample.txt"), "utf8"), "PARENT\n");
    assert.equal(await readFile(join(sibling, "sample.txt"), "utf8"), "SIBLING\n");
    assert.equal(await readFile(join(childPath, "sample.txt"), "utf8"), decision === "approve" ? "CHILD APPROVED\n" : "CHILD ORIGINAL\n");
    await queue.refresh("b");
    const before = await adapter.subagents!.list(handle.ref);
    assert.equal(before[0]!.workspace_path, childPath); assert.match(before[0]!.task, /CHILD_WRITE/u);
    assert.equal(before[0]!.state, ["stop", "bridge-failure", "restart-pending"].includes(decision) ? "cancelled" : "completed");
    const refused = decision === "reject" || decision === "reject-bare";
    assert.deepEqual(recipients, refused ? ["child"] : [], "the subtask hears that the person declined, with a reason or without: the runtime's own words speak of a policy (134-2)");
    const revision = prompts.uses("system:agent-host/review.revise");
    assert.equal(revision.length, refused ? 1 : 0);
    if (refused) assert.equal(revision[0]!.call_id, prompts.uses(`${owner.plugin_id}/${writer.prompt_id}`)[0]!.call_id);
    if (decision === "bridge-failure") {
      assert.equal(before[0]!.stop_category, "outcome-unknown", "the person is told to check before going on, in words read from the category");
      assert.equal(before[0]!.error, "Host review or ownership record of the subtask failed; it was stopped", "the error is the developers' diagnostic");
    }
    if (escaped) assert.ok(before[0]!.activity!.some(item => item.name === "write" && item.state === "failed"));
    if (decision === "approve" || decision === "command") assert.equal(queue.receipt(writeReview!)?.effect_settled, true);
    const commandResult = decision === "command" ? await adapter.readCommandOutput({ runtime_id: "prologue", session_id: before[0]!.child_run!.session_id }, { run_id: before[0]!.child_run!.run_id, call_id: "fixture-run-command" }) : undefined;
    if (commandResult) {
      assert.ok(JSON.stringify(commandResult).includes(childPath), "command result identifies the actual child cwd");
      const childRun = before[0]!.child_run!;
      await assert.rejects(adapter.readCommandOutput({ runtime_id: "prologue", session_id: childRun.session_id },
        { run_id: childRun.run_id, call_id: "absent-command" }),
        { code: "agent.command_receipt_unknown", text_key: "workbench.prologue.error.command-unknown", recovery: "check_result" });
    }
    // A wait the runtime ended itself has no decision behind it: only the decision store and the runtime's own records survive a restart,
    // so the time the Host noticed the end is not kept (S-review-decision-provenance). Everything a person or a rule decided is.
    const terminal = (request: AgentReviewRequest) => { const receipt = queue.receipt(request.review_id); return { request, receipt: receipt && !receipt.source ? { ...receipt, decided_at: null } : receipt }; };
    const originalReviews = queue.list("b").map(terminal);
    const count = calls; await adapter.close(); queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) }); adapter = await make();
    assert.deepEqual(await adapter.subagents!.list(handle.ref), before); await queue.refresh("b");
    const restoredReviews = queue.list("b").map(terminal);
    assert.deepEqual(restoredReviews.filter(row => originalReviews.some(old => old.request.review_id === row.request.review_id)), originalReviews,
      "parent and child original requests and every terminal review decision survive restart exactly");
    const newlyRecovered = restoredReviews.filter(row => !originalReviews.some(old => old.request.review_id === row.request.review_id));
    assert.equal(newlyRecovered.length, decision === "bridge-failure" ? 1 : 0,
      "a proposal never mirrored by the failed bridge is recovered from the SDK without inventing a Host decision");
    if (newlyRecovered.length) {
      assert.equal(newlyRecovered[0]!.receipt?.status, "cancelled");
      assert.equal(newlyRecovered[0]!.receipt?.decided_at, null, "the unknown cancellation time is not the restart time");
      await adapter.close(); queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) }); adapter = await make(); await queue.refresh("b");
      assert.deepEqual(queue.list("b").map(request => ({ request, receipt: queue.receipt(request.review_id) })), restoredReviews);
    }
    assert.equal(calls, count, "restoring children never replays model or file operations");
    if (writeReview) assert.equal(queue.get(writeReview)?.document.kind, decision === "command" ? "command" : "text-edit");
    if (decision === "approve" || decision === "command") assert.equal(queue.receipt(writeReview!)?.effect_settled, true);
    if (commandResult) assert.deepEqual(await adapter.readCommandOutput({ runtime_id: "prologue", session_id: before[0]!.child_run!.session_id }, { run_id: before[0]!.child_run!.run_id, call_id: "fixture-run-command" }), commandResult);
    if (writeReview) await assert.rejects(queue.respond({ review_id: writeReview, version: restoredReviews.find(row => row.request.review_id === writeReview)!.request.reference.version, decision: "approve", actor_id: "user" }), { code: "agent.review_already_decided" });
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

// The writers parent holds the writing tools only so its children can be handed them (the runtime never hands a child a tool its
// parent does not hold); its own directory is read-only in the runtime, so each of them is refused there and writes nothing.
const PARENT_PROBES = [
  ["write", { path: "sample.txt", text: "PARENT WRITE\n" }],
  ["edit", { path: "sample.txt", find: "ORIGINAL", replace: "PARENT EDIT" }],
  ["run-command", { executable: "sh", argv: ["-c", "echo PARENT REDIRECT > sample.txt"] }],
  ["run-command", { executable: "git", argv: ["commit", "--allow-empty", "-q", "-m", "parent commit"] }],
] as const;

test("production writers role runs two isolated children concurrently with independent decisions and durable original results", { timeout: 35_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-production-writers-"));
  const parent = join(root, "parent"), childPaths = [join(root, "a"), join(root, "b")];
  for (const directory of [parent, ...childPaths]) { await mkdir(directory); await writeFile(join(directory, "sample.txt"), "ORIGINAL\n"); }
  // A repository a commit would succeed in, were the parent's command let through.
  for (const argv of [["init", "-q"], ["config", "user.email", "fixture@example.invalid"], ["config", "user.name", "fixture"]]) execFileSync("git", argv, { cwd: parent });
  const note = "Do not write into the second checkout. Writer feedback 127-2b";
  const recipients: string[] = [];
  let calls = 0, parentCalls = 0; const childCalls = [0, 0]; const probeResults: unknown[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    calls++; const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const task = body.messages.filter((message: any) => message.role === "user").map((message: any) => typeof message.content === "string" ? message.content : message.content.filter((block: any) => block.type === "text").map((block: any) => block.text).join("\n")).join("\n");
    const child = task.match(/PRODUCTION_CHILD_([01])/);
    if (JSON.stringify(body.messages).includes(note)) recipients.push(child?.[1] ?? "parent");
    if (child) {
      const index = Number(child[1]); childCalls[index]++;
      assert.ok(body.tools.some((tool: any) => tool.name === "write"));
      if (childCalls[index] === 1) return toolResponse("read", { path: "sample.txt" });
      if (childCalls[index] === 2) return toolResponse("write", { path: "sample.txt", text: `CHILD ${index}\n` });
      return toolResponse();
    }
    parentCalls++;
    if (parentCalls > 1 && parentCalls <= PARENT_PROBES.length + 1) probeResults.push(body.messages.at(-1).content.find((block: any) => block.type === "tool_result"));
    if (parentCalls <= PARENT_PROBES.length) {
      const [name, input] = PARENT_PROBES[parentCalls - 1]!;
      assert.ok(body.tools.some((tool: any) => tool.name === name), `the parent holds ${name} to hand it to its children`);
      return toolResponse(name, input, `-probe-${parentCalls}`);
    }
    // Its helpers are waited for by the step it holds, so it takes one up before it sends them off.
    if (parentCalls === PARENT_PROBES.length + 1) return toolResponse("board-open", { id: "both", title: "Both changes", onFailure: "block-for-human" }, "-step");
    const step = parentCalls - PARENT_PROBES.length - 1;
    if (step <= 2) {
      const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0]; assert.ok(character);
      const index = step - 1;
      return toolResponse("dispatch-subagent", { instruction: `PRODUCTION_CHILD_${index}: read and then replace sample.txt in your own root; report the actual receipt.`, tools: ["read", "search", "context-remaining", "write", "edit", "run-command"], character, workspace: `writer-${index}`, idempotencyKey: `writer-${index}`, background: true, maxTurns: 3 }, String(index));
    }
    if (step === 3) {
      const refs = [...new Set<string>(JSON.stringify(body.messages).match(/sub-[a-z0-9-]+/g) ?? [])]; assert.equal(refs.length, 2);
      return toolResponse("await-subagents", { refs, mode: "all", timeoutMs: 10_000 });
    }
    // The coordinator checks what its children actually wrote by reading their directories, read-only.
    if (step === 4) {
      const system = JSON.stringify(body.system), at = ["children.lead", "children.isolated"].map(id => system.indexOf(JSON.stringify(homePrompts(root).inForce("system:agent-host", id).body).slice(1, -1)));
      assert.ok(at[0]! >= 0 && at[1]! > at[0]!, "the parent is told first whom these rules are about, then the registered workspace verification rule");
      return toolResponse("read", { path: "sample.txt", workspace: "writer-0" }, "-a");
    }
    if (step === 5) { assert.match(JSON.stringify(body.messages), /CHILD 0/); return toolResponse("read", { path: "sample.txt", workspace: "writer-1" }, "-b"); }
    if (step === 6) { parentLooked = JSON.stringify(body.messages); return toolResponse("read", { path: "sample.txt" }, "-own"); }
    const next = finishSteps(body.messages) as { name: string; input: Record<string, unknown> } | undefined;
    return next ? toolResponse(next.name, next.input, `-end-${step}`) : toolResponse();
  });
  let parentLooked = "";
  let queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) });
  const make = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "7a5498c9-42f2-4226-8e40-671f179c9e42", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  let adapter = await make();
  try {
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: parent, realpath_verified: true };
    const prompts = await registeredCodingPrompts(root, owner.plugin_id), host = new AgentHost({ prompts, reviews: queue });
    host.register(adapter);
    const session = await adapter.createSession({ ...owner, title: "Two parallel changes" });
    const handle = await host.start("prologue", { ...owner, session, directory, role_id: "writers", task: "Implement the two specified assignments independently.",
      subagent_workspaces: childPaths.map((canonical_path, index) => ({ worktree_id: `writer-${index}`, directory: { canonical_path, realpath_verified: true } })) },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [parent],
        worktrees: async () => childPaths.map((canonical_path, index) => ({ worktree_id: `writer-${index}`, canonical_path })) });
    const decided = new Set<string>(); let concurrent = false; const deadline = Date.now() + 20_000;
    for (;;) {
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "stopped"].includes(view.phase)) { assert.equal(view.phase, "completed", JSON.stringify(view)); break; }
      if (Date.now() > deadline) throw new Error("Timed out: " + JSON.stringify({ view, reviews: queue.list("b"), childCalls, parentCalls }));
      const pending = queue.list("b", "pending").filter(review => !decided.has(review.review_id));
      for (const review of pending.filter(review => review.kind === "tool-operation")) {
        decided.add(review.review_id); await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
      }
      const writes = pending.filter(review => review.document.kind === "text-edit");
      if (writes.length === 2) {
        concurrent = true;
        for (const path of [parent, ...childPaths]) assert.equal(await readFile(join(path, "sample.txt"), "utf8"), "ORIGINAL\n");
        for (const review of writes) {
          if (review.document.kind !== "text-edit") throw new Error("wrong review");
          assert.ok(typeof review.document.workspace_path === "string" && childPaths.includes(review.document.workspace_path));
          decided.add(review.review_id);
          const response = await queue.respond({ review_id: review.review_id, version: review.reference.version, ...(review.document.workspace_path === childPaths[0] ? { decision: "approve" as const } : { decision: "reject" as const, note }), actor_id: "user" });
          assert.equal(response.delivery_error, undefined);
        }
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(concurrent, true, "both children must reach pending writes before either is approved");
    // The parent's own write, edit, redirection and commit in its main workspace were each refused by the directory, and changed nothing.
    assert.equal(probeResults.length, PARENT_PROBES.length);
    // Each is refused by the directory itself (the read-only root), not by a review: no file, no commit, nothing asked.
    PARENT_PROBES.forEach(([tool], index) => assert.match(String((probeResults[index] as { content?: unknown } | undefined)?.content),
      tool === "run-command" ? /^COMMAND_DENIED: .*may not run commands\./u : /^COMMAND_DENIED: .*may not change files\./u, JSON.stringify(probeResults[index])));
    assert.equal(queue.list("b").some(review => (review.document.kind === "text-edit" || review.document.kind === "command") && review.document.workspace_path === parent), false,
      "the parent's refused operations never reach a person as something to approve");
    assert.throws(() => execFileSync("git", ["rev-parse", "--verify", "HEAD"], { cwd: parent, stdio: "ignore" }), { status: 128 }, "the parent's commit never happened");
    // Child 1's write was rejected, so its directory still reads ORIGINAL through the parent's read-only view.
    assert.match(parentLooked, /CHILD 0[\s\S]*ORIGINAL/);
    assert.equal(await readFile(join(parent, "sample.txt"), "utf8"), "ORIGINAL\n");
    assert.equal(await readFile(join(childPaths[0]!, "sample.txt"), "utf8"), "CHILD 0\n");
    assert.equal(await readFile(join(childPaths[1]!, "sample.txt"), "utf8"), "ORIGINAL\n");
    const before = await adapter.subagents!.list(handle.ref); assert.equal(before.length, 2);
    assert.ok(before.every(child => child.state === "completed" && child.role_id === "coding-builder"));
    assert.deepEqual(recipients, ["1"], "a sibling or parent must not receive the reason");
    const revisions = prompts.uses("system:agent-host/review.revise");
    assert.equal(revisions.length, 1, "the decline is sent only to the affected child");
    assert.ok(prompts.uses(`${owner.plugin_id}/coding-builder`).some(use => use.call_id === revisions[0]!.call_id));
    assert.notEqual(revisions[0]!.call_id, prompts.uses("system:agent-host/children.isolated")[0]!.call_id);
    assert.deepEqual(before.map(child => child.workspace_path).sort(), [...childPaths].sort());
    const count = calls; await adapter.close(); queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) }); adapter = await make();
    assert.deepEqual(await adapter.subagents!.list(handle.ref), before); await queue.refresh("b"); assert.equal(calls, count);
    assert.equal(queue.list("b").filter(review => review.kind === "text-edit").length, 2);
    for (const review of queue.list("b").filter(review => review.kind === "text-edit")) assert.equal(queue.receipt(review.review_id)?.effect_settled, review.document.kind === "text-edit" && review.document.workspace_path === childPaths[0]);
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
