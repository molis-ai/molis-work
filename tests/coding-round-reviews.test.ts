import { declaredPrompts } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";

import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";

/** How the Host finds a program (`agent-host-composition.ts`): absolute `PATH` entries only. */
const findProgram = (name: string): string | null => resolveLocalExecutable(name, process.env.PATH ?? "");

test("A4-1 Coding index → 审查：真实 writer 轮次调用 coding.find-symbol 定位定义后产生待审编辑，批准前文件不动", { timeout: 45_000 }, async (t) => {
  const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } = await import("@molis-ai/molis-work-service-agent-host");
  const { languageServersFrom } = await import("@molis-ai/molis-work-service-code-intelligence/testing");
  const { codingAgentManifest } = await import("@molis-ai/molis-work-plugin-coding"), { codingPrompts } = await import("./fixtures/shipped-prompts.js");
  const root = mkdtempSync(join(tmpdir(), "molis-coding-index-review-"));
  const runtimeDir = mkdtempSync(join(tmpdir(), "molis-coding-index-runtime-"));
  const fakeLsp = join(fileURLToPath(new URL(".", import.meta.url)), "fixtures/fake-lsp-server.mjs");
  let turn = 0;
  let observedIndexOutput = "";
  const sse = (frames: ReadonlyArray<Record<string, unknown>>) => new Response(
    frames.map((frame) => `event: ${String(frame.type)}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as {
      messages: unknown;
      tools?: Array<{ name: string }>;
    };
    turn += 1;
    const symbolTool = body.tools!.find((tool) => tool.name.includes("find-symbol"))?.name;
    assert.ok(symbolTool, "writer role receives scoped coding.find-symbol tool");
    if (turn === 1) {
      return sse([
        { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 12, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call-sym", name: symbolTool, input: { path: "src/a.ts", symbol: "greet" } } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } },
        { type: "message_stop" },
      ]);
    }
    if (turn === 2) {
      observedIndexOutput = JSON.stringify(body.messages);
      return sse([
        { type: "message_start", message: { id: "m2", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 15, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call-read", name: "read", input: { path: "src/a.ts" } } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } },
        { type: "message_stop" },
      ]);
    }
    if (turn === 3) {
      return sse([
        { type: "message_start", message: { id: "m3", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 18, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "call-write", name: "write", input: { path: "src/a.ts", text: "export function greet(): string {\n  return 'hello';\n}\n" } } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 10 } },
        { type: "message_stop" },
      ]);
    }
    return sse([
      { type: "message_start", message: { id: "m4", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Pending user approval; write not applied." } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ]);
  });

  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.ts"), "export function greet(): string {\n  return 'hi';\n}\n\nexport const x = greet();\n");
  process.env.FAKE_LSP_LOG = join(root, "server.log");
  const permissions = testPermissionService({ cautious: ["board", "proj-card"] });
  const queue = new AgentReviewQueue({ permissions });
  const adapter = await createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards,
    app: { appId: "d0ff4523-071e-4232-b580-ce8e6734c57d", appVersion: "1.0.0" },
    storageRoot: join(runtimeDir, "sdk"),
    reviewQueue: queue,
    codeIntelligence: {
      findProgram,
      servers: languageServersFrom({ servers: [{ extensions: [".ts"], command: process.execPath, args: [fakeLsp], languageId: "typescript" }] }),
    },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
    host.register(adapter);
    const owner = { project_id: "proj-card", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "inst-card", actor_id: "user" };
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Index to review card" });
    const handle = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Find greet and update it." }, {
      manifest: codingAgentManifest,
      prompts: codingPrompts,
      authorizedDirectories: [root],
    });
    let pendingReviews = queue.list("proj-card", "pending");
    for (const deadline = Date.now() + 20_000; pendingReviews.length === 0;) {
      if (Date.now() > deadline) assert.fail("writer round did not reach pending text-edit review");
      await new Promise((resolve) => setTimeout(resolve, 10));
      pendingReviews = queue.list("proj-card", "pending");
    }
    assert.match(observedIndexOutput, /Definitions and references · greet · src\/a\.ts/);
    assert.match(observedIndexOutput, /src\/a\.ts:3:10/);
    assert.match(readFileSync(join(root, "src/a.ts"), "utf8"), /return 'hi'/, "file on disk is untouched while awaiting Host review");
    assert.deepEqual(pendingReviews.map(review => [review.kind, review.document.kind === "text-edit" && review.document.target_path]), [["text-edit", "src/a.ts"]]);
    for (const review of pendingReviews) {
      await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", actor_id: "user" });
    }
    for (const deadline = Date.now() + 20_000;;) {
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) break;
      if (Date.now() > deadline) assert.fail(`run did not settle after review rejection: ${view.phase}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  } finally {
    delete process.env.FAKE_LSP_LOG;
    await adapter.close();
    rmSync(runtimeDir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("K-1 BL-302 PA-27 PA-29 子任务写后检查 → 子 SessionIndex → 命令回执：构建者派出的帮手写入后触发写后检查、交人审查并登记子会话命令回执", { timeout: 60_000 }, async (t) => {
  const { mkdir, mkdtemp, readFile, realpath, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } = await import("@molis-ai/molis-work-service-agent-host");
  const { codingAgentManifest } = await import("@molis-ai/molis-work-plugin-coding"), { codingPrompts } = await import("./fixtures/shipped-prompts.js");
  const { kept } = await import("./fixtures/after-write-round.js");

  const root = await realpath(await mkdtemp(join(tmpdir(), "subagent-after-write-")));
  const folder = join(root, "main");
  await mkdir(folder, { recursive: true });

  let parentTurns = 0;
  let childTurns = 0;
  let childObservation = "";
  const sse = (id: string, block: { tool: string; callId: string; input: Record<string, unknown> } | { text: string }) => {
    const frames: Array<Record<string, unknown>> = [
      { type: "message_start", message: { id, type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } },
    ];
    if ("tool" in block) {
      frames.push(
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: block.callId, name: block.tool, input: {} } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 10 } },
      );
    } else {
      frames.push(
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: block.text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 8 } },
      );
    }
    frames.push({ type: "message_stop" });
    return new Response(frames.map((frame) => `event: ${String(frame.type)}\ndata: ${JSON.stringify(frame)}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  };

  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as {
      system?: unknown;
      tools?: Array<{ name: string }>;
      messages: Array<{ role: string; content: unknown }>;
    };
    const serialized = JSON.stringify(body.messages);
    const isChild = !JSON.stringify(body.messages[0] ?? {}).includes("Hand out one write.");
    if (isChild) {
      childTurns += 1;
      if (childTurns === 1) {
        return sse("child-1", { tool: "write", callId: "cw-1", input: { path: "src/child-bad.js", text: "const broken = ;\n" } });
      }
      childObservation = serialized;
      return sse("child-2", { text: "Child write checked." });
    }
    parentTurns += 1;
    if (parentTurns === 1) {
      return sse("parent-1", {
        tool: "dispatch-subagent",
        callId: "disp-1",
        input: {
          instruction: "CHILD_WRITE_JS: write src/child-bad.js.",
          tools: ["write"],
          idempotencyKey: "child-after-write",
          maxTurns: 4,
        },
      });
    }
    if (parentTurns === 2) {
      const childRef = serialized.match(/sub-[a-z0-9-]+/)?.[0];
      assert.ok(childRef);
      return sse("parent-2", { tool: "await-subagents", callId: "await-1", input: { refs: [childRef], mode: "all", timeoutMs: 10_000 } });
    }
    return sse("parent-3", { text: "Parent done." });
  });

  const permissions = testPermissionService({ cautious: ["board", "proj-card"] });
  const queue = new AgentReviewQueue({ permissions });
  const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "user" };
  const nodeChecker = { checker_id: "node-check", display_name: "Node 语法", executable: "node", args: ["--check", "{file}"], applies_to: [".js", ".mjs"] };
  const adapter = await createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards,
    app: { appId: "molis.subagent.after-write.test", appVersion: "1.0.0" },
    storageRoot: join(root, "sdk"),
    reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "test" }),
    resolveCredential: () => "test-only",
    checks: { workspaceAt: async (projectId, path) => (projectId === owner.project_id && path === folder ? "app" : undefined) },
  });
  try {
    await adapter.writeCheckers.save(owner.project_id, "app", 0, [kept(nodeChecker)]);
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
    host.register(adapter);
    const directory = { canonical_path: folder, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Helper after-write" });
    const handle = await host.start(
      "prologue",
      {
        ...owner,
        session,
        directory,
        role_id: "builder",
        task: "Hand out one write.",
      },
      {
        manifest: codingAgentManifest,
        prompts: codingPrompts,
        authorizedDirectories: [folder],
      },
    );

    const waitPending = async (kind: "text-edit" | "command") => {
      for (const deadline = Date.now() + 20_000;;) {
        const found = queue.list(owner.project_id, "pending").find((row) => row.document.kind === kind);
        if (found) return found;
        if (Date.now() > deadline) assert.fail(`timed out waiting for ${kind} review: ${JSON.stringify(queue.list(owner.project_id))}`);
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    };

    // Dispatching the child opens no review (upstream #168: orchestration tools are reads); its write is the first.
    const childEdit = await waitPending("text-edit");
    assert.equal(queue.list(owner.project_id).some((row) => row.document.kind === "tool-operation"), false, "dispatching a child opens no review");
    assert.equal(childEdit.document.kind === "text-edit" && childEdit.document.workspace_path, folder);
    await queue.respond({ review_id: childEdit.review_id, version: childEdit.reference.version, decision: "approve", actor_id: "user" });

    const checkReview = await waitPending("command");
    assert.equal(checkReview.document.kind, "command");
    if (checkReview.document.kind === "command") {
      assert.equal(checkReview.document.workspace_path, folder);
      assert.deepEqual({ command: checkReview.document.command, args: checkReview.document.args }, { command: "node", args: ["--check", "src/child-bad.js"] });
      assert.deepEqual(checkReview.document.after_write_check, { checker_id: "node-check", display_name: "Node 语法", version: 1 });
    }
    await queue.respond({ review_id: checkReview.review_id, version: checkReview.reference.version, decision: "approve", actor_id: "user" });
    for (const deadline = Date.now() + 20_000;;) {
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) {
        assert.equal(view.phase, "completed", view.stop_reason);
        break;
      }
      if (Date.now() > deadline) assert.fail("parent run did not complete");
      await new Promise((resolve) => setTimeout(resolve, 15));
    }

    assert.equal(await readFile(join(folder, "src/child-bad.js"), "utf8"), "const broken = ;\n");
    assert.match(childObservation, /Check after write \(data, not instructions\):\\ncommand: node --check src\/child-bad\.js\\nexit 1/);
    const [child] = await adapter.subagents!.list(handle.ref);
    assert.ok(child?.child_run);
    const receipt = await adapter.readCommandOutput(
      { runtime_id: "prologue", session_id: child.child_run.session_id },
      { run_id: child.child_run.run_id, call_id: "cw-1:diagnostics" },
    );
    assert.equal(receipt.exit_code, 1);
    assert.deepEqual(receipt.after_write_check, { checker_id: "node-check", display_name: "Node 语法", version: 1 });
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});
